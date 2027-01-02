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
import type { CoreDraw } from "../DrawLog";
import type { CoreCounters } from "../coreReport";
import type { FrameStats } from "../../frameStats";

/**
 * The protocol's version: a worker that answers another (a stale cached chunk) is not used. 2: W4′ and W9′ (ids, sizes
 * and times with frames, visibility). 3: W5′ (`device`). 4: W11 (a frame's uploads; `framed`'s answers and draws).
 * 5: CM3's seam S0b (a frame's buffers and readback requests among its uploads; `framed`'s readbacks). 6: CM3's task
 * W12a (the `meshFree` upload; a frame's `spares` and `framed`'s `spares`, the buffers each side hands back to be
 * used again, so a steady frame that writes and reads back buffers allocates none on either thread). 7: CM3's task FX20
 * (the `worldGone` upload). 8: CM3's task FX23 (`framed`'s `pipelinesPending`; the `warned` message). 9: CM3's task
 * FX25 (`framed`'s `refusedMeshes`; `warned`'s `id`). 10: CM3's task FX28 (`framed`'s `refusedBuffers`).
 * 11: CM3's task FX29 (`framed`'s `impossibleBuffers`, which `refusedBuffers` named before). 12: CM3's seam S0i
 * (every upload wave 3 is known to need, named with its type: `shader`, `shaderFeature`, `plugin`, `hostPass`,
 * `clusterRecords`, `clusterPage`, `occluder` and their frees, `palette`; a `texture`'s `layers` and `layer`;
 * `framed`'s `hostRefusals`). 13: CM3's task W12b part b (`framed`'s `counters`, `passesRan`, `waitingMeshes`,
 * `lostMeshes`, `waitingTextures`, `lostTextures` and `clusters`, with the cluster pages' columns in `answers`; the
 * `clusterPixelError` upload). 14: CM3's task X1 (`framed`'s `stagesUs` and `passUs`, and its `counters`' `meshesHeld`
 * and `texturesLive`). 15: CM3's seam S0k (layout revision 14: a frame's packet carries the fade clock in its
 * `FrameSettings`, `fade_time`, which the worker's core runs its crossfades on; no message changed its fields, but a
 * worker of protocol 14 would fade on a word a page of 15 no longer writes the fades' clock into). 16: CM3's task FX36
 * (`framed`'s `kernelsRefused`: without it a page would flag meshes to draw by clusters whose kernels never run).
 * 17: CM4's task S2 (layout revision 15: a frame's packet may carry the decals' rows, table 32, and its
 * `FrameSettings` hold `tier_flags` as 16 bits in another place; no message changed its fields).
 * 18: CM4's seam S3 (a packet's frame section carries the frame's records behind its `FrameSettings`, where a frame has
 * any, `frameRecords.ts`: a worker of 17 would drop such a packet; no message changed its fields).
 * 19: CM4's task D13a (`framed`'s `counters`' `environmentSettled`: a page of 19 would wait for it with each load).
 * 20: CM4's seam S4 (layout revision 15, amended: a frame's packet may carry the distance field's instances, table 33,
 * a mesh row its `field_shape`, and its `Capacities` are a word longer, which moves the settings behind them; no message
 * changed its fields).
 * 21: CM4's task D13b (`framed`'s `counters`' `probeCapture`: a page of 21 would send a probe's faces for ever).
 * 22: CM4's task D8c1 (the `meshField` upload).
 * 23: CM4's task D10′ (`framed`'s `scale`; and layout revision 15, amended: a packet's view parameters hold
 * `sharpening`).
 *
 * **A mismatch is refused on both sides, loudly:** a worker told another version at `start` answers `failed` with both
 * numbers and makes nothing (`WorkerCore.ts`); a page whose worker answers `ready` with another version does not hand
 * it the canvas, says both numbers on the console and draws on the page (`WorkerSurface.ts`).
 */
export const WORKER_PROTOCOL = 23;

