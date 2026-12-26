/**
 * The frame's view requests and the views the core plans from them (ADR 0827; `api-and-models.md` sections 3.2 and
 * 3.5, layout revision 6's `ViewRequest`, section 4.5): declared by seam T4, **filled by task B16** (`plan_views` in
 * `render-plan`, `native/render/crates/render-plan/src/views.rs`, whose documentation states the planning rules).
 *
 * **A frame.** After `frame_begin`, the writer of the frame's cameras adds one request a camera that may draw
 * ({@link ViewRequests.add}, the `ViewRequest` record); then {@link ViewRequests.plan} has the core plan them
 * (`plan_views`, class A0) into view rows (table 7) from row 0, in draw order, by `planFrame()`'s rules; then
 * {@link ViewRequests.planned} reads those rows. The host counts the rows the plan may write in `Capacities.views` and
 * `FrameSettings.view_count` before `frame_begin` (the core refuses a count past the capacity); a feed that writes view
 * rows of its own (the cascades') writes after them (`FrameInputs.viewCount`).
 *
 * **Where the requests go:** back to back, a `VIEW_REQUEST.stride` apart, from the start of the host's argument block
 * (`args_ptr`, {@link ARGS_BYTES} bytes, static: never moved by a growth), which `frame_begin` no longer needs once it
 * has returned. So a frame holds at most {@link MAX_VIEW_REQUESTS} requests and the outcome after them;
 * {@link ViewRequests.add} refuses past that (-1).
 *
 * **Where the count is reported.** `plan_views` returns only a status (section 5.1). The core writes what it did right
 * after the requests, at `args_ptr + count × VIEW_REQUEST.stride`: three little-endian `u32`, the view rows written,
 * the views planned and left out for want of rows, and the requests it could not read ({@link OUTCOME_BYTES};
 * `render-plan`'s `plan_block`, "The count"). {@link ViewRequests.plan} reads the first; no export and no layout field
 * was added for it.
 *
 * **Ids and units.** A request's index (what {@link ViewRequests.add} returns) is its place in this frame's requests,
 * which only breaks ties of `depth`. A planned view's row is its place in the view table (0 to `count - 1`, its draw
 * order); its `viewId` column is the core's handle for the request's `keyHash` (index in the low 22 bits from 1,
 * generation above), kept while a request names the key each frame. `keyHash`, `owner`, `target` and `post` are the
 * host's numbers, carried through. Matrices are 16 `f32`, column-major, left-handed, +Y up, +Z forward, relative to the
 * frame's render origin (the writer has subtracted it, as for `Drawable.world`); distances metres; angles radians;
 * rectangles fractions of the target from the bottom left (ADR 0056); colours sRGB 0 to 1.
 *
 * **The memory rule.** `plan_views` is class A0 and grows nothing. Every call here takes the memory's views as they are
 * when it runs (`CoreMemory.data` after `sync`) and keeps none: {@link ViewRequests.planned}'s columns hold as any list
 * of the host's does, until the next call on the may-grow list.
 *
 * Per frame it allocates nothing: a request is one object its writer keeps and fills again, copied field by field.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import { STATUS_OK, VIEW, VIEW_REQUEST, WIRE_HEADER, type TableViews } from "./abi";
import type { CoreMemory } from "./CoreMemory";

/** The size of the host's argument block at `args_ptr` (`render-wasm`'s `ARGS_BYTES`). */
export const ARGS_BYTES = 4096;

/** What `plan_views` writes after the requests: rows written, views left out, requests refused (`u32` each). */
export const OUTCOME_BYTES = 12;

/**
 * The requests a frame can hold in the argument block with the outcome after them: 25 at layout revision 8's stride of
 * 160 (26 at revision 6's 152).
 */
export const MAX_VIEW_REQUESTS = Math.floor((ARGS_BYTES - OUTCOME_BYTES) / VIEW_REQUEST.stride);

/**
 * One camera that may draw this frame: the fields of the `ViewRequest` record (`abi.generated.ts`; revision 6's, and
 * revision 8's two after `world`), by the same names and units. The writer keeps one object and fills it again for each request: {@link ViewRequests.add}
 * copies it, and keeps nothing of it.
 */
export interface ViewRequest {
  /** FNV-1a (32 bits) of the view's key string, which the host owns and keeps from frame to frame. */
  keyHash: number;
  /** The ECS entity id of the camera's node; a preview request names its camera by it. */
  owner: number;
  /** The host's id of the render texture the camera draws into (ADR 0109); 0: the canvas. */
  target: number;
  /** The host's id of the camera's post settings; read with `VIEW_REQUEST_FLAGS.POST`. */
  post: number;
  /** The layers the camera draws. */
  layerMask: number;
  /** One of the `VIEW_KIND_*` constants (`VIEW_KIND_PREVIEW`: the camera-preview inset's request). */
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
  /**
   * Layout revision 8: the present surface the view is shown on (`present_surface_attach`'s handle), which the core
   * copies into the view's `presentSurface`; absent or 0: none.
   */
  presentSurface?: number;
  /**
   * Layout revision 8: bits of `GEOMETRY_TARGETS`, the targets the view's geometry pass writes (the host's pass plan),
   * which the core copies into the view's `geometryTargets`; absent or 0: no geometry pass.
   */
  geometryTargets?: number;
}

