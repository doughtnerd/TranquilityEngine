/**
 * GI's material feed (ADR 0784 §4, T24): the colours each field instance is lit with, as rows of GI's material table
 * (`render/gi/materials.ts`), from the renderer and model mesh the distance field's feed put in that row
 * (`DistanceFieldFeed.rowRenderer`, `rowMesh`). No Babylon: it reads renderers, material assets and the engine's
 * `Material` objects. Internal: not public API.
 *
 * **A row's colours** (`render/gi/materialColors.ts`, the rule the lightmap baker uses): per geometry group of the row's
 * mesh, the material its slot draws (the slot's material asset, with a script's `Material` values over it, or the
 * model's own material) times the mean of its albedo and emission textures; the groups mixed by triangle area. A terrain
 * row takes its layers' mean colour (`gi/terrainAlbedo.ts`, `GiRowSource.rowAlbedo`); a free row, `TERRAIN_ALBEDO`.
 *
 * **When a row is worked out again:** when its renderer or mesh changes, when a slot's material asset path changes, when
 * a `Material` it draws changes (`_version`: a script making a sign flicker), when a texture's mean arrives, or when a
 * material asset changes on disk. A frame learns of these as they're reported, not by asking every row (a city has tens
 * of thousands): renderers report their own changes (`MeshRenderer._changes`, Unreal's `MarkRenderStateDirty`), and the
 * feed watches each script `Material` its rows draw for a new `_version`. A frame whose rows changed compares each row's
 * renderer and mesh with what it held; a frame whose means or assets changed, that fell too far behind the reports, or
 * in which a script made an asset's shared Material (rows drawing the asset then follow it) looks at every row. A steady
 * frame looks at nothing and allocates nothing; a change shows the same frame.
 *
 * **Texture means** are worked out once per texture, off the frame: the image is decoded and drawn at 16 × 16 into a
 * canvas, and its texels averaged in linear light (`textureMean`). Until a mean arrives (and where images can't be
 * decoded: tests, workers without `createImageBitmap`) the texture counts as white.
 */
import { MeshRenderer } from "../meshRenderer";
import { Material } from "../Material";
import { GiColorMix, materialColors, surfaceColors, textureMean, type GiAlphaUse, type MaterialColors } from "../gi/materialColors";
import { GiMaterialTable } from "../gi/materials";
import { Assets } from "../../scene/Assets";
import { normalizeAssetPath } from "../../scene/assetPath";
import { parseMaterial, type MaterialSettings } from "../../scene/material";
import { beginMeshLookups, DEFAULT_SLOT, endMeshLookups, meshesIfLoaded, type ModelMesh, type SurfaceInfo, type TextureInfo } from "../../scene/models";
import { Color } from "../../core/color";
import { srgbToLinear } from "../../core/colorSpace";

/** A free row's albedo (linear), and a terrain's until its layers' colour is known: a mid-dark ground. */
export const TERRAIN_ALBEDO = 0.25;
/** The side images are drawn at to average them. */
const MEAN_SIZE = 16;

/** What the feed reads from the distance field's feed: each row's renderer and mesh, and when rows changed. */
export interface GiRowSource {
  readonly rowRenderer: readonly (MeshRenderer | null)[];
  readonly rowMesh: readonly number[];
  /** A terrain row's colour (linear RGB), null or absent for the stand-in. */
  readonly rowAlbedo?: readonly (readonly number[] | null)[];
  readonly rowsVersion: number;
}

/** A renderer's material state as last seen. */
interface RendererState {
  /** Bumped when anything about its materials changed. */
  stamp: number;
  /** The frame it was last checked in. */
  checked: number;
  mesh: string;
  material: string;
  readonly slots: string[];
  /** The shared Material of `material` (made once a script touched it), and its version. */
  shared: Material | null;
  sharedVersion: number;
  /** Per slot, the Material it draws and its version (only for renderers with slot materials or overrides). */
  readonly drawn: (Material | null)[];
  readonly drawnVersions: number[];
  plain: boolean;
  /** The renderer's property-override versions. */
  properties: number;
  slotProperties: number;
  readonly renderer: MeshRenderer;
  /** The rows it was given (some may since have gone to another renderer: dropped when next gone through). */
  readonly rows: number[];
  /** The script Materials whose changes it follows (`Watch`). */
  readonly watching: Material[];
}

/** A script Material rows draw, its version when last looked at, and the renderers drawing it. */
interface Watch {
  readonly material: Material;
  version: number;
  readonly states: RendererState[];
}

