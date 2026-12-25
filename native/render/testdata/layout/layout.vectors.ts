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
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SCALAR_BYTES, TABLES, columnOffsets, makeViews, type ScalarName, type TableShape } from "../../../../src/engine/render/core/abi.generated";
import { Sequence, checkOrWrite } from "../harness";

const OUT = fileURLToPath(new URL("./layout.vectors.txt", import.meta.url));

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

/** A value of `scalar` the typed array holds exactly: finite floats (a NaN's payload is not kept), the whole integer range. */
function value(r: Sequence, scalar: ScalarName): number | bigint {
  const bytes = SCALAR_BYTES[scalar];
  switch (scalar) {
    case "f32":
      return Math.fround((r.next() * 2 - 1) * 10 ** r.below(6));
    case "f64":
      return (r.next() * 2 - 1) * 10 ** r.below(12);
    case "u64":
      return (BigInt(r.below(0x100000000)) << 32n) | BigInt(r.below(0x100000000));
    case "u8":
    case "u16":
    case "u32":
      return r.below(2 ** (8 * bytes));
    default:
      return r.below(2 ** (8 * bytes)) - 2 ** (8 * bytes - 1);
  }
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
    const v = value(r, column.scalar);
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
});
