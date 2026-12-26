/**
 * @internal The core frame in a worker (ADR 0834 decision 7; task W1, `docs/design/0827-render-core/core-frame.md`
 * "The worker (w), from f1"): the messages between the page (`WorkerSurface.ts`) and the worker (`coreWorker.ts`,
 * whose logic is `WorkerCore.ts`). Types and the checks of what arrives; nothing here loads the core.
 *
 * **The order of a worker's life:**
 *
 * 1. page → `start`: the worker loads the core's module, makes its GPU device (`gpu/DeviceOwner.ts`, in the worker)
 *    and the core, and attaches the one to the other.
 * 2. worker → `ready` (with the protocol it speaks) or `failed`. Until `ready` the page's canvas is still the page's,
 *    so a worker that cannot start leaves the page free to draw the core frame itself (the surface's fallback).
 * 3. page → `canvas`: the canvas, transferred as an `OffscreenCanvas`, with its drawing-buffer size. The worker
 *    attaches it as the core's present surface and sizes it.
 * 4. worker → `presenting` or `failed` (a canvas transferred cannot come back: from here a failure is a restart, below).
 * 5. page → `frame`, once a frame of the page that has room (the pacing rule, `pacing.ts`): a packet of the frame's
 *    rows (below), its id and the drawing-buffer size the page built it for. The worker draws one a
 *    `requestAnimationFrame` of its own, in order, sized to the frame's own size first (`WorkerCore.ts`), and answers
 *    `framed` for each once the GPU has done its work (`GPUQueue.onSubmittedWorkDone`), with the frame's id, its
 *    times, `execute_frame`'s status and the packet's buffer handed back to be used again.
 * 6. page → `visibility` when the page is hidden or shown (the worker stops drawing while hidden); page → `resize`
 *    only outside frames (a frame carries its own size); page → `dispose`, worker → `disposed`.
 * 7. worker → `device` (task W5′), from `ready` on, each time the worker's GPU device owner (`gpu/DeviceOwner.ts`, the
 *    page's own module) counts a failure or changes state: lost, ready again (once the core is attached to the
 *    replacement and the present surface made again on the canvas), or unavailable (gone for good). While the device is
 *    not ready the worker applies no packet: each frame is answered `dropped`, with `STATUS_NO_DEVICE`. The page
 *    follows the messages with `Graphics.deviceState` (`workerDevice.ts`) and builds nothing while the device is lost.
 *
 * **A worker that dies or hangs** (task W5′) is the page's to replace: `WorkerSurface.ts` says when, and gives the new
 * worker a canvas of its own (`canvasStandIn.ts`). Nothing in the protocol asks a worker for its canvas back: an
 * `OffscreenCanvas` that has a context cannot be transferred again (the HTML standard's transfer steps throw
 * `InvalidStateError` when its context mode is not "none"), so a presenting worker's canvas dies with it.
 *
 * **The packet: the seam where task W2's packets arrive.** A `frame` message carries the render core's worker packet
 * (`render_core::scene::packet`, `proof-layouts.md` §5): its header, the page's `Capacities` and `FrameSettings`, the
 * row tables' written rows and the tables the page rewrites each frame (views, passes, view inputs) whole. In W1 the
 * page packs it from a whole core of its own (the module's `packet_pack`, `packetFeed.ts`); in W2 (CM2) the page-side
 * store (`native/render/crates/render-page`) packs the same bytes. The worker's side does not change: it begins the
 * frame the packet's own records describe, applies the packet and plans (`WorkerCore.frame`).
 */
import type { CoreDevice } from "../CoreMemory";

/**
 * The protocol's version: a worker that answers another (a stale cached chunk) is not used. 2: W4′ and W9′ (ids, sizes
 * and times with frames, visibility). 3: W5′ (`device`).
 */
export const WORKER_PROTOCOL = 3;

/** The worker's GPU device as its owner has it (`DeviceOwner.ts`' `DeviceState` but `"disposed"`, which is never sent). */
export type WorkerDeviceState = "ready" | "lost" | "unavailable";

/** What the page sends the worker. */
export type ToWorker =
  /** Step 1: load the core and make its device (`"null"`: the null-device build, for unit tests). */
  | { readonly type: "start"; readonly protocol: number; readonly device: CoreDevice }
  /** Step 3: the canvas to present to, transferred (the null build takes none), and its drawing-buffer size. */
  | { readonly type: "canvas"; readonly canvas: OffscreenCanvas | null; readonly width: number; readonly height: number }
  /** The drawing buffer's new size, in pixels. */
  | { readonly type: "resize"; readonly width: number; readonly height: number }
  /**
   * Step 5: one frame's packet, its first `length` bytes of `buffer` (transferred). `id` is the page's own count of
   * the frames it sent, from 1, never repeated and never going back (the packet's frame number is the World's, which a
   * redraw repeats); `width` and `height` the drawing buffer's size in pixels the page built the frame for, which the
   * worker gives the canvas and its present surface just before it draws this frame (W9′: in step with the frame).
   */
  | { readonly type: "frame"; readonly id: number; readonly buffer: ArrayBuffer; readonly length: number; readonly width: number; readonly height: number }
  /** The page was hidden (`visible` false: the worker draws nothing until it is shown) or shown again. */
  | { readonly type: "visibility"; readonly visible: boolean }
  /** Let go of the canvas, the core and the device. */
  | { readonly type: "dispose" };