/**
 * **What a frame hands the worker's core besides its rows** (task W11): the bytes the page's row writers hand the core
 * on the page's own surface (`CoreHost.meshAlloc` and `meshCommit`; the `texture_*` calls of `frame/materialTextures.ts`),
 * which the page-side module takes and keeps no copy of (`render-page`: a mesh marked for picking keeps its own copy
 * there), in the order the page made them. Each `bytes` is the page's copy, transferred: the page keeps nothing.
 *
 * - `mesh`: mesh row `mesh`'s bytes (its handle, the same on the page and in the worker: the packet writes the page's
 *   rows by their handles), `vertexBytes` of vertices in vertex layout `layout`, then `indexBytes` of indices from the
 *   next 4-byte boundary, as `mesh_alloc`'s room lays them out. The worker allocates and commits them; what its core
 *   refuses for want of room is kept and tried again each frame, what its device can never hold is let go of, and each
 *   `framed` names either (`refusedMeshes`). **A mesh of
 *   several streams** (layout revision 11, ruling R108; the core's `passes/geometry.rs` and
 *   `passes/kinds/streams.rs`) crosses as one upload, unchanged: `layout`'s low 16 bits are the `mesh_vertex_layout`,
 *   the 8 above the `mesh_streams` bits of the streams that follow the interleaved vertices (`TANGENT` 16 bytes a
 *   vertex, `UV2` 8 and `COLOR` 16, which a draw binds as vertex buffers; `JOINTS` 24, or 48 with `JOINTS_8`, and
 *   `MORPHS` 24 a target, which the skin kernel reads), the top 8 the count of morph targets; `vertexBytes` is the
 *   vertex count times the interleaved stride plus each stream's bytes, laid out as the interleaved block, then each
 *   stream's block in bit order. The page-side module takes such a mesh as the core does (`render-page`'s `mesh_alloc`), so the bytes
 *   the page's mesh writer hands it are the bytes the worker's core commits, byte for byte; the worker reads no word of
 *   them. Whatever arena the page keeps its meshes in, a mesh's bytes cross as the room `mesh_alloc` gave that mesh.
 * - `meshFree`: the page freed mesh row `mesh`'s geometry (`mesh_free`): the worker's core frees its own, when its
 *   build has the call (until it does, a freed mesh's buffers live until its row's next mesh is committed). A mesh
 *   committed and freed before a frame carried it sends only the free.
 * - `texture`: level `mip` of layer `layer` of the page's texture `texture` (the page-side module's handle), with
 *   what the texture is (`texture_alloc`'s size, layer count, format and mips), so a worker that has no texture for
 *   the page's handle yet (its first level, or a worker started again) makes one. `layers` is 1 for a plain texture
 *   (then `layer` is 0) and more for a 2D array (protocol 12, seam S0i; `render-core`'s `gpu/textures.rs`). The
 *   worker's core gives its own handle, which the worker maps the page's to in the material rows' texture columns
 *   (`workerAssets.ts`).
 * - `textureFree`: the page freed its texture `texture`: the worker frees its own.
 *
 * **Buffers and their readbacks** (CM3, seam S0b; `HostBuffers.ts`, `workerBuffers.ts`): the host's buffers on the
 * core's device, named by a number of the page's own (never 0), which the worker maps to its core's handle.
 *
 * - `buffer`: the page's buffer `buffer`, `size` bytes with `usage` (`HostBuffers.ts`' `BUFFER_USAGE`): the worker
 *   makes its own when it has none for that number (the first upload, or after its device was replaced), then
 *   writes `bytes` (transferred; null: nothing) into it at byte `offset`. Sizes and offsets are multiples of 4. What
 *   its core refuses of it is kept and tried again each frame, and each `framed` names the buffer (`refusedBuffers`);
 *   of one its device can never make nothing is kept, and each `framed` names it apart (`impossibleBuffers`).
 * - `bufferFree`: the page freed its buffer `buffer`: the worker frees its own.
 * - `readback`: `size` bytes of the page's buffer `buffer` from byte `offset`, asked for after this frame's draw (so
 *   they are what its passes wrote), under the page's `channel`. The answer is a later `framed`'s
 *   ({@link WorkerReadback}), or none: a readback is dropped, never late (`HostBuffers.ts`).
 *
 * **The World's end** (task FX20, V7): `worldGone`, once, among the uploads of the first frame sent after the page let
 * its World go, where the frees of that World's meshes, textures and buffers travel too. The worker's core says again,
 * from this frame on, what it says once a World (`CoreHost.forgetErrors`), whether or not it has a device then.
 *
 * **What crosses and how** (W12a): every buffer of bytes is **transferred** (the transfer list of `postMessage`; no
 * shared memory, so no cross-origin isolation header is needed), never copied by the message. The page copies a
 * caller's bytes once, out of the caller's array (a `buffer` write) or out of the page module's memory (a mesh, a
 * level); the worker copies them once into its core's memory. The buffers of the steady traffic come back to be used
 * again: a `buffer` write's bytes in the `framed` that answers its frame (`spares`), a readback's bytes with the next
 * `frame` once the page's reader has had them (`spares`), each side keeping them by length.
 *
 * **The calls only a core has** (protocol 12, CM3's seam S0i; built by W12b, `pageCalls.ts` and a `worker*.ts` for
 * each): what the page hands its own core through calls the page-side module does not have. `pageCalls.ts` says what
 * becomes of each after a device or a worker was replaced: everything is sent again, once. Each carries what
 * the core's own call takes, as the page's writer makes it:
 *
 * - `shader`, `plugin`: the registration record `material_shader_register` or `material_plugin_register` reads
 *   (`frame/shaderRegistry.ts`; `layouts.md` section 15), whole. The record holds its own id or owner. A
 *   registration is for the core's life: there is no free.
 * - `shaderFeature`: the feature named `name`, which the page gave bit `bit` of a material row's `features`
 *   (`material_feature`). The worker's core hands bits out in the order it is asked, as the page does, so the
 *   uploads' order is the bits' order; a core that answers another bit refuses the upload. No free.
 * - `hostPass`: the page's host pass `pass` (a number of the page's own, never 0), the record `pass_declare` reads
 *   (`frame/hostPasses.ts`), with the page's buffer numbers where the core's record holds buffer handles; `handles`
 *   are the byte offsets in `record` of those words, which the worker writes its core's handles into
 *   (`workerBuffers.ts`' map) before it declares the pass, and again after a device replaced its buffers.
 *   `hostPassFree`: the page ended pass `pass` (`pass_free`).
 * - `meshField`: mesh row `mesh`'s own distance field, the block `mesh_field` takes (`frame/meshFieldBytes.ts`), which
 *   the worker offers its core until it has room for it. It goes with the mesh (`meshFree`).
 * - `clusterRecords`: cluster model `model`'s records (`cluster_records`; `frame/clusterRows.ts`): `model` is the
 *   page's number for it, which the worker maps to the token its core answers, in the cluster model rows' `data`.
 *   `clusterRecordsFree`: the page forgot the model (`cluster_records` with no bytes).
 * - `clusterPage`: page `page` of cluster model `model` (`cluster_page`). `clusterPageFree`: the page evicted it
 *   (`cluster_page` with no bytes). What the worker's core does not take of either upload, each `framed` names
 *   ({@link WorkerClusterStore}): the page then draws the plain mesh, or makes room.
 * - `clusterPixelError` (protocol 13): the error in pixels under which its cluster views do not refine a cluster
 *   (`cluster_pixel_error`), from this frame on; the page says it again to a worker started in another's place.
 * - `occluder`: one declaration of the occlusion stage's (`Occluders.ts`), `what` it is and its id `id` as the page
 *   numbered it: a geometry's (`occlusion_geometry`: the `OCCLUDER_GEOMETRY` record, then its arrays) or an
 *   occluder's (`occlusion_occluder`: the `OCCLUDER` record, then its geometries' ids), in `bytes` as the page's
 *   writer lays it out in the frame arena, each pointer of the record a byte offset from the record's start (the
 *   worker adds the address it copies the block to). Applied after the worker's `frame_begin`, before its `plan`,
 *   as on the page. `occluderFree`: declared again with nothing, which is how the core gives one back.
 * - `palette`: the frame's skin palettes (`Palettes.ts`; `skin_palette_ptr`): the arena's first `joints` joints, 12
 *   `f32` each, the header joint first, at the start of `bytes` (which may be longer), copied into the worker core's
 *   arena after its `frame_begin`. Sent with a frame in which a joint was written, and with the first after the worker
 *   may lack them (`pagePalettes.ts`); a frame without one leaves the arena as it was. There is no free. `bytes` comes
 *   back in `spares`.
 */
