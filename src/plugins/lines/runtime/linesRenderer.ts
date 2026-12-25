/**
 * Line and trail drawing (ADR 0396), renderer-neutral: each `LineRenderer` and `TrailRenderer` becomes one ribbon
 * (`ribbon.ts`), drawn through the renderer core's dynamic meshes in 3D (camera-facing or flat, with a material asset)
 * or its quad batches in 2D (layered with sprites in a sorting layer, ADR 0186). The renderer knows meshes and quads;
 * this module knows lines. It is the Lines plugin's render feature (ADR 0130, 0418), loaded by the renderer from the
 * loader the plugin registers, so it stays out of the `myco` module. No Babylon here (ADR 0075): it's unit-tested
 * against fake hosts.
 */
import type { Component } from "../../../engine/core/Component";
import { evalCurve, type Curve } from "../../../engine/core/curve";
import { evaluateGradient, isGradient, type Gradient } from "../../../engine/core/gradient";
import { ReusedFloats } from "../../../engine/core/reusedFloats";
import type { World } from "../../../engine/core/World";
import { defineRenderFeature, PICK_ORDER, type DrawnNode, type RenderFeature, type RenderFeatureFactory } from "../../../engine/render/feature";
import type { DynamicMesh, DynamicMeshHost } from "../../../engine/render/dynamicMeshes";
import type { QuadBatch, QuadBatchHost } from "../../../engine/render/quadBatches";
import { LineRenderer } from "./LineRenderer";
import { buildRibbon, RibbonBuffers, type RibbonInput, type RibbonMesh } from "./ribbon";
import type { RibbonRenderer } from "./RibbonRenderer";
import { TrailRenderer } from "./TrailRenderer";
import { renderSpace } from "../../../engine/render/renderOrigin";

/** What the line drawing borrows from the renderer. */
export interface LinesHost {
  readonly dynamicMeshes: DynamicMeshHost;
  readonly quads: QuadBatchHost;
}

/** What a ribbon is built from, written in place each sync. */
type Source = { -readonly [K in keyof RibbonInput]-?: RibbonInput[K] };

/**
 * One line or trail. Everything it is drawn from and with is kept between syncs and written in place (ADR 0821 gap 22):
 * its arrays are made again only when its point count changes, so one that moves every frame allocates nothing.
 */
interface Entry {
  mesh: DynamicMesh | null;
  batch: QuadBatch | null;
  /** The sync that last found its Component. */
  seen: number;
  /** Its points (xyz, in the points' space), half widths and colours: what `from` holds. */
  readonly points: ReusedFloats;
  readonly halfWidths: ReusedFloats;
  readonly colors: ReusedFloats;
  /** What `ribbon` was built from: a sync that writes the same values builds and uploads nothing (ADR 0746). */
  readonly from: Source;
  /** `from.textureScale`, and `from.normal` while the ribbon is flat. */
  readonly scale: [number, number];
  readonly normal: [number, number, number];
  /** Something `from` holds changed since `ribbon` was built. */
  stale: boolean;
  readonly buffers: RibbonBuffers;
  ribbon: RibbonMesh | null;
  /** Counts the builds of `ribbon`; `held` is the one `mesh` or `batch` was last handed (-1: none), with `heldTexture`. */
  built: number;
  held: number;
  heldTexture: string;
  /** A ribbon drawn now (ADR 0276) while `shown`: its centre line in world space, its widest half width, and how it's picked. */
  shown: boolean;
  readonly world: ReusedFloats;
  /** xyz per point, world space. */
  drawnPoints: Float32Array;
  halfWidth: number;
  closed: boolean;
  /** 2D: its draw order (layered); 3D: null (depth-tested). */
  order: number | null;
}

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const NO_FLOATS = new Float32Array(0);
const WHITE: Gradient = { colors: [[0, "#ffffff"]], alphas: [[0, 1]] };
const FLAT: Curve = [[0, 1]];
const NO_POSITIONS: readonly { x: number; y: number; z: number }[] = [];
/** A gradient's colour at one point, and a 2D ribbon's sort point: written and read within one sync. */
const RGBA = [0, 0, 0, 0];
const SORT = { y: 0 };
/** Each point's parameter (0..1 along the line, or a trail point's age over its lifetime), for the sync of one ribbon. */
let params = new Float32Array(64);

/** A curve field as scenes and scripts hold it, or a flat 1 when it isn't one. */
const curveOf = (v: unknown): Curve => (Array.isArray(v) && v.length > 0 ? (v as Curve) : FLAT);

/** Write `v` at `a[i]`; whether that changed what it held (as stored: a float). */
function put(a: Float32Array, i: number, v: number): boolean {
  const was = a[i]!;
  a[i] = v;
  return a[i] !== was;
}

