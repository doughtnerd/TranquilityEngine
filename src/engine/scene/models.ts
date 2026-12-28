/**
 * Model assets (ADR 0044, 0088, 0504): the meshes of `.obj` (with its `.mtl`, when there is one), `.fbx`, `.gltf` and
 * `.glb` files and the engine's built-in meshes, as renderer-neutral data, loaded once per path and cached. Internal:
 * game code refers to meshes by path in a MeshRenderer or MeshCollider and never sees anything here.
 *
 * A model loads into its meshes in model space: each mesh's place in the file and the model's
 * import settings (scale, up axis, normals; ADR 0040 sidecars) are baked into its geometry, so a
 * mesh drawn at a node's origin sits where it sits in the file. References:
 *
 * - `asset:models/robot.fbx` — every mesh of the model;
 * - `asset:models/robot.fbx#Body` — the mesh named `Body` (names are made unique: `Body_2`…);
 * - `builtin:cube` (and `sphere`, `capsule`, `cylinder`, `plane`, `quad`) — the engine's own meshes.
 *
 * Models load once per path and are shared by every World, and by rendering and physics alike; a
 * changed file or sidecar loads again. Works headless (Node), where textures are left blank.
 *
 * Reading the files is the model import pipeline's job (`engine/models/`, ADR 0504): it installs itself as the
 * `ModelImporter` here (`models/install.ts`, which `engine/index.ts` and `engine/launch.ts` import), and adds its three.js and animation
 * fields to `ModelMesh` and `ModelData` (`models/types.ts`). This module needs neither three.js nor animation.
 */
import { Assets, normalizeAssetPath, sidecarValue } from "./Assets";
import { BUILTIN_MESHES, builtinMeshData, type BuiltinMesh } from "./builtinMeshes";
import { Mat4 } from "../core/math";
import type { World } from "../core/World";
import { LIGHTMAP_UV_SUFFIX, splitSpriteRef, type ImportSettings } from "./importSettings";
import { IMPOSTOR_SUFFIX, type Bounds6, type ModelLods } from "./lod/types";
import { onceWarner } from "../core/onceWarnings";
import { countModelRows, type ModelRowCounts } from "./modelRows";

/** @internal True for a model file the engine imports. */
export const isModelPath = (path: string): boolean => MODEL_EXTENSIONS.test(splitSpriteRef(path).path);
/** @internal The model file extensions. */
export const MODEL_EXTENSIONS = /\.(obj|fbx|gltf|glb)$/i;

/** @internal */
export const BUILTIN_PREFIX = "builtin:";
/** @internal The engine's own meshes (by the name after `builtin:`), generated without three.js (ADR 0082). */
export { BUILTIN_MESHES, type BuiltinMesh } from "./builtinMeshes";

/** @internal A mesh's vertices without renderer types (ADR 0075): what the Babylon backend and physics read. */
export interface MeshData {
  /** x, y, z per vertex, in model space. */
  readonly positions: Float32Array;
  readonly normals: Float32Array | null;
  /** u, v per vertex (v up, as three.js and glTF). */
  readonly uvs: Float32Array | null;
  /** A second UV set (glTF `TEXCOORD_1`, often for occlusion maps), v up; null for none. */
  readonly uvs2?: Float32Array | null;
  /** r, g, b, a per vertex (linear), when the mesh's material uses vertex colours; null for none. */
  readonly colors?: Float32Array | null;
  /** Three per triangle, in the engine's winding (`winding.ts`, ADR 0546): a front face's right-hand normal points inward. */
  readonly indices: Uint32Array;
  /** Index ranges drawn with each surface (`surfaces[materialIndex]`); empty: one surface for all. */
  readonly groups: readonly { start: number; count: number; materialIndex: number }[];
}

/** @internal A texture of a model's material: an image the loader decoded, or a URL the renderer decodes (glTF, ADR 0088). */
export interface TextureInfo {
  /** The decoded image (OBJ, FBX), or null. */
  readonly image: unknown;
  /** A URL to load the image from, or null. */
  readonly src: string | null;
  /** The encoded image's bytes (an image stored inside the model file), or absent. */
  readonly bytes?: Uint8Array;
  /** The image's project path, when it's a project file (what a baked model refers to, ADR 0090). */
  readonly path?: string;
  /** The image's MIME type when known (`image/ktx2` needs a transcoder). */
  readonly mimeType?: string | null;
  /** Which UV set it reads: 0 (`uvs`) or 1 (`uvs2`). */
  readonly uvSet?: number;
  /**
   * The image's mean colour (linear red, green, blue and alpha), when the file the texture came from holds it: a baked
   * model's own colour images in a game build (ADR 0821 gap 15), which dynamic GI's material colours then needn't
   * decode the image for.
   */
  readonly mean?: ArrayLike<number> | null;
}