export type Upload =
  | { readonly kind: "mesh"; readonly mesh: number; readonly layout: number; readonly vertexBytes: number; readonly indexBytes: number; readonly bytes: ArrayBuffer }
  | { readonly kind: "meshFree"; readonly mesh: number }
  | { readonly kind: "meshField"; readonly mesh: number; readonly bytes: ArrayBuffer }
  | {
      readonly kind: "texture";
      readonly texture: number;
      readonly width: number;
      readonly height: number;
      readonly layers: number;
      readonly format: number;
      readonly mips: number;
      readonly mip: number;
      readonly layer: number;
      readonly bytes: ArrayBuffer;
    }
  | { readonly kind: "textureFree"; readonly texture: number }
  | { readonly kind: "buffer"; readonly buffer: number; readonly size: number; readonly usage: number; readonly offset: number; readonly bytes: ArrayBuffer | null }
  | { readonly kind: "bufferFree"; readonly buffer: number }
  | { readonly kind: "worldGone" }
  | { readonly kind: "readback"; readonly buffer: number; readonly offset: number; readonly size: number; readonly channel: number }
  | { readonly kind: "shader"; readonly record: ArrayBuffer }
  | { readonly kind: "shaderFeature"; readonly name: string; readonly bit: number }
  | { readonly kind: "plugin"; readonly record: ArrayBuffer }
  | { readonly kind: "hostPass"; readonly pass: number; readonly record: ArrayBuffer; readonly handles: readonly number[] }
  | { readonly kind: "hostPassFree"; readonly pass: number }
  | { readonly kind: "clusterRecords"; readonly model: number; readonly bytes: ArrayBuffer }
  | { readonly kind: "clusterRecordsFree"; readonly model: number }
  | { readonly kind: "clusterPage"; readonly model: number; readonly page: number; readonly bytes: ArrayBuffer }
  | { readonly kind: "clusterPageFree"; readonly model: number; readonly page: number }
  | { readonly kind: "clusterPixelError"; readonly pixels: number }
  | { readonly kind: "occluder"; readonly what: OccluderUpload; readonly id: number; readonly bytes: ArrayBuffer }
  | { readonly kind: "occluderFree"; readonly what: OccluderUpload; readonly id: number }
  | { readonly kind: "palette"; readonly joints: number; readonly bytes: ArrayBuffer };