/** Means of textures, worked out once each, off the frame. */
class TextureMeans {
  /** Bumped when a mean arrives. */
  version = 0;
  private readonly means = new Map<unknown, Float32Array | null>();
  private readonly scratch: [number, number, number, number] = [1, 1, 1, 1];

  /** The mean of an asset image (null while it loads, or without one). */
  ofPath(path: string, srgb: boolean): ArrayLike<number> | null {
    if (!path) return null;
    const key = `${srgb ? "s" : "l"}:${path}`;
    if (this.means.has(key)) return this.means.get(key)!;
    this.means.set(key, null);
    const p = normalizeAssetPath(path);
    if (!Assets.has(p) || !canDecode()) return null;
    void Assets.bytes(p).then((bytes) => this.decode(key, new Blob([bytes as Uint8Array<ArrayBuffer>]), srgb), () => undefined);
    return null;
  }

  /** The mean of a model's texture (null while it loads, or without one). */
  ofTexture(info: TextureInfo | null | undefined, srgb: boolean): ArrayLike<number> | null {
    if (!info) return null;
    if (info.path) return this.ofPath(info.path, srgb);
    if (this.means.has(info)) return this.means.get(info)!;
    this.means.set(info, null);
    if (!canDecode()) return null;
    if (info.bytes) void this.decode(info, new Blob([info.bytes as Uint8Array<ArrayBuffer>]), srgb);
    else if (info.src) void fetch(info.src).then((r) => r.blob()).then((b) => this.decode(info, b, srgb), () => undefined);
    return null;
  }

  /** Forget asset images' means (an asset changed). */
  forgetPaths(): void {
    for (const key of [...this.means.keys()]) if (typeof key === "string") this.means.delete(key);
  }

  private async decode(key: unknown, blob: Blob, srgb: boolean): Promise<void> {
    try {
      const image = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(MEAN_SIZE, MEAN_SIZE);
      const context = canvas.getContext("2d");
      if (!context) return;
      context.drawImage(image, 0, 0, MEAN_SIZE, MEAN_SIZE);
      image.close();
      const mean = textureMean(context.getImageData(0, 0, MEAN_SIZE, MEAN_SIZE).data, srgb, this.scratch);
      this.means.set(key, Float32Array.from(mean));
      this.version++;
    } catch {
      // An image that can't be decoded counts as white.
    }
  }
}

const canDecode = (): boolean => typeof createImageBitmap === "function" && typeof OffscreenCanvas === "function";

/** The feed of a world's materials into GI's material table. */
export class GiMaterialFeed {
  /** The table GI reads (`GlobalIllumination.setMaterials`). */
  readonly table = new GiMaterialTable(256);

  private readonly states = new WeakMap<MeshRenderer, RendererState>();
  /** Per row: the renderer and mesh it was worked out for, the renderer's stamp then, and the means' version. */
  private readonly rowRenderer: (MeshRenderer | null)[] = [];
  private readonly rowMesh: number[] = [];
  private readonly rowStamp: number[] = [];
  /** Per renderer-less row: the terrain colour it was set to. */
  private readonly rowAlbedo: (readonly number[] | null)[] = [];
  private rowsVersion = -1;
  private meansSeen = -1;
  private assetsSeen = -1;
  private assetsVersion = 0;
  private frame = 0;
  /** Its place in `MeshRenderer._changes` (-1: look at every row). */
  private cursor = -1;
  /** `Material._sharedCount` when last looked. */
  private sharedSeen = -1;
  /** The script Materials rows draw, by Material and in a list. */
  private readonly watches = new Map<Material, Watch>();
  private readonly watchList: Watch[] = [];
  private readonly means = new TextureMeans();
  private readonly settings = new Map<string, MaterialSettings | null>();
  private readonly mix = new GiColorMix();
  private readonly colors = { albedo: [1, 1, 1, 1] as [number, number, number, number], emission: [0, 0, 0] as [number, number, number] };
  private readonly unsubscribe: () => void;

  constructor() {
    this.unsubscribe = Assets.onChanged(() => {
      this.settings.clear();
      this.means.forgetPaths();
      this.assetsVersion++;
    });
  }