/** @internal How a surface's alpha is used (glTF's alpha modes; its MASK is `cutout`, ADR 0779). */
export type SurfaceAlphaMode = "opaque" | "cutout" | "blend";

/** @internal A model's own material without renderer types (ADR 0075). */
export interface SurfaceInfo {
  readonly name: string;
  /** Linear RGB. */
  readonly color: readonly [number, number, number];
  readonly opacity: number;
  readonly transparent: boolean;
  readonly metalness: number;
  readonly roughness: number;
  readonly doubleSided: boolean;
  /** The base colour texture's image, as the loader decoded it, or null. */
  readonly map: TextureInfo | null;
  // Below: read from glTF's PBR materials and extensions (ADR 0088); absent means the default.
  /** Emitted light, linear RGB (already times `KHR_materials_emissive_strength`). */
  readonly emissive?: readonly [number, number, number];
  readonly emissiveMap?: TextureInfo | null;
  /** Tangent-space normal map and its strength. */
  readonly normalMap?: TextureInfo | null;
  /**
   * @internal `"object"`: the normal map holds object-space normals, not tangent-space ones (an HLOD proxy's baked
   * atlas, which `render/core/frame/hlodRows.ts` says so of). Absent: tangent space.
   */
  readonly normalMapSpace?: "object";
  readonly normalScale?: number;
  /** glTF metallic-roughness texture: roughness in green, metalness in blue (times the factors). */
  readonly metalRoughMap?: TextureInfo | null;
  /** Ambient occlusion in red, and its strength. */
  readonly occlusionMap?: TextureInfo | null;
  readonly occlusionStrength?: number;
  /** Opaque, cut out below `alphaCutoff`, or blended. Absent: blended when `transparent`. */
  readonly alphaMode?: SurfaceAlphaMode;
  readonly alphaCutoff?: number;
  /** A blended surface draws its back faces, then its front faces (ADR 0785 §7). Absent: false. */
  readonly backThenFront?: boolean;
  /** Not lit (`KHR_materials_unlit`). */
  readonly unlit?: boolean;
  /** The mesh's vertex colours multiply the colour. */
  readonly vertexColors?: boolean;
  /** Physical layers (KHR_materials_clearcoat, sheen, transmission, volume, ior, specular, iridescence, anisotropy); their textures are `layerMaps`. */
  readonly physical?: {
    readonly clearcoat: number;
    readonly clearcoatRoughness: number;
    readonly sheen: number;
    readonly sheenColor: readonly [number, number, number];
    readonly sheenRoughness: number;
    readonly transmission: number;
    readonly thickness: number;
    readonly ior: number;
    readonly specularIntensity: number;
    readonly specularColor: readonly [number, number, number];
    readonly iridescence: number;
    readonly iridescenceIOR: number;
    /** Iridescence film thickness range in nanometres, [min, max] (ADR 0118). */
    readonly iridescenceThickness?: readonly [number, number];
    /** Volume attenuation (KHR_materials_volume): the colour light turns after `attenuationDistance` metres. */
    readonly attenuationColor?: readonly [number, number, number];
    readonly attenuationDistance?: number;
    /** KHR_materials_anisotropy: strength 0 … 1 and rotation in radians (ADR 0118). */
    readonly anisotropy?: number;
    readonly anisotropyRotation?: number;
  };
  /** The physical layers' textures (ADR 0118), with glTF's channels: each absent when the file has none. */
  readonly layerMaps?: Partial<Record<LayerMapKey, TextureInfo>>;
  /** Clearcoat normal map strength. */
  readonly clearcoatNormalScale?: number;
  /**
   * The material's texture transform (KHR_texture_transform) is animated (ADR 0371): it is kept here as a live value
   * instead of baked into the UVs, and the render sync applies it (T24). Absent for every other material.
   */
  readonly animatedTextureTransform?: { readonly offset: readonly [number, number]; readonly scale: readonly [number, number]; readonly rotation: number };
}

/** @internal The physical layers' texture slots (ADR 0118), each read with glTF's channel convention. */
export const LAYER_MAP_KEYS = [
  "clearcoat", // R: clearcoat
  "clearcoatRoughness", // G: clearcoat roughness
  "clearcoatNormal",
  "sheenColor", // RGB, sRGB
  "sheenRoughness", // A
  "transmission", // R
  "thickness", // G
  "specularIntensity", // A
  "specularColor", // RGB, sRGB
  "iridescence", // R
  "iridescenceThickness", // G
  "anisotropy", // RG direction, B strength
] as const;
export type LayerMapKey = (typeof LAYER_MAP_KEYS)[number];

