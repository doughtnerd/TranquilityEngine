// ADR 0786 §1.3: cell entries and the cells archive read back as written; bad bytes throw rather than misread.
import { describe, expect, it } from "vitest";
import {
  ARCHIVE_FLAGS,
  ARCHIVE_HEADER_BYTES,
  COLLIDER_ROW,
  DRAW_FLAGS,
  DRAW_ROW,
  ENTRY_ALIGN,
  archiveTocLength,
  inflateEntry,
  readArchiveToc,
  readCellEntry,
  sectionRows,
  writeCellArchive,
  writeCellEntry,
  type CellHeaderInput,
} from "./cellFile";
import { cellKey } from "./grid";

const header: CellHeaderInput = {
  key: "0,3,-2",
  origin: [384.000000001, 0, -256],
  counts: { draws: 3, lodGroups: 0, colliders: 1, shapes: 1, actors: 0 },
  assets: [4, 9],
};

/** Three draw rows: asset, mesh, material, flags, then a 3 × 4 matrix. */
function drawRows(): Uint8Array {
  const buffer = new ArrayBuffer(3 * DRAW_ROW.BYTES);
  const words = new Uint32Array(buffer), floats = new Float32Array(buffer);
  for (let r = 0; r < 3; r++) {
    const o = r * DRAW_ROW.WORDS;
    words[o + DRAW_ROW.ASSET] = r % 2;
    words[o + DRAW_ROW.MESH] = r;
    words[o + DRAW_ROW.MATERIAL] = 0xffffffff;
    words[o + DRAW_ROW.FLAGS] = DRAW_FLAGS.CASTS | (1 << DRAW_FLAGS.LAYER_SHIFT) | ((r + 1) << DRAW_FLAGS.LOD_SHIFT);
    for (let k = 0; k < 12; k++) floats[o + DRAW_ROW.MATRIX + k] = r * 100 + k + 0.5;
  }
  return new Uint8Array(buffer);
}

const json = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));

describe("cell entries (ADR 0786 §1.3)", () => {
  it("read back their header and sections, each section 16-byte aligned, as views", () => {
    const draws = drawRows();
    const colliders = new Uint8Array(COLLIDER_ROW.BYTES).fill(7);
    const shapes = json([{ box: [1, 2, 3] }]);
    const statics = json({ lights: [{ color: "#ffaa00", range: 12 }] });
    const bytes = writeCellEntry(header, [
      { kind: "draws", bytes: draws },
      { kind: "colliders", bytes: colliders },
      { kind: "shapes", bytes: shapes },
      { kind: "statics", bytes: statics },
    ]);
    expect(String.fromCharCode(...bytes.subarray(0, 8))).toBe("MYCOCELL");
    const entry = readCellEntry(bytes);
    expect(entry.header.key).toBe("0,3,-2");
    expect(entry.header.origin).toEqual([384.000000001, 0, -256]); // the origin keeps double precision
    expect(entry.header.assets).toEqual([4, 9]);
    expect(entry.sections.map((s) => s.kind)).toEqual(["draws", "colliders", "shapes", "statics"]);
    for (const info of entry.header.sections) expect(info.offset % ENTRY_ALIGN).toBe(0);
    expect([...entry.sections[0]!.bytes]).toEqual([...draws]);
    expect(entry.sections[0]!.bytes.buffer).toBe(bytes.buffer); // a view, not a copy
    expect(JSON.parse(new TextDecoder().decode(entry.sections[3]!.bytes))).toEqual({ lights: [{ color: "#ffaa00", range: 12 }] });
    const rows = sectionRows(entry.sections[0]!.bytes);
    expect(rows.rows).toBe(3);
    expect(rows.words[DRAW_ROW.WORDS + DRAW_ROW.MESH]).toBe(1);
    expect(rows.words[2 * DRAW_ROW.WORDS + DRAW_ROW.FLAGS]! >>> DRAW_FLAGS.LOD_SHIFT).toBe(3);
    expect(rows.floats[2 * DRAW_ROW.WORDS + DRAW_ROW.MATRIX + 11]).toBe(211.5);
    expect(sectionRows(entry.sections[1]!.bytes, COLLIDER_ROW.BYTES).rows).toBe(1);
  });

  it("settles section offsets for headers of every length (the JSON's length moves them)", () => {
    for (let n = 0; n < 40; n++) {
      const h = { ...header, assets: Array.from({ length: n }, (_, i) => i * 1000) };
      const entry = readCellEntry(writeCellEntry(h, [{ kind: "draws", bytes: drawRows() }, { kind: "actors", bytes: json({ nodes: [] }) }]));
      expect(entry.header.assets.length).toBe(n);
      expect(sectionRows(entry.sections[0]!.bytes).rows).toBe(3);
    }
  });

  it("refuses a wrong magic, another version, and a section past the end", () => {
    const bytes = writeCellEntry(header, [{ kind: "draws", bytes: drawRows() }]);
    const bad = bytes.slice();
    bad[0] = 0x58;
    expect(() => readCellEntry(bad)).toThrow(/no MYCOCELL magic/);
    const v2 = bytes.slice();
    new DataView(v2.buffer).setUint32(8, 2, true);
    expect(() => readCellEntry(v2)).toThrow(/version 2/);
    expect(() => readCellEntry(bytes.subarray(0, bytes.byteLength - 1))).toThrow(/outside the entry/);
    expect(() => sectionRows(new Uint8Array(65))).toThrow(/whole 64-byte rows/);
  });
});

