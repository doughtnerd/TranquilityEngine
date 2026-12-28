/**
 * Baking a scene's lightmaps (ADR 0690 §3, §4, §6, §7; ADR 0807): what the Lighting panel's Bake, Clear and out-of-date state
 * run, with no UI, so it is testable without a browser.
 *
 * **Bake.** Reads the scene (`sceneInputs.ts`), stores the lightmap UVs of the models it bakes where they're missing or
 * stale (ADR 0695 as amended: only lightmapped models get them), loads each static renderer's meshes and puts them in world space (a mesh
 * without a second UV set, or a renderer lit by the light probes (`receiveGI`), occludes and bounces light but gets no
 * texels), adds the static surfaces that aren't Mesh Renderers (the terrain, ADR 0807 §3) with per-vertex colours,
 * packs one chart per lightmapped mesh into atlases (`packing.ts`, `texelsPerUnit × lightmapScale`), builds the core's
 * flat scene (each triangle's material: the renderer's material asset's colours, else the model's own surface's, times
 * their textures' means) and each atlas's texels of albedo, alpha and emission read from the textures (the meta pass,
 * `metaPass.ts`), traces each atlas with the bake core (`bakeCore.ts`: native in the desktop editor, wasm in a Web
 * Worker in a browser so the page stays responsive, ADR 0695; wasm inline in Node), encodes the texels as RGBD and
 * direction PNGs, and writes `<scene>.lightmaps/` (stale atlas files go), which the World reads whole once all of it is
 * written (`render/bakeWrites.ts`). Then every light probe volume with `refresh: "baked"` is traced from its probes (§4)
 * and written as `.lpv`, and reflection probes capture again so their cubes hold the baked light (§7).
 *
 * **Clear** deletes `<scene>.lightmaps/`. **Status** compares the scene's current input hash with the bake's.
 */
import { encodePng, type PngImage } from "../../../engine/core/png";
import type { GameObject } from "../../../engine/core/GameObject";
import type { World } from "../../../engine/core/World";
import type { MeshRenderer } from "../../../engine/render/components";
import type { MaterialSettings } from "../../../engine/scene/material";
import type { BakedSurfaceMaterial } from "../../../engine/render/lightmaps/bakedSurfaceSource";
import { encodeDirections } from "../../../engine/render/lightmaps/directional";
import { directionTextureName, formatLightmaps, LIGHTMAPS_FILE, lightTextureName, parseLightmaps, type LightmapAtlasEntry, type LightmapEntry, type LightmapPlacement, type LightmapsFile } from "../../../engine/render/lightmaps/format";
import { applyScaleOffset, packCharts, uvChartStats, type LightmapChart } from "../../../engine/render/lightmaps/packing";
import { decodeRGBD, encodeRGBD, rgbdScaleFor } from "../../../engine/render/lightmaps/rgbd";
import type { LightmapSettings } from "../../../engine/render/lightmaps/settings";
import { isBlendedQueue, queueOf } from "../../../engine/render/renderQueue";
import { resolveSurface, surfaceRule } from "../../../engine/render/surfaceRules";
import { _beginBakeWrite } from "../../../engine/render/bakeWrites";
import { primeProbeVolumeFile, probeVolumeBakePath } from "../../../engine/render/probeVolume/files";
import { probeGrid, probePosition } from "../../../engine/render/probeVolume/grid";
import type { LightProbeVolume } from "../../../engine/render/probeVolume/LightProbeVolume";
import { encodeProbeVolume, type ProbeVolumeData } from "../../../engine/render/probeVolume/lpvFile";
import { SH_FLOATS } from "../../../engine/render/probeVolume/sh";
import { Assets, type AssetSource } from "../../../engine/scene/Assets";
import { normalizeAssetPath } from "../../../engine/scene/assetPath";
import { splitSpriteRef } from "../../../engine/scene/importSettings";
import { BUILTIN_PREFIX, DEFAULT_SLOT, loadMeshes, materialSlots, storeLightmapUvs, type ModelMesh, type SurfaceInfo, type TextureInfo } from "../../../engine/scene/models";
import { lightmapsFolderOf } from "../../../engine/scene/scenePath";
import { loadBakeCore } from "./bakeBackend";
import { MATERIAL_FLOATS, NOT_LIGHTMAPPED, PROBE_FLOATS, type AtlasMaterial, type BakeCore, type BakeInstances, type BakeMesh, type BakeScene, type MaterialTexture } from "./bakeCore";
import { bakeEnvironment } from "./environmentMap";
import { materialColors, surfaceColors, type MaterialColors } from "../../../engine/render/gi/materialColors";
import { rasterizeMeta, type MetaMesh, type MetaSurface } from "./metaPass";
import { defaultImageDecoder, SurfaceImages, type ImageDecoder, type ImageRef } from "./surfaceImages";
import { materialSettingsOf, sceneInputs, staticSurfacesReady, type StaticRenderer, type StaticSurface } from "./sceneInputs";