/** @internal A node's pose in model space (ADR 0118): position, quaternion [x, y, z, w], scale; the import settings applied. */
export interface NodePose {
  readonly position: readonly [number, number, number];
  readonly rotation: readonly [number, number, number, number];
  readonly scale: readonly [number, number, number];
}

/** @internal A glTF light (KHR_lights_punctual) in the engine Light's terms (ADR 0118). */
export interface ModelLight {
  readonly type: "directional" | "point" | "spot";
  /** sRGB, as the Light component's colour. */
  readonly color: readonly [number, number, number];
  /** Candela (point, spot) or lux (directional), as the Light component takes them. */
  readonly intensity: number;
  /** Metres; 0 for no limit. */
  readonly range: number;
  /** Spot: full cone angle in degrees, and edge softness 0 … 1. */
  readonly spotAngle: number;
  readonly spotSoftness: number;
}

/** @internal A glTF camera in the engine Camera's terms (ADR 0118). */
export interface ModelCamera {
  readonly projection: "perspective" | "orthographic";
  /** Vertical field of view, degrees (perspective). */
  readonly fieldOfView: number;
  /** Half the vertical view size (orthographic). */
  readonly orthographicSize: number;
  readonly near: number;
  readonly far: number;
}

/** @internal A node of the model's file that isn't a mesh: a group on a mesh's path, a light or a camera (ADR 0118). */
export interface ModelNode {
  readonly name: string;
  /** The names of the nodes above it, outermost first, as `ModelMesh.path`. */
  readonly path: readonly string[];
  readonly pose: NodePose;
  readonly light?: ModelLight;
  readonly camera?: ModelCamera;
  /** Hidden in the file (`KHR_node_visibility`, ADR 0371); absent: visible. */
  readonly hidden?: true;
}

/** @internal One mesh of a model, in model space. The import pipeline adds its geometry, materials, skin and morph targets (`models/types.ts`). */
export interface ModelMesh {
  /** Unique within its model; what `#name` refers to. */
  readonly name: string;
  /** The same vertices as plain arrays (renderer-neutral). */
  readonly data: MeshData;
  /** The same materials as plain descriptions (renderer-neutral), one per geometry group (`data.groups`). */
  readonly surfaces: readonly SurfaceInfo[];
  /**
   * The names of the nodes above the mesh in the file, outermost first (unnamed ones left out);
   * the editor makes a node tree from them (ADR 0088). Empty for a mesh at the top.
   */
  readonly path?: readonly string[];
  /** Its node's model-space pose (ADR 0118); absent: the identity (built-in meshes). */
  readonly pose?: NodePose;
  /**
   * Material variants (KHR_materials_variants, ADR 0118): for each variant that changes this mesh,
   * its full surface list (index for index with `surfaces`; unmapped slots keep the default).
   */
  readonly variantSurfaces?: Readonly<Record<string, readonly SurfaceInfo[]>>;
  /** Hidden in the file (`KHR_node_visibility`, ADR 0371); absent: visible. */
  readonly hidden?: true;
  /** x, y, z, w per vertex (the file's tangents, baked like the normals); absent or null: none. */
  readonly tangents?: Float32Array | null;
  /** Generated levels, occluder stand-in and bounds (ADR 0542); absent: none generated. */
  readonly lods?: ModelLods;
}

/**
 * @internal The material slot of meshes that have no material of their own (built-in meshes,
 * models without materials): one slot drawn with the renderer's material or the default.
 */
export const DEFAULT_SLOT: SurfaceInfo = Object.freeze<SurfaceInfo>({ name: "Default", color: [1, 1, 1], opacity: 1, transparent: false, metalness: 0, roughness: 0.5, doubleSided: false, map: null });

/** @internal A material slot of what a MeshRenderer draws (ADR 0089). */
export interface MaterialSlot {
  /** The model's material's name (what the sidecar's `materials` keys), or `Slot N` for an unnamed one. */
  readonly name: string;
  /** The model's own material, or `DEFAULT_SLOT`. */
  readonly surface: SurfaceInfo;
}

/**
 * @internal The material slots of a set of meshes (what one MeshRenderer draws): each distinct
 * material of theirs, in order of first use, so `MeshRenderer.materials[i]` replaces slot i. A
 * mesh without materials adds the one default slot.
 */
export function materialSlots(meshes: readonly ModelMesh[]): MaterialSlot[] {
  const seen = new Set<SurfaceInfo>();
  const out: MaterialSlot[] = [];
  const add = (surface: SurfaceInfo) => {
    if (seen.has(surface)) return;
    seen.add(surface);
    out.push({ name: surface.name || `Slot ${out.length}`, surface });
  };
  for (const m of meshes) {
    if (!m.surfaces.length) add(DEFAULT_SLOT);
    else for (const s of m.surfaces) add(s);
  }
  return out;
}