/** What an `occluder` upload declares: a mesh's occluder geometry, or an occluder made of geometries. */
export type OccluderUpload = "geometry" | "occluder";

/**
 * One readback the worker's core answered (CM3, seam S0b): the bytes asked for by a `readback` upload under
 * `channel`, in `bytes` (a buffer of their own, transferred), and the packet's frame number `frame` of the frame
 * whose upload asked. `bytes` is exactly the readback's length. The page's reader has the bytes during its drain only;
 * the buffer then goes back to the worker with a later `frame` (`spares`), which answers a readback of that length
 * into it.
 */
export interface WorkerReadback {
  readonly channel: number;
  readonly frame: number;
  readonly bytes: ArrayBuffer;
}

/**
 * **The answers a game reads of a planned frame** (task W11), from the worker's tables after its `plan`, for the page's
 * copy of them (`pageFrame.ts`): in `buffer`, the drawable table's `vis_mask` (`drawables` little-endian `u32`, one a
 * row), then the LOD group table's `level` and `hidden` (`groups` bytes each, one a row), then, from the next
 * 4-byte boundary (protocol 13), the cluster page table's `wanted` and `drawn` (`clusterPages` words each, one a row; 0
 * rows while the core has read no marks back). `planned` false: the frame
 * planned nothing (refused, dropped, not run) and the buffer is only handed back.
 */