const newEntry = (): Entry => ({
  mesh: null,
  batch: null,
  seen: 0,
  points: new ReusedFloats(),
  halfWidths: new ReusedFloats(),
  colors: new ReusedFloats(),
  from: { points: NO_FLOATS, closed: false, halfWidths: NO_FLOATS, colors: NO_FLOATS, cornerVertices: 0, capVertices: 0, textureMode: "stretch", textureScale: [1, 1], normal: null },
  scale: [1, 1],
  normal: [0, 0, 1],
  stale: true,
  buffers: new RibbonBuffers(),
  ribbon: null,
  built: 0,
  held: -1,
  heldTexture: "",
  shown: false,
  world: new ReusedFloats(),
  drawnPoints: NO_FLOATS,
  halfWidth: 0,
  closed: false,
  order: null,
});

/** @internal Lines and trails: the Lines plugin's render feature. Syncs in `content`, after the meshes (`after` constraint, ADR 0135). */
export class LinesRenderer implements RenderFeature {
  private readonly entries = new Map<RibbonRenderer, Entry>();
  /** Counts the syncs: an entry not found in this one has lost its Component. */
  private pass = 0;
  private readonly dropUnseen = (e: Entry, c: RibbonRenderer): void => {
    if (e.seen !== this.pass) this.release(c);
  };

  constructor(private readonly host: LinesHost) {}

  sync(world: World): void {
    this.pass++;
    const lines = world._componentsOfType(LineRenderer);
    for (let i = 0; i < lines.length; i++) this.syncOne(world, lines[i]!);
    const trails = world._componentsOfType(TrailRenderer);
    for (let i = 0; i < trails.length; i++) this.syncOne(world, trails[i]!);
    this.entries.forEach(this.dropUnseen);
  }

  /** ADR 0276: each visible ribbon as a polyline (its camera-facing triangles have no CPU shape): 2D ones at their draw order, 3D ones depth-tested. */
  *drawn(): Iterable<DrawnNode> {
    for (const [c, e] of this.entries) {
      if (e.shown) yield { component: c, shape: { kind: "polyline", points: e.drawnPoints, halfWidth: e.halfWidth, closed: e.closed }, order: e.order ?? PICK_ORDER.depthTested };
    }
  }

  /** Whether every 3D ribbon's material and texture have loaded. */
  loaded(): boolean {
    for (const e of this.entries.values()) if (e.mesh && e.shown && !e.mesh.loaded()) return false;
    return true;
  }

  /** Counts for the diagnostics (`features.lines`). */
  diagnostics(): { lines: number; trails: number; points: number; meshes: number } {
    let lines = 0, trails = 0, points = 0, meshes = 0;
    for (const [c, e] of this.entries) {
      if (!e.shown) continue;
      if (c instanceof TrailRenderer) trails++;
      else lines++;
      points += e.drawnPoints.length / 3;
      meshes++;
    }
    return { lines, trails, points, meshes };
  }

  release(c: Component): void {
    const e = this.entries.get(c as RibbonRenderer);
    if (!e) return;
    e.mesh?.dispose();
    e.batch?.dispose();
    this.entries.delete(c as RibbonRenderer);
  }

  dispose(): void {
    for (const c of [...this.entries.keys()]) this.release(c);
  }

  private hide(e: Entry): void {
    e.mesh?.setVisible(false);
    e.batch?.setVisible(false);
    e.shown = false;
  }

