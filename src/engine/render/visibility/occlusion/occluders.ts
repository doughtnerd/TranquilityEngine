/**
 * What a renderer occludes with (ADR 0543 §3), renderer-neutrally, and its triangles in world space for the core.
 *
 * - **Geometry:** a model mesh's trimmed stand-in from import (`ModelLods.occluder`, with per-triangle errors and edge
 *   neighbours), else, for a mesh of at most 512 triangles, the mesh itself (error 0, neighbours computed here once).
 *   A mesh with neither doesn't occlude.
 * - **Opacity:** only a material in the opaque queue occludes (ADR 0779): a material asset whose `alphaMode` is `"opaque"`, or `"auto"` with
 *   a fully opaque colour, and not glass (cut-outs, blends, glass and hair don't: `materialSurface.ts`); without an asset,
 *   the model's own surfaces, all opaque and none glass. Anything
 *   else (a shader graph named directly, a file that doesn't parse) doesn't occlude. A renderer of several material
 *   slots is judged slot by slot, and occludes with its opaque ones' triangles (`occluderParts`): a wall with a window
 *   hides through its wall.
 * - **Winding:** triangles go to the core as engine meshes wind them (`scene/winding.ts`, ADR 0546), with their edge
 *   neighbours as they are.
 * - **Errors:** stored as fractions of LOD0's bounding-box diagonal; the core gets them in world units, doubled (ADR
 *   0543 §3, "errors doubled").
 *
 * Not public API.
 */
import { Assets } from "../../../scene/Assets";
import { parseMaterial } from "../../../scene/material";
import { DEFAULT_SLOT, materialSlots, type ModelMesh, type SurfaceInfo } from "../../../scene/models";
import { isShaderAssetPath } from "../../../scene/shaderAsset";
import { isShaderGraphPath } from "../../../scene/shaderGraph";
import { modelMaterialMap } from "../../materialResolution";
import { materialAssetSurface } from "../../materialSurface";
import { queueOf } from "../../renderQueue";
import { resolveSurface, surfaceRule } from "../../surfaceRules";
import { maxScale, meshBounds } from "../bounds";
import { edgeNeighbors, NO_NEIGHBOR } from "./neighbors";

/** Most triangles a mesh occludes with itself, without an import-time stand-in (ADR 0543 §3). */
export const SELF_OCCLUDER_TRIANGLES = 512;

/** A mesh's occluder geometry in model space. */
export interface OccluderGeometry {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  /** Per triangle, its error as a fraction of `diagonal`, before doubling. */
  readonly errors: Float32Array;
  readonly neighbors: Uint32Array;
  /** LOD0's bounding-box diagonal in model units (what `errors` are fractions of). */
  readonly diagonal: number;
}

const geometries = new WeakMap<ModelMesh, OccluderGeometry | null>();

/** The geometry `mesh` occludes with, or null for none. Cached per mesh. */
export function occluderGeometry(mesh: ModelMesh): OccluderGeometry | null {
  if (geometries.has(mesh)) return geometries.get(mesh)!;
  let g: OccluderGeometry | null = null;
  const stand = mesh.lods?.occluder;
  const lod0 = mesh.lods?.levels[0]?.mesh.data ?? mesh.data;
  if (stand && lod0 && stand.triangleErrors.length * 3 === stand.indices.length && stand.neighbors.length === stand.indices.length && stand.indices.length > 0) {
    const b = mesh.lods!.bounds;
    g = { positions: lod0.positions, indices: stand.indices, errors: stand.triangleErrors, neighbors: stand.neighbors, diagonal: Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) };
  } else if (mesh.data && mesh.data.indices.length > 0 && mesh.data.indices.length / 3 <= SELF_OCCLUDER_TRIANGLES) {
    const n = mesh.data.indices.length / 3;
    g = { positions: mesh.data.positions, indices: mesh.data.indices, errors: new Float32Array(n), neighbors: edgeNeighbors(mesh.data.indices), diagonal: 0 };
  }
  geometries.set(mesh, g);
  return g;
}

