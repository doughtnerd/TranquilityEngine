/**
 * Walking the results ring over every kind of record it holds (ADR 0827; `api-and-models.md` section 3.6). The same
 * walk as `rings.ts`' `readRing` (a header, data {@link RING_DATA} bytes after it, records never split, a zero word where
 * one would not fit before the end), over all nine kinds of the results ring: layout revision 6 added `Readback`,
 * `AssetReady`, `DeviceLost` and `DeviceRestored`, which `readRing`'s list (`rings.ts`, not this task's file) does not
 * know. A ring holding one of them stops `readRing`, and `Results.acknowledge` would then leave the records after it
 * in the ring for ever. Once `rings.ts` lists the four kinds this module can go and `Results` can call `readRing`.
 *
 * **An unknown kind ends the walk.** A record's header is its opcode and its version: the ring carries no length, the
 * generated descriptor of the kind gives the stride, so a kind this module has no descriptor for cannot be stepped
 * over (the core's own `skip_oldest` clears the ring there, `results.rs`). The records before it were read; the
 * count says how many. Nothing after it is misread as a record.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import { ASSET_READY, COUNTERS, DEVICE_LOST, DEVICE_RESTORED, FRAME_DONE, PASS_TIME, PIPELINE_DONE, READBACK, RING_HEADER, WIRE_HEADER } from "./abi";
import type { RingVisitor } from "./rings";

/** Where a ring's data starts, in bytes from its header (`rings.ts`' `RING_DATA`). */
const RING_DATA = 32;

/** The records of the results ring (the error ring's `Error` is `readRing`'s). */
export const RESULT_RECORDS = [PASS_TIME, PIPELINE_DONE, FRAME_DONE, COUNTERS, READBACK, ASSET_READY, DEVICE_LOST, DEVICE_RESTORED] as const;

/** The first opcode of the family the results ring holds, and the strides by the opcode less it (0: no such kind). */
const FIRST = Math.min(...RESULT_RECORDS.map((record) => record.opcode));
const STRIDES = new Uint16Array(Math.max(...RESULT_RECORDS.map((record) => record.opcode)) - FIRST + 1);
for (const record of RESULT_RECORDS) STRIDES[record.opcode - FIRST] = record.stride;

/** The stride of a kind of record of the results ring, or 0 for an opcode that is none of them. */
export function resultStride(opcode: number): number {
  const at = opcode - FIRST;
  return at >= 0 && at < STRIDES.length ? STRIDES[at]! : 0;
}

/**
 * Visits the records of the results ring whose header is at `ring` in `data`, from its `tail` to its `head`, and
 * returns how many there are: the number to acknowledge (what `readRing` does, for every kind of the results ring).
 * `visit` null only counts. A ring that is not there yet (`ring` 0) has none. Allocates nothing and changes nothing.
 */
export function walkResults(data: DataView, ring: number, visit: RingVisitor | null): number {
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
    const stride = resultStride(opcode);
    if (stride === 0 || tail + stride > capacity) break;
    if (visit) visit(opcode, data, base + tail);
    count++;
    wrapped = false;
    tail += stride;
    if (tail >= capacity) tail = 0;
  }
  return count;
}
