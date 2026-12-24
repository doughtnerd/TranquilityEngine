// Reading the render core's rings (ADR 0827; `proof-layouts.md` section 4): rings laid out by hand as the core lays
// them out, read through `readRing`.
import { describe, expect, it } from "vitest";
import { ERROR, FRAME_DONE, PASS_TIME, RING_HEADER, WIRE_HEADER } from "./abi";
import { readRing, RING_DATA } from "./rings";

/** A ring of `capacity` data bytes at address 64 of a buffer, with nothing in it. */
function ring(capacity: number): { data: DataView; at: number; put(offset: number, record: { opcode: number; stride: number }, mark: number): void; set(head: number, tail: number): void } {
  const at = 64;
  const data = new DataView(new ArrayBuffer(at + RING_DATA + capacity));
  const f = RING_HEADER.fields;
  data.setUint32(at + f.capacity.offset, capacity, true);
  return {
    data,
    at,
    put(offset, record, mark) {
      data.setUint16(at + RING_DATA + offset + WIRE_HEADER.opcode, record.opcode, true);
      data.setUint32(at + RING_DATA + offset + 4, mark, true); // the record's first field
    },
    set(head, tail) {
      data.setUint32(at + f.head.offset, head, true);
      data.setUint32(at + f.tail.offset, tail, true);
    },
  };
}

/** What `readRing` visits: each record's opcode and the mark `put` gave it. */
function read(r: { data: DataView; at: number }): { count: number; seen: [number, number][] } {
  const seen: [number, number][] = [];
  const count = readRing(r.data, r.at, (opcode, data, at) => seen.push([opcode, data.getUint32(at + 4, true)]));
  return { count, seen };
}

describe("readRing", () => {
  it("reads nothing from a ring that is not there, or is empty", () => {
    const r = ring(256);
    expect(readRing(r.data, 0, null)).toBe(0);
    expect(read(r)).toEqual({ count: 0, seen: [] });
    r.set(48, 48);
    expect(read(r).count).toBe(0);
  });

  it("visits the records from tail to head, oldest first, each at its own stride", () => {
    const r = ring(256);
    r.put(0, ERROR, 1);
    r.put(ERROR.stride, PASS_TIME, 2);
    r.put(ERROR.stride + PASS_TIME.stride, FRAME_DONE, 3);
    r.set(ERROR.stride + PASS_TIME.stride + FRAME_DONE.stride, 0);
    expect(read(r)).toEqual({ count: 3, seen: [[ERROR.opcode, 1], [PASS_TIME.opcode, 2], [FRAME_DONE.opcode, 3]] });
    // counting alone gives the same number, and reading changes nothing
    expect(readRing(r.data, r.at, null)).toBe(3);
    expect(read(r).count).toBe(3);
    // from a later tail: what is left
    r.set(ERROR.stride + PASS_TIME.stride + FRAME_DONE.stride, ERROR.stride);
    expect(read(r).seen.map(([, mark]) => mark)).toEqual([2, 3]);
  });

  it("follows the zero word the core leaves where a record did not fit before the end", () => {
    // three errors' room and 8 bytes more, which no error fits in
    const r = ring(3 * ERROR.stride + 8);
    r.put(2 * ERROR.stride, ERROR, 7);
    // the 8 bytes after it start with the zero word; the next record is at 0
    r.put(0, ERROR, 8);
    r.set(ERROR.stride, 2 * ERROR.stride); // the tail at the third record, the head past the one at 0
    expect(read(r)).toEqual({ count: 2, seen: [[ERROR.opcode, 7], [ERROR.opcode, 8]] });
  });

  it("wraps at the end of the data when the last record ends there", () => {
    const s = ring(3 * ERROR.stride);
    s.put(2 * ERROR.stride, ERROR, 1);
    s.put(0, ERROR, 2);
    s.set(ERROR.stride, 2 * ERROR.stride);
    expect(read(s).seen.map(([, mark]) => mark)).toEqual([1, 2]);
  });

  it("stops at bytes that are no record", () => {
    const r = ring(256);
    r.put(0, ERROR, 1);
    r.put(ERROR.stride, { opcode: 0x7777, stride: 16 }, 2);
    r.set(2 * ERROR.stride, 0);
    expect(read(r)).toEqual({ count: 1, seen: [[ERROR.opcode, 1]] });
  });
});