/** @internal A loaded model. The import pipeline adds its skeleton, takes and clips (`animation`, `models/types.ts`). */
export interface ModelData {
  readonly meshes: readonly ModelMesh[];
  /** The group nodes on the meshes' paths, and the file's lights and cameras (ADR 0118). */
  readonly nodes?: readonly ModelNode[];
  /** The file's material variant names (KHR_materials_variants, ADR 0118), in file order. */
  readonly variants?: readonly string[];
}

interface CacheEntry {
  url: string;
  sidecar: object | undefined;
  /** The URL of the model's stored lightmap UVs (ADR 0695), "" without: a new file loads the model again. */
  storedUvs: string;
  /** Its baked impostor's description (ADR 0770), as the project holds it (undefined without): a new bake loads the model again. */
  storedImpostor: unknown;
  promise: Promise<ModelData>;
  data: ModelData | null;
  error: unknown;
}

const cache = new Map<string, CacheEntry>();
const warnings = onceWarner({ prefix: "[myco] " });
const builtins = new Map<BuiltinMesh, ModelData>();

function warnOnce(message: string): void {
  warnings(message, message);
}

/** @internal What reads model files into model data (ADR 0504): the model import pipeline, `engine/models/`. */
export interface ModelImporter {
  /** The model file at `path` (fetched from `url`) with its import settings applied. Rejects if it can't be read or parsed. */
  load(path: string, url: string, settings: ImportSettings): Promise<ModelData>;
  /** Frees what `load` made for a model that has been replaced. */
  dispose(data: ModelData): void;
  /**
   * Generates the model's lightmap UVs where its stored file lacks a current entry and stores them through the installed
   * lightmap UV host (ADR 0695 as amended: only for lightmapped models). Resolves true when it stored a file.
   */
  storeLightmapUvs?(path: string, url: string, settings: ImportSettings): Promise<boolean>;
}

let importer: ModelImporter | null = null;

/** @internal Installs the model importer (`engine/models/` does so when imported); null removes it. */
export function setModelImporter(next: ModelImporter | null): void {
  importer = next;
}

function importModel(path: string, url: string, settings: ImportSettings): Promise<ModelData> {
  if (!importer) return Promise.reject(new Error(`Can't load ${path}: no model importer is installed (import engine/models/install).`));
  return importer.load(path, url, settings);
}

/**
 * @internal The model behind a mesh reference (its path without `#mesh`), loading it if needed.
 * Rejects if the file can't be read or parsed.
 */
export function loadModel(ref: string, world?: World): Promise<ModelData> {
  const promise = loadModelOnce(ref);
  // ADR 0827 (task B15): a loader that knows which World the model is for tells its renderer how many rows the parsed
  // model's meshes and submeshes will take, before they are made. Only a call that names a World asks (the renderer's
  // per-frame lookups never do).
  if (world !== undefined) reserveWhenParsed(world, promise); // apart: closures here would make a context on every call
  return promise;
}

function reserveWhenParsed(world: World, promise: Promise<ModelData>): void {
  // Told once parsed (a model already parsed, at the next microtask); counted by the renderer only while a core runs.
  if (world.render?.reserveObjects) void promise.then((data) => world.render?.reserveObjects?.(modelRowCounts, data), () => undefined);
}

/** The mesh and submesh rows a parsed model's meshes take (`modelRows.ts`): what a renderer of it makes. */
function modelRowCounts(data: ModelData): ModelRowCounts {
  return countModelRows(data.meshes, { meshes: 0, submeshes: 0 });
}

function loadModelOnce(ref: string): Promise<ModelData> {
  // Asked once a frame for each model drawn (`meshesIfLoaded`): `splitSpriteRef` keeps each reference's parts, and the
  // stored files' paths are kept per model, so a loaded model's check makes no strings (W2-A).
  const path = splitSpriteRef(ref).path;
  const url = Assets.url(path);
  const sidecar = sidecarValue(path);
  let stored = storedPaths.get(path);
  if (!stored) storedPaths.set(path, (stored = [path + LIGHTMAP_UV_SUFFIX, path + IMPOSTOR_SUFFIX]));
  const storedUvs = Assets.has(stored[0]) ? Assets.url(stored[0]) : "";
  const storedImpostor = Assets.has(stored[1]) ? Assets.json(stored[1]) : undefined;
  const cached = cache.get(path);
  if (cached && cached.url === url && cached.sidecar === sidecar && cached.storedUvs === storedUvs && cached.storedImpostor === storedImpostor) return cached.promise;
  return startLoad(path, url, sidecar, storedUvs, storedImpostor, cached);
}