/** Material assets' opacity, by the parsed file's value (a rewritten file is judged again). */
const opaqueAssets = new WeakMap<object, boolean>();

/** Whether a renderer drawing `meshes` with material asset `path` (empty: the models' own surfaces) is opaque. */
export function opaqueMaterial(path: string, meshes: readonly ModelMesh[]): boolean {
  if (path) {
    let raw: unknown;
    try {
      raw = Assets.get(path);
    } catch {
      return false;
    }
    if (typeof raw !== "object" || raw === null) return false;
    const known = opaqueAssets.get(raw);
    if (known !== undefined) return known;
    let opaque = false;
    try {
      const { settings } = parseMaterial(raw, path);
      opaque = queueOf(materialAssetSurface(settings)) === "opaque";
    } catch {
      opaque = false;
    }
    opaqueAssets.set(raw, opaque);
    return opaque;
  }
  for (const m of meshes) for (const s of m.surfaces) if (!opaqueSurface(s)) return false;
  return true;
}

/**
 * Whether `path` names a shader graph or a shader asset directly: it may move or cut its surface, so it never occludes
 * ({@link opaqueMaterial}). Told from the path alone, so it holds before the file has loaded.
 */
export function namesGraph(path: string): boolean {
  return isShaderGraphPath(path) || isShaderAssetPath(path);
}

/** Whether a model's own surface is opaque. */
function opaqueSurface(s: SurfaceInfo): boolean {
  // Its opacity below 1 keeps it out even when it says opaque: what shows through it mustn't be hidden.
  // Glass (KHR_materials_transmission, ADR 0764) is blended and shows what is behind it too.
  const glass = (s.physical?.transmission ?? 0) > 0;
  return queueOf(resolveSurface(surfaceRule(s.alphaMode ?? (s.transparent ? "blend" : "opaque")), { alpha: s.opacity, glass })) === "opaque" && s.opacity >= 1;
}

/**
 * The material asset a renderer draws slot `slot`, of the model's surface `surfaceName`, with (empty: that surface
 * itself): the slot's own, else the renderer's, else the one the model's import settings map the surface to
 * (`materialResolution.ts`, `slotSources`). `meshRef` is the renderer's `mesh` (empty: no import settings).
 */
export function slotMaterialPath(materials: readonly string[], material: string, meshRef: string, slot: number, surfaceName: string): string {
  return materials[slot] || material || modelMaterialMap(meshRef)?.[surfaceName] || "";
}

/** The geometries made of some of a mesh's surfaces only, by which ones ({@link opaquePart}'s key). */
const parts = new WeakMap<ModelMesh, Map<string, OccluderGeometry | null>>();

/**
 * What `mesh` occludes with when only the surfaces marked in `opaque` (by `materialIndex`) hide what is behind them:
 * their triangles of the mesh itself. Of more than {@link SELF_OCCLUDER_TRIANGLES}, the largest that many (any of a
 * mesh's own triangles hide only what the mesh hides), or null when those are less than half of the opaque area: a
 * sieve costs the budget and hides next to nothing. Never a cut of its import stand-in, whose triangles may span
 * surfaces and are only proven to stay within the whole mesh. Cached per mesh and choice.
 */
function opaquePart(mesh: ModelMesh, opaque: readonly boolean[]): OccluderGeometry | null {
  let made = parts.get(mesh);
  if (!made) parts.set(mesh, (made = new Map()));
  const key = opaque.join();
  const known = made.get(key);
  if (known !== undefined) return known;
  let g: OccluderGeometry | null = null;
  const data = mesh.data;
  let count = 0;
  for (const s of data?.groups ?? []) if (opaque[s.materialIndex]) count += s.count;
  if (data && count > 0) {
    let indices: Uint32Array | null = new Uint32Array(count);
    let n = 0;
    for (const s of data.groups) {
      if (!opaque[s.materialIndex]) continue;
      indices.set(data.indices.subarray(s.start, s.start + s.count), n);
      n += s.count;
    }
    if (count / 3 > SELF_OCCLUDER_TRIANGLES) indices = largest(data.positions, indices, SELF_OCCLUDER_TRIANGLES);
    if (indices) g = { positions: data.positions, indices, errors: new Float32Array(indices.length / 3), neighbors: edgeNeighbors(indices), diagonal: 0 };
  }
  made.set(key, g);
  return g;
}

