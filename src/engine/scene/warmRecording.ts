/**
 * ADR 0616 §3: a scene's recorded warm-up, `<scene>.warm.json` beside the scene. Editor play mode records the
 * content whose shader variants the warm-up missed (`WarmRecorder`), the editor merges it into the file when play
 * stops, and `warmSet` warms what the file lists on every later load. The items are the ones `warmSet` produces
 * (meshes, skinned meshes, particle effects, world UI), not pipeline state, so the warm-up derives the variants for
 * whatever tier, lights and probes the game has then. Pure: no asset store, no World.
 */
import type { LoadPhase } from "../core/loadProgress";
import { normalizeAssetPath } from "./assetPath";
import type { WarmMesh, WarmSkinnedMesh } from "./warmUp";

/** The file's `format`. */
export const WARM_FILE_FORMAT = "myco.warm@1";

/** A load's phase times in milliseconds (ADR 0616 §1 uses them as the progress weights). */
export type WarmPhases = Partial<Record<LoadPhase, number>>;

/** What a warm file holds. */
export interface WarmFile {
  format: typeof WARM_FILE_FORMAT;
  meshes: WarmMesh[];
  /** Particle effect asset paths. */
  effects: string[];
  worldUI: boolean;
  /** ADR 0816 §4: the skinned meshes SkinnedMeshRenderers drew (the Animation plugin's feature warms them). Absent: none. */
  skinned?: WarmSkinnedMesh[];
  /** The last recorded load's phase times. */
  phases?: WarmPhases;
}

/** What was recorded for one scene: the items missed and the last load's phase times. */
export type WarmRecord = Omit<WarmFile, "format">;

/** One missed item, as the variant report describes a drawn node (ADR 0616 §3). */
export type WarmMiss = { readonly mesh: WarmMesh } | { readonly skinned: WarmSkinnedMesh } | { readonly effect: string } | { readonly worldUI: true };

const PHASES: readonly LoadPhase[] = ["assets", "shaders", "lighting", "frame"];

/**
 * What a warm mesh draws, without `blended` (a blended item covers the plain one): one entry per key. A skinned warm
 * item's key too, among skinned items (`WarmSkinnedMesh`: the same fields, never lightmapped).
 */
export function warmMeshKey(m: Omit<WarmMesh, "blended">): string {
  return `${m.mesh}|${m.material}|${m.materials?.join(",") ?? ""}|${m.castShadows}|${m.receiveShadows}${m.lightmapped ? `|lightmap:${m.lightmapped}${m.lightmapScale ? `x${m.lightmapScale}` : ""}` : ""}`;
}

