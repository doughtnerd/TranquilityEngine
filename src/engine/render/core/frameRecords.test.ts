// The frame records' block (`frameRecords.ts`): what a writer is given, and what a worker does with the textures the
// records name. That the core reads them is `render-core/tests/frame_records.rs`' and the built modules' own
// (`render-page/tests/parity.test.mjs`); that the host puts them behind the settings, `CoreHost.test.ts`'.
import { describe, expect, it } from "vitest";
import { COOKIE_RECT, IES_PROFILE, SKY_VALUES } from "./abi";
import { FRAME_RECORDS_MOST, FrameRecords, mapRecordTextures } from "./frameRecords";

describe("a frame's records", () => {
  it("gives each record a zeroed place on 8 bytes, whatever the frame before left there", () => {
    const records = new FrameRecords();
    for (const layout of [COOKIE_RECT, SKY_VALUES]) records.add(layout);
    for (let i = 4; i < records.length; i++) records.data.setUint8(i, 0xff);
    records.clear();
    expect(records.length).toBe(0);
    expect([records.add(COOKIE_RECT), records.add(IES_PROFILE)]).toEqual([0, 32]);
    const bytes = Array.from({ length: records.length }, (_, i) => records.data.getUint8(i));
    const header = (layout: { opcode: number; version: number }): number[] => [layout.opcode & 0xff, layout.opcode >> 8, layout.version, 0];
    expect(bytes.slice(0, 4)).toEqual(header(COOKIE_RECT));
    expect(bytes.slice(32, 36)).toEqual(header(IES_PROFILE));
    expect([...bytes.slice(4, 32), ...bytes.slice(36)].every((byte) => byte === 0)).toBe(true); // (the gap too)
  });

  it("refuses one more than the block holds, by its kind, and keeps the others", () => {
    const records = new FrameRecords();
    while (records.length + SKY_VALUES.stride <= FRAME_RECORDS_MOST) records.add(SKY_VALUES);
    const held = records.length;
    expect(() => records.add(SKY_VALUES)).toThrow(/at most \d+ bytes.*kind 0x201a/);
    expect(records.length).toBe(held);
  });

  it("maps the textures the records name, and nothing else of them", () => {
    const records = new FrameRecords();
    const cookie = records.add(COOKIE_RECT), sky = records.add(SKY_VALUES), second = records.add(COOKIE_RECT);
    const { data } = records, moon = sky + SKY_VALUES.fields.moonTexture.offset, milkyWay = sky + SKY_VALUES.fields.milkyWayTexture.offset;
    data.setUint32(cookie + COOKIE_RECT.fields.row.offset, 5, true);
    data.setUint32(cookie + COOKIE_RECT.fields.image.offset, 5, true);
    data.setUint32(second + COOKIE_RECT.fields.image.offset, 9, true); // (no level of it yet)
    data.setUint32(moon, 6, true);
    data.setUint32(milkyWay, 7, true);
    data.setUint32(sky + SKY_VALUES.fields.bakeVersion.offset, 6, true);
    const core = new Map([[5, 50], [6, 60], [7, 70]]);
    const read = (at: number): number => data.getUint32(at, true);
    mapRecordTextures(data, 0, records.length, (page) => core.get(page) ?? 0);
    expect([read(cookie + COOKIE_RECT.fields.image.offset), read(second + COOKIE_RECT.fields.image.offset), read(moon), read(milkyWay)]).toEqual([50, 0, 60, 70]);
    expect([read(cookie + COOKIE_RECT.fields.row.offset), read(sky + SKY_VALUES.fields.bakeVersion.offset)]).toEqual([5, 6]);
  });

  it("maps none past a record of a kind it does not know, which the core refuses by name", () => {
    const records = new FrameRecords();
    const unknown = records.add(COOKIE_RECT), cookie = records.add(COOKIE_RECT);
    records.data.setUint16(unknown, 0x20ee, true);
    records.data.setUint32(cookie + COOKIE_RECT.fields.image.offset, 5, true);
    mapRecordTextures(records.data, 0, records.length, () => 50);
    expect(records.data.getUint32(cookie + COOKIE_RECT.fields.image.offset, true)).toBe(5);
  });
});