  /** The frame's rows from `rows` (call after the distance field's feed updated, before GI's frame). */
  update(rows: GiRowSource): void {
    this.frame++;
    const all = this.meansSeen !== this.means.version || this.assetsSeen !== this.assetsVersion;
    this.meansSeen = this.means.version;
    this.assetsSeen = this.assetsVersion;
    const rowsChanged = rows.rowsVersion !== this.rowsVersion;
    this.rowsVersion = rows.rowsVersion;
    const log = MeshRenderer._changes;
    const reported = log.readable(this.cursor);
    // A shared Material made since: rows drawing its asset follow it from now on (their states look it up again).
    const every = all || !reported || this.sharedSeen !== Material._sharedCount;
    this.sharedSeen = Material._sharedCount;
    const n = rows.rowRenderer.length;
    beginMeshLookups();
    try {
      if (every || rowsChanged) {
        for (let row = 0; row < n; row++) {
          const r = rows.rowRenderer[row] ?? null;
          const mesh = rows.rowMesh[row] ?? -1;
          const same = this.rowRenderer[row] === r && this.rowMesh[row] === mesh;
          if (!r) {
            const color = rows.rowAlbedo?.[row] ?? null;
            if (this.rowRenderer[row] !== null || this.rowAlbedo[row] !== color) {
              this.remember(row, null, -1, 0);
              this.rowAlbedo[row] = color;
              this.table.set(row, color ?? TERRAIN, 1, BLACK);
            }
            continue;
          }
          if (same && !every) continue;
          const state = this.check(r);
          if (!same) this.own(state, row);
          if (!all && same && this.rowStamp[row] === state.stamp) continue;
          this.remember(row, r, mesh, state.stamp);
          this.work(row, r, mesh);
        }
      }
      // The renderers that reported a change since the last frame (one with no rows has no state, or none left).
      if (reported) {
        for (let p = this.cursor; p < log.end; p++) {
          const s = this.states.get(log.at(p));
          if (s) this.follow(s);
        }
      }
      // The script Materials that changed.
      const watches = this.watchList;
      for (let i = 0; i < watches.length; i++) {
        const w = watches[i]!;
        if (w.material._version === w.version) continue;
        w.version = w.material._version;
        this.followAll(w);
      }
    } finally {
      endMeshLookups();
    }
    this.cursor = log.end;
  }

  /** `s`'s rows worked out again if its state changed (rows gone to another renderer are dropped). */
  private follow(s: RendererState): void {
    this.check(s.renderer);
    const rows = s.rows;
    for (let i = 0; i < rows.length; ) {
      const row = rows[i]!;
      if (this.rowRenderer[row] !== s.renderer) {
        rows[i] = rows[rows.length - 1]!;
        rows.pop();
        continue;
      }
      if (this.rowStamp[row] !== s.stamp) {
        this.rowStamp[row] = s.stamp;
        this.work(row, s.renderer, this.rowMesh[row]!);
      }
      i++;
    }
  }

  /** Every renderer drawing a changed script Material followed; those left with no rows stop watching it. */
  private followAll(w: Watch): void {
    const states = w.states;
    for (let i = 0; i < states.length; ) {
      const s = states[i]!;
      this.follow(s);
      if (s.rows.length) {
        i++;
        continue;
      }
      states[i] = states[states.length - 1]!;
      states.pop();
      s.watching.splice(s.watching.indexOf(w.material), 1);
    }
  }

  /** Row `row` is `s`'s now: noted, and its Materials watched. */
  private own(s: RendererState, row: number): void {
    if (!s.rows.includes(row)) s.rows.push(row);
    this.watchAll(s);
  }

  /** Watch the script Materials `s` draws (those it drew before stay watched until they change). */
  private watchAll(s: RendererState): void {
    if (s.shared) this.watch(s, s.shared);
    for (let i = 0; i < s.drawn.length; i++) {
      const m = s.drawn[i];
      if (m) this.watch(s, m);
    }
  }

  private watch(s: RendererState, m: Material): void {
    if (s.watching.includes(m)) return;
    s.watching.push(m);
    let w = this.watches.get(m);
    if (!w) {
      w = { material: m, version: m._version, states: [] };
      this.watches.set(m, w);
      this.watchList.push(w);
    }
    w.states.push(s);
  }

  dispose(): void {
    this.unsubscribe();
  }

  private remember(row: number, r: MeshRenderer | null, mesh: number, stamp: number): void {
    while (this.rowRenderer.length <= row) {
      this.rowRenderer.push(null);
      this.rowMesh.push(-1);
      this.rowStamp.push(-1);
    }
    this.rowRenderer[row] = r;
    this.rowMesh[row] = mesh;
    this.rowStamp[row] = stamp;
    if (r) this.rowAlbedo[row] = null;
  }

