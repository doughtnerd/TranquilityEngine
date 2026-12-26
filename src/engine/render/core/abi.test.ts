import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { initSync } from "./wasm/myco_render.js";
import {
  ABI_VERSION,
  BATCH,
  BATCH_FLAGS,
  CAPACITIES,
  CASCADE_FLAGS,
  CASCADE_VIEW,
  CASTER_KEY,
  columnOffsets,
  checkAbiVersion,
  CORE_CONFIG,
  CROWD_AGENT,
  DIAGNOSTICS,
  DRAWABLE,
  FRAME_FLAGS,
  FRAME_SETTINGS,
  INSTANCE,
  LIGHTMAP,
  makeViews,
  MATERIAL,
  MATERIAL_FLAGS,
  MATERIAL_SURFACE_TRANSPARENT,
  MESH,
  MESH_INDEX_FORMAT_U32,
  MESH_STREAMS,
  MESH_VERTEX_LAYOUT_POSITION,
  MESH_VERTEX_LAYOUT_POSITION_NORMAL,
  MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV,
  MESH_VERTEX_LAYOUT_POSITION_UV,
  PACKET_SECTION,
  PASS_NAME_HAIR_PREPASS,
  PASS_NAME_SKIN,
  PASS_RANGE,
  PASS_WHICH_MOVING,
  PLAN_SUMMARY,
  RING_HEADER,
  SEAM_CASCADES_AFTER,
  SEAM_CASCADES_BEFORE,
  SECTION_FLAGS,
  SHADING_MODEL_IMPOSTOR,
  SKIN_INSTANCE,
  STATUS_DEVICE,
  STATUS_NOT_READY,
  TABLES,
  TERRAIN,
  VIEW_INPUTS,
} from "./abi";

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
    expect(DRAWABLE.kind).toBe("row");
    expect(DRAWABLE.columns[0].name).toBe("dirty");
    expect(DRAWABLE.columns[1].name).toBe("gen");
    expect(DRAWABLE.column.worldBounds).toBe(3);
    expect(FRAME_SETTINGS.stride).toBe(520);
  });

  it("says which tables are lists: no hidden column, no dirty group, columns from 0 (ruling R39)", () => {
    // Layout revision 6 added the overlay's two lists, 17 and 18; revision 7 the views' parameters, 20; revision 11 the
    // morph weights, 22, the crowd agents, 27, and the terrain patches, 29.
    expect(TABLES.filter((table) => table.kind === "list").map((table) => table.id)).toEqual([6, 10, 11, 12, 13, 17, 18, 20, 22, 27, 29]);
    for (const table of TABLES) {
      const names: string[] = table.columns.map((column) => column.name);
      if (table.kind === "row") {
        expect(names.slice(0, 2), table.name).toEqual(["dirty", "gen"]);
      } else {
        expect(names, table.name).not.toContain("dirty");
        expect(names, table.name).not.toContain("gen");
        expect(Object.keys(table.groups), table.name).toEqual([]);
        expect(table.columns.every((column) => column.group === null), table.name).toBe(true);
      }
      // `column` gives each column the index `table_column_ptr` takes: its place in `columns`.
      expect(Object.values(table.column), table.name).toEqual(names.map((_, index) => index));
    }
    expect(PASS_RANGE.column.pass).toBe(0);
    expect(VIEW_INPUTS.column.levels).toBe(0);
    expect(INSTANCE.column.instWorld).toBe(0);
    // A small row table has one dirty group; the drawable's cold columns have their own.
    expect(BATCH.groups).toEqual({ ALL: 0x1 });
    expect(DRAWABLE.groups.IDENTITY).toBe(0x20);
    expect(DRAWABLE.columns[DRAWABLE.column.owner].group).toBe("IDENTITY");
  });

  it("carries the records and constants of ABI revision 1 (ruling R45)", () => {
    expect(RING_HEADER.opcode & 0xff).toBe(12);
    expect(Object.keys(RING_HEADER.fields)).toEqual(["head", "tail", "capacity", "lost"]);
    expect(CORE_CONFIG.opcode & 0xff).toBe(13);
    expect(Object.keys(CORE_CONFIG.fields)).toEqual(["resultRingBytes", "errorRingBytes", "initialArenaBytes", "tier"]);
    expect(PACKET_SECTION.fields.flags.type).toBe("u32");
    expect(SECTION_FLAGS.WHOLE).toBe(0x1);
    // One slot of `rowsLive` a table id; layout revision 6 appended `rowsLiveHigh` for the ids from 16.
    expect(DIAGNOSTICS.fields.rowsLive.lanes).toBe(16);
    expect(Math.max(...TABLES.map((table) => table.id))).toBeLessThan(DIAGNOSTICS.fields.rowsLive.lanes + DIAGNOSTICS.fields.rowsLiveHigh.lanes);
    // Layout revision 7 appended `shadersMade` (196) to revision 6's 196 bytes; revision 11 its kinds' counters after it.
    expect(DIAGNOSTICS.fields.shadersMade.offset).toBe(196);
    expect(DIAGNOSTICS.stride).toBe(248);
    expect([PASS_WHICH_MOVING, MATERIAL_SURFACE_TRANSPARENT, MESH_INDEX_FORMAT_U32]).toEqual([2, 3, 1]);
  });

  it("carries layout revision 11's object kinds after what revision 10 had (milestone CM3, seam S0a)", () => {
    // tables 21 to 31, in id order after table 20, the last id `rowsLive` and `rowsLiveHigh` count
    expect(TABLES.map((table) => table.id)).toEqual(Array.from({ length: 31 }, (_, i) => i + 1));
    expect(TABLES.slice(20).map((table) => table.name)).toEqual([
      "SkinInstance", "MorphWeight", "StaticBlock", "ClusterModel", "ClusterPage", "CrowdArchetype",
      "CrowdAgent", "Terrain", "TerrainPatch", "TerrainDetail", "Lightmap",
    ]);
    expect([SKIN_INSTANCE.id, CROWD_AGENT.id, TERRAIN.id, LIGHTMAP.id]).toEqual([21, 27, 28, 31]);
    // the crowd agent row is `render/crowds/layout.ts`' 32 bytes
    expect(CROWD_AGENT.columns.reduce((sum, column) => sum + column.stride, 0)).toBe(32);
    // the old tables' new columns come after their last
    expect(DRAWABLE.column.block).toBe(DRAWABLE.column.occluder + 1);
    expect(DRAWABLE.columns.length).toBe(32);
    expect(BATCH.column.lightmap).toBe(BATCH.column.materialCount + 1);
    expect(MESH.column.streams).toBe(MESH.column.cpuGeomLen + 1);
    expect([MESH.column.morphTargets, MESH.column.clusterModel, MESH.column.gpuStreams]).toEqual([17, 18, 19]);
    expect(MATERIAL.column.shadingModel).toBe(MATERIAL.column.uvRotation + 1);
    expect(MATERIAL.columns[MATERIAL.column.shadingParams]).toMatchObject({ scalar: "f32", lanes: 8, writer: "ts" });
    // the records: appended, or in the settings' reserved words
    expect(CAPACITIES.fields.skinInstances.offset).toBe(96);
    expect(CAPACITIES.fields.lightmaps.offset).toBe(136);
    expect(CAPACITIES.stride).toBe(140);
    expect(DIAGNOSTICS.fields.gpuCulledInstances.offset).toBe(200);
    expect(DIAGNOSTICS.fields.terrainTiles.offset).toBe(228);
    expect(FRAME_SETTINGS.fields.morphWeightCount.offset).toBe(296);
    expect(FRAME_SETTINGS.fields.detailPulse.offset).toBe(324);
    expect(FRAME_SETTINGS.fields.reserved).toMatchObject({ offset: 328, lanes: 47 });
    // free bits, and the names of the kinds' passes after the shadow maps'
    expect([FRAME_FLAGS.GPU_CULLING, BATCH_FLAGS.INDIRECT]).toEqual([0x800, 0x400]);
    expect(Object.values(MESH_STREAMS)).toEqual([1, 2, 4, 8, 16, 32]);
    expect([PASS_NAME_SKIN, PASS_NAME_HAIR_PREPASS, SHADING_MODEL_IMPOSTOR]).toEqual([80, 90, 7]);
  });

  it("carries what ABI revision 3 added for the cascade pass, after what revision 2 had (rulings R48 to R51)", () => {
    // The cascade view's new column followed the ones before it, which kept their index (layout revision 7 appended
    // `lightPos` after it).
    expect(CASCADE_VIEW.column.lightDir).toBe(CASCADE_VIEW.column.maxZ + 1);
    // (layout revision 10 made the table's writer both: the core's plan writes a core frame's rows, ruling R79)
    expect(CASCADE_VIEW.columns[CASCADE_VIEW.column.lightDir]).toMatchObject({ scalar: "f32", lanes: 4, writer: "both" });
    expect(CASCADE_VIEW.column.lightPos).toBe(CASCADE_VIEW.column.lightDir + 1);
    // The summary's new field follows the six stage timers (layout revision 7 appended `stageUsMore` after it, layout
    // revision 10 `cascadeCount`).
    expect(Object.keys(PLAN_SUMMARY.fields).slice(-3)).toEqual(["passUs", "stageUsMore", "cascadeCount"]);
    expect(PLAN_SUMMARY.fields.passUs.offset).toBe(PLAN_SUMMARY.fields.stageUs.offset + 6 * 4);
    expect(PLAN_SUMMARY.fields.stageUsMore.offset).toBe(72);
    expect(PLAN_SUMMARY.stride).toBe(100);
    // New bits sit above the old ones.
    expect([CASCADE_FLAGS.CACHED, CASCADE_FLAGS.REVERSE_Z, CASCADE_FLAGS.DEPTH_CLAMP, CASCADE_FLAGS.FLIP_Y]).toEqual([1, 2, 4, 8]);
    expect([MATERIAL_FLAGS.CASTS, MATERIAL_FLAGS.ALPHA_CLAMP_U, MATERIAL_FLAGS.ALPHA_CLAMP_V, MATERIAL_FLAGS.ALPHA_NEAREST]).toEqual([8, 16, 32, 64]);
    expect(Object.values(CASTER_KEY)).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256]);
    // The vertex layouts: 0 and 1 are what the mesh rows already wrote (no UV set, one).
    expect([MESH_VERTEX_LAYOUT_POSITION, MESH_VERTEX_LAYOUT_POSITION_UV, MESH_VERTEX_LAYOUT_POSITION_NORMAL, MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV]).toEqual([0, 1, 2, 3]);
    expect([SEAM_CASCADES_BEFORE, SEAM_CASCADES_AFTER]).toEqual([0, 1]);
    expect([STATUS_DEVICE, STATUS_NOT_READY]).toEqual([7, 8]);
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

  it("makeViews builds a list's views from its own columns: no dirty and no gen view", () => {
    const capacity = 6;
    const { offsets, bytes } = columnOffsets(PASS_RANGE, capacity);
    expect(offsets[0]).toBe(0);
    const memory = new ArrayBuffer(bytes);
    const views = makeViews(memory, PASS_RANGE, { ptr: offsets, capacity });
    expect(Object.keys(views)).toEqual(["pass", "flags", "batch", "first", "count"]);
    // @ts-expect-error a list has no hidden column, so its views have no `dirty`
    expect(views.dirty).toBeUndefined();
    // @ts-expect-error nor a `gen`
    expect(views.gen).toBeUndefined();
    expect(views.pass).toBeInstanceOf(Uint16Array);
    expect(views.count).toBeInstanceOf(Uint32Array);
    expect(views.count.length).toBe(capacity);
    // The first declared column is the block's first byte.
    views.pass[0] = 0xbeef;
    expect(new Uint16Array(memory, 0, 1)[0]).toBe(0xbeef);
    // The same call on a row table gives the hidden columns their views.
    const rows = columnOffsets(BATCH, capacity);
    const batch = makeViews(new ArrayBuffer(rows.bytes), BATCH, { ptr: rows.offsets, capacity });
    expect(batch.dirty).toBeInstanceOf(Uint8Array);
    expect(batch.gen).toBeInstanceOf(Uint16Array);
    // A wide list: the instance streams, a matrix a row.
    const streams = columnOffsets(INSTANCE, capacity);
    const instance = makeViews(new ArrayBuffer(streams.bytes), INSTANCE, { ptr: streams.offsets, capacity });
    expect(instance.instWorld.length).toBe(capacity * 16);
    expect(instance.instRow.length).toBe(capacity);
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

describe("the committed module", () => {
  it("was built from the descriptors this file was generated from", () => {
    const wasm = initSync({ module: readFileSync(fileURLToPath(new URL("./wasm/myco_render.wasm", import.meta.url))) });
    expect(wasm.abi_version() >>> 0).toBe(ABI_VERSION);
    expect(() => checkAbiVersion(wasm.abi_version())).not.toThrow();
    // What `makeViews` takes of the module: an address a column, and the table's reserved rows (ruling R38).
    expect(typeof wasm.table_column_ptr).toBe("function");
    expect(typeof wasm.table_capacity).toBe("function");
  });
});

// Values through the boundary, both ways, are checked where they flow through the real exports: the records of a frame
// (`Capacities`, `FrameSettings`, `PlanSummary`) in native/render/tests/smoke.test.mjs, written and read by these
// generated offsets; the columns (random values written through `makeViews` and read back by the core, and views
// detached by a call that grows the memory) in the scene tables' tests, with task P3, which gives
// `table_column_ptr` its tables.
