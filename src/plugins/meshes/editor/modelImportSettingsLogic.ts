// The model import panel's LOD section as pure state (ADR 0542 §1, §7): the draft's `lod` edited as the rows change,
// and what the loaded model reports about each level it generated; the impostor and cluster (ADR 0781 §1) switches.
import { DEFAULT_IMPOSTOR_SETTINGS, DEFAULT_LOD_SETTINGS, IMPOSTOR_FRAMES_MAX, IMPOSTOR_FRAMES_MIN, IMPOSTOR_RESOLUTION_MAX, IMPOSTOR_RESOLUTION_MIN, type ImpostorSettings, type LodLevelSettings, type LodSettings } from "../../../engine/scene/lod/types";
import type { ModelMesh } from "../../../engine/scene/models";
import { CLUSTER_MAX_ERROR_MAX, CLUSTER_MAX_ERROR_MIN, CLUSTER_MIN_TRIANGLES_MAX, CLUSTER_MIN_TRIANGLES_MIN, DEFAULT_CLUSTER_SETTINGS, type ClusterSettings } from "../../../engine/scene/clusters/types";
import { clusterIneligibility, type ClusterIneligibility } from "../../../engine/models/meshClusters";
import { DEFAULT_DISTANCE_FIELD, DISTANCE_FIELD_RESOLUTION_MAX, DISTANCE_FIELD_RESOLUTION_MIN, type DistanceFieldBuild, type DistanceFieldSetting } from "../../../engine/scene/distanceField/types";

/** Levels a model can have beyond LOD0 in the panel (ADR 0542 §1: add and remove up to four). */
export const MAX_LOD_LEVELS = 4;
/** A mesh at least this big gets the "Generate LODs" hint (ADR 0542 §1). */
export const SUGGEST_LOD_TRIANGLES = 2000;
/** A level that reached more than this many times its target ratio stopped short. */
export const SHORT_FACTOR = 1.2;

const MIN_RATIO = 0.01;
const round = (n: number, digits = 4) => Math.round(n * 10 ** digits) / 10 ** digits;

/** The switch: off is no levels (`lod: null`), on is the defaults. */
export function setGenerate(lod: LodSettings | null, on: boolean): LodSettings | null {
  if (!on) return null;
  return lod ?? { ...DEFAULT_LOD_SETTINGS, levels: DEFAULT_LOD_SETTINGS.levels.map((l) => ({ ...l })) };
}

/**
 * Ratios must lie in [0.01, 1) and fall level by level (the sidecar drops a level that doesn't); errors must be ≥ 0.
 * Each level keeps 0.01 of room for every level after it, so a level set to the bottom still leaves the next ones
 * below it.
 */
function normalize(levels: readonly LodLevelSettings[]): LodLevelSettings[] {
  const out: LodLevelSettings[] = [];
  for (const l of levels) {
    const ceiling = out.length ? out[out.length - 1].ratio - MIN_RATIO : 0.99;
    const floor = MIN_RATIO * (levels.length - out.length);
    const ratio = Math.max(floor, Math.min(Number.isFinite(l.ratio) ? l.ratio : 0.5, ceiling));
    const error = Number.isFinite(l.error) && l.error >= 0 ? l.error : 0;
    out.push({ ratio: round(ratio), error: round(error, 6) });
  }
  return out;
}

/** Change one level's ratio or error. The levels after it are pulled down if it now sits below them. */
export function editLevel(lod: LodSettings, index: number, change: Partial<LodLevelSettings>): LodSettings {
  if (index < 0 || index >= lod.levels.length) return lod;
  return { ...lod, levels: normalize(lod.levels.map((l, i) => (i === index ? { ...l, ...change } : l))) };
}

/** Whether another level can be added (at most four, and the last must leave room below it). */
export const canAddLevel = (lod: LodSettings): boolean => lod.levels.length < MAX_LOD_LEVELS && (lod.levels.at(-1)?.ratio ?? 1) > 2 * MIN_RATIO;