/** The project a bake reads and writes (the editor's open project fits it). */
export interface LightmapProject {
  readonly name: string;
  readonly canSave: boolean;
  /** Every project file by path. */
  readonly files: readonly string[];
  /** Every folder (project-relative). */
  readonly folders: readonly string[];
  /** What the project serves for each file (parsed JSON for `.json`). */
  readonly assets: AssetSource;
  writeBinary(path: string, bytes: Uint8Array): Promise<void>;
  writeFile(path: string, text: string): Promise<void>;
  deleteFile(path: string): Promise<void>;
  deleteFolder(path: string): Promise<void>;
}

/** How a bake is going. */
export interface LightmapBakeProgress {
  /** Generating the baked models' lightmap UVs (ADR 0695), tracing an atlas, or the light probe volumes. */
  readonly stage: "uvs" | "atlas" | "probes";
  /** Which model, atlas or volume, from 0, of how many. */
  readonly item: number;
  readonly items: number;
  /** Tiles done of tiles in the current atlas or volume. */
  readonly done: number;
  readonly total: number;
  /** Rays traced so far by finished atlases and volumes, and milliseconds since the bake started. */
  readonly rays: number;
  readonly elapsedMs: number;
}

export interface LightmapBakeOptions {
  /** The editor's World and the scene's node in it. */
  readonly world: World;
  readonly sceneNode: GameObject;
  /** The scene file. */
  readonly scenePath: string;
  readonly settings: LightmapSettings;
  readonly project: LightmapProject;
  readonly onProgress?: (progress: LightmapBakeProgress) => void;
  /** Aborting stops at the next tile; the bake then rejects with an `AbortError` and writes nothing. */
  readonly signal?: AbortSignal;
  /** Point a baked light probe volume at its new file (`asset:` path); returns why it couldn't, or null. */
  readonly useProbeBake?: (volume: LightProbeVolume, ref: string) => string | null;
  /** A mesh's data version for the input hash (`sceneInputs`). */
  readonly meshVersion?: (mesh: string) => string;
  /** The baker (default: the one for where the editor runs, `bakeBackend.ts`); the Node command passes its pool. */
  readonly core?: BakeCore;
  /**
   * Decodes the textures the meta pass reads (default: PNG anywhere, other formats where the page decodes images,
   * `surfaceImages.ts`); the Node command passes one for every format.
   */
  readonly decodeImage?: ImageDecoder;
}

export interface LightmapBakeResult {
  /** What `lightmaps.json` now holds. */
  readonly file: LightmapsFile;
  /** Every file written, the light probe volumes' included. */
  readonly written: readonly string[];
  /** How many renderers got a lightmap. */
  readonly lightmapped: number;
  readonly problems: readonly string[];
  readonly rays: number;
  readonly elapsedMs: number;
}

/** The seed every bake starts from, so baking the same scene twice writes the same files. */
const SEED = 0x6d79636f;

/** One mesh of a static renderer, in world space. */
interface Piece {
  /** The renderer it is a mesh of, or null for another static surface (a Terrain). */
  readonly renderer: StaticRenderer | null;
  readonly mesh: number;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** Its texture UVs, or null. */
  readonly uv0: Float32Array | null;
  /** Its own UV2, or null (it occludes and bounces only). */
  readonly uv2: Float32Array | null;
  readonly indices: Uint32Array;
  /** Per triangle, its material's index in the table. */
  readonly materials: Uint32Array;
  /** RGBA per vertex multiplying its material's albedo and alpha, or null (white). */
  readonly colors?: Float32Array;
  /** Its chart's index in the packing, or -1. */
  chart: number;
  /** Another static surface's (a Terrain's): its node key, its lightmap's texels a side when it gets one, and its per-vertex blend of materials for the meta pass. */
  readonly surface?: { readonly key: string; readonly texels: number; readonly blend: { readonly weights: Float32Array; readonly surfaces: readonly number[] } };
}

/**
 * A mesh of a renderer that only shadows and bounces light (lit by the light probes, or without a second UV set),
 * traced as an instance of its model's mesh (ADR 0807 §6): one copy of the mesh however many renderers draw it.
 */
interface Placed {
  readonly data: ModelMesh["data"];
  /** Its renderer's world matrix (column major, 4 × 4). */
  readonly matrix: Float32Array;
  /** Per draw group of `data` (or the one group when it has none), its material's index in the table. */
  readonly materials: readonly number[];
}

/** Sides of the textures the core reads over UV0 at instanced hits (Lightmass exports material maps at a fixed size too). */
const INSTANCE_TEXTURE_SIDE = 512;