/** Bumped when a model starts loading (anew) or settles: what `meshesIfLoaded` returns may differ from then on. */
let modelLoads = 0;

/**
 * @internal A number that grows whenever a model load starts or settles. Readers that keep the meshes of many references
 * (the visibility stage) look at them all again only when it moved, and otherwise only at what reported a change.
 */
export function modelLoadVersion(): number {
  return modelLoads;
}

/** A model's stored lightmap UV and impostor files' paths (`loadModel`). */
const storedPaths = new Map<string, readonly [string, string]>();

/**
 * Load the model at `path` anew (`loadModel`). Apart from it: the closures here hold the entry, and V8 makes a function's
 * closure context on every call, a loaded model's early return included.
 */
function startLoad(path: string, url: string, sidecar: object | undefined, storedUvs: string, storedImpostor: unknown, cached: CacheEntry | undefined): Promise<ModelData> {
  const entry: CacheEntry = { url, sidecar, storedUvs, storedImpostor, data: null, error: null, promise: null! };
  modelLoads++;
  entry.promise = importModel(path, url, Assets.importSettings(path)).then(
    (data) => {
      entry.data = data;
      modelLoads++;
      return data;
    },
    (err) => {
      entry.error = err;
      modelLoads++;
      throw err;
    },
  );
  entry.promise.catch(() => {}); // reported by whoever awaits it, or by `meshesIfLoaded`
  cache.set(path, entry);
  // The old meshes go once the new ones have loaded: by then every renderer has let go of them,
  // since `meshesIfLoaded` reports the model as loading from now on (physics copies triangles). A replaced load
  // that hasn't finished yet goes too, once both have settled, or its meshes would never be disposed.
  if (cached) {
    void Promise.allSettled([cached.promise, entry.promise]).then(() => {
      if (cached.data) importer?.dispose(cached.data);
    });
  }
  return entry.promise;
}

/**
 * @internal Make sure the model a mesh reference names has current stored lightmap UVs (ADR 0695 as amended: the editor
 * calls this for models a lightmapped renderer uses, and the bake for every model it bakes). Generates only meshes its
 * `<model>.lightmapuv` has no current entry for, through the installed lightmap UV host, which stores the file; the
 * model then loads again with them. Resolves true when a file was stored, false when it was already current, the model
 * isn't set to `auto`, or nothing can store (a game).
 */
export async function storeLightmapUvs(ref: string): Promise<boolean> {
  const path = splitSpriteRef(normalizeAssetPath(ref)).path;
  if (!path || path.startsWith(BUILTIN_PREFIX) || !Assets.has(path) || !importer?.storeLightmapUvs) return false;
  const settings = Assets.importSettings(path);
  if (settings.lightmapUVs !== "auto") return false;
  return importer.storeLightmapUvs(path, Assets.url(path), settings);
}

/**
 * @internal The meshes a reference names if they're ready: every mesh of a model, one (`#name`)
 * or a built-in mesh. Null while the model loads (the load starts here); empty if it failed or
 * has no such mesh (warned once).
 */
export function meshesIfLoaded(ref: string): readonly ModelMesh[] | null {
  if (lookupDepth > 0) {
    // In a lookup pass (`beginMeshLookups`): each reference resolves once for the whole pass.
    let found = lookups.get(ref);
    if (found === undefined) lookups.set(ref, (found = { pass: -1, meshes: null }));
    if (found.pass !== lookupPass) {
      found.pass = lookupPass;
      found.meshes = resolveMeshes(ref);
    }
    return found.meshes;
  }
  return resolveMeshes(ref);
}

/** Open `beginMeshLookups` calls, and what each reference resolved to since the outermost one. */
let lookupDepth = 0;
/**
 * Each reference's answer, stamped with the pass that resolved it: kept from pass to pass rather than cleared, since a
 * cleared Map allocates its table again (a pass runs every frame).
 */
const lookups = new Map<string, { pass: number; meshes: readonly ModelMesh[] | null }>();
let lookupPass = 0;

/**
 * @internal Start a pass over many renderers (a renderer's sync, the visibility stage's gather): until the matching
 * `endMeshLookups`, `meshesIfLoaded` resolves each reference once and answers the same for the rest of the pass,
 * instead of reading the asset sources again for each of thousands of renderers. Passes nest.
 */
export function beginMeshLookups(): void {
  if (lookupDepth++ === 0) lookupPass++;
}

/** @internal End a pass `beginMeshLookups` started; the outermost forgets what it resolved. */
export function endMeshLookups(): void {
  if (lookupDepth > 0 && --lookupDepth === 0 && lookups.size > 4096) lookups.clear(); // references no longer drawn
}

