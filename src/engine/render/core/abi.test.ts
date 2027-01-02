import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { initSync } from "./wasm/myco_render.js";
import {
  ABI_VERSION,
  AMBIENT_OCCLUSION,
  BATCH,
  BATCH_FLAGS,
  CAPACITIES,
  CASCADE_FLAGS,
  CASCADE_VIEW,
  CASTER_KEY,
  columnOffsets,
  checkAbiVersion,
  CLOUD_LAYERS_MOST,
  CLOUD_VALUES,
  COOKIE_PROJECTION_AREA,
  COOKIE_PROJECTION_DIRECTIONAL,
  COOKIE_PROJECTION_POINT,
  COOKIE_PROJECTION_SPOT,
  COOKIE_RECT,
  CORE_CONFIG,
  CROWD_AGENT,
  DECAL,
  DIAGNOSTICS,
  DRAW_LOG_FLAGS,
  DRAWABLE,
  ENVIRONMENT_FLAGS,
  FIELD_INSTANCE,
  FIELD_SHAPE_BOX,
  FIELD_SHAPE_CAPSULE,
  FIELD_SHAPE_CYLINDER,
  FIELD_SHAPE_MESH,
  FIELD_SHAPE_NONE,
  FIELD_SHAPE_PLANE,
  FIELD_SHAPE_QUAD,
  FIELD_SHAPE_SPHERE,
  FRAME_FLAGS,
  FRAME_SETTINGS,
  GLOBAL_ILLUMINATION,
  IES_PROFILE,
  IES_SAMPLES,
  INSTANCE,
  KEY_RANGE_HOST,
  LIGHTMAP,
  makeViews,
  MATERIAL,
  MATERIAL_FLAGS,
  MATERIAL_SURFACE_TRANSPARENT,
  MATERIAL_TEXTURE_OCCLUSION,
  MESH,
  MESH_FIELD,
  MESH_FIELD_FLAGS,
  MESH_INDEX_FORMAT_U32,
  MESH_STREAMS,
  MESH_VERTEX_LAYOUT_POSITION,
  MESH_VERTEX_LAYOUT_POSITION_NORMAL,
  MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV,
  MESH_VERTEX_LAYOUT_POSITION_UV,
  PACKET_SECTION,
  PASS_NAME_AMBIENT_OCCLUSION,
  PASS_NAME_CONTACT_SHADOWS,
  PASS_NAME_DECALS,
  PASS_NAME_HAIR_PREPASS,
  PASS_NAME_SKIN,
  PASS_RANGE,
  PASS_RECORD_BINDING_WORDS,
  PASS_RECORD_BINDINGS_MOST,
  PASS_RECORD_HEADER_WORDS,
  PASS_RECORD_MODULE_BYTES_MOST,
  PASS_RECORD_PASSES_MOST,
  PASS_RECORD_STEP_WORDS,
  PASS_RECORD_STEPS_MOST,
  PASS_RECORD_VERSION,
  PASS_WHICH_MOVING,
  PLAN_SUMMARY,
  PROBE,
  RING_HEADER,
  SEAM_CASCADES_AFTER,
  SEAM_CASCADES_BEFORE,
  SECTION_FLAGS,
  SHADING_MODEL_IMPOSTOR,
  SKIN_INSTANCE,
  SKY_VALUES,
  STATUS_DEVICE,
  STATUS_NOT_READY,
  SURFACE_FLAGS,
  TABLE_DECAL,
  TABLE_FIELD_INSTANCE,
  TABLES,
  TERRAIN,
  TEXTURE_KIND_3D,
  TEXTURE_KIND_CUBE,
  TEXTURE_KIND_MASK,
  TIER_FLAGS,
  VIEW_INPUTS,
  VIRTUAL_SHADOWS,
} from "./abi";
import { FIELD_FLAG_OPEN, FIELD_FLAG_TWO_SIDED } from "../../models/distanceField/format";
import { MAX_CLOUD_LAYERS } from "../../sky/skyFormat";
import { INSTANCE_SOURCE } from "../distanceField/layout";
import { GI_MATERIAL } from "../gi/layout";
import { COOKIE_KINDS } from "../lights/cookieRows";
import { IES_SPOT_SAMPLES } from "../lights/ies";
import { AO_SETTINGS } from "../postEffects";
import { SKY_QUALITY } from "../sky/skyUniforms";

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

  it("refuses a module of layout revision 14 against this host of revision 15 (CM4 task S2)", () => {
    // what a module built before revision 15 answers from `abi_version()` (`layouts.md` section 25; 0xdf9e2d41 was
    // revision 13's); revision 15's number moved when D15a added the pass name `DECALS`, when
    // D13a added `environmentSettled`, when D11c added `AMBIENT_OCCLUSION` and `CONTACT_SHADOWS`, when D13b added
    // `probeCapture`, when D12b named `fogGrid` and its passes, when D8c1 added `DISTANCE_FIELD`, when D8c2 added `MANY_LIGHTS`, and when D8c3 added
    // `GLOBAL_ILLUMINATION`, and when D10′ added `TEMPORAL`
    const revision14 = 0x69e90505;
    expect(ABI_VERSION).toBe(0x842d578f);
    expect(() => checkAbiVersion(revision14)).toThrow("the module reports ABI 0x69e90505, this engine was generated for ABI 0x842d578f");
    expect(() => checkAbiVersion(revision14 | 0)).toThrow("npm run build:render");
    // and a revision 15 module against a host generated for revision 14
    expect(() => checkAbiVersion(ABI_VERSION, revision14)).toThrow("the module reports ABI 0x842d578f");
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
    // One slot of `rowsLive` a table id; layout revision 6 appended `rowsLiveHigh` for the ids from 16, revision 15
    // `rowsLiveTop` for those from 32.
    expect(DIAGNOSTICS.fields.rowsLive.lanes).toBe(16);
    expect(Math.max(...TABLES.map((table) => table.id))).toBeLessThan(DIAGNOSTICS.fields.rowsLive.lanes + DIAGNOSTICS.fields.rowsLiveHigh.lanes + DIAGNOSTICS.fields.rowsLiveTop.lanes);
    // Layout revision 7 appended `shadersMade` (196) to revision 6's 196 bytes; revision 11 its kinds' counters after
    // it; revision 12 named four of revision 11's reserved words and appended four more; revision 14 one more;
    // revision 15 `rowsLiveTop`, `environmentSettled` and `probeCapture`.
    expect(DIAGNOSTICS.fields.shadersMade.offset).toBe(196);
    expect(DIAGNOSTICS.stride).toBe(340);
    expect([PASS_WHICH_MOVING, MATERIAL_SURFACE_TRANSPARENT, MESH_INDEX_FORMAT_U32]).toEqual([2, 3, 1]);
  });

  it("carries layout revision 11's object kinds after what revision 10 had (milestone CM3, seam S0a)", () => {
    // tables 21 to 31, in id order after table 20 (revision 15 added 32 and 33: its cases below)
    expect(TABLES.map((table) => table.id)).toEqual(Array.from({ length: 33 }, (_, i) => i + 1));
    expect(TABLES.slice(20, 31).map((table) => table.name)).toEqual([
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
    expect(CAPACITIES.stride).toBe(148); // (revision 15 appended the decals and the field's instances)
    expect(DIAGNOSTICS.fields.gpuCulledInstances.offset).toBe(200);
    expect(DIAGNOSTICS.fields.terrainTiles.offset).toBe(228);
    expect(FRAME_SETTINGS.fields.morphWeightCount.offset).toBe(296);
    expect(FRAME_SETTINGS.fields.detailPulse.offset).toBe(324);
    // (layout revision 12 took two of the reserved words that followed: the case below)
    expect(FRAME_SETTINGS.fields.reserved.offset + FRAME_SETTINGS.fields.reserved.lanes * 4).toBe(328 + 47 * 4);
    // free bits, and the names of the kinds' passes after the shadow maps'
    expect([FRAME_FLAGS.GPU_CULLING, BATCH_FLAGS.INDIRECT]).toEqual([0x800, 0x400]);
    expect(Object.values(MESH_STREAMS)).toEqual([1, 2, 4, 8, 16, 32]);
    expect([PASS_NAME_SKIN, PASS_NAME_HAIR_PREPASS, SHADING_MODEL_IMPOSTOR]).toEqual([80, 90, 7]);
    expect(PASS_NAME_DECALS).toBe(91); // (revision 15, D15a)
    expect([PASS_NAME_AMBIENT_OCCLUSION, PASS_NAME_CONTACT_SHADOWS]).toEqual([92, 93]); // (revision 15, D11c)
  });

  it("carries layout revision 12's seam after what revision 11 had (milestone CM3, seam S0g)", () => {
    // the material's shader words, values and further textures: appended, and the table is full
    const column = MATERIAL.column;
    expect([column.shader, column.keywords, column.features, column.values, column.textures, column.textureSamplers]).toEqual([26, 27, 28, 29, 30, 31]);
    expect(column.shader).toBe(column.shadingParams + 1);
    expect(MATERIAL.columns).toHaveLength(32);
    expect(MATERIAL.columns[column.shader]).toMatchObject({ scalar: "u32", lanes: 1, writer: "ts" });
    expect(MATERIAL.columns[column.keywords]).toMatchObject({ scalar: "u32", lanes: 2, writer: "ts" });
    expect(MATERIAL.columns[column.features]).toMatchObject({ scalar: "u32", lanes: 2, writer: "ts" });
    expect(MATERIAL.columns[column.values]).toMatchObject({ scalar: "u32", lanes: 4 });
    expect(MATERIAL.columns[column.textures]).toMatchObject({ scalar: "u32", lanes: 8 });
    expect([MATERIAL_TEXTURE_OCCLUSION, SURFACE_FLAGS.NORMAL_MAP_OBJECT_SPACE, DRAW_LOG_FLAGS.INDIRECT]).toEqual([4, 0x20, 0x10]);
    // the frame's texture filtering, in two of the settings' reserved words
    expect(FRAME_SETTINGS.fields.textureAnisotropy).toMatchObject({ offset: 328, type: "u32" });
    expect(FRAME_SETTINGS.fields.textureMipBias).toMatchObject({ offset: 332, type: "f32" });
    // (revision 14 took two more for the fade clock, revision 15 four: below)
    expect(FRAME_SETTINGS.fields.reserved).toMatchObject({ offset: 360, lanes: 39 });
    expect(FRAME_SETTINGS.stride).toBe(520);
    // the counters, named in what revision 11 reserved
    const counters = DIAGNOSTICS.fields;
    expect([counters.errorsReported.offset, counters.readbacksDropped.offset, counters.dispatchesRefused.offset, counters.hostRefusals.offset]).toEqual([232, 236, 240, 244]);
    // (then four reserved words, until revision 14 named the last two and revision 15 the first two: below)
    // the host's pass record and its key range
    expect([PASS_RECORD_VERSION, PASS_RECORD_HEADER_WORDS, PASS_RECORD_BINDING_WORDS, PASS_RECORD_STEP_WORDS]).toEqual([1, 8, 4, 6]);
    expect([PASS_RECORD_BINDINGS_MOST, PASS_RECORD_STEPS_MOST, PASS_RECORD_PASSES_MOST, PASS_RECORD_MODULE_BYTES_MOST]).toEqual([8, 16, 8, 65536]);
    expect(KEY_RANGE_HOST).toBe(255);
  });

  it("carries layout revision 14's fields where revision 13 had reserved words (milestone CM3, seam S0k)", () => {
    // the crossfades' clock, a double beside the game's, in two of the settings' reserved words
    expect(FRAME_SETTINGS.fields.fadeTime).toMatchObject({ offset: 336, type: "f64" });
    expect(FRAME_SETTINGS.fields.time).toMatchObject({ type: "f64" });
    expect(FRAME_SETTINGS.stride).toBe(520);
    // what the core holds, named where words 2 and 3 of the kinds' reserved words were, and the buffers' word after
    const counters = DIAGNOSTICS.fields;
    expect([counters.meshesHeld.offset, counters.texturesLive.offset, counters.buffersLive.offset]).toEqual([256, 260, 264]);
  });

  it("carries layout revision 15's table, columns, fields and records (milestone CM4, task S2)", () => {
    // table 32, the first id past `rowsLiveHigh`, with its capacity and its live count
    expect(TABLES[31]).toBe(DECAL);
    expect([DECAL.id, TABLE_DECAL, DECAL.columns.length]).toEqual([32, 32, 15]);
    expect(DECAL.columns[DECAL.column.world]).toMatchObject({ scalar: "f32", lanes: 16, writer: "ts" });
    expect(CAPACITIES.fields.decals.offset).toBe(140);
    expect(DIAGNOSTICS.fields.rowsLiveTop).toMatchObject({ offset: 268, type: "u32", lanes: 16 });
    // the clusters' two words, named where they were
    expect(Object.keys(DIAGNOSTICS.fields).slice(-8)).toEqual(["clusterShadowInstances", "clusterShadowLayers", "meshesHeld", "texturesLive", "buffersLive", "rowsLiveTop", "environmentSettled", "probeCapture"]);
    expect([DIAGNOSTICS.fields.environmentSettled.offset, DIAGNOSTICS.fields.probeCapture.offset, DIAGNOSTICS.stride]).toEqual([332, 336, 340]);
    expect([DIAGNOSTICS.fields.clusterShadowInstances.offset, DIAGNOSTICS.fields.clusterShadowLayers.offset]).toEqual([248, 252]);
    // the probe's columns after its last
    expect([PROBE.column.owner, PROBE.column.captureSlot, PROBE.column.resolution, PROBE.column.prefilterVersion]).toEqual([13, 14, 15, 16]);
    // the tier's bits on a u16, at another place than the byte before; the rest in reserved words
    const settings = FRAME_SETTINGS.fields;
    expect(settings.tierFlags).toMatchObject({ offset: 258, type: "u16" });
    expect(settings.manyLights).toMatchObject({ offset: 253, type: "u8" });
    expect([TIER_FLAGS.AMBIENT_OCCLUSION, TIER_FLAGS.VIRTUAL_SHADOWS, TIER_FLAGS.GLOBAL_ILLUMINATION]).toEqual([0x20, 0x40, 0x80]);
    expect([settings.environmentImage.offset, settings.environmentPrefilterVersion.offset, settings.cookieAtlasSize.offset, settings.frameRecordBytes.offset]).toEqual([344, 348, 352, 356]);
    expect(FRAME_SETTINGS.stride).toBe(520);
    // the records after revision 8's last, by kind
    expect([SKY_VALUES, CLOUD_VALUES, AMBIENT_OCCLUSION, VIRTUAL_SHADOWS, GLOBAL_ILLUMINATION, COOKIE_RECT, IES_PROFILE].map((record) => record.opcode & 0xff)).toEqual([26, 27, 28, 29, 30, 31, 32]);
    expect([BATCH_FLAGS.REFUSES_DECALS, ENVIRONMENT_FLAGS.STUDIO]).toEqual([0x800, 0x4]);
  });

  it("carries the distance field's content in layout revision 15 (milestone CM4, seam S4)", () => {
    expect(TABLES[32]).toBe(FIELD_INSTANCE);
    expect([FIELD_INSTANCE.id, TABLE_FIELD_INSTANCE, CAPACITIES.fields.fieldInstances.offset]).toEqual([33, 33, 144]);
    expect(FIELD_INSTANCE.columns.map((column) => column.name)).toEqual(["dirty", "gen", "flags", "drawable", "terrain", "heights", "albedo", "emission"]);
    // what GI's material row has of an instance, and what the field has of a surface
    expect(FIELD_INSTANCE.columns[FIELD_INSTANCE.column.albedo]).toMatchObject({ scalar: "f32", lanes: GI_MATERIAL.EMISSIVE - GI_MATERIAL.ALBEDO });
    expect(FIELD_INSTANCE.columns[FIELD_INSTANCE.column.emission]).toMatchObject({ scalar: "f32", lanes: GI_MATERIAL.FLAGS - GI_MATERIAL.EMISSIVE });
    expect(MESH.column.fieldShape).toBe(MESH.column.gpuStreams + 1);
    // a mesh's shape has the field's own number of its kind, and its voxels' flags the file's
    expect([FIELD_SHAPE_NONE, FIELD_SHAPE_MESH, FIELD_SHAPE_BOX, FIELD_SHAPE_SPHERE, FIELD_SHAPE_CAPSULE, FIELD_SHAPE_CYLINDER, FIELD_SHAPE_PLANE, FIELD_SHAPE_QUAD]).toEqual([
      INSTANCE_SOURCE.NONE, INSTANCE_SOURCE.MESH, INSTANCE_SOURCE.BOX, INSTANCE_SOURCE.SPHERE, INSTANCE_SOURCE.CAPSULE, INSTANCE_SOURCE.CYLINDER, INSTANCE_SOURCE.PLANE, INSTANCE_SOURCE.QUAD,
    ]);
    expect([MESH_FIELD_FLAGS.OPEN, MESH_FIELD_FLAGS.TWO_SIDED]).toEqual([FIELD_FLAG_OPEN, FIELD_FLAG_TWO_SIDED]);
    expect([MESH_FIELD.opcode & 0xff, MESH_FIELD.stride]).toEqual([33, 32]);
    expect(Object.keys(MESH_FIELD.fields)).toEqual(["mesh", "min", "voxel", "dims", "flags"]);
  });

  it("counts and numbers revision 15's values as the TypeScript they come from does", () => {
    // each record field's lanes hold what its source has: the clouds' layers, a profile's samples
    expect(CLOUD_LAYERS_MOST).toBe(MAX_CLOUD_LAYERS);
    expect(CLOUD_VALUES.fields.layerFlags.lanes).toBe(MAX_CLOUD_LAYERS);
    expect([IES_SAMPLES, IES_PROFILE.fields.samples.lanes]).toEqual([IES_SPOT_SAMPLES, IES_SPOT_SAMPLES]);
    // a cookie's projection has the numbers the cookie rows give the shaders
    expect([COOKIE_PROJECTION_SPOT, COOKIE_PROJECTION_POINT, COOKIE_PROJECTION_DIRECTIONAL, COOKIE_PROJECTION_AREA]).toEqual([COOKIE_KINDS.spot, COOKIE_KINDS.point, COOKIE_KINDS.directional, COOKIE_KINDS.area]);
    // every number of samples, steps and sizes a tier asks for fits its field
    const bits = { u8: 0xff, u16: 0xffff, u32: 0xffffffff } as Record<string, number>;
    for (const quality of Object.values(SKY_QUALITY)) {
      expect(quality.viewSteps).toBeLessThanOrEqual(bits[SKY_VALUES.fields.viewSteps.type]!);
      expect(quality.lightSteps).toBeLessThanOrEqual(bits[SKY_VALUES.fields.lightSteps.type]!);
      expect(quality.maxBakeSize).toBeLessThanOrEqual(bits[SKY_VALUES.fields.bakeSize.type]!);
    }
    for (const ao of Object.values(AO_SETTINGS)) expect(ao.samples).toBeLessThanOrEqual(bits[AMBIENT_OCCLUSION.fields.samples.type]!);
    // a format and a kind share the word of `texture_alloc`'s `fmt`, and today's formats are the 2D kind's
    expect([TEXTURE_KIND_CUBE & 0xffff, TEXTURE_KIND_3D & 0xffff, TEXTURE_KIND_MASK >>> 0]).toEqual([0, 0, 0xffff0000]);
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