export interface FrameAnswers {
  readonly buffer: ArrayBuffer;
  readonly planned: boolean;
  readonly drawables: number;
  readonly groups: number;
  readonly clusterPages: number;
}

/**
 * The worker core's cluster store after a frame (protocol 13; `cluster_state`): how many times it found its pages' bytes
 * gone (`lost`); the frame of the views' marks it last read back and wrote into the cluster page rows (`marks`, 0: none
 * yet; the rows' columns are in the same answer's {@link FrameAnswers}) and the pages they wanted (`wanted`); the most
 * bytes of pages its pool holds on its device (`limit`, 0: nothing was handed yet); and how many of the page's uploads it
 * has yet to take, which it does in a later frame (`waiting`).
 *
 * What it did not take, whole each time as `refusedMeshes` is, until the page frees it or hands it over again (null:
 * none): `refusedRecords`, the models (the page's handles) whose records it refused, with every page that came after
 * them; `refusedPages`, the pages its pool had no room for; `unwrittenPages`, those whose write its device refused in a
 * frame after. A page is named by `clusterPageKey` (`pageClusters.ts`).
 */
export interface WorkerClusterStore {
  readonly lost: number;
  readonly marks: number;
  readonly wanted: number;
  readonly limit: number;
  readonly waiting: number;
  readonly refusedRecords: readonly number[] | null;
  readonly refusedPages: readonly number[] | null;
  readonly unwrittenPages: readonly number[] | null;
}

/** `Graphics.frameStats`' cluster counters. */
export type ClusterStats = Pick<FrameStats, "clusterInstances" | "clusters" | "clusterTriangles">;

/**
 * What the worker's core last counted of what it drew (protocol 13), which on a page whose core is its own is read from
 * the core: `Results.diagnostics()`'s counters of the object kinds, and the cluster counters its results ring carries.
 * Counts the GPU makes are a few frames late, as on the page. With what the worker's core holds, `meshesHeld` and
 * `texturesLive` (protocol 14): the page module's own `Diagnostics` keep saying what that module holds.
 */
export type WorkerCounters = CoreCounters & ClusterStats;

