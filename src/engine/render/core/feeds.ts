/**
 * The render core's feeds (ADR 0827, ADR 0829; seam S4 of the proof's plan): what the renderer's adapter gives the
 * core each frame and takes from it. A feed is the adapter's side of one part of the proof. It lives beside the code
 * it serves (`render/babylon/`), and the core's host (`CoreHost.ts`) runs it; nothing here knows the renderer.
 *
 * **How a feed meets the host.** A feed is offered for an *owner* (the renderer's scene: any object the feed and the
 * host's maker both hold) with {@link offerFeed}, at any time, whether a host exists or not. Offering loads nothing.
 * The host of that owner runs the offered feeds every frame, in the order they were offered:
 *
 * 1. `prepare`, before `frame_begin`: the feed raises the capacities and the counts its rows need this frame.
 * 2. `write`, between `frame_begin` and `plan`: the feed writes its rows. Views are current here and stay so until
 *    the feed calls something on the core's may-grow list.
 * 3. `apply`, after `plan`: the feed reads the core's lists (`CoreHost.batchRanges` and the others). They hold until
 *    the next `frame_begin`.
 *
 * A frame the core refused (ruling R35) runs `prepare` only: nothing is written and nothing is applied, so the feed
 * keeps what it had queued for the next frame. `detach` is called when the host goes (the switch was turned off, the
 * renderer was disposed): every handle and view the feed took from it is then dead.
 *
 * A feed with a `part` runs only while that part's switch (`flags.ts`) is on. Internal: never part of the public API.
 */
import type { CoreHost, FrameCapacities, FrameInputs, PlanResult } from "./CoreHost";
import type { RenderCoreSwitches } from "./flags";

/** A part of the frame the core can take over: a field of `Graphics.renderCore`. */
export type CorePart = keyof RenderCoreSwitches;

/** One feed: see the file's header for when each method runs. */
export interface CoreFeed {
  /** The switch this feed runs under; `null`: whenever the core runs (the scene's own rows). */
  readonly part: CorePart | null;
  /**
   * Optional: loads the code the feed runs with, for a feed whose owner is in the product while every switch is off
   * and keeps that code out of it. `CoreHost.create` awaits it for the feeds offered by then; a feed offered later
   * loads itself and does nothing until it has.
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
 * Extraction (task P5): writes the frame's view rows, pass rows and view inputs, and uploads each batch's instance
 * buffers from the core's pass ranges and instance streams in place of the adapter's own lists.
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

/** By owner, weakly: a feed that is never taken back goes with its owner. */
const offered = new WeakMap<object, CoreFeed[]>();
const NONE: readonly CoreFeed[] = [];

/** Offers `feed` to the host of `owner`, now or whenever there is one. Returns the call that takes it back. */
export function offerFeed(owner: object, feed: CoreFeed): () => void {
  let feeds = offered.get(owner);
  if (!feeds) offered.set(owner, (feeds = []));
  feeds.push(feed);
  return () => {
    const list = offered.get(owner);
    const at = list ? list.indexOf(feed) : -1;
    if (at < 0) return;
    list!.splice(at, 1);
    if (!list!.length) offered.delete(owner);
  };
}

/** The feeds offered for `owner`, in the order they were offered. Not a copy: don't keep it. */
export function feedsOf(owner: object): readonly CoreFeed[] {
  return offered.get(owner) ?? NONE;
}

/** What a part's task is called in the proof's plan. */
const TASK: Record<CorePart, string> = { extraction: "P5", casterFeed: "P4c", cascades: "P7b" };
const WHAT: Record<CorePart, string> = {
  extraction: "the core plans the frame's lists and nothing draws from them",
  casterFeed: "the virtual shadow maps keep their own caster table",
  cascades: "the renderer draws the cascades itself",
};

/** A feed that is not built: it says so once when its switch is on, and does nothing. */
class NotBuilt<P extends CorePart> implements CoreFeed {
  private said = false;
  constructor(readonly part: P) {}
  prepare(): void {
    if (this.said) return;
    this.said = true;
    console.warn(`[myco] Graphics.renderCore.${this.part} is on and its feed is not built (task ${TASK[this.part]}): ${WHAT[this.part]}.`);
  }
  write(): void {}
  apply(): void {}
  detach(): void {}
}

/** What the host runs for a part whose switch is on while no feed of that part is offered. */
export const batchFeedStub: BatchFeed = new NotBuilt("extraction");
export const casterFeedStub: CasterFeed = new NotBuilt("casterFeed");
export const cascadeFeedStub: CascadeFeed = new NotBuilt("cascades");

/** The stub of each part. */
export const FEED_STUBS: { readonly [P in CorePart]: CoreFeed } = { extraction: batchFeedStub, casterFeed: casterFeedStub, cascades: cascadeFeedStub };