/** A new last level: half the last one's triangles, twice its error. */
export function addLevel(lod: LodSettings): LodSettings {
  if (!canAddLevel(lod)) return lod;
  const last = lod.levels.at(-1);
  const next = last ? { ratio: Math.max(MIN_RATIO, last.ratio / 2), error: Math.max(last.error * 2, 0.005) } : { ratio: 0.5, error: 0.01 };
  return { ...lod, levels: normalize([...lod.levels, next]) };
}

/** Remove a level; the last one stays (turn the switch off for none). */
export function removeLevel(lod: LodSettings, index: number): LodSettings {
  if (lod.levels.length <= 1 || index < 0 || index >= lod.levels.length) return lod;
  return { ...lod, levels: lod.levels.filter((_, i) => i !== index) };
}

/** A pixel-error value from the field: positive, else unchanged. */
export const setPixelError = (lod: LodSettings, value: number): LodSettings => (Number.isFinite(value) && value > 0 ? { ...lod, pixelError: value } : lod);

/** Triangles in a model's meshes at LOD0. */
export function modelTriangles(meshes: readonly ModelMesh[]): number {
  let n = 0;
  for (const m of meshes) n += m.lods ? m.lods.levels[0].triangles : m.data.indices.length / 3;
  return n;
}

/** Whether to hint at "Generate LODs": the switch is off and the model is big enough to gain from it. */
export const suggestsLods = (lod: LodSettings | null, triangles: number): boolean => lod === null && triangles >= SUGGEST_LOD_TRIANGLES;

/** What one generated level reached, summed over the model's meshes. */
export interface LevelReport {
  readonly level: number;
  /** The settings' target ratio for it. */
  readonly target: number;
  /** Triangles over LOD0's, as reached. */
  readonly reached: number;
  readonly triangles: number;
  /** The worst measured error over the meshes, as a fraction of the diagonal. */
  readonly error: number;
  /** Stopped short of its target: it reached more than `SHORT_FACTOR` times the target ratio. */
  readonly short: boolean;
}

/**
 * The generated levels of the loaded model against `lod`'s targets, or null when it has none. A mesh with fewer levels
 * than another counts its last at the deeper ones, as an `LODGroup` draws it.
 */
export function levelReports(meshes: readonly ModelMesh[], lod: LodSettings): LevelReport[] | null {
  const withLods = meshes.filter((m) => m.lods && m.lods.levels.length > 1);
  if (withLods.length === 0) return null;
  const count = Math.max(...withLods.map((m) => m.lods!.levels.length));
  const base = withLods.reduce((n, m) => n + m.lods!.levels[0].triangles, 0);
  const out: LevelReport[] = [];
  for (let i = 1; i < count; i++) {
    let triangles = 0, error = 0;
    for (const m of withLods) {
      const l = m.lods!.levels[Math.min(i, m.lods!.levels.length - 1)];
      triangles += l.triangles;
      error = Math.max(error, l.error);
    }
    const target = lod.levels[i - 1]?.ratio ?? 0;
    const reached = base > 0 ? triangles / base : 0;
    out.push({ level: i, target, reached, triangles, error, short: target > 0 && reached > target * SHORT_FACTOR });
  }
  return out;
}

/** The warning under the level list when any level stopped short, or null. */
export function shortWarning(reports: readonly LevelReport[] | null, lod: LodSettings): string | null {
  const short = reports?.filter((r) => r.short);
  if (!short?.length) return null;
  const which = short.map((r) => `LOD${r.level}`).join(", ");
  const hint = lod.permissive ? "Raise the error limit or lower the target." : "For a hard-edged mesh, turn on Permissive; otherwise raise the error limit.";
  return `${which} stopped short of the target. ${hint}`;
}

/** ADR 0770: the impostor settings with "Generate impostor" turned on (the defaults) or off (null). */
export function setImpostor(current: ImpostorSettings | null, on: boolean): ImpostorSettings | null {
  return on ? (current ?? { ...DEFAULT_IMPOSTOR_SETTINGS }) : null;
}

