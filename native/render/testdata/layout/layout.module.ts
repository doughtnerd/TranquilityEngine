// The layout in the built module (ADR 0827 section 10.1, task B13): the generated TypeScript offsets against the
// addresses the *core* gives, and random writes through the generated views surviving the table's growth. Loads the
// committed module (`src/engine/render/core/wasm/myco_render.wasm`) as a host does, and uses only its exports:
// `core_init`, `scene_reserve`, `table_column_ptr` and `table_capacity`.
//
//   npx vitest run --config native/render/testdata/layout/vitest.config.mts
//
// For every table, at several capacities:
//   - each column's address is the table's first column's plus `columnOffsets` (the layout rule in TypeScript), at the
//     capacity the core reports, and the block starts on 64 bytes;
//   - values written through `makeViews` to random rows of every column are read back through views made again after
//     `scene_reserve` grew the table, where the rule puts the column now; the rows the grow added are zero;
//   - a column's address is never inside another's rows, and the table's last column ends inside the memory.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TABLES, columnOffsets, makeViews, type TableShape } from "../../../../src/engine/render/core/abi.generated";
import { Sequence, scalarValue } from "../harness";

const wasmDir = new URL("../../../../src/engine/render/core/wasm/", import.meta.url);

interface Core {
  memory: WebAssembly.Memory;
  core_init(ptr: number, len: number): number;
  core_dispose(): void;
  scene_reserve(table: number, rows: number): number;
  table_column_ptr(table: number, column: number): number;
  table_capacity(table: number): number;
}

async function load(): Promise<Core> {
  const glue = (await import(new URL("myco_render.js", wasmDir).href)) as { initSync(options: { module: Uint8Array }): Core };
  return glue.initSync({ module: readFileSync(fileURLToPath(new URL("myco_render.wasm", wasmDir))) });
}

type Views = Record<string, { length: number; [i: number]: number | bigint }>;

function viewsOf(core: Core, table: TableShape & { id: number }): Views {
  const ptr = table.columns.map((_, c) => core.table_column_ptr(table.id, c));
  return makeViews(core.memory, table, { ptr, capacity: core.table_capacity(table.id) }) as unknown as Views;
}

/** The raw bytes of a table's column rows, as a copy. */
function bytesOf(core: Core, table: TableShape & { id: number }, c: number): Uint8Array {
  const column = table.columns[c]!;
  return new Uint8Array(core.memory.buffer, core.table_column_ptr(table.id, c), core.table_capacity(table.id) * column.stride).slice();
}

describe("the generated layout against the built module (ADR 0827, task B13)", () => {
  it("puts every column of every table where columnOffsets says, at every capacity the core grows it to", async () => {
    const core = await load();
    expect(core.core_init(0, 0)).toBe(0);
    for (const table of TABLES) {
      let was = 0;
      for (const rows of [1, 2, 17, 64, 65, 300, 1025]) {
        expect(core.scene_reserve(table.id, rows), `${table.name} to ${rows}`).toBe(0);
        const capacity = core.table_capacity(table.id);
        expect(capacity, table.name).toBeGreaterThanOrEqual(rows);
        expect(capacity).toBeGreaterThanOrEqual(was);
        was = capacity;
        const { offsets, bytes } = columnOffsets(table, capacity);
        const first = core.table_column_ptr(table.id, 0);
        expect(first % 64, `${table.name}'s block`).toBe(0);
        table.columns.forEach((column, c) => {
          const label = `${table.name}.${column.name} at ${capacity}`;
          expect(core.table_column_ptr(table.id, c) - first, label).toBe(offsets[c]);
        });
        expect(first + bytes, `${table.name}: the block ends in memory`).toBeLessThanOrEqual(core.memory.buffer.byteLength);
        // the table has no column past its last
        expect(core.table_column_ptr(table.id, table.columns.length), table.name).toBe(0);
        // and makeViews accepts the addresses
        expect(Object.keys(viewsOf(core, table))).toHaveLength(table.columns.length);
      }
    }
    core.core_dispose();
  });

  it("keeps what was written through the views when the table grows, and the rows it adds are zero", async () => {
    const core = await load();
    expect(core.core_init(0, 0)).toBe(0);
    const r = new Sequence(4242);
    for (const table of TABLES) {
      const from = 5 + r.below(60);
      expect(core.scene_reserve(table.id, from)).toBe(0);
      const before = core.table_capacity(table.id);
      const views = viewsOf(core, table);
      // random writes through the typed views, to random rows and lanes of every column
      const written: { c: number; row: number; lane: number; value: number | bigint }[] = [];
      table.columns.forEach((column, c) => {
        for (let k = 0; k < 40; k++) {
          const row = r.below(before), lane = r.below(column.lanes), value = scalarValue(r, column.scalar);
          views[column.name]![row * column.lanes + lane] = value;
          written.push({ c, row, lane, value });
        }
      });
      const copy = table.columns.map((_, c) => bytesOf(core, table, c));
      // grow past the old capacity, which moves the block
      const to = before * 3 + 17;
      expect(core.scene_reserve(table.id, to)).toBe(0);
      const after = core.table_capacity(table.id);
      expect(after).toBeGreaterThan(before);
      // views made again: what was written is where the rule puts it now
      const grown = table.columns.map((_, c) => bytesOf(core, table, c));
      table.columns.forEach((column, c) => {
        const old = copy[c]!;
        const now = grown[c]!;
        expect(now.subarray(0, old.length), `${table.name}.${column.name}: the old rows`).toEqual(old);
        expect(now.subarray(old.length).every((b) => b === 0), `${table.name}.${column.name}: the new rows are zero`).toBe(true);
      });
      // the last write to a place is what the views made again read there
      const last = new Map<string, number | bigint>();
      for (const w of written) last.set(`${w.c} ${w.row} ${w.lane}`, w.value);
      const again = viewsOf(core, table);
      for (const [key, value] of last) {
        const [c, row, lane] = key.split(" ").map(Number) as [number, number, number];
        const column = table.columns[c]!;
        expect(again[column.name]![row * column.lanes + lane], `${table.name}.${column.name}[${row}:${lane}]`).toBe(value);
      }
    }
    core.core_dispose();
  });
});