  private syncOne(world: World, c: RibbonRenderer): void {
    let e = this.entries.get(c);
    if (!e) this.entries.set(c, (e = newEntry()));
    e.seen = this.pass;
    if (!c.isActiveAndEnabled || !c.node.transform) return this.hide(e);

    const space = renderSpace(world);
    const node = space.matrix(world, c.node.entity), at = c.node.entity * 16;
    const local = c instanceof LineRenderer && !c.useWorldSpace;
    // ADR 0786 §3.2: world-space points (world-space lines, trails) draw through `translate(−O)` into render space.
    const matrix = local ? node : space.atWorldOrigin ? IDENTITY : space.fromWorld;
    const offset = local ? at : 0;
    const from = e.from;
    let changed = c instanceof LineRenderer ? linePoints(c, e) : trailPoints(c as TrailRenderer, e);
    const points = e.from.points as Float32Array;
    const n = points.length / 3;
    if (n < 2) {
      e.stale = true; // its points are written and its ribbon isn't built from them
      return this.hide(e);
    }

    // Width and colour per point, from the curve and gradient at the point's parameter.
    const halfWidths = e.halfWidths.sized(n);
    const colors = e.colors.sized(n * 4);
    if (halfWidths !== from.halfWidths || colors !== from.colors) changed = true;
    from.halfWidths = halfWidths;
    from.colors = colors;
    const curve = curveOf(c.widthCurve);
    const gradient = isGradient(c.colorGradient) ? c.colorGradient : WHITE;
    const tint = c.color;
    let widest = 0;
    for (let i = 0; i < n; i++) {
      const u = params[i]!;
      if (put(halfWidths, i, Math.max(0, (c.width * evalCurve(curve, u)) / 2))) changed = true;
      widest = Math.max(widest, halfWidths[i]!);
      evaluateGradient(gradient, u, RGBA);
      if (put(colors, i * 4, RGBA[0]! * tint.r)) changed = true;
      if (put(colors, i * 4 + 1, RGBA[1]! * tint.g)) changed = true;
      if (put(colors, i * 4 + 2, RGBA[2]! * tint.b)) changed = true;
      if (put(colors, i * 4 + 3, RGBA[3]! * tint.a)) changed = true;
    }

    const twoD = c.mode === "2d";
    // A flat ribbon's face normal in the points' space: 2D lies in the XY plane; transformZ faces the node's +Z.
    const flat = twoD || c.alignment === "transformZ";
    let nx = 0, ny = 0, nz = 1;
    if (flat && !local && !twoD) {
      const x = node[at + 8]!, y = node[at + 9]!, z = node[at + 10]!;
      const l = Math.sqrt(x * x + y * y + z * z) || 1;
      nx = x / l;
      ny = y / l;
      nz = z / l;
    }
    const normal = e.normal, scale = e.scale;
    if (flat !== (from.normal !== null) || (flat && (normal[0] !== nx || normal[1] !== ny || normal[2] !== nz))) changed = true;
    if (flat) {
      normal[0] = nx;
      normal[1] = ny;
      normal[2] = nz;
    }
    from.normal = flat ? normal : null;
    const closed = from.closed;
    if (scale[0] !== c.textureScale.x || scale[1] !== c.textureScale.y || from.cornerVertices !== c.cornerVertices || from.capVertices !== c.capVertices || from.textureMode !== c.textureMode) changed = true;
    scale[0] = c.textureScale.x;
    scale[1] = c.textureScale.y;
    from.textureScale = scale;
    from.cornerVertices = c.cornerVertices;
    from.capVertices = c.capVertices;
    from.textureMode = c.textureMode;

    if (changed || e.stale) {
      e.ribbon = buildRibbon(from, e.buffers);
      e.stale = false;
      e.built++;
    }
    const mesh = e.ribbon;
    if (!mesh) return this.hide(e);

    if (twoD) {
      if (e.mesh) {
        e.mesh.dispose();
        e.mesh = null;
      }
      // In a y-sorted layer its sort point is its node's world position (ADR 0440).
      e.order = this.draw2D(e, c, mesh, matrix, offset, node[at + 13]!);
    } else {
      if (e.batch) {
        e.batch.dispose();
        e.batch = null;
      }
      this.draw3D(e, c, mesh, matrix, offset);
      e.order = null;
    }
    const world3 = e.world.sized(n * 3);
    if (local || matrix !== IDENTITY) transform(points, matrix, offset, world3);
    else world3.set(points);
    e.drawnPoints = world3;
    e.halfWidth = widest;
    e.closed = closed;
    e.shown = true;
  }

  private draw3D(e: Entry, c: RibbonRenderer, mesh: RibbonMesh, matrix: ArrayLike<number>, offset: number): void {
    if (!e.mesh) {
      e.mesh = this.host.dynamicMeshes.createMesh(`${c instanceof TrailRenderer ? "trail" : "line"}:${c.node.name}`);
      e.held = -1;
    }
    // The ribbon is the geometry: the same arrays again while its vertex count holds, so the host updates in place.
    if (e.held !== e.built) e.mesh.setGeometry(mesh);
    e.held = e.built;
    e.mesh.setLook(c.material, c.texture);
    e.mesh.setShadows(c.castShadows, c.receiveShadows);
    e.mesh.setMatrix(matrix, offset);
    e.mesh.setVisible(true);
  }