function resolveMeshes(ref: string): readonly ModelMesh[] | null {
  if (!ref) return NO_MESHES;
  if (ref.startsWith(BUILTIN_PREFIX)) return builtinMeshes(ref);
  const { path, slice } = splitSpriteRef(ref); // normalised by it, and kept per reference
  let promise: Promise<ModelData>;
  try {
    if (!Assets.has(path)) {
      warnOnce(`Mesh "${ref}": no such asset.`);
      return NO_MESHES;
    }
    promise = loadModel(path);
  } catch (err) {
    warnOnce(`Mesh "${ref}": ${(err as Error).message}`);
    return NO_MESHES;
  }
  const entry = cache.get(path);
  if (!entry || entry.promise !== promise) return null;
  if (entry.error) {
    warnOnce(`Couldn't load the model ${path}: ${(entry.error as Error)?.message ?? entry.error}`);
    return NO_MESHES;
  }
  if (!entry.data) return null;
  return selectMeshes(entry.data, path, slice);
}

/** @internal Like `meshesIfLoaded`, but waits for the model. */
export async function loadMeshes(ref: string): Promise<readonly ModelMesh[]> {
  if (!ref) return NO_MESHES;
  if (ref.startsWith(BUILTIN_PREFIX)) return builtinMeshes(ref);
  const { path, slice } = splitSpriteRef(normalizeAssetPath(ref));
  return selectMeshes(await loadModel(path), path, slice);
}

/** The meshes of a reference that has none: one list, so an answer can be told from the last by what it is (H9). */
const NO_MESHES: readonly ModelMesh[] = Object.freeze([]);

/** What a reference's `#name` names of one loaded model, as the lists it answers: the same ones while the model is the same. */
interface Slice {
  /** The mesh in model space; none when the model has no such mesh. */
  readonly list: readonly ModelMesh[];
  /** The mesh in its node's space, once that was asked for; `list` where the reference pins it to model space. */
  inNode: readonly ModelMesh[] | null;
}

/** Each loaded model's slices, by what follows the `#`: asked once a frame for each model drawn, so a look after the first makes nothing. */
const slices = new WeakMap<ModelData, Map<string, Slice>>();

function selectMeshes(data: ModelData, path: string, ref: string | null): readonly ModelMesh[] {
  if (ref === null) return data.meshes;
  let ofModel = slices.get(data);
  if (!ofModel) slices.set(data, (ofModel = new Map()));
  let slice = ofModel.get(ref);
  if (!slice) ofModel.set(ref, (slice = sliceOf(data, path, ref)));
  // ADR 0118: with node pivots, one mesh on its own is in its node's space (a whole model stays in model
  // space); `#Part#model` (what scene format 1 files migrate to) pins it to model space.
  if (Assets.importSettings(path).pivots !== "node") return slice.list;
  return (slice.inNode ??= Object.freeze([nodeSpaceMesh(slice.list[0]!)]));
}

function sliceOf(data: ModelData, path: string, ref: string): Slice {
  const modelSpace = ref.endsWith(MODEL_SPACE_SUFFIX);
  const name = modelSpace ? ref.slice(0, -MODEL_SPACE_SUFFIX.length) : ref;
  const mesh = data.meshes.find((m) => m.name === name);
  if (!mesh) warnOnce(`${path} has no mesh named "${name}".`);
  const list = mesh ? Object.freeze([withoutImpostor(mesh)]) : NO_MESHES;
  return { list, inNode: mesh && !modelSpace ? null : list };
}

const partOf = new WeakMap<ModelMesh, ModelMesh>();

/** A mesh drawn on its own without its model's impostor (ADR 0770 §4: the card is the whole model's). */
function withoutImpostor(mesh: ModelMesh): ModelMesh {
  if (!mesh.lods?.impostor) return mesh;
  let out = partOf.get(mesh);
  if (out) return out;
  const { impostor: _impostor, ...lods } = mesh.lods;
  const copy = { ...mesh } as { -readonly [K in keyof ModelMesh]: ModelMesh[K] };
  copy.lods = { ...lods, levels: lods.levels.map((l) => (l.mesh === mesh ? { ...l, mesh: copy } : l)) };
  partOf.set(mesh, (out = copy));
  return out;
}

/** @internal The suffix pinning one mesh of a model to model space (`asset:car.glb#Wheel#model`, ADR 0118). */
export const MODEL_SPACE_SUFFIX = "#model";

const nodeSpace = new WeakMap<ModelMesh, ModelMesh>();

/**
 * A model-space mesh in its node's space (ADR 0118): its vertices through the inverse of its
 * pose, made once per mesh. The mesh itself when its pose is the identity. Its generated levels,
 * bounds and occluder stand-in (ADR 0542, 0543) move with it (ADR 0776): every level shares the
 * node-space vertices, so a level switch never draws or culls the part at its model-space place.
 */