/** The `most` largest triangles of `indices`, in their order; null when they are less than half of its area. */
function largest(positions: ArrayLike<number>, indices: Uint32Array, most: number): Uint32Array | null {
  const count = Math.floor(indices.length / 3), areas = new Float64Array(count);
  let all = 0;
  for (let t = 0; t < count; t++) {
    const a = indices[t * 3]! * 3, b = indices[t * 3 + 1]! * 3, c = indices[t * 3 + 2]! * 3;
    const ux = positions[b]! - positions[a]!, uy = positions[b + 1]! - positions[a + 1]!, uz = positions[b + 2]! - positions[a + 2]!;
    const vx = positions[c]! - positions[a]!, vy = positions[c + 1]! - positions[a + 1]!, vz = positions[c + 2]! - positions[a + 2]!;
    all += areas[t] = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  const taken = Array.from(areas.keys()).sort((a, b) => areas[b]! - areas[a]! || a - b).slice(0, most).sort((a, b) => a - b);
  const out = new Uint32Array(taken.length * 3);
  let area = 0;
  taken.forEach((t, i) => {
    area += areas[t]!;
    out.set(indices.subarray(t * 3, t * 3 + 3), i * 3);
  });
  return area > 0 && area * 2 >= all ? out : null;
}

/** What a renderer's meshes occlude with, by its materials ({@link occluderParts}). */
export interface OccluderParts {
  /** The geometries, in the meshes' order; a mesh with none is left out. */
  readonly geometries: readonly OccluderGeometry[];
  /** Whether any of what it draws is opaque. False: `geometries` are the whole meshes', and occlude nothing. */
  readonly opaque: boolean;
}

/**
 * What a renderer drawing `meshes` occludes with: every slot's resolved material decides (C1 of the core frame's
 * reviews). A mesh whose surfaces are all opaque gives its geometry whole; one with a window, a cut-out or glass among
 * them gives its opaque surfaces' triangles ({@link opaquePart}); one with nothing opaque gives none.
 */
export function occluderParts(materials: readonly string[], material: string, meshes: readonly ModelMesh[], meshRef = ""): OccluderParts {
  const opaque = new Map<SurfaceInfo, boolean>();
  materialSlots(meshes).forEach(({ surface }, i) => {
    const path = slotMaterialPath(materials, material, meshRef, i, surface.name);
    opaque.set(surface, path ? opaqueMaterial(path, meshes) : opaqueSurface(surface));
  });
  return partsWhere(meshes, meshes.map((m) => (m.surfaces.length === 0 ? [DEFAULT_SLOT] : m.surfaces).map((s) => opaque.get(s)!)));
}

/** {@link occluderParts} by what each mesh's surfaces are: `opaque[mesh][surface]` (a mesh of none: its default slot). */
function partsWhere(meshes: readonly ModelMesh[], opaque: readonly (readonly boolean[])[]): OccluderParts {
  // a mesh without groups draws its first surface alone
  const flags = meshes.map((m, i) => (m.data?.groups?.length ? opaque[i]! : opaque[i]!.slice(0, 1)));
  const any = flags.some((f) => f.includes(true));
  const geometries: OccluderGeometry[] = [];
  for (let i = 0; i < meshes.length; i++) {
    const g = !any || !flags[i]!.includes(false) ? occluderGeometry(meshes[i]!) : flags[i]!.includes(true) ? opaquePart(meshes[i]!, flags[i]!) : null;
    if (g) geometries.push(g);
  }
  return { geometries, opaque: any };
}

/** What a renderer occludes with ({@link rendererOccluder}). */
export interface RendererOccluder extends OccluderParts {
  /** The model-space box of every mesh it draws (`RendererBounds.local`): min x, y, z, max x, y, z. */
  readonly local: Float32Array;
}

/**
 * What a renderer drawing `meshes` occludes with, as the occlusion pass works it out (`pass.ts`, `occluderFacts` and
 * `RendererBounds.local`): the geometries its materials leave ({@link occluderParts}) and the box of its meshes' bounds.
 * What the render core is told of a renderer (`core/Occluders.ts`, task B25). `meshRef` is the renderer's `mesh`, for
 * the materials its import settings name; without it those count as the model's own surfaces. Allocates: read it when
 * the renderer changes.
 */
export function rendererOccluder(materials: readonly string[], material: string, meshes: readonly ModelMesh[], meshRef = ""): RendererOccluder {
  return { ...occluderParts(materials, material, meshes, meshRef), local: boxOf(meshes) };
}

/**
 * {@link rendererOccluder} for a renderer whose surfaces' materials were resolved already (the core frame's rows, whose
 * script Materials and property overrides no asset path tells of): `opaque[mesh][surface]` says whether that surface
 * is drawn opaque (one entry for a mesh of no surfaces: the default slot's).
 */
export function drawnOccluder(meshes: readonly ModelMesh[], opaque: readonly (readonly boolean[])[]): RendererOccluder {
  return { ...partsWhere(meshes, opaque), local: boxOf(meshes) };
}

/** The model-space box of the meshes' bounds. */
function boxOf(meshes: readonly ModelMesh[]): Float32Array {
  const local = new Float32Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
  for (const mesh of meshes) {
    const b = meshBounds(mesh);
    for (let i = 0; i < 3; i++) {
      if (b[i] < local[i]) local[i] = b[i];
      if (b[i + 3] > local[i + 3]) local[i + 3] = b[i + 3];
    }
  }
  if (meshes.length === 0) local.fill(0);
  return local;
}

/** A renderer's occluder triangles in world space, as the core takes them. */
export interface WorldOccluder {
  /** 9 floats per triangle, in the engine's winding. */
  readonly triangles: Float32Array;
  /** World-space error per triangle, doubled. */
  readonly errors: Float32Array;
  /** Edge neighbours per triangle (edges a→b, b→c, c→a), indices into this list. */
  readonly neighbors: Uint32Array;
  readonly count: number;
}

/** `geometries` transformed by the world matrix at `m[o]` into one list (neighbours rebased per mesh). */
export function worldOccluder(geometries: readonly OccluderGeometry[], m: ArrayLike<number>, o: number): WorldOccluder {
  let count = 0;
  for (const g of geometries) count += g.indices.length / 3;
  const triangles = new Float32Array(count * 9), errors = new Float32Array(count), neighbors = new Uint32Array(count * 3);
  const scale = maxScale(m, o);
  let t = 0;
  for (const g of geometries) {
    const base = t, n = g.indices.length / 3, p = g.positions, idx = g.indices, factor = 2 * g.diagonal * scale;
    for (let i = 0; i < n; i++, t++) {
      for (let k = 0; k < 3; k++) {
        const v = idx[i * 3 + k] * 3, x = p[v], y = p[v + 1], z = p[v + 2];
        triangles[t * 9 + k * 3] = m[o] * x + m[o + 4] * y + m[o + 8] * z + m[o + 12];
        triangles[t * 9 + k * 3 + 1] = m[o + 1] * x + m[o + 5] * y + m[o + 9] * z + m[o + 13];
        triangles[t * 9 + k * 3 + 2] = m[o + 2] * x + m[o + 6] * y + m[o + 10] * z + m[o + 14];
      }
      errors[t] = g.errors[i] * factor;
      for (let k = 0; k < 3; k++) {
        const e = g.neighbors[i * 3 + k];
        neighbors[t * 3 + k] = e === NO_NEIGHBOR ? NO_NEIGHBOR : base + e;
      }
    }
  }
  return { triangles, errors, neighbors, count };
}