  /** Draw a 2D ribbon as its quad batch, sorted by height `y` in a y-sorted layer; its place (what it picks at, ADR 0445). */
  private draw2D(e: Entry, c: RibbonRenderer, mesh: RibbonMesh, matrix: ArrayLike<number>, offset: number, y: number): number {
    if (!e.batch) {
      e.batch = this.host.quads.createBatch(`${c instanceof TrailRenderer ? "trail" : "line"}2d:${c.node.name}`);
      e.held = -1;
    }
    // ADR 0399: lit by 2D lights unless its material is Sprite Unlit; normal maps follow the line (its U runs along it).
    SORT.y = y;
    e.batch.setOrder(c.sortingLayer, c.orderInLayer, SORT);
    e.batch.setMaterial(c.material);
    if (e.held !== e.built || e.heldTexture !== c.texture) e.batch.setTriangles(c.texture, mesh.positions, mesh.uvs, mesh.indices, mesh.colors);
    e.held = e.built;
    e.heldTexture = c.texture;
    e.batch.setTint("#ffffff", 1);
    e.batch.setMatrix(matrix, offset);
    e.batch.setLayer(c.node.layer); // ADR 0696
    e.batch.setVisible(true);
    return e.batch.place;
  }
}

declare module "../../../engine/render/RenderSurface" {
  interface RenderFeatureDiagnostics {
    /** The Lines plugin's (ADR 0396): ribbons drawn now, their points and meshes. */
    lines?: { lines: number; trails: number; points: number; meshes: number };
  }
}

/** @internal Builds the feature from the renderer's shared services: the dynamic meshes and the quad batches. */
export const createLinesFeature: RenderFeatureFactory = defineRenderFeature((host) => new LinesRenderer({ dynamicMeshes: host.dynamicMeshes, quads: host.quads }));

/** Room in `params` for `n` points. */
function paramsFor(n: number): Float32Array {
  if (params.length < n) params = new Float32Array(Math.max(params.length * 2, n));
  return params;
}

/**
 * Write a line's points (in its own space) into its entry and each point's parameter into `params`: its distance along
 * the line over the line's length. Whether the points changed.
 */
function linePoints(c: LineRenderer, e: Entry): boolean {
  const list = Array.isArray(c.positions) ? c.positions : NO_POSITIONS;
  const n = list.length;
  const points = e.points.sized(n * 3);
  let changed = points !== e.from.points || e.from.closed !== c.loop;
  e.from.points = points;
  e.from.closed = c.loop;
  const params = paramsFor(n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const p = list[i];
    if (put(points, i * 3, p?.x ?? 0)) changed = true;
    if (put(points, i * 3 + 1, p?.y ?? 0)) changed = true;
    if (put(points, i * 3 + 2, p?.z ?? 0)) changed = true;
    if (i > 0) {
      const dx = points[i * 3]! - points[i * 3 - 3]!, dy = points[i * 3 + 1]! - points[i * 3 - 2]!, dz = points[i * 3 + 2]! - points[i * 3 - 1]!;
      total += Math.sqrt(dx * dx + dy * dy + dz * dz);
    }
    params[i] = total;
  }
  for (let i = 0; i < n; i++) params[i] = total > 0 ? params[i]! / total : n > 1 ? i / (n - 1) : 0;
  return changed;
}

/**
 * Write a trail's points, newest (the head) first, in world space, into its entry, and each one's parameter into
 * `params`: its age over the trail's lifetime. Whether the points changed.
 */
function trailPoints(c: TrailRenderer, e: Entry): boolean {
  const fixed = c._ages.length;
  const n = fixed + (c._head ? 1 : 0);
  const points = e.points.sized(n * 3);
  let changed = points !== e.from.points || e.from.closed;
  e.from.points = points;
  e.from.closed = false;
  const params = paramsFor(n);
  const life = c.lifetime > 0 ? c.lifetime : 1;
  let k = 0;
  if (c._head) {
    if (put(points, 0, c._head[0])) changed = true;
    if (put(points, 1, c._head[1])) changed = true;
    if (put(points, 2, c._head[2])) changed = true;
    params[0] = 0;
    k = 1;
  }
  for (let i = fixed - 1; i >= 0; i--, k++) {
    if (put(points, k * 3, c._points[i * 3]!)) changed = true;
    if (put(points, k * 3 + 1, c._points[i * 3 + 1]!)) changed = true;
    if (put(points, k * 3 + 2, c._points[i * 3 + 2]!)) changed = true;
    params[k] = Math.min(1, c._ages[i]! / life);
  }
  return changed;
}

/** `points` under the column-major matrix at `m[o]`, into `out`. */
function transform(points: Float32Array, m: ArrayLike<number>, o: number, out: Float32Array): void {
  for (let i = 0; i < points.length; i += 3) {
    const x = points[i]!, y = points[i + 1]!, z = points[i + 2]!;
    out[i] = m[o]! * x + m[o + 4]! * y + m[o + 8]! * z + m[o + 12]!;
    out[i + 1] = m[o + 1]! * x + m[o + 5]! * y + m[o + 9]! * z + m[o + 13]!;
    out[i + 2] = m[o + 2]! * x + m[o + 6]! * y + m[o + 10]! * z + m[o + 14]!;
  }
}