function nodeSpaceMesh(mesh: ModelMesh): ModelMesh {
  const pose = mesh.pose;
  if (!pose || isIdentityPose(pose)) return mesh;
  let out = nodeSpace.get(mesh);
  if (out) return out;
  const m = new Float64Array(16);
  Mat4.compose(m, 0, [...pose.position], 0, [...pose.rotation], 0, [...pose.scale], 0);
  const inv = new Float64Array(16);
  Mat4.invert(inv, 0, m, 0);
  const d = mesh.data;
  const positions = new Float32Array(d.positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y, z] = Mat4.transformPoint(inv, 0, d.positions[i], d.positions[i + 1], d.positions[i + 2]);
    positions[i] = x;
    positions[i + 1] = y;
    positions[i + 2] = z;
  }
  const [qx, qy, qz, qw] = pose.rotation;
  const conj = new Float64Array(16);
  Mat4.compose(conj, 0, [0, 0, 0], 0, [-qx, -qy, -qz, qw], 0, [1, 1, 1], 0);
  const [sx, sy, sz] = pose.scale;
  const mirrored = sx * sy * sz < 0;
  let normals: Float32Array | null = null;
  if (d.normals) {
    // Normals go through the inverse transpose of the inverse's linear part: scale · rotation⁻¹.
    normals = new Float32Array(d.normals.length);
    for (let i = 0; i < normals.length; i += 3) {
      let [x, y, z] = Mat4.transformPoint(conj, 0, d.normals[i], d.normals[i + 1], d.normals[i + 2]);
      x *= sx;
      y *= sy;
      z *= sz;
      const len = Math.hypot(x, y, z) || 1;
      normals[i] = x / len;
      normals[i + 1] = y / len;
      normals[i + 2] = z / len;
    }
  }
  let tangents = mesh.tangents;
  if (tangents) {
    // Tangents are directions: through the inverse's linear part, rotation⁻¹ then 1 / scale; a mirror flips handedness.
    const src = tangents;
    const t = new Float32Array(src.length);
    for (let i = 0; i < t.length; i += 4) {
      let [x, y, z] = Mat4.transformPoint(conj, 0, src[i], src[i + 1], src[i + 2]);
      x /= sx;
      y /= sy;
      z /= sz;
      const len = Math.hypot(x, y, z) || 1;
      t[i] = x / len;
      t[i + 1] = y / len;
      t[i + 2] = z / len;
      t[i + 3] = mirrored ? -src[i + 3] : src[i + 3];
    }
    tangents = t;
  }
  const flipped = (src: Uint32Array): Uint32Array => {
    if (!mirrored) return src;
    const out = Uint32Array.from(src);
    for (let i = 0; i + 2 < out.length; i += 3) [out[i + 1], out[i + 2]] = [out[i + 2], out[i + 1]];
    return out;
  };
  const nodeMesh = (m: ModelMesh): ModelMesh => ({ ...m, data: { ...m.data, positions, normals, indices: flipped(m.data.indices) }, ...(tangents !== undefined ? { tangents } : {}), pose: undefined });
  const result = nodeMesh(mesh) as { -readonly [K in keyof ModelMesh]: ModelMesh[K] };
  const lods = mesh.lods;
  if (lods) {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i], y = positions[i + 1], z = positions[i + 2];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    const bounds: Bounds6 = positions.length ? [x0, y0, z0, x1, y1, z1] : lods.bounds;
    // Errors are fractions of the bounds' diagonal; a turned box's diagonal differs, so each keeps its length in node units.
    const diagonal = (b: Bounds6) => Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]);
    const meanScale = Math.cbrt(Math.abs(sx * sy * sz)) || 1;
    const k = diagonal(bounds) > 0 ? diagonal(lods.bounds) / (diagonal(bounds) * meanScale) : 1;
    const rescale = Math.abs(k - 1) > 1e-6;
    let occluder = lods.occluder;
    if (occluder && (mirrored || rescale)) {
      let neighbors = occluder.neighbors;
      if (mirrored) {
        // Swapping a triangle's last two corners turns its edges (0-1, 1-2, 2-0) into (0-2, 2-1, 1-0): neighbours reverse.
        neighbors = Uint32Array.from(neighbors);
        for (let i = 0; i + 2 < neighbors.length; i += 3) [neighbors[i], neighbors[i + 2]] = [neighbors[i + 2], neighbors[i]];
      }
      const triangleErrors = rescale ? occluder.triangleErrors.map((e) => e * k) : occluder.triangleErrors;
      occluder = { ...occluder, indices: flipped(occluder.indices), neighbors, error: occluder.error * k, triangleErrors };
    }
    // ADR 0781: a cluster mesh is built in model space and shared by every renderer of its model; it can't follow the
    // node-space vertices as the levels do, so the node-space copy carries none. The renderer draws it from the
    // model-space part (`#Part#model`) through the node's pose instead.
    // (`clusters` is declared by the models domain, `models/meshClusters.ts`, which a program of the scene alone lacks.)
    const { clusters: _modelSpace, ...nodeLods } = lods as ModelLods & { readonly clusters?: unknown };
    result.lods = {
      ...nodeLods,
      levels: lods.levels.map((l) => ({ ...l, error: l.error * k, drawError: l.drawError * k, mesh: l.mesh === mesh ? result : nodeMesh(l.mesh) })),
      occluder,
      bounds,
    };
  }
  out = result;
  nodeSpace.set(mesh, out);
  return out;
}

