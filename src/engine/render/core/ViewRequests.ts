/**
 * The frame's view requests and the views the core plans from them (ADR 0827; `api-and-models.md` sections 3.2 and
 * 3.5, layout revision 6's `ViewRequest`, section 4.5): **declared by seam T4, filled by task B16** (`plan_views` in
 * `render-plan`, the `ViewRequest` writers, `render/babylon/coreViewRows.ts`).
 *
 * **A frame.** After `frame_begin`, the writer of the frame's cameras adds one request a camera that may draw
 * ({@link ViewRequests.add}, the `ViewRequest` record, `abi.generated.ts`); then {@link ViewRequests.plan} has the
 * core plan them (`plan_views`, class A0) into view rows (table 7), in draw order; then {@link ViewRequests.planned}
 * reads those rows. A view's `ViewId` is the core's, kept by the request's `keyHash` and freed in a frame no request
 * names it (section 3.2).
 *
 * **Choices this seam made where the design is open** (B16 may refine them inside this file; a change of a signature
 * is a report to the coordinator):
 *
 * - *Where the requests go:* back to back, a `VIEW_REQUEST.stride` apart, in the host's argument block (`args_ptr`,
 *   {@link ARGS_BYTES} bytes), which `frame_begin` no longer needs once it has returned. So a frame holds at most
 *   {@link MAX_VIEW_REQUESTS} requests; {@link ViewRequests.add} refuses past that (-1). A larger block (an arena
 *   record, or a block of its own) is a layout change B16 reports.
 * - *Where the planned rows go:* from row 0 of the view table. A feed that writes view rows of its own (the cascade
 *   feed's) writes after them, as feeds do today (`FrameInputs.viewCount`).
 * - *How many were planned:* {@link ViewRequests.plan} returns the count of view rows written (at most the requests:
 *   a request that never draws, `EDIT_MODE`, writes none), or -1 when the core refused. Revision 6's `plan_views`
 *   returns a status only, so B16 makes the count known (from the rows it wrote, or a revision that returns it).
 * - *Units:* matrices are 16 `f32`, column-major, left-handed, +Y up, +Z forward, relative to the frame's render
 *   origin (the writer has subtracted it, as for `Drawable.world`); distances in metres; angles in radians; the
 *   rectangle in fractions of the target from the bottom left (ADR 0056).
 *
 * **The memory rule.** `plan_views` is class A0 and grows nothing, so views over the tables taken in `write` stay good
 * across it; {@link ViewRequests.planned} takes the view table's columns as they are when it is called, and they hold
 * as any list of the host's does: until the next call on the may-grow list.
 *
 * Per frame it allocates nothing: a request is one object its writer keeps and fills again.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import { VIEW, VIEW_REQUEST, type TableViews } from "./abi";
import type { CoreMemory } from "./CoreMemory";

/** The size of the host's argument block at `args_ptr` (`render-wasm`'s `ARGS_BYTES`). */
export const ARGS_BYTES = 4096;

/** The requests a frame can hold in the argument block: 26 at revision 6's stride of 152 bytes. */
export const MAX_VIEW_REQUESTS = Math.floor(ARGS_BYTES / VIEW_REQUEST.stride);

/**
 * One camera that may draw this frame: the fields of revision 6's `ViewRequest` record (`abi.generated.ts`), by the
 * same names and units. The writer keeps one object and fills it again for each request: {@link ViewRequests.add}
 * copies it, and keeps nothing of it.
 */
export interface ViewRequest {
  /** FNV-1a (32 bits) of the view's key string, which the host owns and keeps from frame to frame. */
  keyHash: number;
  /** The ECS entity id of the camera's node. */
  owner: number;
  /** The host's id of the render texture the camera draws into (ADR 0109); 0: the canvas. */
  target: number;
  /** The host's id of the camera's post settings; read with `VIEW_REQUEST_FLAGS.POST`. */
  post: number;
  /** The layers the camera draws. */
  layerMask: number;
  /** One of the `VIEW_KIND_*` constants. */
  kind: number;
  /** 0 perspective, 1 orthographic. */
  projection: number;
  /** Bits of `VIEW_REQUEST_FLAGS`. */
  flags: number;
  /** The target's size in pixels. */
  targetWidth: number;
  targetHeight: number;
  /** Views on one target draw in ascending depth, ties in request order. */
  depth: number;
  /** A preview inset's width over height for an orthographic camera; 0 otherwise. */
  aspect: number;
  /** Radians, for a perspective camera. */
  fovY: number;
  /** Half the view's height in metres, for an orthographic camera. */
  orthoSize: number;
  /** Metres. */
  near: number;
  far: number;
  /** x, y, width, height as fractions of the target, from the bottom left, already clamped. */
  readonly rect: ArrayLike<number>;
  /** rgb (sRGB 0 to 1), read with `VIEW_REQUEST_FLAGS.BACKGROUND`; a fourth element is ignored. */
  readonly background: ArrayLike<number>;
  /** The camera's `LocalToWorld`: 16 numbers, column-major, origin-relative. */
  readonly world: ArrayLike<number>;
}

/** The view rows `plan_views` wrote this frame: the first `count` rows of the view table. */
export interface PlannedViews {
  count: number;
  columns: TableViews<typeof VIEW>;
}

/** See the file's header. */
export class ViewRequests {
  /** Requests added this frame. */
  private added = 0;

  constructor(private readonly memory: CoreMemory) {}

  /** Requests added since the last {@link reset}. */
  get count(): number {
    return this.added;
  }

  /** Forgets the requests added: the host calls it at the start of every frame (`beginFrame`). */
  reset(): void {
    this.added = 0;
  }

  /**
   * Copies `request` into the next request's place. Returns its index in request order, or -1 when the frame holds
   * {@link MAX_VIEW_REQUESTS} already. Between `frame_begin` and {@link plan}.
   *
   * Not built: throws until task B16 fills it.
   */
  add(request: ViewRequest): number {
    void request;
    void this.memory;
    return notBuilt();
  }

  /**
   * `plan_views` over the requests added: the core writes the view rows (table 7) from row 0, in draw order. Returns
   * the count of rows written, or -1 when the core refused (its error is in the error ring). A0: grows nothing.
   *
   * Not built: throws until task B16 fills it.
   */
  plan(): number {
    return notBuilt();
  }

  /**
   * The rows the last {@link plan} wrote. The object is this one's and is filled again by every call; its columns hold
   * until the next call on the may-grow list.
   *
   * Not built: throws until task B16 fills it.
   */
  planned(): PlannedViews {
    return notBuilt();
  }
}

function notBuilt(): never {
  throw new Error("The render core's view requests (plan_views) are not built until B16 (api-and-models.md section 3.5).");
}
