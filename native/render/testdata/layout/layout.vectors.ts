// The layout's oracle (ADR 0827 section 10.1, task B13: "random field writes through the generated TS views read back
// equal in Rust, for every table"). Runs the real generated TypeScript (`abi.generated.ts`: `columnOffsets` and
// `makeViews`) over every table at seeded capacities and writes what it gives as vectors (`layout.vectors.txt`, beside
// this file); `native/render/crates/render-abi/tests/layout_vectors.rs` lays the same table out by the Rust
// declarations, applies the same writes, and holds the offsets, the block's size and a hash of the block's bytes to
// the TypeScript's.
//
//   npx vitest run --config native/render/testdata/layout/vitest.config.mts                                          (checks)
//   MYCO_WRITE_VECTORS=1 npx vitest run --config native/render/testdata/layout/vitest.config.mts                     (writes)
//
// The same file's other tests hold the TypeScript offsets to the layout rule's properties (aligned, in order, inside
// the block, growing only forward) over a wider range of capacities, which needs no Rust.
//
// The file's format, one record a line:
//   table NAME ID COLUMNS                        a table of the family and how many columns it has
//   layout CAPACITY BYTES HASH OFFSET(COLUMNS)   its block for CAPACITY rows: size, FNV-1a of every byte after the
//                                                writes below, and each column's offset
//   w COLUMN ROW LANE BYTES                      a write: the scalar through the column's view, as its little-endian
//                                                bytes in hex (a lane of a row's `lanes` scalars)
//   end
//
// `records.vectors.txt` holds the same for the family's records (the ring's and the frame's, results records among
// them), which the generated TypeScript lays out as `{ opcode, version, stride, fields: { name: { offset, type,
// lanes } } }`:
//   record NAME OPCODE VERSION STRIDE FIELDS     a record of the family, in opcode order
//   field INDEX NAME OFFSET TYPE LANES           each field, in declaration order
//   hash HASH                                    FNV-1a of the stride's bytes after the header (opcode and version, little
//                                                endian) and the writes below
//   w FIELD LANE BYTES                           a write through the field's scalar, as little-endian bytes in hex
//   end
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as abi from "../../../../src/engine/render/core/abi.generated";
import { SCALAR_BYTES, TABLES, columnOffsets, makeViews, type ScalarName, type TableShape } from "../../../../src/engine/render/core/abi.generated";
import { Sequence, checkOrWrite, scalarValue } from "../harness";

const OUT = fileURLToPath(new URL("./layout.vectors.txt", import.meta.url));
const RECORDS_OUT = fileURLToPath(new URL("./records.vectors.txt", import.meta.url));

/** The capacities each table is laid out at: empty, one row, a row either side of the alignment boundaries, round. */
const CAPACITIES = [0, 1, 15, 17, 64, 65, 1000];
/** Writes a layout case applies. */
const WRITES = 24;

/** FNV-1a over bytes (32 bit). */
function fnv(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i]!, 0x01000193) >>> 0;
  return h;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function layout(table: TableShape, id: number, capacity: number): string[] {
  const { offsets, bytes } = columnOffsets(table, capacity);
  const buffer = new ArrayBuffer(Math.max(bytes, 1));
  const views = makeViews(buffer, table, { ptr: offsets, capacity }) as unknown as Record<string, { [i: number]: number | bigint }>;
  const raw = new Uint8Array(buffer);
  const r = new Sequence(id * 1000 + capacity + 1);
  const writes: string[] = [];
  const done = new Map<string, number | bigint>();
  for (let w = 0; capacity > 0 && w < WRITES; w++) {
    const c = r.below(table.columns.length);
    const column = table.columns[c]!;
    const row = r.below(capacity);
    const lane = r.below(column.lanes);
    const v = scalarValue(r, column.scalar);
    const view = views[column.name]!;
    view[row * column.lanes + lane] = v;
    done.set(`${c} ${row} ${lane}`, v);
    const at = offsets[c]! + (row * column.lanes + lane) * SCALAR_BYTES[column.scalar];
    writes.push(`w ${c} ${row} ${lane} ${hex(raw.subarray(at, at + SCALAR_BYTES[column.scalar]))}`);
  }
  // what was written reads back through the view
  for (const [key, v] of done) {
    const [c, row, lane] = key.split(" ").map(Number) as [number, number, number];
    const column = table.columns[c]!;
    expect(views[column.name]![row * column.lanes + lane], `${table.name}.${column.name}[${row}:${lane}] at ${capacity}`).toBe(v);
  }
  return [`layout ${capacity} ${bytes} ${fnv(raw.subarray(0, bytes)).toString(16)} ${offsets.join(" ")}`, ...writes];
}