  /** `r`'s state, checked once a frame: its stamp moves when its mesh, slot paths or drawn Materials changed. */
  private check(r: MeshRenderer): RendererState {
    let s = this.states.get(r);
    if (!s) {
      s = { stamp: 0, checked: -1, mesh: "", material: "", slots: [], shared: null, sharedVersion: -1, drawn: [], drawnVersions: [], plain: true, properties: -1, slotProperties: -1, renderer: r, rows: [], watching: [] };
      this.states.set(r, s);
      this.read(r, s);
      return s;
    }
    if (s.checked === this.frame) return s;
    s.checked = this.frame;
    let changed = s.mesh !== r.mesh || s.material !== r.material || s.slots.length !== r.materials.length || s.plain !== r._plainMaterials;
    if (s.properties !== r._materialPropertiesVersion || s.slotProperties !== r._slotMaterialPropertiesVersion) changed = true;
    for (let i = 0; !changed && i < s.slots.length; i++) if (s.slots[i] !== r.materials[i]) changed = true;
    if (!changed && s.plain) {
      if (!s.shared && r.material) s.shared = Material._sharedIfAny(r.material) ?? null;
      if (s.shared && s.shared._version !== s.sharedVersion) changed = true;
    }
    if (!changed && !s.plain) {
      for (let i = 0; i < s.drawn.length; i++) {
        const m = r._drawMaterial(i);
        if (m !== s.drawn[i] || (m ? m._version : -1) !== s.drawnVersions[i]) changed = true;
      }
    }
    if (changed) this.read(r, s);
    return s;
  }

  private read(r: MeshRenderer, s: RendererState): void {
    s.stamp++;
    s.checked = this.frame;
    s.mesh = r.mesh;
    s.material = r.material;
    s.slots.length = 0;
    for (const path of r.materials) s.slots.push(path);
    s.plain = r._plainMaterials;
    s.properties = r._materialPropertiesVersion;
    s.slotProperties = r._slotMaterialPropertiesVersion;
    s.shared = r.material ? (Material._sharedIfAny(r.material) ?? null) : null;
    s.sharedVersion = s.shared ? s.shared._version : -1;
    s.drawn.length = 0;
    s.drawnVersions.length = 0;
    if (!s.plain) {
      const slots = Math.max(1, r.materials.length);
      for (let i = 0; i < slots; i++) {
        const m = r._drawMaterial(i);
        s.drawn.push(m);
        s.drawnVersions.push(m ? m._version : -1);
      }
    }
    if (s.rows.length) this.watchAll(s);
  }

  /** Row `row`'s colours from mesh `mesh` of `r`'s model (white while its model loads). */
  private work(row: number, r: MeshRenderer, meshIndex: number): void {
    const meshes = meshesIfLoaded(r.mesh);
    const mesh = meshes?.[meshIndex];
    if (!meshes || !mesh) {
      this.table.set(row, WHITE, 1, BLACK);
      return;
    }
    const slots = slotSurfaces(meshes);
    const areas = groupAreas(mesh);
    const mix = this.mix;
    mix.begin();
    const groups = mesh.data.groups;
    const count = Math.max(1, groups.length);
    for (let g = 0; g < count; g++) {
      const surface = mesh.surfaces[g] ?? DEFAULT_SLOT;
      const slot = Math.max(0, slots.indexOf(surface));
      this.addSlot(r, slot, surface, areas[g] ?? 0);
    }
    mix.end();
    this.table.set(row, mix.albedo, mix.opacity, mix.emission);
  }

  /** One group's material into the mix: the slot's asset (with a script's values) or the model's own material. */
  private addSlot(r: MeshRenderer, slot: number, surface: SurfaceInfo, area: number): void {
    const path = r.materials[slot] || r.material;
    const settings = path ? this.settingsOf(path) : null;
    const drawn = r._drawMaterial(slot);
    if (!settings) {
      const own = surfaceColors(surface);
      const alpha: GiAlphaUse = surface.alphaMode === "cutout" || surface.alphaMode === "blend" || (surface.alphaMode === undefined && surface.transparent) ? "coverage" : "opaque";
      this.mix.add(own, this.means.ofTexture(surface.map, true), this.means.ofTexture(surface.emissiveMap, true), surface.unlit === true, alpha, area);
      return;
    }
    const c = this.colorsOf(settings, drawn, r._materialProperties, r._slotMaterialProperties.get(slot));
    const texture = (drawn?.getTexture("texture") ?? settings.texture) || "";
    const emissionMap = (drawn?.getTexture("emissionMap") ?? settings.emissionMap) || "";
    const unlit = settings.shader === "unlit" || settings.shader === "sprite-unlit";
    const alpha: GiAlphaUse = settings.alphaMode === "cutout" || settings.alphaMode === "blend" || (settings.alphaMode === "auto" && c.albedo[3] < 1) ? "coverage" : "opaque";
    this.mix.add(c, this.means.ofPath(texture, true), this.means.ofPath(emissionMap, true), unlit, alpha, area);
  }

