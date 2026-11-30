/**
 * ADR 0614: how far a scene load has come, from its first asset to the first frame after the swap that compiled
 * nothing. `SceneManager.load`'s `onProgress` and `WorldHandle.loadProgress` report it.
 */

/** A load's phases, in order (ADR 0614 §1). */
export type LoadPhase = "assets" | "shaders" | "lighting" | "frame";

/** How far a load has come. */
export interface LoadProgress {
  /** 0..1 over the whole load, its phases weighted. */
  readonly progress: number;
  /** The phase in progress. */
  readonly phase: LoadPhase;
  /** Units done in this phase (files, pipelines, captures). */
  readonly done: number;
  /** Units in this phase. */
  readonly total: number;
}

/** `onProgress`'s shape: the overall fraction first, so one-argument callbacks keep working. */
export type LoadProgressCallback = (progress: number, detail: LoadProgress) => void;
