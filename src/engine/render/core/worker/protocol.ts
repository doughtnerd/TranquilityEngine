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
 * 4. worker → `presenting` or `failed` (a canvas transferred cannot come back: no fallback from here).
 * 5. page → `frame`, once a frame of the page: a packet of the frame's rows (below). worker → `framed` for each, in
 *    order, with `execute_frame`'s status and the packet's buffer handed back to be used again.
 * 6. page → `resize` whenever the drawing buffer's size changes; page → `dispose`, worker → `disposed`.
 *
 * **The packet: the seam where task W2's packets arrive.** A `frame` message carries the render core's worker packet
 * (`render_core::scene::packet`, `proof-layouts.md` §5): its header, the page's `Capacities` and `FrameSettings`, the
 * row tables' written rows and the tables the page rewrites each frame (views, passes, view inputs) whole. In W1 the
 * page packs it from a whole core of its own (the module's `packet_pack`, `packetFeed.ts`); in W2 (CM2) the page-side
 * store (`native/render/crates/render-page`) packs the same bytes. The worker's side does not change: it begins the
 * frame the packet's own records describe, applies the packet and plans (`WorkerCore.frame`).
 */
import type { CoreDevice } from "../CoreMemory";

/** The protocol's version: a worker that answers another (a stale cached chunk) is not used. */
export const WORKER_PROTOCOL = 1;

/** What the page sends the worker. */
export type ToWorker =
  /** Step 1: load the core and make its device (`"null"`: the null-device build, for unit tests). */
  | { readonly type: "start"; readonly protocol: number; readonly device: CoreDevice }
  /** Step 3: the canvas to present to, transferred (the null build takes none), and its drawing-buffer size. */
  | { readonly type: "canvas"; readonly canvas: OffscreenCanvas | null; readonly width: number; readonly height: number }
  /** The drawing buffer's new size, in pixels. */
  | { readonly type: "resize"; readonly width: number; readonly height: number }
  /** Step 5: one frame's packet, its first `length` bytes of `buffer` (transferred). */
  | { readonly type: "frame"; readonly buffer: ArrayBuffer; readonly length: number }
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
   * Step 5: a packet was taken. `frame` is the packet's frame number; `status` what `execute_frame` returned (-1: not
   * run, the core refused the frame); `dropped` the worker's core refused the packet whole (`packet_apply`; counted in
   * its `Diagnostics.packets_dropped`), so its tables lack the packet's rows and the page sends the next one whole;
   * `views`, `ranges` and `instances` the worker's plan of the frame (`PlanSummary`: view rows, pass ranges, instance
   * entries; 0 for a refused frame), for the surface's diagnostics; `drawCalls` and `triangles` the same plan's (0
   * unless `status` is `STATUS_OK`), for `Graphics.frameStats`; `buffer` the packet's buffer, handed back.
   */
  | {
      readonly type: "framed";
      readonly frame: number;
      readonly status: number;
      readonly dropped: boolean;
      readonly views: number;
      readonly ranges: number;
      readonly instances: number;
      readonly drawCalls: number;
      readonly triangles: number;
      readonly buffer: ArrayBuffer;
    }
  /** The worker let go of everything: it may be terminated. */
  | { readonly type: "disposed" };

const TO_WORKER = new Set<string>(["start", "canvas", "resize", "frame", "dispose"]);
const FROM_WORKER = new Set<string>(["ready", "failed", "presenting", "framed", "disposed"]);

/** Whether `data` is a message the page sends (the worker ignores anything else posted to it). */
export function isToWorker(data: unknown): data is ToWorker {
  return typeof data === "object" && data !== null && TO_WORKER.has((data as { type?: unknown }).type as string);
}

/** Whether `data` is a message the worker sends (the page ignores anything else). */
export function isFromWorker(data: unknown): data is FromWorker {
  return typeof data === "object" && data !== null && FROM_WORKER.has((data as { type?: unknown }).type as string);
}
