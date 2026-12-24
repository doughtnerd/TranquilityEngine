// The core station's pass and arm schedule (CoreStation.ts), a pure calculation of the frame index: which pass of the path
// a frame belongs to, which arm draws it, and whether it is sampled. Kept apart so its tests drive it directly.
//
// The run is `cold` whole passes (drawn exactly as a measured pass, recorded by nobody) and then `pairs` measured passes.
// A pass's starting arm follows its place among the measured passes: measured pass k starts on `ts` (slot 0) when k is
// even and on `core` (slot 1) when it is odd, so the cold passes before pass 0 continue the same alternation backwards
// (the last cold pass starts on `core`), and the state pass 0 starts from is the state any later pass starts from.

/** An arm's slot: 0 is `ts` (the report's `slots.ts`), 1 is `core`. */
export type Slot = 0 | 1;

export interface PassPlan {
  /** Passes of the path to run before the measured ones, recording nothing. */
  readonly cold: number;
  /** Measured passes. */
  readonly pairs: number;
  /** The path's frames in a pass. */
  readonly frames: number;
  /** Frames an arm holds before the sides swap. */
  readonly block: number;
  /** Frames discarded after each swap and after a pass's jump back to the path's start. */
  readonly settle: number;
}

/** What the station does on one frame of the run. */
export interface FrameSlotPlan {
  /** Frame within the pass (the path's position is `i / (frames - 1)`). */
  readonly i: number;
  /** The slot that draws the frame. */
  readonly slot: Slot;
  /** Whether the frame belongs to a measured pass. */
  readonly measured: boolean;
  /** The measured pass's index (0 is the first measured pass); -1 in a cold pass. */
  readonly pair: number;
  /** Whether the frame's stats are recorded: measured, and past the settle frames after a swap. */
  readonly sampled: boolean;
}

/** The slot that draws frame `i` of pass `pair` (a cold pass has a negative `pair`, counting back from the first measured pass). */
export function armOf(i: number, pair: number, block: number): Slot {
  return (((Math.floor(i / block) + pair) % 2) + 2) % 2 === 0 ? 0 : 1;
}

/** Every frame of the run, cold passes included: `totalFrames(plan)` of them. */
export function totalFrames(plan: Pick<PassPlan, "cold" | "pairs" | "frames">): number {
  return (plan.cold + plan.pairs) * plan.frames;
}

/** The plan for frame `frame` (0-based over the whole run, cold passes first). */
export function planFrame(frame: number, plan: PassPlan): FrameSlotPlan {
  const pass = Math.floor(frame / plan.frames);
  const i = frame % plan.frames;
  const pair = pass - plan.cold;
  const measured = pair >= 0;
  return { i, slot: armOf(i, pair, plan.block), measured, pair: measured ? pair : -1, sampled: measured && i % plan.block >= plan.settle };
}