describe("the cells archive (ADR 0786 §1.3)", () => {
  const entry = (n: number) => writeCellEntry({ ...header, key: `0,${n},0` }, [{ kind: "draws", bytes: drawRows() }, { kind: "actors", bytes: json({ nodes: Array(n * 20).fill({ name: "lamp" }) }) }]);

  it("lists each cell in key order with its byte range, readable from the TOC alone, and inflates entries", async () => {
    const keys = [cellKey(0, 2, 0, 0), cellKey(0, -1, 0, 0), cellKey(1, 0, 0, 0)];
    const entries = keys.map((key, i) => ({ key, bytes: entry(i + 1) }));
    const archive = await writeCellArchive(entries);
    expect(String.fromCharCode(...archive.subarray(0, 8))).toBe("MYCOCELS");
    const tocLength = archiveTocLength(archive.subarray(0, ARCHIVE_HEADER_BYTES));
    expect(tocLength).toBe(16 + 3 * 32);
    const toc = readArchiveToc(archive.subarray(0, tocLength));
    expect(toc.entries.map((e) => e.key)).toEqual([...keys].sort((a, b) => a - b));
    for (const e of toc.entries) {
      expect(e.offset % ENTRY_ALIGN).toBe(0);
      expect(e.flags & ARCHIVE_FLAGS.DEFLATE).toBe(ARCHIVE_FLAGS.DEFLATE); // repetitive JSON deflates well
      expect(e.storedLength).toBeLessThan(e.rawLength);
      const raw = await inflateEntry(archive.subarray(e.offset, e.offset + e.storedLength), e);
      const original = entries.find((x) => x.key === e.key)!.bytes;
      expect([...raw]).toEqual([...original]);
    }
  });

  it("stores entries raw without deflate, and refuses duplicate keys, wrong lengths and other files", async () => {
    const archive = await writeCellArchive([{ key: 5, bytes: entry(1) }], false);
    const [e] = readArchiveToc(archive).entries;
    expect(e!.flags).toBe(0);
    expect(e!.storedLength).toBe(e!.rawLength);
    expect([...(await inflateEntry(archive.subarray(e!.offset, e!.offset + e!.storedLength), e!))]).toEqual([...entry(1)]);
    await expect(inflateEntry(archive.subarray(e!.offset, e!.offset + 3), e!)).rejects.toThrow(/not \d+/);
    await expect(writeCellArchive([{ key: 1, bytes: entry(1) }, { key: 1, bytes: entry(2) }])).rejects.toThrow(/two entries/);
    expect(() => readArchiveToc(new Uint8Array(32))).toThrow(/no MYCOCELS magic/);
    expect(() => readArchiveToc(archive.subarray(0, 20))).toThrow(/cut short/);
    expect(readArchiveToc(await writeCellArchive([])).entries).toEqual([]);
  });
});