  /** A material asset's colours with a script's `color`, `emission` and `emissionIntensity` over them. */
  private colorsOf(
    settings: MaterialSettings,
    drawn: Material | null,
    properties: ReadonlyMap<string, unknown>,
    slotProperties: ReadonlyMap<string, unknown> | undefined,
  ): MaterialColors {
    const base = materialColors(settings);
    const out = this.colors;
    for (let i = 0; i < 4; i++) out.albedo[i] = base.albedo[i]!;
    for (let i = 0; i < 3; i++) out.emission[i] = base.emission[i]!;
    if (drawn && !drawn._empty) this.override(out, settings, drawn._values, false);
    if (properties.size) this.override(out, settings, properties, false);
    if (slotProperties?.size) this.override(out, settings, slotProperties, true);
    return out;
  }

  /** `values`' `color`, `emission` and `emissionIntensity` over `out` (a slot's colours are linear already). */
  private override(out: MaterialColors, settings: MaterialSettings, values: ReadonlyMap<string, unknown>, linear: boolean): void {
    const lin = linear ? same : srgbToLinear;
    const color = values.get("color");
    if (color instanceof Color) {
      out.albedo[0] = lin(color.r);
      out.albedo[1] = lin(color.g);
      out.albedo[2] = lin(color.b);
      out.albedo[3] = color.a;
    }
    const emission = values.get("emission");
    const intensity = values.get("emissionIntensity");
    if (emission instanceof Color || typeof intensity === "number") {
      const own = emission instanceof Color;
      const e = own ? emission : settings.emission;
      const to = own ? lin : srgbToLinear;
      const k = typeof intensity === "number" ? intensity : settings.emissionIntensity;
      out.emission[0] = to(e.r) * k;
      out.emission[1] = to(e.g) * k;
      out.emission[2] = to(e.b) * k;
    }
  }

  /** A material asset's settings, read once until an asset changes (null when the path names none). */
  private settingsOf(path: string): MaterialSettings | null {
    let s = this.settings.get(path);
    if (s !== undefined) return s;
    s = null;
    try {
      const p = normalizeAssetPath(path);
      s = Assets.has(p) ? parseMaterial(Assets.json(p), p).settings : null;
    } catch {
      s = null;
    }
    this.settings.set(path, s);
    return s;
  }
}

const same = (c: number): number => c;
const WHITE = [1, 1, 1] as const;
const BLACK = [0, 0, 0] as const;
const TERRAIN = [TERRAIN_ALBEDO, TERRAIN_ALBEDO, TERRAIN_ALBEDO] as const;

/** A model's material slots as surfaces, in slot order (`materialSlots`' rule), made once per meshes list. */
const slotCache = new WeakMap<readonly ModelMesh[], SurfaceInfo[]>();
function slotSurfaces(meshes: readonly ModelMesh[]): SurfaceInfo[] {
  let out = slotCache.get(meshes);
  if (out) return out;
  out = [];
  for (const m of meshes) {
    if (!m.surfaces.length) {
      if (!out.includes(DEFAULT_SLOT)) out.push(DEFAULT_SLOT);
    } else for (const s of m.surfaces) if (!out.includes(s)) out.push(s);
  }
  slotCache.set(meshes, out);
  return out;
}

/** Each geometry group's triangle area (model units²), made once per mesh; one entry for a mesh without groups. */
const areaCache = new WeakMap<ModelMesh, Float64Array>();
function groupAreas(mesh: ModelMesh): Float64Array {
  let out = areaCache.get(mesh);
  if (out) return out;
  const { positions: p, indices, groups } = mesh.data;
  const vertexCount = p.length / 3;
  const indexCount = indices ? indices.length : vertexCount;
  const ranges = groups.length ? groups : [{ start: 0, count: indexCount, materialIndex: 0 }];
  out = new Float64Array(ranges.length);
  for (let g = 0; g < ranges.length; g++) {
    const { start, count } = ranges[g]!;
    let area = 0;
    for (let t = start; t + 2 < start + count; t += 3) {
      const a = (indices ? indices[t]! : t) * 3, b = (indices ? indices[t + 1]! : t + 1) * 3, c = (indices ? indices[t + 2]! : t + 2) * 3;
      const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
      const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
      const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
      area += 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
    }
    out[g] = area;
  }
  areaCache.set(mesh, out);
  return out;
}
