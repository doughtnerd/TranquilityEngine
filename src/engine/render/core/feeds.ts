/**
 * The render core's feeds (ADR 0827, ADR 0829; seam S4 of the proof's plan): what the renderer's adapter gives the
 * core each frame and takes from it. A feed is the adapter's side of one part of the proof. It lives beside the code
 * it serves (`render/babylon/`), and the core's host (`CoreHost.ts`) runs it; nothing here knows the renderer.
 *
 * **Types only.** This file has no code: the adapter imports it while every switch of `Graphics.renderCore` is off,
 * and nothing of the core is then in the product. A host is made with the list of feeds it runs
 * (`CoreHost.create(feeds)`); who keeps that list is the adapter's business (`render/babylon/coreFeeds.ts`).
 *
 * **A frame.** The host runs the feeds of its list every frame, in the list's order:
 *
 * 1. `prepare`, before `frame_begin`: the feed raises the capacities and the counts its rows need this frame.
 * 2. `write`, between `frame_begin` and `plan`: the feed writes its rows. Views are current here and stay so until
 *    the feed calls something on the core's may-grow list.
 * 3. `apply`, after `plan`: the feed reads the core's lists (`CoreHost.batchRanges` and the others) and the results
 *    ring (`CoreHost.readResults`). They hold until the next call on the may-grow list, which the next frame's
 *    `frame_begin` is.
 *
 * A frame the core refused (ruling R35) runs `prepare` only: nothing is written and nothing is applied, so the feed
 * keeps what it had queued for the next frame. `detach` is called when the host goes (the switch was turned off, the
 * renderer was disposed): every handle and view the feed took from it is then dead.
 *
 * A feed with a `part` runs only while that part's switch (`flags.ts`) is on. Internal: never part of the public API.
 */
import type { CoreHost, FrameCapacities, FrameInputs, PlanResult } from "./CoreHost";
import type { RenderCoreSwitches } from "./flags";

/**
 * A part of Babylon's frame the core can take over: a field of `Graphics.renderCore` but `frame` and `worker`: `frame` hands the core
 * the whole frame and runs no feed (ADR 0834; `frame/CoreSurface.ts`), and `worker` only says where that frame runs.
 */
export type CorePart = Exclude<keyof RenderCoreSwitches, "frame" | "worker">;

/** One feed: see the file's header for when each method runs. */
export interface CoreFeed {
  /** The switch this feed runs under; `null`: whenever the core runs (the scene's own rows, the frame's views). */
  readonly part: CorePart | null;
  /**
   * Optional: loads the code the feed runs with, for a feed whose owner is in the product while every switch is off
   * and keeps that code out of it. `CoreHost.create` awaits it for the feeds in its list by then; a feed that joins
   * later loads itself and does nothing until it has.
   */
  load?(): Promise<void>;
  /** Before `frame_begin`: raise (never lower) the capacities and counts this feed needs this frame. */
  prepare(host: CoreHost, capacities: FrameCapacities, settings: FrameInputs): void;
  /** Between `frame_begin` and `plan`: write this feed's rows. */
  write(host: CoreHost): void;
  /** After `plan`, for a frame that was not refused: read the core's lists. */
  apply(host: CoreHost, summary: PlanResult): void;
  /** The host is gone: forget its handles and views. */
  detach(host: CoreHost): void;
}

/**
 * Extraction (task P5): uploads each batch's instance buffers from the core's pass ranges and instance streams in
 * place of the adapter's own lists. The frame's view rows, pass rows and view inputs are already written by the time
 * it runs (`render/babylon/coreViewRows.ts`).
 */
export interface BatchFeed extends CoreFeed {
  readonly part: "extraction";
}

/** The caster feed (task P4c): fills the virtual shadow maps' caster table from the core's caster rows and moved list. */
export interface CasterFeed extends CoreFeed {
  readonly part: "casterFeed";
}

/**
 * The cascades (task P7b): writes the frame's cascade views and their passes, imports the cascades' textures at the
 * seam and has the core draw them.
 */
export interface CascadeFeed extends CoreFeed {
  readonly part: "cascades";
}

/**
 * The depth group (layout revision 7; `api-and-models.md` section 4.5, "What changes for the host", revision 7; tasks
 * C2, C7a, C17): `render/babylon/coreDepthGroup.ts`, which replaces the cascades' two seams. In `write` it writes the
 * pass rows of kinds 2 to 6 (`group` `GROUP_DEPTH`) and the shadow view rows of the local lights, with the matrices of
 * Babylon's generators this frame; then, at the one task placed before the first shadow task, {@link execute} fills
 * `leave` by chain, calls `CoreHost.executeGroup(GROUP_DEPTH, leave)` through `runSeam`, reads `done`, and tells
 * Babylon's shadow tasks which passes are theirs to draw whole after the group. It runs under the cascades' switch
 * until a switch of its own is added (`flags.ts`).
 */
export interface DepthGroupFeed extends CoreFeed {
  readonly part: "cascades";
  /** The frame-graph task before the first shadow task, after `apply`: the group call and what it leaves to Babylon. */
  execute(host: CoreHost): void;
}