/** The impostor settings with `change` applied, frames and resolution kept whole and in range. */
export function editImpostor(current: ImpostorSettings, change: Partial<ImpostorSettings>): ImpostorSettings {
  const whole = (v: number | undefined, lo: number, hi: number, fallback: number) => (v !== undefined && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback);
  return {
    layout: change.layout ?? current.layout,
    frames: whole(change.frames, IMPOSTOR_FRAMES_MIN, IMPOSTOR_FRAMES_MAX, current.frames),
    resolution: whole(change.resolution, IMPOSTOR_RESOLUTION_MIN, IMPOSTOR_RESOLUTION_MAX, current.resolution),
  };
}

/** ADR 0781 §1: the draft's `clusters` and `lod` together, as the Clusters switch changes them. */
export interface ClusterDraft {
  readonly clusters: ClusterSettings | null;
  readonly lod: LodSettings | null;
}

/**
 * The Clusters switch: on fills in the defaults and turns `lod` on with it (the classic levels are the fallback, ADR 0781
 * §1 and §7); off removes `clusters` and leaves `lod` as it is.
 */
export function setClusters(draft: ClusterDraft, on: boolean): ClusterDraft {
  if (!on) return { clusters: null, lod: draft.lod };
  return { clusters: draft.clusters ?? { ...DEFAULT_CLUSTER_SETTINGS }, lod: setGenerate(draft.lod, true) };
}

/** The cluster settings with `change` applied: `maxError` kept in 0–1, `minTriangles` whole and in range. */
export function editClusters(current: ClusterSettings, change: Partial<ClusterSettings>): ClusterSettings {
  const ok = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v);
  return {
    maxError: ok(change.maxError) ? Math.min(CLUSTER_MAX_ERROR_MAX, Math.max(CLUSTER_MAX_ERROR_MIN, change.maxError)) : current.maxError,
    attributes: change.attributes ?? current.attributes,
    minTriangles: ok(change.minTriangles) ? Math.min(CLUSTER_MIN_TRIANGLES_MAX, Math.max(CLUSTER_MIN_TRIANGLES_MIN, Math.round(change.minTriangles))) : current.minTriangles,
  };
}

const INELIGIBLE: Readonly<Record<ClusterIneligibility, string>> = {
  skinned: "is skinned",
  morphs: "has morph targets",
  blended: "has a blended or transmissive surface",
};

/** One mesh that can't be a cluster mesh, and why (ADR 0781 §1, "What qualifies"). */
export interface ClusterProblem {
  readonly mesh: string;
  readonly reason: ClusterIneligibility;
  /** The line the panel shows. */
  readonly text: string;
}

/** The loaded model's meshes that can't be cluster meshes: they stay classic whatever the switch says. */
export function clusterProblems(meshes: readonly ModelMesh[]): ClusterProblem[] {
  const out: ClusterProblem[] = [];
  for (const m of meshes) {
    if (m.data.indices.length < 3) continue;
    const reason = clusterIneligibility(m);
    if (reason) out.push({ mesh: m.name, reason, text: `${m.name} ${INELIGIBLE[reason]}: it stays classic.` });
  }
  return out;
}

/**
 * The "Distance field" rows (ADR 0784 §1) as state: `on` false is `"off"`, true the defaults (or the build it had);
 * `resolution` whole and kept in range; `twoSided` as given.
 */
export function editDistanceField(current: DistanceFieldSetting, change: { readonly on?: boolean } & Partial<DistanceFieldBuild>): DistanceFieldSetting {
  if (change.on === false) return "off";
  const base = current === "off" ? DEFAULT_DISTANCE_FIELD : current;
  const resolution = change.resolution !== undefined && Number.isFinite(change.resolution) ? Math.min(DISTANCE_FIELD_RESOLUTION_MAX, Math.max(DISTANCE_FIELD_RESOLUTION_MIN, Math.round(change.resolution))) : base.resolution;
  const twoSided = change.twoSided ?? base.twoSided;
  return resolution === DEFAULT_DISTANCE_FIELD.resolution && twoSided === DEFAULT_DISTANCE_FIELD.twoSided ? DEFAULT_DISTANCE_FIELD : { resolution, twoSided };
}
