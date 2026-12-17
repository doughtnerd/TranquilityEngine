/**
 * Baking a scene's lightmaps (ADR 0690 §3, §4, §6, §7): what the Lighting panel's Bake, Clear and out-of-date state
 * run, with no UI, so it is testable without a browser.
 *
 * **Bake.** Reads the scene (`sceneInputs.ts`), stores the lightmap UVs of the models it bakes where they're missing or
 * stale (ADR 0695 as amended: only lightmapped models get them), loads each static renderer's meshes and puts them in world space (a mesh
 * without a second UV set occludes and bounces light but gets no texels, with a problem saying so), packs one chart
 * per lightmapped mesh into atlases (`packing.ts`, `texelsPerUnit × lightmapScale`), builds the core's flat scene (each
 * triangle's material: the renderer's material asset's constant colours, else the model's own surface's; textures
 * aren't averaged), traces each atlas with the bake core (`bakeCore.ts`: native in the desktop editor, wasm in a Web
 * Worker in a browser so the page stays responsive, ADR 0695; wasm inline in Node), encodes the texels as RGBD and
 * direction PNGs, and writes `<scene>.lightmaps/` (stale atlas files go). Then every light probe volume with `refresh: "baked"` is traced from its
 * probes (§4) and written as `.lpv`, the World reads the new bake (`_reloadLightmaps`) and reflection probes capture
 * again so their cubes hold the baked light (§7).
 *
 * **Clear** deletes `<scene>.lightmaps/`. **Status** compares the scene's current input hash with the bake's.
 */
import { encodePng, type PngImage } from "../../../engine/core/png";
import type { GameObject } from "../../../engine/core/GameObject";
import type { World } from "../../../engine/core/World";
import type { MeshRenderer } from "../../../engine/render/components";
import { encodeDirections } from "../../../engine/render/lightmaps/directional";
import { directionTextureName, formatLightmaps, LIGHTMAPS_FILE, lightTextureName, parseLightmaps, type LightmapAtlasEntry, type LightmapEntry, type LightmapPlacement, type LightmapsFile } from "../../../engine/render/lightmaps/format";
import { applyScaleOffset, packCharts, uvChartStats, type LightmapChart } from "../../../engine/render/lightmaps/packing";
import { decodeRGBD, encodeRGBD, rgbdScaleFor } from "../../../engine/render/lightmaps/rgbd";
import type { LightmapSettings } from "../../../engine/render/lightmaps/settings";
import { queueOf } from "../../../engine/render/renderQueue";
import { resolveSurface, surfaceRule } from "../../../engine/render/surfaceRules";
import { _reloadLightmaps } from "../../../engine/render/lightmaps/worldLightmaps";
import { primeProbeVolumeFile, probeVolumeBakePath } from "../../../engine/render/probeVolume/files";
import { probeGrid, probePosition } from "../../../engine/render/probeVolume/grid";
import type { LightProbeVolume } from "../../../engine/render/probeVolume/LightProbeVolume";
import { encodeProbeVolume, type ProbeVolumeData } from "../../../engine/render/probeVolume/lpvFile";
import { SH_FLOATS } from "../../../engine/render/probeVolume/sh";
import { Assets, type AssetSource } from "../../../engine/scene/Assets";
import { normalizeAssetPath } from "../../../engine/scene/assetPath";
import { splitSpriteRef } from "../../../engine/scene/importSettings";
import { BUILTIN_PREFIX, DEFAULT_SLOT, loadMeshes, materialSlots, storeLightmapUvs, type ModelMesh, type SurfaceInfo } from "../../../engine/scene/models";
import { lightmapsFolderOf } from "../../../engine/scene/scenePath";
import { loadBakeCore } from "./bakeBackend";
import { MATERIAL_FLOATS, NOT_LIGHTMAPPED, PROBE_FLOATS, type BakeCore, type BakeScene } from "./bakeCore";
import { bakeEnvironment } from "./environmentMap";
import { materialColors } from "../../../engine/render/gi/materialColors";
import { materialSettingsOf, sceneInputs, type StaticRenderer } from "./sceneInputs";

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
  readonly renderer: StaticRenderer;
  readonly mesh: number;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** Its own UV2, or null (it occludes and bounces only). */
  readonly uv2: Float32Array | null;
  readonly indices: Uint32Array;
  /** Per triangle, its material's index in the table. */
  readonly materials: Uint32Array;
  /** Its chart's index in the packing, or -1. */
  chart: number;
}