/** The instanced geometry and the material textures its hits read. */
function buildInstances(placed: readonly Placed[], surfaces: readonly MetaSurface[]): { instances?: BakeInstances; materialTextures?: MaterialTexture[] } {
  if (placed.length === 0) return {};
  const meshIndex = new Map<ModelMesh["data"], number>();
  const meshes: BakeMesh[] = [];
  const instances: BakeInstances["instances"][number][] = [];
  const slots: number[] = [];
  const used = new Set<number>();
  for (const p of placed) {
    let mesh = meshIndex.get(p.data);
    if (mesh === undefined) {
      const d = p.data;
      const tri = new Uint32Array(d.indices.length / 3);
      d.groups.forEach((g, k) => tri.fill(k, Math.floor(g.start / 3), Math.min(tri.length, Math.floor((g.start + g.count) / 3))));
      meshIndex.set(d, (mesh = meshes.length));
      const normals = d.normals ?? new Float32Array(d.positions.length).map((_, i) => (i % 3 === 1 ? 1 : 0));
      meshes.push({ positions: d.positions, normals, uv0: d.uvs ?? new Float32Array(0), indices: d.indices, slots: tri });
    }
    const m = p.matrix;
    instances.push({ mesh, matrix: [m[0]!, m[4]!, m[8]!, m[12]!, m[1]!, m[5]!, m[9]!, m[13]!, m[2]!, m[6]!, m[10]!, m[14]!], firstSlot: slots.length, slotCount: p.materials.length });
    slots.push(...p.materials);
    for (const k of p.materials) used.add(k);
  }
  const materialTextures: MaterialTexture[] = [];
  for (const k of [...used].sort((a, b) => a - b)) {
    const s = surfaces[k]!;
    if (!s.albedoMap || s.unlit || s.uvSet !== 0) continue;
    materialTextures.push({ material: k, ...s.albedoMap.relativeLevel(INSTANCE_TEXTURE_SIDE), tiling: s.tiling });
  }
  return { instances: { meshes, instances, slots: Uint32Array.from(slots) }, ...(materialTextures.length ? { materialTextures } : {}) };
}

/** Where a model texture's bytes come from, for the meta pass (null: it has none). */
function modelImage(info: TextureInfo | null | undefined): ImageRef | null {
  if (!info) return null;
  const path = info.path ? normalizeAssetPath(info.path) : null;
  const load = info.bytes ? () => Promise.resolve(info.bytes!) : path ? () => Assets.bytes(path) : info.src ? () => fetch(info.src!).then(async (r) => new Uint8Array(await r.arrayBuffer())) : null;
  return load ? { key: path ?? info, load, mimeType: info.mimeType ?? null, name: path ?? "inside its model" } : null;
}

/** A material asset's texture (`asset:` path) for the meta pass, or null. */
function assetImage(ref: string): ImageRef | null {
  if (!ref) return null;
  const path = normalizeAssetPath(ref);
  return { key: path, load: () => Assets.bytes(path), mimeType: null, name: path };
}

/**
 * The core's material table, one entry per distinct material, and each entry's colours for the meta pass. The core's
 * constants (what rays hitting triangles without atlas texels read) are the constant colours times their textures'
 * means, the rule dynamic GI's material rows follow (`gi/materialColors.ts`); unlit materials emit their colour.
 */
class MaterialTable {
  private readonly index = new Map<unknown, Promise<number>>();
  readonly values: number[] = [];
  readonly surfaces: MetaSurface[] = [];

  private whiteIndex = -1;

  constructor(readonly images: SurfaceImages) {}

  /**
   * A static surface's material (a terrain layer): its tint times its texture, read over the surface's `uv` metres
   * once every `tiling` of them; the constants its tint times the texture's mean.
   */
  layer(m: BakedSurfaceMaterial): Promise<number> {
    const key = `layer:${m.texture}|${m.tint.join(",")}|${m.tiling}`;
    let known = this.index.get(key);
    if (!known) {
      known = (async () => {
        const map = await this.images.get(assetImage(m.texture), true);
        const mean = map?.mean([0, 0, 0, 0]) ?? [1, 1, 1, 1];
        const i = this.values.length / MATERIAL_FLOATS;
        this.values.push(m.tint[0] * mean[0]!, m.tint[1] * mean[1]!, m.tint[2] * mean[2]!, 1, ...new Array<number>(MATERIAL_FLOATS - 4).fill(0));
        const k = 1 / Math.max(m.tiling, 1e-3);
        this.surfaces.push({ albedo: [m.tint[0], m.tint[1], m.tint[2], 1], emission: [0, 0, 0], unlit: false, albedoMap: map, emissionMap: null, tiling: [k, k], uvSet: 0 });
        return i;
      })();
      this.index.set(key, known);
    }
    return known;
  }

  /** An opaque, one-sided white material (a surface coloured by its vertices). */
  white(): number {
    if (this.whiteIndex < 0) {
      this.whiteIndex = this.values.length / MATERIAL_FLOATS;
      this.values.push(1, 1, 1, 1, ...new Array<number>(MATERIAL_FLOATS - 4).fill(0));
      this.surfaces.push({ albedo: [1, 1, 1, 1], emission: [0, 0, 0], unlit: false, albedoMap: null, emissionMap: null, tiling: [1, 1], uvSet: 0 });
    }
    return this.whiteIndex;
  }

  /** The material a renderer's slot `slot` (whose model surface is `surface`) draws: its material asset's, else the surface's own. */
  of(r: MeshRenderer, slot: number, surface: SurfaceInfo): Promise<number> {
    const path = r.materials[slot] || r.material;
    const settings = path ? materialSettingsOf(path) : null;
    const key = settings ? `asset:${path}` : surface;
    let known = this.index.get(key);
    if (!known) this.index.set(key, (known = this.add(settings, surface)));
    return known;
  }