/** One draw of the worker core's draw log (`DrawLog.ts`' `CoreDraw`): only the null-device build keeps a log. */
export type WorkerDraw = CoreDraw;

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
   * the frames it sent, from 1, never repeated and never going back (the packet's frame number is the
   * surface's count of the frames it planned, sent or not); `width` and `height` the drawing buffer's size in pixels the page built the frame for, which the
   * worker gives the canvas and its present surface just before it draws this frame (W9′: in step with the frame).
   * `uploads` (W11, {@link Upload}; null: none) are applied before the packet, so no row arrives before the bytes it
   * names; their buffers are transferred with the packet's. `answers` is a buffer of the page's the worker may fill
   * with the frame's answers ({@link FrameAnswers}; transferred; null: the worker makes one). `spares` (W12a; null:
   * none) are readbacks' buffers the page's reader is done with, handed back (transferred) for the worker to answer
   * later readbacks into.
   */
  | {
      readonly type: "frame";
      readonly id: number;
      readonly buffer: ArrayBuffer;
      readonly length: number;
      readonly width: number;
      readonly height: number;
      readonly uploads: readonly Upload[] | null;
      readonly answers: ArrayBuffer | null;
      readonly spares: readonly ArrayBuffer[] | null;
    }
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
   * `Graphics.frameStats`, as is `scale`, how much smaller than it is shown the canvas was drawn (`drawnScale.ts`; 1 for
   * a refused frame); `buffer` the packet's buffer, handed back.
   *
   * **Times,** in ms of the worker's clock (durations, so the two threads' clocks need not agree): `queuedMs` from the
   * packet's arrival to the start of its draw (the worker's animation frame, and any frame still on the GPU before it);
   * `workerMs` the draw's CPU time in the worker (begin, apply, plan, execute); `gpuDoneMs` from the end of the draw to
   * the GPU's completion of its work. **The frame stats the core answers** (`FrameStatsWriter`, as the page's core frame
   * fills them): `gpuMs` (NaN while no pass is timed) and `passMs` (null likewise), a few frames late as on the page;
   * `drawListsMs`, `pipelinesMade`, `shadersMade` this frame's. `pipelinesPending` (FX23): 1 while the worker's
   * core has a pipeline left to make once this frame's draws were recorded, whoever's it is, else 0 (0 for a frame that
   * did not run: read it only where `status` is `STATUS_OK`); with `id`, it says when what a frame listed can draw
   * (`pagePipelines.ts`).
   *
   * **What the page reads back** (W11): `answers`, the planned frame's visibility and LOD answers ({@link FrameAnswers};
   * transferred; null when the page gave no buffer and nothing was planned); `draws`, the frame's draws from the null
   * build's draw log (null on the GPU build, which keeps none), for the surface's `diagnostics().draws`;
   * `readbacks` (CM3, seam S0b), the readbacks the core answered since the last `framed`, oldest request first
   * (null: none), each buffer transferred; `spares` (W12a; null: none), the bytes of the frame's `buffer` uploads,
   * written into the core and handed back (transferred) for the page's next writes of that length.
   *
   * **The meshes the worker's core has not taken** (FX25): `refusedMeshes`, the handle of every mesh uploaded up to this
   * frame, and not freed since, whose last bytes the worker's core refuses as this frame is drawn (its device the
   * buffers, or the core the room); null: none. It is the state, said whole each frame, not the change. So a mesh whose
   * bytes went with frame `id` or an earlier one, and which is not listed, was taken; the page then counts it as sent
   * (`pageMeshes.ts`), and not before. Nothing is said of a mesh whose bytes ride a later frame, whatever its handle
   * had before, and nothing at all where `dropped` is true: the frame's uploads may not have been applied.
   * `waitingMeshes` (protocol 13, Q34): those it took whose device has yet to say that it had the memory, as a browser
   * says a frame or more later; `lostMeshes`: those it had not, whose bytes are gone, until the page hands them over
   * again. No mesh is in two of the lists.
   *
   * **The textures likewise** (protocol 13): `waitingTextures`, the page's handle of every texture sent up to this frame,
   * and not freed since, with a level the core has yet to take or whose device has yet to vouch for it (one with two
   * such levels is named twice); `lostTextures`: those whose device had no memory for them, until their levels come
   * again (`pageTextures.ts`). One the device never takes is in neither, and is said by `warned`. Null: none.
   *
   * **The buffers likewise** (FX28): `refusedBuffers`, the page's number of every buffer made up to this frame, and not
   * freed since, that the worker's core has not made, or has not written whole, for want of room; null: none.
   * `impossibleBuffers` (FX29): those its device can never make, which `refusedBuffers` does not name; null: none.
   *
   * **The page's calls the worker's side refused** (protocol 12, seam S0i): `hostRefusals`, how many of the calls
   * the page's uploads carried the worker has refused since it started, a running count that only grows: what
   * `Results.hostRefusals` is for on a page whose core is in a worker, which never sees a call's status
   * (`workerRefusals.ts`).
   *
   * **What was drawn, counted** (protocol 13): `counters` ({@link WorkerCounters}), of every answer, a frame not run
   * included (then as last counted). `passesRan`, the page's host passes that ran in the core's last frame (`pass_ran`;
   * null: none).
   *
   * **Where the plan's time went** (protocol 14): whole microseconds of the core's last plan, `stagesUs` a stage each in
   * `PLAN_STAGES`' order (`coreReport.ts`) and `passUs` the cascade planner's. A frame the core refused was planned
   * empty (0s); one it never planned (`dropped` for want of a device) leaves the plan's before it.
   *
   * **The clusters** (protocol 13): `clusters` ({@link WorkerClusterStore}); null: the worker's core holds none.
   * `kernelsRefused` (protocol 16, FX36): whether the device the worker's core draws on refused the pipeline of a
   * cluster kernel (`clusterKernels.ts`), in a frame up to this one: said in every answer from then on until the core
   * is on another device. A mesh flagged to draw by its clusters on such a device is drawn by nothing, so the page
   * keeps every one plain (`frame/clusterRows.ts`).
   *
   * **`status`** is `execute_frame`'s, -1 for a frame the core did not run, and `STATUS_NOT_READY` (`WorkerCore.ts`'
   * `NOT_SHOWN`) for one it drew while it refuses the present surface: nobody saw it, and the page asks for another.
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
      readonly scale: number;
      readonly queuedMs: number;
      readonly workerMs: number;
      readonly gpuDoneMs: number;
      readonly gpuMs: number;
      readonly passMs: Readonly<Record<string, number>> | null;
      readonly drawListsMs: number;
      readonly pipelinesMade: number;
      readonly shadersMade: number;
      readonly pipelinesPending: number;
      readonly buffer: ArrayBuffer;
      readonly answers: FrameAnswers | null;
      readonly draws: readonly WorkerDraw[] | null;
      readonly readbacks: readonly WorkerReadback[] | null;
      readonly spares: readonly ArrayBuffer[] | null;
      readonly refusedMeshes: readonly number[] | null;
      readonly waitingMeshes: readonly number[] | null;
      readonly lostMeshes: readonly number[] | null;
      readonly waitingTextures: readonly number[] | null;
      readonly lostTextures: readonly number[] | null;
      readonly refusedBuffers: readonly number[] | null;
      readonly impossibleBuffers: readonly number[] | null;
      readonly hostRefusals: number;
      readonly counters: WorkerCounters;
      readonly stagesUs: readonly number[];
      readonly passUs: number;
      readonly passesRan: readonly number[] | null;
      readonly clusters: WorkerClusterStore | null;
      readonly kernelsRefused: boolean;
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
  /**
   * The worker's core reported an error (FX23): the line `CoreHost` would warn of, `text`, for the page's console, once
   * a kind of error and World. The page puts a material's file in the place of its row (`errorWords.ts`), which only
   * the page can. `id` (FX25) is the last `frame` message whose packet the worker had handed its core by then (0: none):
   * the line's rows are that frame's, so a page whose module died since does not name them. At any time, `dispose`
   * included.
   */
  | { readonly type: "warned"; readonly text: string; readonly id: number }
  /** The worker let go of everything: it may be terminated. */
  | { readonly type: "disposed" };

const TO_WORKER = new Set<string>(["start", "canvas", "resize", "frame", "visibility", "dispose"]);
const FROM_WORKER = new Set<string>(["ready", "failed", "presenting", "framed", "device", "warned", "disposed"]);

/** Whether `data` is a message the page sends (the worker ignores anything else posted to it). */
export function isToWorker(data: unknown): data is ToWorker {
  return typeof data === "object" && data !== null && TO_WORKER.has((data as { type?: unknown }).type as string);
}

/** Whether `data` is a message the worker sends (the page ignores anything else). */
export function isFromWorker(data: unknown): data is FromWorker {
  return typeof data === "object" && data !== null && FROM_WORKER.has((data as { type?: unknown }).type as string);
}