/** The view rows `plan_views` wrote this frame: the first `count` rows of the view table. */
export interface PlannedViews {
  count: number;
  columns: TableViews<typeof VIEW>;
}

const F = VIEW_REQUEST.fields;

/** See the file's header. */
export class ViewRequests {
  /** Requests added this frame. */
  private added = 0;
  /** The rows the last {@link plan} wrote (0 after a refusal). */
  private rows = 0;
  /** The argument block's address, once asked (it never moves). */
  private args = -1;
  private readonly out: PlannedViews;

  constructor(private readonly memory: CoreMemory) {
    this.out = { count: 0, columns: memory.views(VIEW) };
  }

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
   * {@link MAX_VIEW_REQUESTS} already. Between `frame_begin` and {@link plan} (`frame_begin` reads the same block).
   */
  add(request: ViewRequest): number {
    const index = this.added;
    if (index >= MAX_VIEW_REQUESTS) return -1;
    const memory = this.memory;
    memory.sync();
    const data = memory.data;
    const at = this.block() + index * VIEW_REQUEST.stride;
    data.setUint16(at + WIRE_HEADER.opcode, VIEW_REQUEST.opcode, true);
    data.setUint16(at + WIRE_HEADER.version, VIEW_REQUEST.version, true);
    data.setUint32(at + F.keyHash.offset, request.keyHash >>> 0, true);
    data.setUint32(at + F.owner.offset, request.owner >>> 0, true);
    data.setUint32(at + F.target.offset, request.target >>> 0, true);
    data.setUint32(at + F.post.offset, request.post >>> 0, true);
    data.setUint32(at + F.layerMask.offset, request.layerMask >>> 0, true);
    data.setUint8(at + F.kind.offset, request.kind);
    data.setUint8(at + F.projection.offset, request.projection);
    data.setUint16(at + F.flags.offset, request.flags, true);
    data.setUint16(at + F.targetWidth.offset, request.targetWidth, true);
    data.setUint16(at + F.targetHeight.offset, request.targetHeight, true);
    data.setFloat32(at + F.depth.offset, request.depth, true);
    data.setFloat32(at + F.aspect.offset, request.aspect, true);
    data.setFloat32(at + F.fovY.offset, request.fovY, true);
    data.setFloat32(at + F.orthoSize.offset, request.orthoSize, true);
    data.setFloat32(at + F.near.offset, request.near, true);
    data.setFloat32(at + F.far.offset, request.far, true);
    const rect = request.rect, background = request.background, world = request.world;
    for (let i = 0; i < 4; i++) data.setFloat32(at + F.rect.offset + i * 4, rect[i]!, true);
    for (let i = 0; i < 3; i++) data.setFloat32(at + F.background.offset + i * 4, background[i]!, true);
    data.setFloat32(at + F.background.offset + 12, 0, true);
    for (let i = 0; i < 16; i++) data.setFloat32(at + F.world.offset + i * 4, world[i]!, true);
    data.setUint32(at + F.presentSurface.offset, (request.presentSurface ?? 0) >>> 0, true);
    data.setUint16(at + F.geometryTargets.offset, request.geometryTargets ?? 0, true);
    data.setUint16(at + F.reserved.offset, 0, true);
    this.added = index + 1;
    return index;
  }

  /**
   * `plan_views` over the requests added: the core writes the view rows (table 7) from row 0, in draw order. Returns
   * the count of rows written (read after the requests in the argument block: see the file's header), or -1 when the
   * core refused (its status was not Ok). A0: grows nothing.
   */
  plan(): number {
    const memory = this.memory;
    const at = this.block();
    const n = this.added;
    const status = memory.call.plan_views(at, n);
    if (status !== STATUS_OK) {
      this.rows = 0;
      return -1;
    }
    memory.sync();
    this.rows = memory.data.getUint32(at + n * VIEW_REQUEST.stride, true);
    return this.rows;
  }

  /**
   * The rows the last {@link plan} wrote. The object is this one's and is filled again by every call; its columns hold
   * until the next call on the may-grow list.
   */
  planned(): PlannedViews {
    const memory = this.memory;
    memory.sync();
    const out = this.out;
    out.count = this.rows;
    out.columns = memory.views(VIEW);
    return out;
  }

  /** The argument block's address. */
  private block(): number {
    if (this.args < 0) this.args = this.memory.call.args_ptr() >>> 0;
    return this.args;
  }
}