  private async add(settings: MaterialSettings | null, surface: SurfaceInfo): Promise<number> {
    const m = new Array<number>(MATERIAL_FLOATS).fill(0);
    let colors: MaterialColors, unlit: boolean, albedoRef: ImageRef | null, emissionRef: ImageRef | null, tiling: [number, number] = [1, 1], uvSet = 0;
    if (settings) {
      colors = materialColors(settings);
      unlit = settings.shader === "unlit" || settings.shader === "sprite-unlit";
      albedoRef = assetImage(settings.texture);
      emissionRef = unlit ? null : assetImage(settings.emissionMap);
      tiling = [settings.tiling[0], settings.tiling[1]];
      const queue = queueOf(resolveSurface(surfaceRule(settings.alphaMode), { alpha: settings.color.a }));
      m[7] = queue === "cutout" ? settings.alphaCutoff : 0;
      m[8] = settings.doubleSided ? 1 : 0;
      m[9] = isBlendedQueue(queue) ? (unlit ? 2 : 1) : 0;
    } else {
      colors = surfaceColors(surface);
      unlit = surface.unlit === true;
      albedoRef = modelImage(surface.map);
      emissionRef = unlit ? null : modelImage(surface.emissiveMap);
      uvSet = surface.map?.uvSet ?? 0;
      const queue = queueOf(resolveSurface(surfaceRule(surface.alphaMode ?? "opaque"), { alpha: surface.opacity }));
      m[7] = queue === "cutout" ? (surface.alphaCutoff ?? 0.5) : 0;
      m[8] = surface.doubleSided ? 1 : 0;
      m[9] = isBlendedQueue(queue) ? (unlit ? 2 : 1) : 0;
    }
    const [albedoMap, emissionMap] = await Promise.all([this.images.get(albedoRef, true), this.images.get(emissionRef, true)]);
    const meta: MetaSurface = { albedo: colors.albedo, emission: colors.emission, unlit, albedoMap, emissionMap, tiling, uvSet };
    const ma = albedoMap?.mean([0, 0, 0, 0]) ?? [1, 1, 1, 1], me = emissionMap?.mean([0, 0, 0, 0]) ?? [1, 1, 1, 1];
    for (let c = 0; c < 3; c++) {
      const base = colors.albedo[c]! * ma[c]!;
      m[c] = unlit ? 0 : base;
      m[4 + c] = unlit ? base : colors.emission[c]! * me[c]!;
    }
    m[3] = colors.albedo[3] * ma[3]!;
    const i = this.values.length / MATERIAL_FLOATS;
    this.values.push(...m);
    this.surfaces.push(meta);
    return i;
  }
}

