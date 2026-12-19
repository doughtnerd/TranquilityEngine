/**
 * Terrain drawing (ADR 0689 §2), renderer-neutral: the Terrain plugin's render feature. Each frame, for each Terrain
 * with loaded data, it uploads what changed (heights, splat weights, layers), chooses the patches from the frame's
 * main view (`PatchSelection`: screen-space error against the tier's `terrainDetail`, scaled by the Terrain's
 * `lodBias`, balanced and stitched) and hands them to the backend's drawing (`TerrainDrawingPort`, the Babylon one in
 * `render/babylon/terrain/`). No Babylon here: it is unit-tested against a fake port.
 *
 * Patches are chosen once a frame for every view (the backend's instance buffers serve all of a frame's views), and
 * not culled to a frustum: what a view doesn't see the GPU clips, and shadow maps need patches behind the camera.
 * Without a view (a headless frame) the whole terrain draws as its root patch.
 *
 * Each terrain's details (ADR 0761: grass and plants its layers grow) follow the same main view through a
 * `DetailField`, which builds a few cells a frame within `DETAIL_BUILD_BUDGET_MS`; without a view none draw.
 */
import { srgbToLinear, parseHex } from "../../../engine/core/colorSpace";
import type { Component } from "../../../engine/core/Component";
import { TERRAIN_PIXEL_ERROR } from "../../../engine/core/graphics";
import { Mat4 } from "../../../engine/core/math";
import type { World } from "../../../engine/core/World";
import type { BabylonFeature, DrawnNode, FeatureSyncContext } from "../../../engine/render/babylon/feature";
import { PICK_ORDER } from "../../../engine/render/babylon/feature";
import type { TerrainCameraInfo, TerrainDrawLayer, TerrainDrawPatches } from "../../../engine/render/babylon/terrain/terrainDrawing";
import { Graphics } from "../../../engine/render/Graphics";
import { sceneWind, stillWind } from "../../../engine/render/wind";
import { DetailField, type DetailFrame, type TerrainDetailsPort } from "./detailField";
import { PatchSelection, type TerrainTree, type TerrainView } from "./quadtree";
import { Terrain } from "./Terrain";
import { isTileKey, TileSet } from "./tiles";
import type { TerrainData } from "./terrainData";
import { renderSpace } from "../../../engine/render/renderOrigin";
import { worldLightmaps, type LightmapSlot } from "../../../engine/render/lightmaps/worldLightmaps";

type Casters = Parameters<NonNullable<BabylonFeature["casters"]>>[0];

/** What the terrain drawing asks of one terrain's backend objects. */
export interface TerrainDrawingPort {
  setShape(sizeX: number, sizeZ: number, height: number, minY: number, maxY: number): void;
  setHeights(resolution: number, data: Uint16Array, z0?: number, z1?: number): void;
  setSplat(resolution: number, maps: readonly Uint8Array[]): void;
  setLayers(layers: readonly TerrainDrawLayer[], triplanarAngleDeg: number): void;
  setMatrix(m: ArrayLike<number> | null, offset?: number): void;
  /** ADR 0808: the baked lightmap it draws with, or none. */
  setLightmap(slot: LightmapSlot | null): void;
  setPatches(patches: TerrainDrawPatches, cells: number, skirt: (level: number) => number): void;
  setVisible(visible: boolean): void;
  setCastShadows(on: boolean): void;
  casters(out: Casters): void;
  loaded(): boolean;
  dispose(): void;
}

/** Milliseconds a frame the details may spend building cells (at least one cell a frame is built). */
export const DETAIL_BUILD_BUDGET_MS = 1;

/** What the terrain drawing borrows from the renderer. */
export interface TerrainRenderHost {
  /** A new terrain's backend objects. */
  create(name: string): TerrainDrawingPort;
  /** A new terrain's details' backend objects (ADR 0761). */
  createDetails(name: string): TerrainDetailsPort;
  /** The frame's main view into `out`; false when there is none. */
  view(ctx: FeatureSyncContext | undefined, out: TerrainCameraInfo): boolean;
}

interface Entry {
  readonly terrain: Terrain;
  readonly drawing: TerrainDrawingPort;
  data: TerrainData | null;
  selection: PatchSelection | null;
  /** What the selection reads of the terrain, refreshed each frame (no object per frame). */
  readonly shape: { tree: TerrainTree; sizeX: number; sizeZ: number; height: number };
  heightVersion: number;
  splatVersion: number;
  settingsVersion: number;
  /** Metres a cell spans (the larger side), for the skirt depth. */
  cell: number;
  readonly skirt: (level: number) => number;
  /** The world box of what it draws (the unit cube's world matrix), and its drawing report. */
  readonly box: Float32Array;
  readonly drawn: DrawnNode;
  readonly details: DetailField;
  seen: number;
  visible: boolean;
}

