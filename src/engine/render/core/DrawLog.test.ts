// The draw log's decoding of a record (ADR 0834, task F10; layout revision 9's viewport and scissor), through
// `DrawLog.last` over a stand-in for the host's draw-log call that copies hand-built `DrawLogEntry` records, laid out
// by the generated layout. What the null device records is `frame/draws.test.ts`'s, through the surface.
import { describe, expect, it } from "vitest";
import { DRAW_LOG_ENTRY, DRAW_LOG_FLAGS, PASS_NAME_TONEMAP } from "./abi";
import type { CoreHost } from "./CoreHost";
import { DrawLog } from "./DrawLog";

interface Record {
  flags: number;
  viewport?: readonly number[];
  scissor?: readonly number[];
}

/** A host whose draw log holds `records` of frame 7, copied out at the argument block as `draw_log` copies them. */
function hostWith(records: readonly Record[]): CoreHost {
  const buffer = new ArrayBuffer(8192);
  const data = new DataView(buffer);
  const at = 256;
  let pending = [...records];
  const f = DRAW_LOG_ENTRY.fields;
  return {
    device: "null",
    settings: { frame: 7 },
    memory: { call: { args_ptr: () => at }, sync: () => {}, data },
    drawLog(out: number, capacity: number): number {
      const n = Math.min(capacity, pending.length);
      for (let i = 0; i < n; i++) {
        const rec = pending[i]!, r = out + i * DRAW_LOG_ENTRY.stride;
        data.setUint32(r + f.frame.offset, 7, true);
        data.setUint32(r + f.passName.offset, PASS_NAME_TONEMAP, true);
        data.setUint32(r + f.count.offset, 3, true);
        data.setUint32(r + f.instanceCount.offset, 1, true);
        data.setUint16(r + f.flags.offset, rec.flags, true);
        // whatever the device left in a field its flag does not set is not read
        for (let k = 0; k < 6; k++) data.setFloat32(r + f.viewport.offset + k * 4, rec.viewport?.[k] ?? 123, true);
        for (let k = 0; k < 4; k++) data.setUint32(r + f.scissor.offset + k * 4, rec.scissor?.[k] ?? 456, true);
      }
      pending = pending.slice(n);
      return n;
    },
  } as unknown as CoreHost;
}

describe("the draw log's records (revision 9)", () => {
  it("reads a draw's viewport and scissor where their flags say the device recorded them, and undefined where not", () => {
    const log = new DrawLog(
      hostWith([
        { flags: DRAW_LOG_FLAGS.VIEWPORT_SET | DRAW_LOG_FLAGS.SCISSOR_SET, viewport: [400, 0, 400, 450, 0, 1], scissor: [400, 0, 400, 450] },
        { flags: DRAW_LOG_FLAGS.VIEWPORT_SET, viewport: [0, 0, 400, 450, 0, 1] },
        { flags: 0 },
      ]),
    );
    const draws = log.last()!;
    expect(draws).toHaveLength(3);
    expect(draws[0]).toMatchObject({ pass: "tonemap", count: 3, viewport: { x: 400, y: 0, width: 400, height: 450, minDepth: 0, maxDepth: 1 }, scissor: { x: 400, y: 0, width: 400, height: 450 } });
    expect(draws[1]!.viewport).toEqual({ x: 0, y: 0, width: 400, height: 450, minDepth: 0, maxDepth: 1 });
    expect(draws[1]!.scissor).toBeUndefined();
    expect(draws[2]!.viewport).toBeUndefined();
    expect(draws[2]!.scissor).toBeUndefined();
  });
});