describe("the generated TypeScript layout (ADR 0827, task B13)", () => {
  it("writes the vectors the Rust declarations are held to", () => {
    const out: string[] = [];
    for (const table of TABLES) {
      out.push(`table ${table.name} ${table.id} ${table.columns.length}`);
      for (const capacity of CAPACITIES) out.push(...layout(table, table.id, capacity));
      out.push("end");
    }
    checkOrWrite(OUT, out.join("\n") + "\n", "the generated columnOffsets and makeViews");
  });

  it("puts every column on its alignment, in order, inside the block, at every capacity", () => {
    const r = new Sequence(99);
    const capacities = [0, 1, 2, 3, 7, 8, 9, 15, 16, 17, 31, 32, 33, 63, 64, 65, 255, 256, 257, 1000, 4096, 65535, 65536, 1_000_003];
    for (let i = 0; i < 100; i++) capacities.push(r.below(2 ** (1 + r.below(24))));
    for (const table of TABLES) {
      for (const n of capacities) {
        const { offsets, bytes } = columnOffsets(table, n);
        expect(offsets[0], `${table.name} at ${n}`).toBe(0);
        table.columns.forEach((column, i) => {
          const align = Math.max(16, column.alignment);
          const label = `${table.name}.${column.name} at ${n}`;
          expect(offsets[i]! % align, label).toBe(0);
          expect(offsets[i]! % SCALAR_BYTES[column.scalar], label).toBe(0);
          expect(column.stride, label).toBe(column.lanes * SCALAR_BYTES[column.scalar]);
          const end = offsets[i]! + n * column.stride;
          expect(end <= bytes, label).toBe(true);
          const next = table.columns[i + 1];
          if (next) {
            // the smallest aligned place at or after this column's end
            const nextAlign = Math.max(16, next.alignment);
            expect(offsets[i + 1], label).toBe(Math.ceil(end / nextAlign) * nextAlign);
          } else {
            expect(bytes, label).toBe(end);
          }
        });
      }
      // growing only moves a column forward and the block only grows
      let before = columnOffsets(table, 0);
      for (const n of [1, 2, 16, 17, 100, 1000, 100000]) {
        const after = columnOffsets(table, n);
        expect(after.bytes).toBeGreaterThanOrEqual(before.bytes);
        before.offsets.forEach((offset, i) => expect(after.offsets[i]).toBeGreaterThanOrEqual(offset));
        before = after;
      }
    }
  });

  it("writes the records' vectors", () => {
    interface RecordShape {
      readonly opcode: number;
      readonly version: number;
      readonly stride: number;
      readonly fields: Record<string, { offset: number; type: ScalarName; lanes: number }>;
    }
    const records = Object.entries(abi as Record<string, unknown>)
      .filter(([, v]) => typeof v === "object" && v !== null && "opcode" in v && "stride" in v && "fields" in v)
      .map(([name, v]) => [name, v as RecordShape] as const)
      .sort((a, b) => a[1].opcode - b[1].opcode);
    // the family's records, all of them: a record the generator leaves out is not held
    expect(records.length).toBeGreaterThanOrEqual(18);
    const out: string[] = [];
    for (const [name, record] of records) {
      const fields = Object.entries(record.fields);
      out.push(`record ${name} ${record.opcode} ${record.version} ${record.stride} ${fields.length}`);
      fields.forEach(([field, f], i) => out.push(`field ${i} ${field} ${f.offset} ${f.type} ${f.lanes}`));
      const bytes = new Uint8Array(record.stride);
      const data = new DataView(bytes.buffer);
      data.setUint16(0, record.opcode, true);
      data.setUint16(2, record.version, true);
      const r = new Sequence(record.opcode);
      const writes: string[] = [];
      for (let w = 0; w < 12; w++) {
        const i = r.below(fields.length);
        const f = fields[i]![1];
        const lane = r.below(f.lanes);
        const size = SCALAR_BYTES[f.type];
        const at = f.offset + lane * size;
        const v = scalarValue(r, f.type);
        switch (f.type) {
          case "u8": data.setUint8(at, Number(v)); break;
          case "i8": data.setInt8(at, Number(v)); break;
          case "u16": data.setUint16(at, Number(v), true); break;
          case "i16": data.setInt16(at, Number(v), true); break;
          case "u32": data.setUint32(at, Number(v), true); break;
          case "i32": data.setInt32(at, Number(v), true); break;
          case "f32": data.setFloat32(at, Number(v), true); break;
          case "f64": data.setFloat64(at, Number(v), true); break;
          case "u64": data.setBigUint64(at, BigInt(v), true); break;
        }
        writes.push(`w ${i} ${lane} ${hex(bytes.subarray(at, at + size))}`);
      }
      out.push(`hash ${fnv(bytes).toString(16)}`, ...writes, "end");
      // each field is inside the record, in order, aligned to its scalar
      let end = 4;
      for (const [field, f] of fields) {
        expect(f.offset % SCALAR_BYTES[f.type], `${name}.${field}`).toBe(0);
        expect(f.offset, `${name}.${field}`).toBeGreaterThanOrEqual(end);
        end = f.offset + SCALAR_BYTES[f.type] * f.lanes;
        expect(end, `${name}.${field}`).toBeLessThanOrEqual(record.stride);
      }
    }
    checkOrWrite(RECORDS_OUT, out.join("\n") + "\n", "the generated record layouts");
  });
});
