// The draw log's decoding of a record (ADR 0834, task F10; layout revision 9's viewport and scissor), through
// `DrawLog.last` over a stand-in for the host's draw-log call that copies hand-built `DrawLogEntry` records, laid out
// by the generated layout. What the null device records is `frame/draws.test.ts`'s, through the surface.
import { describe, expect, it } from "vitest";
import { DRAW_LOG_ENTRY, DRAW_LOG_FLAGS, PASS_NAME_SKIN, PASS_NAME_TONEMAP } from "./abi";
import type { CoreHost } from "./CoreHost";
import { DrawLog } from "./DrawLog";
import { KEY_RANGE_NAMES } from "./passNames";
import { PassRecord } from "./PassRecord";

interface Record {
  flags: number;
  passName?: number;
  pipelineKey?: number;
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
        data.setUint32(r + f.passName.offset, rec.passName ?? PASS_NAME_TONEMAP, true);
        data.setUint32(r + f.pipelineKey.offset, rec.pipelineKey ?? 0, true);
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

describe("the draw log's names agree with the pass record's", () => {
  const FIRST_KIND_RANGE = 7;
  /** The draws of one frame whose keys are range `id`'s variant 5, indexed 3 (`index << 10 | echo`). */
  function drawnIn(ids: readonly number[], passName: (id: number) => number | undefined) {
    const records = ids.map((id) => ({ flags: 0, passName: passName(id), pipelineKey: ((id << 24) | (3 << 10) | 5) >>> 0 }));
    return new DrawLog(hostWith(records)).last()!;
  }

  it("prints every key range the core has by its name, and the index and echo as the key's low bits", () => {
    const ids = KEY_RANGE_NAMES.map((_, id) => id);
    const draws = drawnIn(ids, () => undefined);
    expect(draws).toHaveLength(29);
    draws.forEach((d, id) => expect(d.pipeline).toBe(`${KEY_RANGE_NAMES[id]}/c05`));
    expect(draws.some((d) => d.pipeline.startsWith("pass "))).toBe(false);
  });

  it("names a kind's draws and its pass-time record entry the same", () => {
    // key ranges 7 to 22 are the kinds' passes, the volumetric fog's and the virtual maps', whose pass names are 80 to 95 in the same order
    const kinds = KEY_RANGE_NAMES.slice(FIRST_KIND_RANGE).map((_, i) => FIRST_KIND_RANGE + i);
    const draws = drawnIn(kinds, (id) => PASS_NAME_SKIN + id - FIRST_KIND_RANGE);
    const record = new PassRecord();
    record.begin();
    for (const d of draws) record.add(d.passName, 1);
    const recorded = Object.keys(record.record);
    expect(recorded).toHaveLength(kinds.length);
    draws.forEach((d, i) => {
      expect(d.pass).toBe(KEY_RANGE_NAMES[kinds[i]!]);
      expect(d.pipeline.split("/")[0]).toBe(d.pass);
      expect(recorded[i]).toBe(`core / ${d.pass}`);
    });
  });

  it("names a shadow map's draws `shadow<i>`, as the record does", () => {
    const draws = drawnIn([5], () => 16 + 2);
    expect(draws[0]!.pass).toBe("shadow2");
  });
});
