import { describe, expect, it } from "vitest";
import { createBitReader, createBitWriter } from "../codec";
import { readAck, writeAck } from "./wire";

describe("snapshot acks (ADR 0402, 0405)", () => {
  it("carry the ticks named in any order: late parts can come in out of tick order over two paths", () => {
    // The newest tick, then late ticks as they came: 98's part (by the socket) after 100's (by the data channel).
    const ack = { lifecycleTick: 90, ticks: [{ tick: 105, parts: [0] }, { tick: 98, parts: [1, 0] }, { tick: 100, parts: [2] }] };
    const w = createBitWriter();
    writeAck(w, ack);
    expect(readAck(createBitReader(w.finish()))).toEqual({
      lifecycleTick: 90,
      ticks: [
        { tick: 105, parts: [0] },
        { tick: 100, parts: [2] },
        { tick: 98, parts: [0, 1] },
      ],
    });
  });
});