const inv = new Float64Array(16);
const eyeLocal = new Float64Array(3);
const boxLocal = new Float64Array(16);
const boxWorld = new Float64Array(16);
const boxPos = [0, 0, 0];
const boxRot = [0, 0, 0, 1];
const boxScale = [1, 1, 1];
const ROOT_VIEW: TerrainView = { eye: [0, 1e12, 0], pixelsPerMetre: 1, orthographic: false, threshold: Infinity, planes: null };

/** @internal The Terrain plugin's render feature. */
export class TerrainRenderer implements BabylonFeature {
  private readonly entries = new Map<Terrain, Entry>();
  private readonly camera: TerrainCameraInfo = { eye: new Float64Array(3), fovY: 1, orthographic: false, orthoHalfHeight: 1, heightPx: 1 };
  private readonly view: { eye: Float64Array; pixelsPerMetre: number; orthographic: boolean; threshold: number; planes: null } = { eye: eyeLocal, pixelsPerMetre: 1, orthographic: false, threshold: 4, planes: null };
  private pass = 0;
  private waiting = false;
  /** Terrain tiles drawn this frame (ADR 0786 §1.9): their edges are matched after every terrain has chosen. */
  private readonly tiles = new TileSet();
  private readonly tiled: Entry[] = [];
  private tiledCount = 0;
  private readonly counts = { terrains: 0, patches: 0, balanced: 0, details: { cells: 0, instances: 0, chunks: 0 } };
  private readonly wind = stillWind();
  private readonly frame: DetailFrame = { eyeX: 0, eyeY: 0, eyeZ: 0, windX: 0, windZ: 1, windStrength: 0, windTurbulence: 0, windPulse: 0, time: 0, originX: 0, originZ: 0 };
  private readonly tier = { density: 1, distance: 1 };
  private readonly now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

  constructor(private readonly host: TerrainRenderHost) {}

  sync(world: World, ctx?: FeatureSyncContext): void {
    const pass = ++this.pass;
    const haveView = this.host.view(ctx, this.camera);
    const pixelError = TERRAIN_PIXEL_ERROR[Graphics.tier.terrainDetail] ?? 4;
    this.waiting = false;
    this.counts.terrains = 0;
    this.counts.patches = 0;
    this.counts.balanced = 0;
    const dc = this.counts.details;
    dc.cells = dc.instances = dc.chunks = 0;
    sceneWind(world, this.wind);
    this.frame.time = world.time.time;
    // The render origin (ADR 0786 §3.2): the sway's gusts are anchored to the world, not to render space.
    const origin = renderSpace(world).frame;
    this.frame.originX = origin.x;
    this.frame.originZ = origin.z;
    this.tier.density = Graphics.tier.detailDensity ?? 1;
    this.tier.distance = Graphics.tier.detailDistance ?? 1;
    this.tiles.begin();
    this.tiledCount = 0;
    for (const t of world._componentsOfType(Terrain)) {
      const entry = this.entry(t);
      entry.seen = pass;
      const data = t._data;
      if (!data) {
        if (t.terrain) this.waiting = true;
        entry.visible = false;
        entry.drawing.setVisible(false);
        entry.details.port.setVisible(false);
        continue;
      }
      this.upload(entry, data);
      const e = t.node.entity, m = t.node.transform ? renderSpace(world).matrix(world, e) : null, o = e * 16;
      entry.drawing.setMatrix(m, o);
      // ADR 0808: its baked lightmap (Unreal's landscape lightmaps), while it takes part in baked lighting.
      entry.drawing.setLightmap(t.contributeGI && t.receiveGI === "lightmaps" ? worldLightmaps(world).surfaceSlot(t.node) : null);
      const sel = entry.selection!;
      const shape = entry.shape;
      shape.tree = data.tree;
      shape.sizeX = data.settings.size[0];
      shape.sizeZ = data.settings.size[1];
      shape.height = data.settings.height;
      const view = haveView ? this.localView(m, o, t.lodBias, pixelError) : ROOT_VIEW;
      sel.select(shape, view);
      entry.visible = t.isActiveAndEnabled;
      // A tile's patches wait for its neighbours' (below); a lone terrain's are final.
      const key = t.tile;
      if (entry.visible && isTileKey(key)) {
        this.tiles.place(key[0], key[1], sel, shape, view);
        if (this.tiledCount < this.tiled.length) this.tiled[this.tiledCount] = entry;
        else this.tiled.push(entry);
        this.tiledCount++;
      } else entry.drawing.setPatches(sel, data.tree.cells, entry.skirt);
      entry.drawing.setCastShadows(t.castShadows);
      entry.drawing.setVisible(entry.visible);
      this.updateBox(entry, data, m, o);
      this.syncDetails(entry, data, haveView, m, o);
      if (entry.visible) {
        this.counts.terrains++;
        const d = entry.details.diagnostics();
        dc.cells += d.cells;
        dc.instances += d.instances;
        dc.chunks += d.chunks;
      }
    }
    if (this.tiledCount) {
      this.tiles.resolve();
      for (let i = 0; i < this.tiledCount; i++) {
        const entry = this.tiled[i]!;
        entry.drawing.setPatches(entry.selection!, entry.data!.tree.cells, entry.skirt);
      }
    }
    for (const entry of this.entries.values()) {
      if (entry.seen !== pass || !entry.visible || !entry.selection) continue;
      this.counts.patches += entry.selection.count;
      this.counts.balanced += entry.selection.balanced;
    }
    for (const [t, entry] of this.entries) if (entry.seen !== pass) this.release(t);
  }