/** The core's material table, one entry per distinct material. */
class MaterialTable {
  private readonly index = new Map<unknown, number>();
  readonly values: number[] = [];

  /** The material a renderer's slot `slot` (whose model surface is `surface`) draws: its material asset's, else the surface's own. */
  of(r: MeshRenderer, slot: number, surface: SurfaceInfo): number {
    const path = r.materials[slot] || r.material;
    const settings = path ? materialSettingsOf(path) : null;
    const key = settings ? `asset:${path}` : surface;
    const known = this.index.get(key);
    if (known !== undefined) return known;
    const m = new Array<number>(MATERIAL_FLOATS).fill(0);
    if (settings) {
      const { albedo, emission } = materialColors(settings);
      m.splice(0, 7, ...albedo, ...emission);
      m[7] = queueOf(resolveSurface(surfaceRule(settings.alphaMode), { alpha: settings.color.a })) === "cutout" ? settings.alphaCutoff : 0;
      m[8] = settings.doubleSided ? 1 : 0;
    } else {
      m.splice(0, 7, ...surface.color, surface.opacity, ...(surface.emissive ?? [0, 0, 0]));
      m[7] = queueOf(resolveSurface(surfaceRule(surface.alphaMode ?? "opaque"), { alpha: surface.opacity })) === "cutout" ? (surface.alphaCutoff ?? 0.5) : 0;
      m[8] = surface.doubleSided ? 1 : 0;
    }
    const i = this.values.length / MATERIAL_FLOATS;
    this.values.push(...m);
    this.index.set(key, i);
    return i;
  }
}

/** A mesh's positions and normals by a world matrix (normals by its inverse transpose, front kept under mirroring). */
function toWorld(m: Float32Array, positions: Float32Array, normals: Float32Array | null): { positions: Float32Array; normals: Float32Array } {
  const n = positions.length / 3;
  const p = new Float32Array(n * 3), nn = new Float32Array(n * 3);
  // The cofactor matrix of the upper 3 × 3 is det · inverse transpose: right for normals up to length.
  const [a, b, c, d, e, f, g, h, i] = [m[0]!, m[1]!, m[2]!, m[4]!, m[5]!, m[6]!, m[8]!, m[9]!, m[10]!];
  const c00 = e * i - f * h, c01 = f * g - d * i, c02 = d * h - e * g;
  const c10 = c * h - b * i, c11 = a * i - c * g, c12 = b * g - a * h;
  const c20 = b * f - c * e, c21 = c * d - a * f, c22 = a * e - b * d;
  const sign = a * c00 + d * c10 + g * c20 < 0 ? -1 : 1;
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

/** Each mesh of each static renderer in world space, with its triangles' materials. */
async function gatherPieces(renderers: readonly StaticRenderer[], table: MaterialTable, problems: string[]): Promise<{ pieces: Piece[]; meshCounts: Map<StaticRenderer, number> }> {
  const pieces: Piece[] = [];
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
    meshes.forEach((mesh, index) => {
      if (mesh.hidden) return;
      const data = mesh.data;
      const world = toWorld(s.matrix, data.positions, data.normals);
      const materials = new Uint32Array(data.indices.length / 3);
      const groups = data.groups.length ? data.groups : [{ start: 0, count: data.indices.length, materialIndex: 0 }];
      for (const g of groups) {
        const surface = mesh.surfaces[g.materialIndex] ?? DEFAULT_SLOT;
        const slot = Math.max(0, slots.findIndex((x) => x.surface === surface));
        const m = table.of(r, slot, surface);
        for (let t = Math.floor(g.start / 3); t < Math.floor((g.start + g.count) / 3) && t < materials.length; t++) materials[t] = m;
      }
      const uv2 = data.uvs2 ?? null;
      if (!uv2) problems.push(`"${r.node.name}"${meshes.length > 1 ? ` (mesh ${mesh.name})` : ""} has no second UV set, so it isn't lightmapped (it still shadows and bounces light). Set its model's Lightmap UVs to Auto and re-import it.`);
      pieces.push({ renderer: s, mesh: index, positions: world.positions, normals: world.normals, uv2, indices: data.indices, materials, chart: -1 });
    });
  }
  return { pieces, meshCounts };
}

