// Test helper (not engine code): a results ring laid out in a plain buffer the way the core lays it out (a header, the
// data after it, a zero word where a record would not fit before the end), and a `CoreMemory` that answers `Results`'
// calls about it, for the tests of the records the built module cannot produce yet.
import { ASSET_READY, COUNTERS, DEVICE_LOST, DEVICE_RESTORED, FRAME_DONE, PASS_TIME, PIPELINE_DONE, READBACK, RING_HEADER, WIRE_HEADER } from "../render/core/abi";
import type { CoreMemory } from "../render/core/CoreMemory";
import type { PlanCounts } from "../render/core/Results";

/** A record's size by its opcode, from the generated layout (the rig lays records out itself, as the core does). */
const STRIDES = new Map<number, number>([PASS_TIME, PIPELINE_DONE, FRAME_DONE, COUNTERS, READBACK, ASSET_READY, DEVICE_LOST, DEVICE_RESTORED].map((r) => [r.opcode, r.stride]));

const RING = 1024;
const RING_DATA = 32;
/** Where `Results` is told to have the core write the diagnostics record (`args_ptr`). */
export const ARGS = 8192;

export interface Record_ {
  readonly opcode: number;
  readonly version: number;
  readonly stride: number;
}

/** A results ring in a plain buffer, written as the core writes it, and a `CoreMemory` that answers `Results`' calls about it. */
export function rig(capacity = 512) {
  const data = new DataView(new ArrayBuffer(1 << 14));
  const acked: number[] = [];
  let head = 0;
  let tail = 0;
  let called = 0;
  const base = RING + RING_DATA;
  const header = (): void => {
    const f = RING_HEADER.fields;
    data.setUint32(RING + f.head.offset, head, true);
    data.setUint32(RING + f.tail.offset, tail, true);
    data.setUint32(RING + f.capacity.offset, capacity, true);
  };
  header();
  const memory = {
    call: {
      results_ptr: () => RING,
      errors_ptr: () => 0,
      args_ptr: () => ARGS,
      diagnostics: () => void called++,
      results_ack: (n: number) => void acked.push(n),
    },
    sync: () => undefined,
    data,
  } as unknown as CoreMemory;
  return {
    data,
    memory,
    acked,
    get diagnosticsCalls() {
      return called;
    },
    /** Appends a record, wrapping as the core does: a zero word, then offset 0, where it would not fit before the end. */
    push(record: Record_, write: (at: number) => void): void {
      if (capacity - head < record.stride) {
        if (capacity - head >= 4) data.setUint32(base + head, 0, true);
        head = 0;
      }
      const at = base + head;
      data.setUint16(at + WIRE_HEADER.opcode, record.opcode, true);
      data.setUint16(at + WIRE_HEADER.version, record.version, true);
      write(at);
      head += record.stride;
      if (head >= capacity) head = 0;
      header();
    },
    /** The host acknowledged `n` records: the tail moves past them, over a wrap too. */
    consume(n: number): void {
      for (let i = 0; i < n; i++) {
        if (capacity - tail < 4 || data.getUint16(base + tail, true) === 0) tail = 0;
        tail += STRIDES.get(data.getUint16(base + tail, true)) ?? 0;
        if (tail >= capacity) tail = 0;
      }
      header();
    },
    get head() {
      return head;
    },
  };
}

export type Rig = ReturnType<typeof rig>;

export const u32 = (r: Rig, at: number, v: number): void => r.data.setUint32(at, v, true);

export function passTime(r: Rig, name: number, micros: number, frame = 1): void {
  r.push(PASS_TIME, (at) => {
    u32(r, at + PASS_TIME.fields.passName.offset, name);
    u32(r, at + PASS_TIME.fields.micros.offset, micros);
    u32(r, at + PASS_TIME.fields.frame.offset, frame);
  });
}
export function frameDone(r: Rig, frame: number, gpuMicros: number): void {
  r.push(FRAME_DONE, (at) => {
    u32(r, at + FRAME_DONE.fields.frame.offset, frame);
    u32(r, at + FRAME_DONE.fields.gpuMicros.offset, gpuMicros);
  });
}
export function pipelineDone(r: Rig, status: number): void {
  r.push(PIPELINE_DONE, (at) => {
    u32(r, at + PIPELINE_DONE.fields.keyHash.offset, 0xabcd);
    u32(r, at + PIPELINE_DONE.fields.status.offset, status);
    u32(r, at + PIPELINE_DONE.fields.micros.offset, 12);
  });
}
export function counters(r: Rig, frame: number, kind: number, lanes: number[], floatLane = -1): void {
  r.push(COUNTERS, (at) => {
    u32(r, at + COUNTERS.fields.frame.offset, frame);
    u32(r, at + COUNTERS.fields.kind.offset, kind);
    lanes.forEach((v, i) => {
      if (i === floatLane) r.data.setFloat32(at + COUNTERS.fields.values.offset + i * 4, v, true);
      else u32(r, at + COUNTERS.fields.values.offset + i * 4, v);
    });
  });
}
export function readback(r: Rig, frame: number, kind: number, view: number, values: number[], ids: number[] = []): void {
  r.push(READBACK, (at) => {
    u32(r, at + READBACK.fields.frame.offset, frame);
    u32(r, at + READBACK.fields.kind.offset, kind);
    u32(r, at + READBACK.fields.view.offset, view);
    values.forEach((v, i) => r.data.setFloat32(at + READBACK.fields.values.offset + i * 4, v, true));
    ids.forEach((v, i) => u32(r, at + READBACK.fields.ids.offset + i * 4, v));
  });
}
export function assetReady(r: Rig, handle: number, kind: number, status: number, frame: number): void {
  r.push(ASSET_READY, (at) => {
    u32(r, at + ASSET_READY.fields.handle.offset, handle);
    u32(r, at + ASSET_READY.fields.kind.offset, kind);
    u32(r, at + ASSET_READY.fields.status.offset, status);
    u32(r, at + ASSET_READY.fields.frame.offset, frame);
  });
}
export function deviceLost(r: Rig, frame: number, reason: number, textId: number): void {
  r.push(DEVICE_LOST, (at) => {
    u32(r, at + DEVICE_LOST.fields.frame.offset, frame);
    u32(r, at + DEVICE_LOST.fields.reason.offset, reason);
    u32(r, at + DEVICE_LOST.fields.textId.offset, textId);
  });
}
export function deviceRestored(r: Rig, frame: number): void {
  r.push(DEVICE_RESTORED, (at) => u32(r, at + DEVICE_RESTORED.fields.frame.offset, frame));
}

export function plan(over: Partial<PlanCounts> = {}): PlanCounts {
  return { frame: 20, refused: false, drawCalls: 0, triangles: 0, stageUs: new Uint32Array(6), ...over };
}

