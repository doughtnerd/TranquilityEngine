import { describe, expect, it } from "vitest";
import { ABI_VERSION, columnOffsets, checkAbiVersion, DRAWABLE, FRAME_SETTINGS, makeViews, TABLES } from "./abi";

describe("the version check (api-and-models.md section 4.3)", () => {
  it("accepts the module that was generated for", () => {
    expect(() => checkAbiVersion(ABI_VERSION)).not.toThrow();
    // A raw wasm export returns a signed i32.
    expect(() => checkAbiVersion(ABI_VERSION | 0)).not.toThrow();
  });

  it("throws one message naming both hashes and the command on a mismatch", () => {
    const other = (ABI_VERSION ^ 0x1) >>> 0;
    const hex = (n: number) => `0x${n.toString(16).padStart(8, "0")}`;
    expect(() => checkAbiVersion(other)).toThrow(hex(other));
    expect(() => checkAbiVersion(other)).toThrow(hex(ABI_VERSION));
    expect(() => checkAbiVersion(other)).toThrow("npm run build:render");
  });
});

describe("the generated layout", () => {
  it("has the drawable table first, with the hidden columns in front", () => {
    expect(TABLES[0]).toBe(DRAWABLE);
    expect(DRAWABLE.id).toBe(1);
    expect(DRAWABLE.columns[0].name).toBe("dirty");
    expect(DRAWABLE.columns[1].name).toBe("gen");
    expect(DRAWABLE.column.worldBounds).toBe(3);
    expect(FRAME_SETTINGS.stride).toBe(520);
  });

  it("columnOffsets is the layout Rust computed at 1,000 rows", () => {
    for (const table of TABLES) {
      const { offsets, bytes } = columnOffsets(table, table.check.capacity);
      expect(offsets, table.name).toEqual([...table.check.offsets]);
      expect(bytes, table.name).toBe(table.check.bytes);
    }
  });

  it("makeViews builds one typed array a column, of the right kind and length", () => {
    const capacity = 8;
    const { offsets, bytes } = columnOffsets(DRAWABLE, capacity);
    const memory = new ArrayBuffer(bytes);
    const views = makeViews(memory, DRAWABLE, { ptr: offsets, capacity });
    expect(views.flags).toBeInstanceOf(Uint16Array);
    expect(views.flags.length).toBe(capacity);
    expect(views.world).toBeInstanceOf(Float32Array);
    expect(views.world.length).toBe(capacity * 16);
    expect(views.batchKey).toBeInstanceOf(BigUint64Array);
    expect(views.levelBatch.length).toBe(capacity * 8);
    expect(views.world.byteOffset % 64).toBe(0);
    // A write through one view shows in the buffer and in no other column.
    views.batchKey[3] = 0xfedcba9876543210n;
    expect(new BigUint64Array(memory, offsets[DRAWABLE.column.batchKey], capacity)[3]).toBe(0xfedcba9876543210n);
    expect(views.world.every((v) => v === 0)).toBe(true);
  });

  it("makeViews refuses a column that is misaligned, past the memory, or a placement of the wrong size", () => {
    const capacity = 4;
    const { offsets, bytes } = columnOffsets(DRAWABLE, capacity);
    const memory = new ArrayBuffer(bytes);
    expect(() => makeViews(memory, DRAWABLE, { ptr: offsets.slice(1), capacity })).toThrow(RangeError);
    expect(() => makeViews(memory, DRAWABLE, { ptr: offsets.map((p) => p + 4), capacity })).toThrow(/aligned/);
    expect(() => makeViews(new ArrayBuffer(bytes - 1), DRAWABLE, { ptr: offsets, capacity })).toThrow(/past the memory/);
  });
});

// P2-L3: the property test and the round trips of api-and-models.md section 4.1 ("Tests"). Each case below is named and
// skipped; leaf P2-L3 fills them in, with `it.skip` becoming `it`. They need the module (`render-wasm` exports
// `table_column_ptr`, `record_roundtrip`) or a native stand-in: the leaf's brief says which.
describe("P2-L3: random values through the generated views are read back equal in Rust", () => {
  it.skip("P2-L3: every table's columns round-trip random values written through makeViews", () => {});
  it.skip("P2-L3: every record decodes in Rust to the values encoded here from the generated offsets", () => {});
  it.skip("P2-L3: the generated opcodes and strides equal the ones Rust reports for every record", () => {});
  it.skip("P2-L3: a module built from other descriptors fails checkAbiVersion before any other call", () => {});
  it.skip("P2-L3: a view made before a call that grows the memory is detached, and makeViews after it is not", () => {});
});
