/**
 * Reading one of the render core's rings (ADR 0827; `proof-layouts.md` section 4): the results ring (counters, pass
 * times, pipelines done, frames done, readbacks, assets ready, device lost and restored: all eight kinds of layout
 * revision 6) and the error ring.
 *
 * A ring is a header record (`RingHeader`: `head`, `tail`, `capacity`, `lost`) at the address `results_ptr` or
 * `errors_ptr` gives, then its data, {@link RING_DATA} bytes after that address. The header's units are bytes: `head`
 * and `tail` are offsets into the data. A record is never split: where one would not fit before the end, the core
 * leaves a zero word (no record has opcode 0) and puts the record at offset 0. The core alone writes the header; a
 * reader goes from `tail` to `head` and then tells the core how many records it read (`results_ack`, `errors_ack`).
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import { ASSET_READY, COUNTERS, DEVICE_LOST, DEVICE_RESTORED, ERROR, FRAME_DONE, PASS_TIME, PIPELINE_DONE, READBACK, RING_HEADER, WIRE_HEADER } from "./abi";

/** Where a ring's data starts, in bytes from its header. */
export const RING_DATA = 32;

/** The records a ring holds: a record's opcode gives its stride. */
const RECORDS = [PASS_TIME, PIPELINE_DONE, FRAME_DONE, COUNTERS, READBACK, ASSET_READY, DEVICE_LOST, DEVICE_RESTORED, ERROR] as const;

function strideOf(opcode: number): number {
  for (let i = 0; i < RECORDS.length; i++) if (RECORDS[i]!.opcode === opcode) return RECORDS[i]!.stride;
  return 0;
}

/**
 * What {@link readRing} calls for each record, oldest first: the record's opcode (compare it with a generated
 * record's `opcode`, such as `PASS_TIME.opcode`), and where the record starts in `data` (its fields are at the
 * offsets the generated record gives, from there). `data` is the memory as it is during the call: don't keep it.
 */
export type RingVisitor = (opcode: number, data: DataView, at: number) => void;

/**
 * Visits the records of the ring whose header is at `ring` in `data`, from its `tail` to its `head`, and returns how
 * many there are: the number to acknowledge. `visit` null only counts. A ring that is not there yet (`ring` 0) has
 * none. Reading stops at bytes that are no record of the family (the count is then what was read before them): a kind the layout does not list ends the read, since the ring carries no length to step over it.
 * Allocates nothing and changes nothing: the same records are there until the core is told they were read.
 */
export function readRing(data: DataView, ring: number, visit: RingVisitor | null): number {
  if (ring === 0) return 0;
  const f = RING_HEADER.fields;
  const head = data.getUint32(ring + f.head.offset, true);
  const capacity = data.getUint32(ring + f.capacity.offset, true);
  let tail = data.getUint32(ring + f.tail.offset, true);
  const base = ring + RING_DATA;
  let count = 0;
  let wrapped = false;
  while (tail !== head) {
    const opcode = capacity - tail < 4 ? 0 : data.getUint16(base + tail + WIRE_HEADER.opcode, true);
    if (opcode === 0) {
      // the rest of the data is skipped, once: a second wrap without a record is not a ring the core wrote
      if (wrapped || tail === 0) break;
      wrapped = true;
      tail = 0;
      continue;
    }
    const stride = strideOf(opcode);
    if (stride === 0 || tail + stride > capacity) break;
    if (visit) visit(opcode, data, base + tail);
    count++;
    wrapped = false;
    tail += stride;
    if (tail >= capacity) tail = 0;
  }
  return count;
}
