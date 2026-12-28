/**
 * @internal The worker's end of the page's occluder declarations (CM3 task W12b; `protocol.ts`' uploads `occluder` and
 * `occluderFree`): each made in the worker core's occlusion stage, whose store copies what it is given. The page's end
 * is `pageCalls.ts`, over `Occluders.ts`' blocks.
 *
 * **In a frame:** {@link WorkerOccluders.take} the uploads as they arrive, whether or not the core has a device then,
 * and {@link WorkerOccluders.apply} after `frame_begin` and before `plan`, in the page's order. A declaration of an id
 * takes the place of one of it still waiting.
 *
 * **What waits, and what ends it:** a block the module has no memory to stage, with all after it, is tried again each
 * frame, until it is staged, the page declares or frees its id again, or the worker goes. One the core refuses is
 * counted and said, and not tried again, as on the page: its renderers hide nothing.
 *
 * **A device replaced** takes nothing from the stage, and a new worker starts with none; the page cannot tell them apart
 * and declares everything again, once, under the same ids, which replaces what is there.
 */
import { OCCLUDER, OCCLUDER_GEOMETRY, STATUS_OK, WIRE_HEADER } from "../abi";
import { coreBuffers } from "../coreBuffers";
import type { CoreHost } from "../CoreHost";
import type { HostBuffers } from "../HostBuffers";
import type { OccluderUpload, Upload } from "./protocol";
import type { WorkerRefusals } from "./workerRefusals";

/** A declaration to make: the page's block, or a record alone that declares nothing. */
interface Waiting {
  readonly what: OccluderUpload;
  readonly id: number;
  readonly block: Uint8Array;
}

/** Where each record's addresses are; the page gives them as byte offsets from the record. */
const POINTERS: Readonly<Record<OccluderUpload, readonly number[]>> = {
  geometry: [OCCLUDER_GEOMETRY.fields.positions.offset, OCCLUDER_GEOMETRY.fields.indices.offset, OCCLUDER_GEOMETRY.fields.errors.offset, OCCLUDER_GEOMETRY.fields.neighbors.offset],
  occluder: [OCCLUDER.fields.geometries.offset],
};

/** The record of each kind that declares nothing: no triangles, or no geometry behind a material that hides nothing. */
const NOTHING: Readonly<Record<OccluderUpload, Uint8Array>> = { geometry: blank(OCCLUDER_GEOMETRY), occluder: blank(OCCLUDER) };

function blank(record: typeof OCCLUDER | typeof OCCLUDER_GEOMETRY): Uint8Array {
  const data = new DataView(new ArrayBuffer(record.stride));
  data.setUint16(WIRE_HEADER.opcode, record.opcode, true);
  data.setUint16(WIRE_HEADER.version, record.version, true);
  return new Uint8Array(data.buffer);
}

/** See the file's header. One a worker's core. */
export class WorkerOccluders {
  private readonly waiting: Waiting[] = [];

  /** @param refusals where a declaration the core refuses is counted and said */
  constructor(private readonly refusals: WorkerRefusals) {}

  /** The frame's declarations, to be made by {@link apply}. */
  take(uploads: readonly Upload[] | null): void {
    if (!uploads) return;
    for (let i = 0; i < uploads.length; i++) {
      const u = uploads[i]!;
      if (u.kind !== "occluder" && u.kind !== "occluderFree") continue;
      const at = this.waiting.findIndex((w) => w.what === u.what && w.id === u.id);
      if (at >= 0) this.waiting.splice(at, 1);
      this.waiting.push({ what: u.what, id: u.id, block: u.kind === "occluder" ? new Uint8Array(u.bytes) : NOTHING[u.what] });
    }
  }

  /** After the frame's `frame_begin`, before its `plan`: what waits, in order. */
  apply(host: CoreHost): void {
    const waiting = this.waiting;
    if (waiting.length === 0) return;
    let done = 0;
    while (done < waiting.length && this.declare(host, waiting[done]!)) done++;
    waiting.splice(0, done);
  }

  /** One declaration; false while the module has no memory to stage it. */
  private declare(host: CoreHost, { what, id, block }: Waiting): boolean {
    const at = (coreBuffers(host) as HostBuffers).staged(block);
    if (at === 0) return false;
    const memory = host.memory;
    memory.sync();
    const pointers = POINTERS[what], data = memory.data;
    for (let i = 0; i < pointers.length; i++) data.setUint32(at + pointers[i]!, data.getUint32(at + pointers[i]!, true) + at, true);
    const status = what === "geometry" ? memory.call.occlusion_geometry(id, at) : memory.call.occlusion_occluder(id, at);
    if (status !== STATUS_OK) this.refusals.refuse(`occluder ${what}`,`the worker's render core refused an ${what === "geometry" ? "occluder's geometry" : "occluder"} (status ${status}): what it is made for hides nothing behind it`);
    return true;
  }
}
