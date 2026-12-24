// The seam station's pure parts (SeamStation.ts): where on the path it measures, how its passes and blocks are laid out, which
// frames are usable, and how a frame's pass times are summed. No engine, no page: src/engine/tests/nightcitySeamPlan.test.ts
// drives them directly.
//
// The schedule is coreSchedule.ts's, with the sides `off` (slot 0: `Graphics.renderCore.cascades` false) and `on` (slot 1:
// true; under `arms=aa` it is false too, the A/A run). A pass of the placement is a whole number of PAIRED UNITS: two
// adjacent blocks, one a side, in either order. A unit is the pairing the report's differences are taken over (on - off
// inside one unit, the two blocks a few hundred milliseconds apart, so the machine's state is shared).
import { planFrame, type FrameSlotPlan, type PassPlan, type Slot } from "./coreSchedule";

/**
 * Where on the bench path the seam is measured: the boulevard and the wet street, path fractions 0.05 to 0.30 (frames 90 to
 * 540 of 1,800; BenchPath.ts and capture.mjs's own names for them: the capture list's frames 150 and 450). The main light's
 * cascades cover the street canyon there and its casters are the thin-instanced facades, lamps, signs and parked cars;
 * the 250 skinned walkers are in the same view and stay Babylon's (ruling R48), so the saving read here is the thin
 * batches' share. The camera moves, which keeps the cascade cache's moving casters and re-fits real (a still camera would
 * measure a cache that redraws nothing). Chosen from the bench's existing placements, not measured: the report carries the
 * frames' draw calls and triangles so a reader can see how full the cascades were.
 */
export const SEAM_WINDOW = { from: 0.05, to: 0.3 } as const;

/** The placement's still view for the picture capture: the window's middle (the boulevard, as the capture list's frame 450 of 1,800 is the wet street). */
export const CAPTURE_T = (SEAM_WINDOW.from + SEAM_WINDOW.to) / 2;

/** Frames a quiet run (no shader and no pipeline made) must last before the warm-up counts as settled. */
export const QUIET_FRAMES = 60;

/** Shadow passes in `Graphics.frameStats.passMs`: a task or kernel name with `shadow` or `cascade` in it (the cascades' task, the shadow generators, `virtualShadows…`). */
const SHADOW_PASS = /shadow|cascade/i;

/**
 * The frames of one pass of the placement: the window's share of the path's `frames`, rounded up to whole units (two
 * blocks), at least one unit. The camera moves at the same speed along the path as in the core station.
 */
export function passFrames(frames: number, block: number): number {
  const unit = 2 * block;
  const share = frames * (SEAM_WINDOW.to - SEAM_WINDOW.from);
  return Math.max(1, Math.ceil(share / unit)) * unit;
}

/** The path fraction the camera is at on frame `i` of a pass of `frames` frames: the window, once through. */
export function pathFraction(i: number, frames: number): number {
  return SEAM_WINDOW.from + ((SEAM_WINDOW.to - SEAM_WINDOW.from) * i) / Math.max(1, frames - 1);
}

/** What the station does on one frame: the core station's plan plus the path fraction and the paired unit. */
export interface SeamFramePlan extends FrameSlotPlan {
  /** The path fraction (0..1) the camera is at. */
  readonly t: number;
  /** The paired unit within the run's measured part (two adjacent blocks of one pass), or -1 in a cold pass. */
  readonly unit: number;
}

/** The plan for frame `frame` of the run (0-based, cold passes first); `plan.frames` is a pass's frames (`passFrames`). */
export function planSeamFrame(frame: number, plan: PassPlan): SeamFramePlan {
  const base = planFrame(frame, plan);
  const unitsPerPass = plan.frames / (2 * plan.block);
  return { ...base, t: pathFraction(base.i, plan.frames), unit: base.measured ? base.pair * unitsPerPass + Math.floor(base.i / (2 * plan.block)) : -1 };
}

/** Which side a slot is: 0 `off`, 1 `on`. */
export const SIDES = ["off", "on"] as const;
export type Side = (typeof SIDES)[number];
export function sideOf(slot: Slot): Side {
  return SIDES[slot];
}

/** Whether a frame is usable: no shader program and no pipeline was made in it (each stalls the frame, and a not-ready core pass would show as one). */
export function usableFrame(stats: { readonly shadersMade: number; readonly pipelinesMade: number }): boolean {
  return stats.shadersMade === 0 && stats.pipelinesMade === 0;
}

/** The length of the quiet run after a frame that made `compiles` programs and pipelines, given the run before it. */
export function quietRun(before: number, compiles: number): number {
  return compiles === 0 ? before + 1 : 0;
}

/** Whether a frame's `passMs` name is a shadow pass. */
export function isShadowPass(name: string): boolean {
  return SHADOW_PASS.test(name);
}

/** The GPU time of the frame's shadow passes and of all its passes (ms), or NaN for both where `passMs` is null. */
export function passTotals(passMs: Readonly<Record<string, number>> | null): { readonly shadow: number; readonly total: number } {
  if (!passMs) return { shadow: Number.NaN, total: Number.NaN };
  let shadow = 0,
    total = 0;
  for (const name in passMs) {
    const ms = passMs[name]!;
    if (!Number.isFinite(ms)) continue;
    total += ms;
    if (isShadowPass(name)) shadow += ms;
  }
  return { shadow, total };
}