/** A mesh's positions and normals by a world matrix (normals by its inverse transpose, front kept under mirroring). */
function toWorld(m: Float32Array, positions: Float32Array, normals: Float32Array | null): { positions: Float32Array; normals: Float32Array } {
  const n = positions.length / 3;
  const p = new Float32Array(n * 3), nn = new Float32Array(n * 3);
  // The cofactor matrix of the upper 3 × 3 is det · inverse transpose: right for normals up to length. `cRC` is the
  // cofactor of row R, column C of [[a d g], [b e h], [c f i]] (the column-major matrix); a normal is its rows times n.
  const [a, b, c, d, e, f, g, h, i] = [m[0]!, m[1]!, m[2]!, m[4]!, m[5]!, m[6]!, m[8]!, m[9]!, m[10]!];
  const c00 = e * i - f * h, c01 = c * h - b * i, c02 = b * f - c * e;
  const c10 = f * g - d * i, c11 = a * i - c * g, c12 = c * d - a * f;
  const c20 = d * h - e * g, c21 = b * g - a * h, c22 = a * e - b * d;
  const sign = a * c00 + d * c01 + g * c02 < 0 ? -1 : 1;
  for (let v = 0; v < n; v++) {
    const x = positions[v * 3]!, y = positions[v * 3 + 1]!, z = positions[v * 3 + 2]!;
    p[v * 3] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
    p[v * 3 + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
    p[v * 3 + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
    const nx = normals ? normals[v * 3]! : 0, ny = normals ? normals[v * 3 + 1]! : 1, nz = normals ? normals[v * 3 + 2]! : 0;
    nn[v * 3] = sign * (c00 * nx + c01 * ny + c02 * nz);
    nn[v * 3 + 1] = sign * (c10 * nx + c11 * ny + c12 * nz);
    nn[v * 3 + 2] = sign * (c20 * nx + c21 * ny + c22 * nz);
  }
  return { positions: p, normals: nn };
}

/** The world-space area of a mesh's triangles. */
function surfaceArea(p: Float32Array, idx: Uint32Array): number {
  let area = 0;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = idx[t]! * 3, b = idx[t + 1]! * 3, c = idx[t + 2]! * 3;
    const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
    const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
    area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return area;
}

/**
 * Each mesh of each static renderer: a lightmapped one in world space with its triangles' materials, one that only
 * shadows and bounces light placed as an instance of its model's mesh.
 */
async function gatherPieces(renderers: readonly StaticRenderer[], table: MaterialTable, problems: string[]): Promise<{ pieces: Piece[]; placed: Placed[]; meshCounts: Map<StaticRenderer, number> }> {
  const pieces: Piece[] = [];
  const placed: Placed[] = [];
  const meshCounts = new Map<StaticRenderer, number>();
  for (const s of renderers) {
    const r = s.renderer;
    let meshes: readonly ModelMesh[];
    try {
      meshes = await loadMeshes(r.mesh);
    } catch (err) {
      problems.push(`"${r.node.name}": couldn't load its mesh ${r.mesh} (${err instanceof Error ? err.message : String(err)}); it's left out of the bake.`);
      continue;
    }
    meshCounts.set(s, meshes.length);
    const slots = materialSlots(meshes);
    for (let index = 0; index < meshes.length; index++) {
      const mesh = meshes[index]!;
      if (mesh.hidden) continue;
      const data = mesh.data;
      const groups = data.groups.length ? data.groups : [{ start: 0, count: data.indices.length, materialIndex: 0 }];
      const groupMaterials: number[] = [];
      for (const g of groups) {
        const surface = mesh.surfaces[g.materialIndex] ?? DEFAULT_SLOT;
        const slot = Math.max(0, slots.findIndex((x) => x.surface === surface));
        groupMaterials.push(await table.of(r, slot, surface));
      }
      // Lit by the light probes: it shadows and bounces light, and gets no texels.
      const probed = r.receiveGI === "lightProbes";
      const uv2 = probed ? null : (data.uvs2 ?? null);
      if (!uv2 && !probed) problems.push(`"${r.node.name}"${meshes.length > 1 ? ` (mesh ${mesh.name})` : ""} has no second UV set, so it isn't lightmapped (it still shadows and bounces light). Set its model's Lightmap UVs to Auto and re-import it.`);
      if (!uv2) {
        placed.push({ data, matrix: s.matrix, materials: groupMaterials }); // no groups: every triangle is slot 0
        continue;
      }
      const world = toWorld(s.matrix, data.positions, data.normals);
      const materials = new Uint32Array(data.indices.length / 3);
      groups.forEach((g, k) => {
        for (let t = Math.floor(g.start / 3); t < Math.floor((g.start + g.count) / 3) && t < materials.length; t++) materials[t] = groupMaterials[k]!;
      });
      pieces.push({ renderer: s, mesh: index, positions: world.positions, normals: world.normals, uv0: data.uvs ?? null, uv2, indices: data.indices, materials, chart: -1 });
    }
  }
  return { pieces, placed, meshCounts };
}

/**
 * Metres between a static surface's vertices in the bake (a terrain's static-lighting level): fine enough for the
 * light it shadows and bounces, coarse enough that a square kilometre stays a few hundred thousand triangles. To tune.
 */
const SURFACE_SPACING = 2;

/**
 * The other static surfaces (`bakedSurfaceSource.ts`) as pieces that shadow and bounce light: each vertex coloured by
 * its blend of materials, each material its tint times its texture's mean (the rule meshes' constants follow). One that
 * receives a lightmap (ADR 0808) gets a chart of the size it asks for, and its texels read its materials' textures
 * (the meta pass's blend), as a lightmapped mesh's read its own.
 */
async function surfacePieces(surfaces: readonly StaticSurface[], table: MaterialTable, problems: string[]): Promise<Piece[]> {
  const out: Piece[] = [];
  for (const { source, key } of surfaces) {
    const surface = source.bakedSurface(SURFACE_SPACING);
    if (!surface) {
      problems.push(`"${source.node.name}" hasn't loaded, so it was left out of the bake.`);
      continue;
    }
    const k = surface.materials.length;
    const layers = await Promise.all(surface.materials.map((m) => table.layer(m)));
    const albedos = layers.map((i) => [table.values[i * MATERIAL_FLOATS]!, table.values[i * MATERIAL_FLOATS + 1]!, table.values[i * MATERIAL_FLOATS + 2]!] as const);
    const n = surface.positions.length / 3;
    const colors = new Float32Array(n * 4);
    for (let v = 0; v < n; v++) {
      for (let l = 0; l < k; l++) {
        const w = surface.weights[v * k + l]!;
        for (let c = 0; c < 3; c++) colors[v * 4 + c] += w * albedos[l]![c]!;
      }
      colors[v * 4 + 3] = 1;
    }
    const lit = surface.lightmap && surface.lightmap.texels > 0 ? surface.lightmap : null;
    out.push({
      renderer: null,
      mesh: 0,
      positions: surface.positions,
      normals: surface.normals,
      uv0: lit ? (surface.uv ?? null) : null,
      uv2: lit ? lit.uv : null,
      indices: surface.indices,
      materials: new Uint32Array(surface.indices.length / 3).fill(table.white()),
      colors,
      chart: -1,
      ...(lit ? { surface: { key, texels: lit.texels, blend: { weights: surface.weights, surfaces: layers } } } : {}),
    });
  }
  return out;
}

/** The core's scene from the pieces, each lightmapped one's UV2 moved into its atlas. */
function buildScene(pieces: readonly Piece[], placements: readonly { atlas: number; scaleOffset: readonly number[] }[], materials: readonly number[], lights: Float32Array, environment: BakeScene["environment"]): BakeScene {
  const vertices = pieces.reduce((n, p) => n + p.positions.length / 3, 0);
  const tris = pieces.reduce((n, p) => n + p.indices.length / 3, 0);
  const positions = new Float32Array(vertices * 3), normals = new Float32Array(vertices * 3), uv2 = new Float32Array(vertices * 2);
  const indices = new Uint32Array(tris * 3), triangles = new Uint32Array(tris * 2);
  const vertexColors = pieces.some((p) => p.colors) ? new Float32Array(vertices * 4).fill(1) : undefined;
  let v = 0, t = 0;
  for (const p of pieces) {
    positions.set(p.positions, v * 3);
    if (vertexColors && p.colors) vertexColors.set(p.colors, v * 4);
    normals.set(p.normals, v * 3);
    const place = p.chart >= 0 ? placements[p.chart]! : null;
    if (place && p.uv2) uv2.set(applyScaleOffset(p.uv2, place.scaleOffset), v * 2);
    for (let i = 0; i < p.indices.length; i++) indices[t * 3 + i] = p.indices[i]! + v;
    for (let k = 0; k < p.indices.length / 3; k++) {
      triangles[(t + k) * 2] = p.materials[k]!;
      triangles[(t + k) * 2 + 1] = place ? place.atlas : NOT_LIGHTMAPPED;
    }
    v += p.positions.length / 3;
    t += p.indices.length / 3;
  }
  return { positions, normals, uv2, indices, triangles, ...(vertexColors ? { vertexColors } : {}), materials: Float32Array.from(materials), lights, environment };
}

/** The meta pass (`metaPass.ts`) for every atlas: its lightmapped pieces' surface colours in its texels. */
function metaPass(pieces: readonly Piece[], packing: { readonly atlases: readonly { width: number; height: number }[]; readonly placements: readonly { atlas: number; scaleOffset: readonly number[] }[] }, surfaces: readonly MetaSurface[]): AtlasMaterial[] {
  return packing.atlases.map(({ width, height }, atlas) => {
    const meshes: MetaMesh[] = [];
    for (const p of pieces) {
      const place = p.chart >= 0 ? packing.placements[p.chart]! : null;
      if (!place || place.atlas !== atlas || !p.uv2) continue;
      meshes.push({ atlasUv: applyScaleOffset(p.uv2, place.scaleOffset), uv0: p.uv0, uv1: p.uv2, indices: p.indices, surfaces: p.materials, ...(p.surface ? { blend: p.surface.blend } : {}) });
    }
    return { atlas, width, height, ...rasterizeMeta(width, height, meshes, surfaces) };
  });
}

function concat(parts: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const abortError = () => new DOMException("The bake was cancelled.", "AbortError");

/** Bake the scene's lightmaps and baked light probe volumes, write them, and have the World read them (see the module comment). */
export async function bakeLightmaps(options: LightmapBakeOptions): Promise<LightmapBakeResult> {
  const { project, settings, signal } = options;
  if (!project.canSave) throw new Error(`${project.name} is read-only: open a project folder to bake lighting.`);
  const started = performance.now();
  await staticSurfacesReady(options.world, options.sceneNode); // a terrain still loading is waited for, not left out
  const inputs = sceneInputs(options.world, options.sceneNode, settings, options.meshVersion);
  const problems = [...inputs.problems];
  if (inputs.renderers.length === 0 && inputs.probeVolumes.length === 0) throw new Error("Nothing to bake: turn on Contribute GI for the static Mesh Renderers (or add a Light Probe Volume with Refresh set to baked).");
  // ADR 0695 as amended: the models baked here are lightmapped, so their lightmap UVs are generated and stored first
  // where missing or stale (each model then loads again with them).
  const models = [...new Set(inputs.renderers.filter((s) => s.renderer.receiveGI !== "lightProbes").map((s) => splitSpriteRef(normalizeAssetPath(s.renderer.mesh)).path).filter((m) => m && !m.startsWith(BUILTIN_PREFIX)))].sort();
  for (let i = 0; i < models.length; i++) {
    if (signal?.aborted) throw abortError();
    options.onProgress?.({ stage: "uvs", item: i, items: models.length, done: 0, total: 1, rays: 0, elapsedMs: performance.now() - started });
    try {
      await storeLightmapUvs(models[i]!);
    } catch (err) {
      problems.push(`${models[i]}: couldn't generate its lightmap UVs (${err instanceof Error ? err.message : String(err)}).`);
    }
  }
  const table = new MaterialTable(new SurfaceImages(options.decodeImage ?? defaultImageDecoder, problems));
  const { pieces, placed, meshCounts } = await gatherPieces(inputs.renderers, table, problems);
  pieces.push(...(await surfacePieces(inputs.surfaces, table, problems)));
  if (signal?.aborted) throw abortError();

  // One chart per lightmapped mesh, and one per static surface that receives a lightmap (the size it asks for).
  const charts: LightmapChart[] = [];
  for (const p of pieces) {
    if (!p.uv2) continue;
    if (p.renderer) {
      p.chart = charts.length;
      charts.push({ id: `${p.renderer.key}#${p.mesh}`, ...uvChartStats(p.uv2, p.indices), surfaceArea: surfaceArea(p.positions, p.indices), lightmapScale: p.renderer.renderer.lightmapScale });
    } else if (p.surface) {
      p.chart = charts.length;
      charts.push({ id: `${p.surface.key}#surface`, uvBounds: [0, 0, 1, 1], surfaceArea: 1, texelsPerUv: p.surface.texels });
    }
  }
  const packing = charts.length ? packCharts(charts, { texelsPerUnit: settings.texelsPerUnit, maxAtlasSize: settings.maxAtlasSize }) : { atlases: [], placements: [], problems: [] };
  problems.push(...packing.problems);
  const { environment, problems: envProblems } = bakeEnvironment(inputs.environment, options.world);
  problems.push(...envProblems);
  const scene = { ...buildScene(pieces, packing.placements, table.values.length ? table.values : new Array<number>(MATERIAL_FLOATS).fill(0), concat(inputs.lights.map((l) => l.values)), environment), atlasMaterials: metaPass(pieces, packing, table.surfaces), ...buildInstances(placed, table.surfaces) };

  const core = options.core ?? (await loadBakeCore());
  const loaded = await core.loadScene(scene);
  let rays = 0;
  const progress = (stage: LightmapBakeProgress["stage"], item: number, items: number) => (p: { done: number; total: number }) =>
    options.onProgress?.({ stage, item, items, done: p.done, total: p.total, rays, elapsedMs: performance.now() - started });
  const images: { path: string; image: PngImage }[] = [];
  const atlases: LightmapAtlasEntry[] = [];
  const probeFiles: { volume: LightProbeVolume; path: string; data: ProbeVolumeData }[] = [];
  try {
    for (let a = 0; a < packing.atlases.length; a++) {
      const { width, height } = packing.atlases[a]!;
      const r = await loaded.bakeAtlas(
        { atlas: a, width, height, samples: settings.samples, bounces: settings.bounces, directional: settings.directional, denoise: settings.denoise, seed: SEED },
        { signal, onProgress: progress("atlas", a, packing.atlases.length) },
      );
      rays += r.rays;
      const scale = rgbdScaleFor(r.irradiance); // physical light units bake past RGBD's 255
      images.push({ path: lightTextureName(a), image: { width, height, channels: 4, depth: 8, data: encodeRGBD(r.irradiance, undefined, scale) } });
      if (r.direction) images.push({ path: directionTextureName(a), image: { width, height, channels: 4, depth: 8, data: encodeDirections(r.direction, null) } });
      atlases.push({ width, height, light: lightTextureName(a), ...(r.direction ? { direction: directionTextureName(a) } : {}), ...(scale !== 1 ? { scale } : {}) });
    }
    // §4: light probe volumes from the same tracer.
    for (let i = 0; i < inputs.probeVolumes.length; i++) {
      const volume = inputs.probeVolumes[i]!;
      const grid = probeGrid([volume.size.x, volume.size.y, volume.size.z], volume.spacing);
      const m = options.world.worldMatrix(volume.node.entity), o = volume.node.entity * 16;
      const center = [m[o + 12]!, m[o + 13]!, m[o + 14]!] as const;
      const positions = new Float32Array(grid.count * 3);
      const at: [number, number, number] = [0, 0, 0];
      for (let p = 0; p < grid.count; p++) positions.set(probePosition(grid, center, p, at), p * 3);
      const { values } = await loaded.bakeProbes(positions, { samples: settings.samples, bounces: settings.bounces, seed: SEED }, { signal, onProgress: progress("probes", i, inputs.probeVolumes.length) });
      const coeffs = new Float32Array(grid.count * SH_FLOATS), validity = new Float32Array(grid.count);
      for (let p = 0; p < grid.count; p++) {
        coeffs.set(values.subarray(p * PROBE_FLOATS, p * PROBE_FLOATS + SH_FLOATS), p * SH_FLOATS);
        validity[p] = values[p * PROBE_FLOATS + SH_FLOATS]!;
      }
      probeFiles.push({ volume, path: probeVolumeBakePath(options.scenePath, volume.node, volume.bakedData), data: { grid, coeffs, validity, bounces: settings.bounces } });
    }
  } finally {
    loaded.dispose();
  }
  if (signal?.aborted) throw abortError();

  // Where each renderer's charts went.
  const renderers: Record<string, LightmapEntry> = {};
  for (const [s, count] of meshCounts) {
    const own = pieces.filter((p) => p.renderer === s);
    const list: (LightmapPlacement | null)[] = new Array(count).fill(null);
    for (const p of own) {
      const place = p.chart >= 0 ? packing.placements[p.chart]! : null;
      if (place) list[p.mesh] = { atlas: place.atlas, scaleOffset: place.scaleOffset };
    }
    if (!list.some(Boolean)) continue;
    renderers[s.key] = count === 1 ? list[0]! : { meshes: list };
  }
  for (const p of pieces) {
    const place = p.surface && p.chart >= 0 ? packing.placements[p.chart]! : null;
    if (place) renderers[p.surface!.key] = { atlas: place.atlas, scaleOffset: place.scaleOffset };
  }
  const file: LightmapsFile = { settings, inputHash: inputs.inputHash, atlases, renderers };

  // Write: the atlases, the file, then drop what an older bake left. The World reads them together, when all is done.
  // All are encoded before the first is written: one that can't be leaves the bake there was.
  const folder = lightmapsFolderOf(options.scenePath);
  const encoded: { full: string; png: Uint8Array }[] = [];
  for (const { path, image } of images) encoded.push({ full: `${folder}/${path}`, png: await encodePng(image) });
  if (signal?.aborted) throw abortError();
  const written: string[] = [];
  const allWritten = _beginBakeWrite(normalizeAssetPath(folder));
  try {
    for (const { full, png } of encoded) {
      await project.writeBinary(full, png);
      written.push(full);
    }
    const jsonPath = `${folder}/${LIGHTMAPS_FILE}`;
    await project.writeFile(jsonPath, formatLightmaps(file));
    written.push(jsonPath);
    for (const stale of project.files.filter((f) => f.startsWith(`${folder}/`) && /^(light|dir)-\d+\.png$/i.test(f.slice(folder.length + 1)) && !written.includes(f))) await project.deleteFile(stale);
  } finally {
    allWritten();
  }
  for (const { volume, path, data } of probeFiles) {
    await project.writeBinary(path, encodeProbeVolume(data));
    written.push(path);
    try {
      if (Assets.has(path)) primeProbeVolumeFile(Assets.url(path), data);
    } catch {
      // the loader fetches it instead
    }
    const why = options.useProbeBake?.(volume, `asset:${path}`) ?? null;
    if (why) problems.push(`Baked ${path}, but couldn't point "${volume.node.name}" at it: ${why}`);
  }
  // §7: reflection probes capture again, so their cubes hold the baked light.
  for (const probe of inputs.reflectionProbes) probe.capture();
  return { file, written, lightmapped: Object.keys(renderers).length, problems, rays, elapsedMs: performance.now() - started };
}

/** Delete the scene's bake (`<scene>.lightmaps/`) and have the World draw without it. False when there was none. */
export async function clearLightmaps(project: LightmapProject, scenePath: string): Promise<boolean> {
  if (!project.canSave) throw new Error(`${project.name} is read-only: open a project folder to clear its lighting.`);
  const folder = lightmapsFolderOf(scenePath);
  const has = project.folders.includes(folder) || project.files.some((f) => f.startsWith(`${folder}/`));
  if (!has) return false;
  const cleared = _beginBakeWrite(normalizeAssetPath(folder));
  try {
    await project.deleteFolder(folder);
  } finally {
    cleared();
  }
  return true;
}

/** A scene's bake against the scene as it is now. */
export type LightmapStatus =
  | { readonly state: "none" }
  | { readonly state: "unreadable"; readonly problems: readonly string[] }
  | { readonly state: "current" | "outOfDate"; readonly file: LightmapsFile; readonly problems: readonly string[] };

/** The scene's bake read from the project, and whether `currentHash` (`sceneInputs(…).inputHash`) still matches it. */
export function lightmapStatus(assets: AssetSource, scenePath: string, currentHash: string): LightmapStatus {
  const path = `${lightmapsFolderOf(scenePath)}/${LIGHTMAPS_FILE}`;
  if (!assets.has(path)) return { state: "none" };
  let raw: unknown;
  try {
    raw = assets.get(path);
  } catch (err) {
    return { state: "unreadable", problems: [`${path}: ${err instanceof Error ? err.message : String(err)}`] };
  }
  const { file, problems } = parseLightmaps(raw, path);
  if (!file) return { state: "unreadable", problems };
  return { state: file.inputHash === currentHash ? "current" : "outOfDate", file, problems };
}

/**
 * An RGBD atlas (a decoded `light-N.png`) as displayable RGBA bytes: decoded to linear light, tone-mapped (Reinhard on
 * `exposure`), sRGB-encoded, opaque. For the Lighting panel's previews.
 */
export function atlasPreviewPixels(rgbd: PngImage, exposure = 1): Uint8ClampedArray<ArrayBuffer> {
  const n = rgbd.width * rgbd.height;
  const out = new Uint8ClampedArray(n * 4);
  const c = [0, 0, 0];
  const bytes = rgbd.data;
  for (let i = 0; i < n; i++) {
    decodeRGBD(bytes, i, c);
    for (let k = 0; k < 3; k++) {
      const v = c[k]! * exposure;
      const t = v / (1 + v);
      out[i * 4 + k] = Math.round(255 * (t <= 0.0031308 ? t * 12.92 : 1.055 * t ** (1 / 2.4) - 0.055));
    }
    out[i * 4 + 3] = 255;
  }
  return out;
}