  /** The details near the main view (after `localView`, which left the eye in the terrain's local space in `eyeLocal`). */
  private syncDetails(entry: Entry, data: TerrainData, haveView: boolean, m: Float32Array | null, o: number): void {
    const port = entry.details.port;
    const visible = entry.visible && haveView;
    port.setVisible(visible);
    if (!visible) return;
    const scale = m ? Math.hypot(m[o + 4]!, m[o + 5]!, m[o + 6]!) || 1 : 1;
    entry.details.sync(data, eyeLocal[0]!, eyeLocal[2]!, scale, this.tier, DETAIL_BUILD_BUDGET_MS, this.now);
    port.setMatrix(m, o);
    // The camera and the wind in world space: the same for every terrain's details, so the shader takes them as the
    // view's values and turns them into each terrain's space itself.
    const f = this.frame, w = this.wind;
    f.eyeX = this.camera.eye[0]!;
    f.eyeY = this.camera.eye[1]!;
    f.eyeZ = this.camera.eye[2]!;
    const x = w.dirX, z = w.dirZ;
    const len = Math.hypot(x, z);
    f.windX = len > 1e-6 ? x / len : 0;
    f.windZ = len > 1e-6 ? z / len : 1;
    f.windStrength = len > 1e-6 ? w.strength : 0;
    f.windTurbulence = w.turbulence;
    f.windPulse = w.pulseFrequency;
    port.setFrame(f);
  }

  /** The main view in a terrain's local space (`m`: its node's world matrix, or null for identity). */
  private localView(m: Float32Array | null, o: number, lodBias: number, pixelError: number): TerrainView {
    const cam = this.camera, view = this.view;
    let scale = 1;
    if (m) {
      Mat4.invert(inv, 0, m, o);
      const x = cam.eye[0]!, y = cam.eye[1]!, z = cam.eye[2]!;
      eyeLocal[0] = inv[0]! * x + inv[4]! * y + inv[8]! * z + inv[12]!;
      eyeLocal[1] = inv[1]! * x + inv[5]! * y + inv[9]! * z + inv[13]!;
      eyeLocal[2] = inv[2]! * x + inv[6]! * y + inv[10]! * z + inv[14]!;
      scale = Math.hypot(m[o + 4]!, m[o + 5]!, m[o + 6]!) || 1;
    } else eyeLocal.set(cam.eye);
    view.orthographic = cam.orthographic;
    // Perspective error is scale-free (error and distance scale together); orthographic error is per world metre.
    view.pixelsPerMetre = cam.orthographic ? (cam.heightPx / (2 * Math.max(cam.orthoHalfHeight, 1e-6))) * scale : cam.heightPx / (2 * Math.tan(Math.max(cam.fovY, 1e-3) / 2));
    view.threshold = pixelError / Math.max(Number.isFinite(lodBias) ? lodBias : 1, 0.05);
    return view;
  }