/** The core's scene from the pieces, each lightmapped one's UV2 moved into its atlas. */
function buildScene(pieces: readonly Piece[], placements: readonly { atlas: number; scaleOffset: readonly number[] }[], materials: readonly number[], lights: Float32Array, environment: BakeScene["environment"]): BakeScene {
  const vertices = pieces.reduce((n, p) => n + p.positions.length / 3, 0);
  const tris = pieces.reduce((n, p) => n + p.indices.length / 3, 0);
  const positions = new Float32Array(vertices * 3), normals = new Float32Array(vertices * 3), uv2 = new Float32Array(vertices * 2);
  const indices = new Uint32Array(tris * 3), triangles = new Uint32Array(tris * 2);
  let v = 0, t = 0;
  for (const p of pieces) {
    positions.set(p.positions, v * 3);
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
  return { positions, normals, uv2, indices, triangles, materials: Float32Array.from(materials), lights, environment };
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
  const inputs = sceneInputs(options.world, options.sceneNode, settings, options.meshVersion);
  const problems = [...inputs.problems];
  if (inputs.renderers.length === 0 && inputs.probeVolumes.length === 0) throw new Error("Nothing to bake: turn on Contribute GI for the static Mesh Renderers (or add a Light Probe Volume with Refresh set to baked).");
  // ADR 0695 as amended: the models baked here are lightmapped, so their lightmap UVs are generated and stored first
  // where missing or stale (each model then loads again with them).
  const models = [...new Set(inputs.renderers.map((s) => splitSpriteRef(normalizeAssetPath(s.renderer.mesh)).path).filter((m) => m && !m.startsWith(BUILTIN_PREFIX)))].sort();
  for (let i = 0; i < models.length; i++) {
    if (signal?.aborted) throw abortError();
    options.onProgress?.({ stage: "uvs", item: i, items: models.length, done: 0, total: 1, rays: 0, elapsedMs: performance.now() - started });
    try {
      await storeLightmapUvs(models[i]!);
    } catch (err) {
      problems.push(`${models[i]}: couldn't generate its lightmap UVs (${err instanceof Error ? err.message : String(err)}).`);
    }
  }
  const table = new MaterialTable();
  const { pieces, meshCounts } = await gatherPieces(inputs.renderers, table, problems);
  if (signal?.aborted) throw abortError();

  // One chart per lightmapped mesh.
  const charts: LightmapChart[] = [];
  for (const p of pieces) {
    if (!p.uv2) continue;
    p.chart = charts.length;
    charts.push({ id: `${p.renderer.key}#${p.mesh}`, ...uvChartStats(p.uv2, p.indices), surfaceArea: surfaceArea(p.positions, p.indices), lightmapScale: p.renderer.renderer.lightmapScale });
  }
  const packing = charts.length ? packCharts(charts, { texelsPerUnit: settings.texelsPerUnit, maxAtlasSize: settings.maxAtlasSize }) : { atlases: [], placements: [], problems: [] };
  problems.push(...packing.problems);
  const { environment, problems: envProblems } = bakeEnvironment(inputs.environment, options.world);
  problems.push(...envProblems);
  const scene = buildScene(pieces, packing.placements, table.values.length ? table.values : new Array<number>(MATERIAL_FLOATS).fill(0), concat(inputs.lights.map((l) => l.values)), environment);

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
  const file: LightmapsFile = { settings, inputHash: inputs.inputHash, atlases, renderers };

  // Write: the atlases, the file, then drop what an older bake left.
  const folder = lightmapsFolderOf(options.scenePath);
  const written: string[] = [];
  for (const { path, image } of images) {
    const full = `${folder}/${path}`;
    await project.writeBinary(full, await encodePng(image));
    written.push(full);
  }
  const jsonPath = `${folder}/${LIGHTMAPS_FILE}`;
  await project.writeFile(jsonPath, formatLightmaps(file));
  written.push(jsonPath);
  for (const stale of project.files.filter((f) => f.startsWith(`${folder}/`) && /^(light|dir)-\d+\.png$/i.test(f.slice(folder.length + 1)) && !written.includes(f))) await project.deleteFile(stale);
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
  _reloadLightmaps();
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
  await project.deleteFolder(folder);
  _reloadLightmaps();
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