/** Where a worker failed: before the canvas was sent (the page may still draw itself) or after. */
export type WorkerStage = "start" | "present";

/** What the worker sends the page. */
export type FromWorker =
  /** Step 2: the module, the device and the core are made and attached. */
  | { readonly type: "ready"; readonly protocol: number }
  /** The worker cannot go on: `stage` says whether the canvas was already sent; `reason` is for the console. */
  | { readonly type: "failed"; readonly stage: WorkerStage; readonly reason: string }
  /** Step 4: the canvas is the core's present surface, sized. */
  | { readonly type: "presenting" }
  /**
   * Step 5: a packet was drawn and the GPU has done the frame's work (or nothing was submitted for it): the page may
   * send another (the pacing rule, `pacing.ts`). `id` is the `frame` message's; `frame` the packet's frame number;
   * `status` what `execute_frame` returned (-1: not run, the core refused the frame); `dropped` the worker's core
   * refused the packet whole (`packet_apply`; counted in its `Diagnostics.packets_dropped`), so its tables lack the
   * packet's rows and the page sends the next one whole; `views`, `ranges` and `instances` the worker's plan of the
   * frame (`PlanSummary`: view rows, pass ranges, instance entries; 0 for a refused frame), for the surface's
   * diagnostics; `drawCalls` and `triangles` the same plan's (0 unless `status` is `STATUS_OK`), for
   * `Graphics.frameStats`; `buffer` the packet's buffer, handed back.
   *
   * **Times,** in ms of the worker's clock (durations, so the two threads' clocks need not agree): `queuedMs` from the
   * packet's arrival to the start of its draw (the worker's animation frame, and any frame still on the GPU before it);
   * `workerMs` the draw's CPU time in the worker (begin, apply, plan, execute); `gpuDoneMs` from the end of the draw to
   * the GPU's completion of its work. **The frame stats the core answers** (`FrameStatsWriter`, as the page's core frame
   * fills them): `gpuMs` (NaN while no pass is timed) and `passMs` (null likewise), a few frames late as on the page;
   * `drawListsMs`, `pipelinesMade`, `shadersMade` this frame's.
   */
  | {
      readonly type: "framed";
      readonly id: number;
      readonly frame: number;
      readonly status: number;
      readonly dropped: boolean;
      readonly views: number;
      readonly ranges: number;
      readonly instances: number;
      readonly drawCalls: number;
      readonly triangles: number;
      readonly queuedMs: number;
      readonly workerMs: number;
      readonly gpuDoneMs: number;
      readonly gpuMs: number;
      readonly passMs: Readonly<Record<string, number>> | null;
      readonly drawListsMs: number;
      readonly pipelinesMade: number;
      readonly shadersMade: number;
      readonly buffer: ArrayBuffer;
    }
  /**
   * Step 7 (W5′): the worker's device owner counted a failure (`failure`: an error no error scope caught, or a loss; a
   * loss comes before the state that follows it, as the owner tells its listeners) or its state changed (`failure`
   * null). `failures` is the owner's running count; `state` its state now, `"ready"` only once the core draws again.
   */
  | {
      readonly type: "device";
      readonly state: WorkerDeviceState;
      readonly failures: number;
      readonly failure: { readonly kind: "error" | "lost"; readonly message: string } | null;
    }
  /** The worker let go of everything: it may be terminated. */
  | { readonly type: "disposed" };

const TO_WORKER = new Set<string>(["start", "canvas", "resize", "frame", "visibility", "dispose"]);
const FROM_WORKER = new Set<string>(["ready", "failed", "presenting", "framed", "device", "disposed"]);

/** Whether `data` is a message the page sends (the worker ignores anything else posted to it). */
export function isToWorker(data: unknown): data is ToWorker {
  return typeof data === "object" && data !== null && TO_WORKER.has((data as { type?: unknown }).type as string);
}

/** Whether `data` is a message the worker sends (the page ignores anything else). */
export function isFromWorker(data: unknown): data is FromWorker {
  return typeof data === "object" && data !== null && FROM_WORKER.has((data as { type?: unknown }).type as string);
}
