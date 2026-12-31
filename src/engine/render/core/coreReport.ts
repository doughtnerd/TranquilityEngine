/**
 * @internal What a core says of its last frame for the project's tools (ruling R156): the counters of the object kinds
 * and of what it holds, and where the last plan's CPU time went. In a surface's diagnostics, under these names:
 * `features.coreFrame` where the core is on the page (`frame/CoreSurface.ts`), `features.coreWorker` where it is in a
 * worker (`worker/WorkerSurface.ts`, from each `framed`). For the tools under `tools/`, never a Playwright spec.
 *
 * Made when a surface's diagnostics are asked for, never in a frame. Imports types alone: both surfaces load it with
 * their own code, before any of the core's.
 */
import type { DrawnCounter } from "./Results";

/**
 * The plan's stages by name, in the order of the core's `Stage` (`render-core`'s `frame.rs`), which is the order of
 * `PlanResult.stageUs`: the first six are `PlanSummary.stage_us`, the others `stage_us_more`.
 */
export const PLAN_STAGES = ["log", "bounds", "cull", "lists", "streams", "casters", "occlusion", "lod", "lights", "skin", "gpu", "pipeline"] as const;

export type PlanStage = (typeof PLAN_STAGES)[number];

/** `Results.ts`' counters of what the last frame drew (one the GPU counts is a few frames late), and what the core holds now. */
export type CoreCounters = Readonly<Record<DrawnCounter | "meshesHeld" | "texturesLive", number>>;

export interface CoreReport {
  readonly counters: CoreCounters;
  /** Whole microseconds of each stage of the last plan. */
  readonly stagesUs: Readonly<Record<PlanStage, number>>;
  /** The cascade planner's whole microseconds of the last plan, in no stage's. */
  readonly passUs: number;
}

/** The report of `from`'s counters and a plan's times (`stageUs` in {@link PLAN_STAGES}' order): objects of its own. */
export function coreReport(from: CoreCounters, stageUs: ArrayLike<number>, passUs: number): CoreReport {
  const stagesUs = {} as Record<PlanStage, number>;
  for (let i = 0; i < PLAN_STAGES.length; i++) stagesUs[PLAN_STAGES[i]!] = stageUs[i]!;
  return {
    counters: {
      gpuCulledInstances: from.gpuCulledInstances,
      indirectDraws: from.indirectDraws,
      skinnedVertices: from.skinnedVertices,
      terrainPatches: from.terrainPatches,
      terrainTiles: from.terrainTiles,
      clusterShadowInstances: from.clusterShadowInstances,
      clusterShadowLayers: from.clusterShadowLayers,
      environmentSettled: from.environmentSettled,
      probeCapture: from.probeCapture,
      meshesHeld: from.meshesHeld,
      texturesLive: from.texturesLive,
    },
    stagesUs,
    passUs,
  };
}