/** The warm file of the scene at `scene`: `scenes/bay.scene.json` → `scenes/bay.warm.json`. */
export function warmFileOf(scene: string): string {
  const p = normalizeAssetPath(scene);
  return `${p.replace(/(\.scene)?\.json$/, "")}.warm.json`;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A warm mesh read from JSON, or null when it isn't one. */
function readMesh(v: unknown): WarmMesh | null {
  if (!isRecord(v) || typeof v.mesh !== "string" || !v.mesh) return null;
  const slots = Array.isArray(v.materials) ? v.materials.map((s) => (typeof s === "string" ? s : "")) : [];
  return {
    mesh: v.mesh,
    material: typeof v.material === "string" ? v.material : "",
    ...(slots.some(Boolean) ? { materials: slots } : {}),
    castShadows: v.castShadows !== false,
    receiveShadows: v.receiveShadows !== false,
    blended: v.blended === true,
    ...(v.lightmapped === "flat" || v.lightmapped === "directional" ? { lightmapped: v.lightmapped } : {}),
    ...((v.lightmapped === "flat" || v.lightmapped === "directional") && typeof v.lightmapScale === "number" && Number.isFinite(v.lightmapScale) && v.lightmapScale > 0 && v.lightmapScale !== 1
      ? { lightmapScale: v.lightmapScale }
      : {}),
  };
}

/** A skinned warm mesh read from JSON (a warm mesh's fields, without those a skinned draw never has), or null when it isn't one. */
function readSkinned(v: unknown): WarmSkinnedMesh | null {
  const m = readMesh(v);
  return m ? { mesh: m.mesh, material: m.material, ...(m.materials ? { materials: m.materials } : {}), castShadows: m.castShadows, receiveShadows: m.receiveShadows } : null;
}

/** Phase times read from JSON: non-negative numbers under known phase names. */
function readPhases(v: unknown): WarmPhases | undefined {
  if (!isRecord(v)) return undefined;
  const out: WarmPhases = {};
  for (const p of PHASES) if (typeof v[p] === "number" && Number.isFinite(v[p]) && (v[p] as number) >= 0) out[p] = v[p] as number;
  return Object.keys(out).length ? out : undefined;
}

/** A warm file's contents, leniently: entries that aren't items are dropped; null when it isn't a warm file. */
export function readWarmFile(value: unknown): WarmFile | null {
  if (!isRecord(value) || value.format !== WARM_FILE_FORMAT) return null;
  const meshes = Array.isArray(value.meshes) ? value.meshes.map(readMesh).filter((m): m is WarmMesh => m !== null) : [];
  const effects = Array.isArray(value.effects) ? value.effects.filter((e): e is string => typeof e === "string" && e !== "") : [];
  const skinned = Array.isArray(value.skinned) ? value.skinned.map(readSkinned).filter((m): m is WarmSkinnedMesh => m !== null) : [];
  const phases = readPhases(value.phases);
  return { format: WARM_FILE_FORMAT, meshes, effects, worldUI: value.worldUI === true, ...(skinned.length ? { skinned } : {}), ...(phases ? { phases } : {}) };
}

/** The project file a reference needs, or null for what's always there (built-in meshes and materials, none). */
function fileOf(ref: string): string | null {
  if (!ref || ref.startsWith("builtin:")) return null;
  const p = normalizeAssetPath(ref);
  const hash = p.indexOf("#");
  return hash >= 0 ? p.slice(0, hash) : p;
}

/** Whether every file a warm mesh (or skinned mesh) draws with exists. */
function meshExists(m: WarmSkinnedMesh, exists: (file: string) => boolean): boolean {
  return [m.mesh, m.material, ...(m.materials ?? [])].every((ref) => {
    const file = fileOf(ref);
    return file === null || exists(file);
  });
}

/**
 * `recorded` merged into `previous` (null: no file yet): meshes deduped by `warmMeshKey` (a blended one covering the
 * plain one), skinned meshes by the same key, effects deduped, world UI kept once seen, the recorded phase times
 * replacing the old ones. Items whose files no longer exist (`exists`, given project paths) are dropped, old ones
 * included.
 */
export function mergeWarmFile(previous: WarmFile | null, recorded: WarmRecord, exists: (file: string) => boolean): WarmFile {
  const meshes = new Map<string, WarmMesh>();
  for (const m of [...(previous?.meshes ?? []), ...recorded.meshes]) {
    if (!meshExists(m, exists)) continue;
    const key = warmMeshKey(m);
    const had = meshes.get(key);
    if (!had || (m.blended && !had.blended)) meshes.set(key, m);
  }
  const skinned = new Map<string, WarmSkinnedMesh>();
  for (const m of [...(previous?.skinned ?? []), ...(recorded.skinned ?? [])]) {
    if (meshExists(m, exists) && !skinned.has(warmMeshKey(m))) skinned.set(warmMeshKey(m), m);
  }
  const effects = [...new Set([...(previous?.effects ?? []), ...recorded.effects].map(normalizeAssetPath))].filter((e) => exists(e));
  const phases = recorded.phases ?? previous?.phases;
  return {
    format: WARM_FILE_FORMAT,
    meshes: [...meshes.values()],
    effects,
    worldUI: !!previous?.worldUI || recorded.worldUI,
    ...(skinned.size ? { skinned: [...skinned.values()] } : {}),
    ...(phases ? { phases } : {}),
  };
}
