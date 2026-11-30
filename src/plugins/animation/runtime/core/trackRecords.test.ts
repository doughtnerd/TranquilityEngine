// ADR 0610: the `tracks` family's per-frame records, read out of the core's memory as plain copies before any is
// resolved (resolving reads clip tables, which can call into the core and grow its memory, detaching every view).
import { describe, expect, it } from "vitest";
import { AUDIO, CONTROL, EVENT, MARKER, NOTIFY_STATE } from "../wasm/wire/tracks";
import { putRecord } from "./records";
import { readTrackRecords, type TrackRecord } from "./trackRecords";

/** Records laid out one after another from byte `base` of a fresh buffer: the buffer, and where they end. */
function layout(base: number, write: (view: DataView, at: number) => number): { view: DataView; end: number } {
  const view = new DataView(new ArrayBuffer(1024));
  return { view, end: write(view, base) };
}

describe("readTrackRecords", () => {
  it("keeps notifies, notify states, audio and control keys, steps over markers, in order", () => {
    const { view, end } = layout(64, (v, at) => {
      at += putRecord(v, at, EVENT, { instance: 3, clip: 9, method: 2, args: 0xffffffff, time: 0.5 });
      at += putRecord(v, at, MARKER, { instance: 3, clip: 9 });
      at += putRecord(v, at, NOTIFY_STATE, { instance: 3, clip: 9, method: 4, phase: 1 });
      at += putRecord(v, at, AUDIO, { instance: 3, clip: 9, asset: 5, weight: 0.25 });
      at += putRecord(v, at, CONTROL, { instance: 4, clip: 8, control: 1, duration: 2 });
      return at;
    });
    const out = readTrackRecords(view, 64, end - 64, []);
    expect(out.map((r) => r.kind)).toEqual(["event", "notifyState", "audio", "control"]);
    expect(out[0]!.fields).toMatchObject({ instance: 3, clip: 9, method: 2, args: 0xffffffff, time: 0.5 });
    expect(out[2]!.fields).toMatchObject({ asset: 5, weight: 0.25 });
    expect(out[3]!.fields).toMatchObject({ instance: 4, clip: 8, control: 1, duration: 2 });
  });

  it("reads at most `count` records, appending to `out`", () => {
    const { view, end } = layout(0, (v, at) => {
      for (let i = 0; i < 3; i++) at += putRecord(v, at, EVENT, { method: i });
      return at;
    });
    const out: TrackRecord[] = readTrackRecords(view, EVENT.stride * 2, EVENT.stride, []);
    readTrackRecords(view, 0, end, out, 2);
    expect(out.map((r) => r.kind === "event" && r.fields.method)).toEqual([2, 0, 1]);
  });

  it("stops at an opcode it doesn't know, and at a record that runs past the range", () => {
    const { view, end } = layout(0, (v, at) => {
      at += putRecord(v, at, EVENT, { method: 1 });
      v.setUint16(at, 0x7777, true); // not a tracks record: what follows can't be read
      at += 16;
      return at + putRecord(v, at, EVENT, { method: 2 });
    });
    expect(readTrackRecords(view, 0, end, []).length).toBe(1);
    // The range ends inside the second record: only the first is whole.
    const two = layout(0, (v, at) => at + putRecord(v, at, EVENT, {}) + putRecord(v, at + EVENT.stride, EVENT, {}));
    expect(readTrackRecords(two.view, 0, two.end, []).length).toBe(2);
    expect(readTrackRecords(two.view, 0, two.end - 1, []).length).toBe(1);
  });

  it("returns copies that outlive the memory they were read from", () => {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const view = new DataView(memory.buffer);
    const end = 16 + putRecord(view, 16, AUDIO, { clip: 7, asset: 3, weight: 1 });
    const out = readTrackRecords(view, 16, end - 16, []);
    // What a call into the core can do: grow its memory, which detaches the old buffer and every view over it.
    memory.grow(1);
    expect(() => view.getUint16(16, true)).toThrow(TypeError);
    expect(out[0]).toEqual({ kind: "audio", fields: expect.objectContaining({ clip: 7, asset: 3, weight: 1 }) });
  });
});