  /** Hand the drawing what changed in its data since it last looked. */
  private upload(entry: Entry, data: TerrainData): void {
    const d = entry.drawing;
    if (entry.data !== data) {
      entry.data = data;
      entry.selection = null;
      entry.heightVersion = entry.splatVersion = entry.settingsVersion = -1;
    }
    if (!entry.selection || entry.selection.tree !== data.tree) entry.selection = new PatchSelection(data.tree);
    const s = data.settings;
    if (entry.heightVersion !== data.heightVersion) {
      const change = data.lastHeightChange;
      if (change && entry.heightVersion === data.heightVersion - 1) d.setHeights(data.heights.resolution, data.heights.data, change.z0, change.z1);
      else d.setHeights(data.heights.resolution, data.heights.data);
      entry.heightVersion = data.heightVersion;
    }
    if (entry.settingsVersion !== data.settingsVersion) {
      d.setLayers(s.layers.map((l) => ({ albedo: l.albedo, normal: l.normal, mask: l.mask, tiling: l.tiling, tint: linearTint(l.tint) })), s.triplanarAngle);
      entry.cell = Math.max(s.size[0], s.size[1]) / data.tree.cells;
      entry.settingsVersion = data.settingsVersion;
    }
    if (entry.splatVersion !== data.splatVersion) {
      d.setSplat(data.splat.resolution, data.splat.maps);
      entry.splatVersion = data.splatVersion;
    }
    d.setShape(s.size[0], s.size[1], s.height, data.tree.min[0]! * s.height, data.tree.max[0]! * s.height);
  }

  /** The unit cube's world matrix around what the terrain draws (its box), for framing and outlines. */
  private updateBox(entry: Entry, data: TerrainData, m: Float32Array | null, o: number): void {
    const { size, height } = data.settings;
    const y0 = data.tree.min[0]! * height, y1 = data.tree.max[0]! * height;
    boxPos[0] = size[0] / 2;
    boxPos[1] = (y0 + y1) / 2;
    boxPos[2] = size[1] / 2;
    boxScale[0] = size[0];
    boxScale[1] = Math.max(y1 - y0, 1e-3);
    boxScale[2] = size[1];
    Mat4.compose(boxLocal, 0, boxPos, 0, boxRot, 0, boxScale, 0);
    if (m) Mat4.multiply(boxWorld, 0, m as unknown as Float64Array, o, boxLocal, 0);
    else boxWorld.set(boxLocal);
    entry.box.set(boxWorld);
  }

  private entry(t: Terrain): Entry {
    let e = this.entries.get(t);
    if (e) return e;
    const box = new Float32Array(16);
    const created: Entry = {
      terrain: t,
      drawing: this.host.create(t.node.name),
      data: null,
      selection: null,
      shape: { tree: null as unknown as TerrainTree, sizeX: 1, sizeZ: 1, height: 1 },
      heightVersion: -1,
      splatVersion: -1,
      settingsVersion: -1,
      cell: 1,
      skirt: (level: number) => {
        const tree = created.data?.tree;
        return tree ? (tree.cells >> level) * created.cell * 0.02 + 0.5 : 1;
      },
      box,
      drawn: { component: t, shape: { kind: "box", matrix: box }, order: PICK_ORDER.depthTested, pickable: false },
      details: new DetailField(this.host.createDetails(t.node.name)),
      seen: 0,
      visible: false,
    };
    this.entries.set(t, (e = created));
    return e;
  }

  release(c: Component): void {
    const e = this.entries.get(c as Terrain);
    if (!e) return;
    e.drawing.dispose();
    e.details.dispose();
    this.entries.delete(c as Terrain);
  }

  *drawn(): Iterable<DrawnNode> {
    for (const e of this.entries.values()) if (e.visible && e.data) yield e.drawn;
  }

  casters(out: Casters): void {
    for (const e of this.entries.values()) {
      if (!e.visible) continue;
      e.drawing.casters(out);
      e.details.port.casters(out);
    }
  }

  /** Whether every Terrain's data has loaded and been uploaded (a World's first frames wait for it). */
  loaded(): boolean {
    if (this.waiting) return false;
    for (const e of this.entries.values()) if (e.data && !e.drawing.loaded()) return false;
    return true;
  }

  diagnostics(): { terrains: number; patches: number; balanced: number; details: { cells: number; instances: number; chunks: number } } {
    return this.counts;
  }

  dispose(): void {
    for (const e of this.entries.values()) {
      e.drawing.dispose();
      e.details.dispose();
    }
    this.entries.clear();
  }
}

/** A layer's `#rrggbb` tint as linear rgb. */
function linearTint(hex: string): [number, number, number] {
  const c = parseHex(hex) ?? [0.5, 0.5, 0.5, 1];
  return [srgbToLinear(c[0]), srgbToLinear(c[1]), srgbToLinear(c[2])];
}