function isIdentityPose(p: NodePose): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  return p.position.every((v) => near(v, 0)) && near(p.rotation[0], 0) && near(p.rotation[1], 0) && near(p.rotation[2], 0) && near(Math.abs(p.rotation[3]), 1) && p.scale.every((v) => near(v, 1));
}

/** @internal The model at `ref` (its path without `#mesh`) once it has loaded; null while it loads or when it failed (the load isn't started). */
export function modelIfLoaded(ref: string): ModelData | null {
  return cache.get(splitSpriteRef(normalizeAssetPath(ref)).path)?.data ?? null;
}

/** @internal The material variant names of the model behind a mesh reference (ADR 0118); empty while it loads or when it has none. */
export function modelVariantsIfLoaded(ref: string): readonly string[] {
  if (!ref || ref.startsWith(BUILTIN_PREFIX)) return [];
  const path = splitSpriteRef(normalizeAssetPath(ref)).path;
  return cache.get(path)?.data?.variants ?? [];
}

/**
 * @internal The variant a renderer draws (ADR 0118): `variant` when the model has it, else undefined
 * (the defaults), warning once for a name the loaded model lacks.
 */
export function drawnVariant(ref: string, variant: string): string | undefined {
  if (!variant) return undefined;
  const path = splitSpriteRef(normalizeAssetPath(ref)).path;
  const data = cache.get(path)?.data;
  if (!data) return undefined;
  if (data.variants?.includes(variant)) return variant;
  warnOnce(`${path} has no material variant "${variant}"; drawing its default materials.`);
  return undefined;
}

/** @internal The names of a model's meshes (what `#name` can refer to), once loaded. */
/** Each built-in reference's meshes (`builtin:cube`): asked once a frame per reference, without slicing its name again. */
const builtinRefs = new Map<string, readonly ModelMesh[]>();

function builtinMeshes(ref: string): readonly ModelMesh[] {
  const known = builtinRefs.get(ref);
  if (known) return known;
  const meshes = builtinMeshesOf(ref);
  if (meshes.length) builtinRefs.set(ref, meshes);
  return meshes;
}

function builtinMeshesOf(ref: string): readonly ModelMesh[] {
  const name = ref.slice(BUILTIN_PREFIX.length) as BuiltinMesh;
  if (!BUILTIN_MESHES.includes(name)) {
    warnOnce(`Unknown built-in mesh "${ref}"; use one of ${BUILTIN_MESHES.map((m) => BUILTIN_PREFIX + m).join(", ")}.`);
    return NO_MESHES;
  }
  let data = builtins.get(name);
  if (!data) {
    data = { meshes: [{ name, data: builtinMeshData(name), surfaces: [] }] };
    builtins.set(name, data);
  }
  return data.meshes;
}

/**
 * @internal A mesh's triangles for physics: vertex positions (x, y, z per vertex) and three
 * vertex indices per triangle.
 */
export function meshTriangles(mesh: ModelMesh): { vertices: Float32Array; indices: Uint32Array } {
  return { vertices: Float32Array.from(mesh.data.positions), indices: Uint32Array.from(mesh.data.indices) };
}

/**
 * @internal What the editor's drop builds from a loaded model (ADR 0088, 0118): its meshes with their
 * node paths and poses, the group nodes, lights and cameras, and the import settings' pivot mode. Null while it loads.
 */
export function modelTreeIfLoaded(path: string): { pivots: ImportSettings["pivots"]; meshes: { name: string; path: readonly string[]; pose?: NodePose }[]; nodes: readonly ModelNode[] } | null {
  const p = splitSpriteRef(normalizeAssetPath(path)).path;
  if (!meshesIfLoaded(p)) return null;
  const data = cache.get(p)?.data;
  if (!data) return null;
  return { pivots: Assets.importSettings(p).pivots, meshes: data.meshes.map((m) => ({ name: m.name, path: m.path ?? [], pose: m.pose })), nodes: data.nodes ?? [] };
}
