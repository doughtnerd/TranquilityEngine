// What the core reports back, through `Results`' own interface (task B11; ADR 0827): the frame statistics, the results
// ring over every kind of its records, the four records of layout revision 6 decoded, and the diagnostics record. The
// device records and the counters are not produced by the module yet, so those tests lay the bytes out by the generated
// offsets in a ring the way the core lays them (a header, data after it, a zero word where a record would not fit); the
// frame, the diagnostics and the empty ring go through the real built module.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ARGS, assetReady, counters, deviceLost, deviceRestored, frameDone, passTime, pipelineDone, plan, readback, rig, u32 } from "../../tests/resultsRig";
import { createFrameStats, takeGpuMsRead, takeLightEnergyRead } from "../frameStats";
import {
  ASSET_KIND_MESH,
  ASSET_READY,
  COUNTERS,
  COUNTERS_KIND_CLUSTERS,
  COUNTERS_KIND_GI,
  COUNTERS_KIND_MANY_LIGHTS,
  DEVICE_LOST,
  DEVICE_LOST_DESTROYED,
  DEVICE_RESTORED,
  DIAGNOSTICS,
  FRAME_DONE,
  PASS_NAME_CASCADES_AFTER,
  PASS_NAME_CASCADES_BEFORE,
  PASS_TIME,
  PIPELINE_DONE,
  READBACK,
  READBACK_KIND_EXPOSURE,
  READBACK_KIND_PICK,
  ERROR,
  STATUS_BAD_ARGUMENT,
  STATUS_DEVICE,
  STATUS_MEMORY_REFUSED,
  STATUS_OK,
} from "./abi";
import { CoreHost } from "./CoreHost";
import { MANY_LIGHTS_LANE } from "./counterLanes";
import { nameMaterialRows } from "./errorWords";
import { listShortText } from "./listShort";
import { Results } from "./Results";
import type { AssetReadyRecord, DeviceLostRecord, DeviceRestoredRecord, ReadbackRecord } from "./ResultRecords";

const STATUS_FAILED = 1;

describe("Results.frameStats: every stat's source", () => {
  it("fills what the core answers from the plan and the ring, and leaves the page's stats and the missing ones alone", () => {
    const r = rig();
    const results = new Results(r.memory);
    const stats = createFrameStats();
    // what the renderer wrote before: the page's stats and the ones the core cannot answer at revision 6
    Object.assign(stats, { cpuMs: 7, frameMs: 16, syncMs: 3, syncParts: "meshes 4", prepareMs: 2, passesMs: 4, submitMs: 1, coreSeamMs: 0.5, backend: "webgpu", shadersMade: 9, internalWidth: 640, internalHeight: 360, outputWidth: 1280, outputHeight: 720, scale: 0.5 });
    // the records, as the core wrote them
    passTime(r, PASS_NAME_CASCADES_BEFORE, 1500);
    passTime(r, PASS_NAME_CASCADES_AFTER, 500);
    passTime(r, PASS_NAME_CASCADES_BEFORE, 250); // a pass of one name sums
    frameDone(r, 18, 4000);
    frameDone(r, 17, 9000); // an older frame arriving after: the newer frame's time stays
    pipelineDone(r, STATUS_OK);
    pipelineDone(r, STATUS_OK);
    pipelineDone(r, STATUS_FAILED);
    counters(r, 17, COUNTERS_KIND_MANY_LIGHTS, [40, 800, 12, 0.75, 5], MANY_LIGHTS_LANE.energy);
    counters(r, 18, COUNTERS_KIND_CLUSTERS, [30, 900, 120000]);
    counters(r, 18, COUNTERS_KIND_GI, [1, 2, 3]); // another set: no stat
    results.frameStats(stats, plan({ frame: 20, drawCalls: 321, triangles: 54321, stageUs: Uint32Array.of(100, 200, 300, 1000, 2000, 500) }));

    expect(stats).toMatchObject({
      drawCalls: 321,
      triangles: 54321,
      drawListsMs: 3.5, // lists, streams and casters; not the log, bounds or cull
      pipelinesMade: 2,
      gpuMs: 4,
      sampledLights: 40,
      lightGridIndices: 800,
      lightPagesRequested: 12,
      lightReferenceFrames: 5,
      lightCountersLate: 3,
      clusterInstances: 30,
      clusters: 900,
      clusterTriangles: 120000,
    });
    expect(stats.lightEnergy).toBeCloseTo(0.75, 6);
    expect(stats.passMs).toEqual({ "core / cascadesBefore": 1.75, "core / cascadesAfter": 0.5 });
    // the page's, and what the layout leaves the core no field for, are as the renderer wrote them
    expect(stats).toMatchObject({ cpuMs: 7, frameMs: 16, syncMs: 3, syncParts: "meshes 4", prepareMs: 2, passesMs: 4, submitMs: 1, coreSeamMs: 0.5, backend: "webgpu", shadersMade: 9, internalWidth: 640, internalHeight: 360, outputWidth: 1280, outputHeight: 720, scale: 0.5 });
  });

  it("does not note a read of gpuMs, passMs or lightEnergy by writing them", () => {
    const r = rig();
    const stats = createFrameStats();
    frameDone(r, 18, 4000);
    passTime(r, PASS_NAME_CASCADES_BEFORE, 100);
    counters(r, 18, COUNTERS_KIND_MANY_LIGHTS, [1, 1, 1, 1, 1], MANY_LIGHTS_LANE.energy);
    new Results(r.memory).frameStats(stats, plan());
    expect(takeGpuMsRead(stats)).toBe(false);
    expect(takeLightEnergyRead(stats)).toBe(false);
  });

  it("names a pass the layout gives no name for by its id, and sets passMs only with the frame's GPU time", () => {
    const r = rig();
    const results = new Results(r.memory);
    const stats = createFrameStats();
    passTime(r, 250, 2000);
    results.frameStats(stats, plan());
    expect(stats.passMs).toBeNull(); // no FrameDone: gpuMs is NaN, so passMs stays null
    expect(stats.gpuMs).toBeNaN();
    frameDone(r, 19, 1000);
    results.frameStats(stats, plan());
    expect(stats.passMs).toEqual({ "core / pass 250": 2 });
    expect(stats.gpuMs).toBe(1);
  });

  it("writes this frame's counts every frame (0 when it made none) and keeps a late stat until its next record", () => {
    const r = rig();
    const results = new Results(r.memory);
    const stats = createFrameStats();
    pipelineDone(r, STATUS_OK);
    counters(r, 10, COUNTERS_KIND_CLUSTERS, [5, 6, 7]);
    results.frameStats(stats, plan({ drawCalls: 5, triangles: 50, stageUs: Uint32Array.of(0, 0, 0, 1000, 0, 0) }));
    expect([stats.pipelinesMade, stats.drawCalls, stats.drawListsMs, stats.clusters]).toEqual([1, 5, 1, 6]);
    // the records are acknowledged at the next frame's start; the next frame has none
    r.consume(results.read(() => undefined));
    results.frameStats(stats, plan({ drawCalls: 0, triangles: 0 }));
    expect([stats.pipelinesMade, stats.drawCalls, stats.triangles, stats.drawListsMs]).toEqual([0, 0, 0, 0]);
    expect([stats.clusterInstances, stats.clusters, stats.clusterTriangles]).toEqual([5, 6, 7]); // late: the last reading holds
  });

  it("leaves every stat alone for a refused plan, which the renderer draws itself", () => {
    const r = rig();
    const stats = createFrameStats();
    stats.drawCalls = 11;
    stats.pipelinesMade = 4;
    frameDone(r, 1, 5000);
    pipelineDone(r, STATUS_OK);
    new Results(r.memory).frameStats(stats, plan({ refused: true, drawCalls: 99 }));
    expect([stats.drawCalls, stats.pipelinesMade]).toEqual([11, 4]);
    expect(stats.gpuMs).toBeNaN();
  });

  it("reads a ring that wraps: the records after the wrap are counted as well as the ones before it", () => {
    const r = rig(160);
    const results = new Results(r.memory);
    const stats = createFrameStats();
    // fill the ring, have the host acknowledge them, and write across the end
    for (let i = 0; i < 6; i++) pipelineDone(r, STATUS_OK); // 96 bytes
    r.consume(6);
    for (let i = 0; i < 6; i++) pipelineDone(r, STATUS_OK); // the sixth does not fit before 160: it goes to 0
    expect(r.head).toBeLessThan(96);
    results.frameStats(stats, plan());
    expect(stats.pipelinesMade).toBe(6);
    expect(results.read(() => undefined)).toBe(6);
  });
});

describe("Results.read and acknowledge: every kind of the results ring", () => {
  it("visits the eight kinds oldest first, across a wrap, and acknowledges all of them", () => {
    const r = rig(200);
    const results = new Results(r.memory);
    const seen: number[] = [];
    // an earlier batch the host has acknowledged moves the tail, so the next batch wraps
    for (let i = 0; i < 4; i++) frameDone(r, i, 1);
    r.consume(4);
    const written = [PASS_TIME, PIPELINE_DONE, FRAME_DONE, COUNTERS, READBACK, ASSET_READY, DEVICE_LOST, DEVICE_RESTORED];
    passTime(r, 1, 1);
    pipelineDone(r, STATUS_OK);
    frameDone(r, 5, 1);
    counters(r, 5, COUNTERS_KIND_GI, [1]);
    readback(r, 5, READBACK_KIND_EXPOSURE, 0, [1]);
    assetReady(r, 3, ASSET_KIND_MESH, STATUS_OK, 5);
    deviceLost(r, 5, DEVICE_LOST_DESTROYED, 0);
    deviceRestored(r, 6);
    expect(r.head).toBeLessThan(180); // it wrapped
    expect(results.read((opcode) => void seen.push(opcode))).toBe(8);
    expect(seen).toEqual(written.map((record) => record.opcode));
    results.acknowledge();
    expect(r.acked).toEqual([8]);
  });

  it("stops at a kind it has no stride for and never reads the bytes after it as records", () => {
    const r = rig();
    const results = new Results(r.memory);
    frameDone(r, 1, 1);
    r.push({ opcode: 0x20ff, version: 1, stride: 16 }, (at) => u32(r, at + 4, 0xdead));
    frameDone(r, 2, 2); // after the unknown kind: not reached
    const seen: number[] = [];
    expect(results.read((opcode) => void seen.push(opcode))).toBe(1);
    expect(seen).toEqual([FRAME_DONE.opcode]);
    const stats = createFrameStats();
    results.frameStats(stats, plan());
    expect(stats.gpuMs).toBe(0.001); // the first frame's, and not the second's
    results.acknowledge();
    expect(r.acked).toEqual([1]);
  });

  it("reads nothing from a ring that is not there yet", () => {
    const r = rig();
    (r.memory.call as unknown as { results_ptr: () => number }).results_ptr = () => 0;
    const results = new Results(r.memory);
    expect(results.read(() => undefined)).toBe(0);
    results.frameStats(createFrameStats(), plan());
    results.acknowledge();
    expect(r.acked).toEqual([]);
  });
});

describe("Results.readErrors: what the host says of the error ring", () => {
  const BAD = STATUS_BAD_ARGUMENT, MEMORY = STATUS_MEMORY_REFUSED;
  /** What is warned when the ring holds `errors`: code, text id and argument each. */
  function said(...errors: readonly (readonly [code: number, text: number, arg: number])[]): string[] {
    return saidWith(() => undefined, ...errors);
  }
  /** The same, of a core `setUp` has given what it needs. */
  function saidWith(setUp: (r: ReturnType<typeof rig>) => void, ...errors: readonly (readonly [code: number, text: number, arg: number])[]): string[] {
    const r = rig();
    Object.assign(r.memory.call, { errors_ptr: r.memory.call.results_ptr, errors_ack: () => undefined });
    setUp(r);
    const f = ERROR.fields, warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const [code, text, arg] of errors) {
      r.push(ERROR, (at) => {
        r.data.setUint8(at + f.severity.offset, 1);
        r.data.setUint16(at + f.code.offset, code, true);
        u32(r, at + f.textId.offset, text);
        u32(r, at + f.arg.offset, arg);
      });
    }
    try {
      new Results(r.memory).readErrors();
      return warn.mock.calls.map((c) => String(c[0]));
    } finally {
      warn.mockRestore();
    }
  }

  it("warns once a code and text id: another cause under a code already said is not swallowed (K16)", () => {
    // two of the clusters' drops (`clusters/drops.rs`: a text id a cause), the first twice; then the same text id under another code
    const lines = said([MEMORY, 0x636c0008, 5], [MEMORY, 0x636c0009, 7], [MEMORY, 0x636c0008, 11], [STATUS_DEVICE, 0x636c0008, 3]);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("5 hidden nodes were left out");
    expect(lines[1]).toContain("7 hidden clusters were left out");
    expect(lines[2]).toContain(`code ${STATUS_DEVICE}`);
  });

  it("says what the clusters' culls had no room for by name, with the count and the room (K16, K24)", () => {
    // the ids and rooms `render-core`'s `tests/clusters_drops.rs` pins
    const drops = [
      [0x636c0004, "the cluster walk's stack was cut short: 9 nodes were", "early phase; a stack holds 64"],
      [0x636c0005, "the clusters' walk queue was cut short: 9 clusters were", "262,144"],
      [0x636c0006, "the clusters' draw queue was cut short: 9 clusters were", "early phase; a view has room for 131,072"],
      [0x636c0007, "the clusters' late queue of instances was cut short: 9 hidden instances were", "4,096"],
      [0x636c0008, "the clusters' late queue of nodes was cut short: 9 hidden nodes were", "16,384"],
      [0x636c0009, "the clusters' late queue was cut short: 9 hidden clusters were", "65,536"],
      [0x636c000a, "the cluster walk's stack was cut short: 9 nodes were", "late phase; a stack holds 64"],
      [0x636c000b, "the clusters' late queue was cut short: 9 uncovered clusters were", "late phase; a view has room for 65,536"],
      [0x636c000c, "the clusters' draw queue was cut short: 9 clusters were", "late phase; a view has room for 131,072"],
    ] as const;
    const lines = said(...drops.map(([id]) => [MEMORY, id, 9] as const));
    expect(lines).toHaveLength(drops.length);
    drops.forEach(([, what, room], i) => {
      expect(lines[i]).toContain(what);
      expect(lines[i]).toContain(room);
    });
    // the counters beside them are no drops
    expect(said([MEMORY, 0x636c0003, 1], [MEMORY, 0x636c000d, 1]).every((line) => line.includes("severity 1, text "))).toBe(true);
  });

  it("says what a shadow plan left out of the clusters' shadows by name (K66; the ids `render-core`'s `tests/clusters_drops.rs` pins)", () => {
    const lines = said([MEMORY, 0x636c0010, 2], [MEMORY, 0x636c0011, 40], [MEMORY, 0x636c0013, 1], [MEMORY, 0x636c0012, 7]);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain("the clusters' shadow views were cut short: 2 cascade rows were left out of the frame (a frame has 32 shadow views over 16 cascade layers");
    expect(lines[1]).toContain("the clusters' shadow bins were cut short: 40 casting surfaces were left out of the frame (a shadow view has 1,024 bins");
    // the id after them has no words
    expect(lines[2]).toContain("severity 1, text ");
    expect([0x636c0010, 0x636c0011, 0x636c0012, 0x636c0013].map((id) => listShortText(MEMORY, id, 1) === null)).toEqual([false, false, false, true]);
    // what it left out of the views (FX37)
    expect(lines[3]).toContain("the clusters' bins were cut short: 7 surfaces were left out of the frame (a frame has 4,096 bins");
  });

  it("says what the terrains' details left out by name (the ids `render-core`'s `tests/terrain_details_frame.rs` pins)", () => {
    const lines = said([BAD, 0x74640001, 3], [BAD, 0x74640002, 2], [BAD, 0x74640003, 1]);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("the terrains' details were cut short: 3 rows of details were left out of the frame (their terrain or mesh is not there");
    expect(lines[1]).toContain("2 rows of details were left out of the frame (their buffer of instances is not the one the frame draws from");
    // the id after the last reason has no words
    expect(lines[2]).toContain("severity 1, text ");
  });

  it("says an error the core has words for in them: a refusal by its material's name (P11, P12)", () => {
    const words = new Map([
      [0x72650000, "the pipeline colour/scene/main was not made: a rule"],
      [0x72650001, "material row 7 is not drawn: the device refused the bind group gbuffer/material/scene: a rule"],
      [0x72650002, "material row 8 casts no shadow: the device refused the bind group shadows/cutout/cascades: a rule"],
    ]);
    const text = (r: ReturnType<typeof rig>): void => {
      nameMaterialRows(r.memory, (row) => (row === 7 ? 'material "assets/brick.mat"' : null));
      Object.assign(r.memory.call, {
        args_ptr: () => ARGS,
        error_text: (id: number, at: number, room: number) => {
          const bytes = new TextEncoder().encode(words.get(id) ?? "").slice(0, room);
          new Uint8Array(r.data.buffer).set(bytes, at);
          return bytes.length;
        },
      });
    };
    const lines = saidWith(text, [STATUS_DEVICE, 0x72650000, 99], [STATUS_DEVICE, 0x72650001, 7], [STATUS_DEVICE, 0x72650002, 8], [MEMORY, 9, 1]);
    expect(lines).toEqual([
      expect.stringMatching(/^\[myco\] the render core reported an error: the pipeline colour\/scene\/main was not made: a rule\. /),
      expect.stringContaining('error: material "assets/brick.mat" is not drawn: the device refused the bind group gbuffer/material/scene: a rule. '),
      expect.stringContaining("error: material row 8 casts no shadow: "), // a row no feed named
      expect.stringContaining(`code ${MEMORY}, severity 1, text 9, argument 1`), // no words anywhere
    ]);
  });

  it("says every refusal the core sends, one whose number came round again too (Q19)", () => {
    // the core numbers each refusal it says with 16 bits: number 7 again is another refusal, not a repeat
    const lines = said([STATUS_DEVICE, 0x72650007, 1], [STATUS_DEVICE, 0x72650007, 2], [STATUS_DEVICE, 0x7265ffff, 3], [STATUS_DEVICE, 0x7265ffff, 4]);
    expect(lines).toHaveLength(4);
    // the ids beside the refusals' are kinds of error, said once
    expect(said([STATUS_DEVICE, 0x7264ffff, 1], [STATUS_DEVICE, 0x7264ffff, 1], [STATUS_DEVICE, 0x72660000, 1], [STATUS_DEVICE, 0x72660000, 1])).toHaveLength(2);
  });

  it("says what the crowds left out by reason, and a skipped frame only of the record that says one", () => {
    const lines = said([BAD, 3, 2], [BAD, 5, 4], [BAD, 0, 17], [BAD, 3, 9]);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/crowds.*: 2 views/);
    expect(lines[1]).toMatch(/crowds.*: 4 levels of detail/);
    expect(lines[2]).toContain("frame 17 was skipped");
    // an id this host has no words for is no skipped frame either
    expect(said([BAD, 0x200, 1])[0]).toContain(`code ${BAD}, severity 1, text ${0x200}, argument 1`);
  });

  it("says each shadow list cut short by name with the count, once", () => {
    const lines = said([BAD, 0x104, 3], [BAD, 0x105, 1], [BAD, 0x106, 8], [BAD, 0x107, 9], [BAD, 0x106, 12]);
    expect(lines).toEqual([
      expect.stringContaining("the shadow passes' instance lists were cut short: 3 instances were left out"),
      expect.stringContaining("the shadow plan was cut short: 1 shadowed lights were left out"),
      expect.stringContaining("the cascades' draw list was cut short: 8 draws were left out"),
      expect.stringContaining("the local lights' shadow draw list was cut short: 9 draws were left out"),
    ]);
  });
});

describe("Results.readDecoded: the four records of revision 6", () => {
  it("hands each decoded, a reused object a kind, in the ring's order", () => {
    const r = rig();
    const results = new Results(r.memory);
    readback(r, 19, READBACK_KIND_PICK, 3, [0.25, 0, 0, 0], [77, 5]);
    assetReady(r, 0x0102, ASSET_KIND_MESH, STATUS_OK, 19);
    deviceLost(r, 19, DEVICE_LOST_DESTROYED, 42);
    readback(r, 20, READBACK_KIND_EXPOSURE, 1, [1.5]);
    deviceRestored(r, 21);
    frameDone(r, 19, 10); // a kind the sink has no method for: skipped
    const said: string[] = [];
    const objects = new Set<unknown>();
    const count = results.readDecoded(
      {
        readback(rec: ReadbackRecord) {
          objects.add(rec);
          said.push(`readback ${rec.frame} ${rec.kind} ${rec.view} ${[...rec.values]} ${[...rec.ids]}`);
        },
        assetReady(rec: AssetReadyRecord) {
          objects.add(rec);
          said.push(`asset ${rec.handle} ${rec.kind} ${rec.status} ${rec.frame}`);
        },
        deviceLost(rec: DeviceLostRecord) {
          said.push(`lost ${rec.frame} ${rec.reason} ${rec.textId}`);
        },
        deviceRestored(rec: DeviceRestoredRecord) {
          said.push(`restored ${rec.frame}`);
        },
      },
      21,
    );
    expect(count).toBe(6);
    expect(said).toEqual(["readback 19 2 3 0.25,0,0,0 77,5,0,0", "asset 258 1 0 19", "lost 19 1 42", "readback 20 1 1 1.5,0,0,0 0,0,0,0", "restored 21"]);
    expect(objects.size).toBe(2); // the two readbacks were one object, the asset record another
  });

  it("drops a readback more than 8 frames old, and keeps one of exactly 8", () => {
    const r = rig();
    const results = new Results(r.memory);
    readback(r, 11, READBACK_KIND_EXPOSURE, 0, [1]); // 9 frames before 20
    readback(r, 12, READBACK_KIND_EXPOSURE, 0, [2]); // 8
    readback(r, 25, READBACK_KIND_EXPOSURE, 0, [3]); // from a frame ahead of the reader: kept
    const frames: number[] = [];
    results.readDecoded({ readback: (rec) => void frames.push(rec.frame) }, 20);
    expect(frames).toEqual([12, 25]);
  });

  it("decodes a record whose numbers fill their words", () => {
    const r = rig();
    assetReady(r, 0xffffffff, 2, 0xfffffffe, 0xfffffff0);
    let seen: number[] = [];
    new Results(r.memory).readDecoded({ assetReady: (rec) => void (seen = [rec.handle, rec.kind, rec.status, rec.frame]) }, 0);
    expect(seen).toEqual([0xffffffff, 2, 0xfffffffe, 0xfffffff0]);
  });
});

describe("Results.diagnostics: the whole record", () => {
  it("decodes every field the record has, into one reused object", () => {
    const r = rig();
    const f = DIAGNOSTICS.fields;
    const fields: [keyof typeof f, number][] = [
      ["staleWrites", 1],
      ["createRefused", 2],
      ["logOverflows", 3],
      ["memoryBytes", 0xfffffff0], // above 2^31: an unsigned count
      ["growCount", 5],
      ["resultsLost", 9],
      ["errorsLost", 10],
      ["packetsDropped", 11],
      ["packetsMerged", 12],
      ["pipelineFallbackDraws", 13], // layout revision 8
      ["pipelineSkippedDraws", 14],
      ["shadersMade", 15], // layout revision 9 fills it
    ];
    for (const [name, value] of fields) u32(r, ARGS + f[name].offset, value);
    for (let i = 0; i < 16; i++) u32(r, ARGS + f.rowsLive.offset + i * 4, 100 + i);
    for (let i = 0; i < 16; i++) u32(r, ARGS + f.rowsLiveHigh.offset + i * 4, 200 + i);
    for (let i = 0; i < 16; i++) u32(r, ARGS + f.rowsLiveTop.offset + i * 4, 216 + i); // layout revision 15: ids 32 to 47
    const results = new Results(r.memory);
    const a = results.diagnostics();
    expect(r.diagnosticsCalls).toBe(1);
    expect(a).toMatchObject({ staleWrites: 1, createRefused: 2, logOverflows: 3, memoryBytes: 0xfffffff0, growCount: 5, resultsLost: 9, errorsLost: 10, packetsDropped: 11, packetsMerged: 12, pipelineFallbackDraws: 13, pipelineSkippedDraws: 14, shadersMade: 15 });
    expect([...a.rowsLive]).toEqual(Array.from({ length: 16 }, (_, i) => 100 + i));
    expect([...a.rowsLiveHigh]).toEqual(Array.from({ length: 32 }, (_, i) => 200 + i));
    u32(r, ARGS + f.packetsDropped.offset, 99);
    expect(results.diagnostics()).toBe(a);
    expect(a.packetsDropped).toBe(99);
  });

  it("decodes each of layout revision 11's kind counters from its own word (milestone CM3)", () => {
    const r = rig();
    const f = DIAGNOSTICS.fields;
    // a value above 2^31 in each, distinct, so a counter read from its neighbour's word or as a signed number fails
    const counters = [
      "gpuCulledInstances",
      "indirectDraws",
      "skinnedVertices",
      "clusterPagesDrawn",
      "clusterPagesRequested",
      "crowdInstances",
      "terrainPatches",
      "terrainTiles",
    ] as const;
    counters.forEach((name, i) => u32(r, ARGS + f[name].offset, 0x8000_0000 + i + 1));
    // layout revision 12's four (seam S0g), in the words revision 11 reserved after them
    const since = ["errorsReported", "readbacksDropped", "dispatchesRefused", "hostRefusals"] as const;
    since.forEach((name, i) => u32(r, ARGS + f[name].offset, 0x9000_0000 + i + 1));
    // the two after them are the clusters' shadow counters (D8b4), named by layout revision 15
    const clusters = ["clusterShadowInstances", "clusterShadowLayers"] as const;
    clusters.forEach((name, i) => u32(r, ARGS + f[name].offset, 0xdead + i));
    // then what the core holds, each a field of its own since layout revision 14 (K63): its meshes, its live
    // textures, and the host's buffers live
    const held = ["meshesHeld", "texturesLive", "buffersLive"] as const;
    held.forEach((name, i) => u32(r, ARGS + f[name].offset, 0xa000_0000 + i + 1));
    const a = new Results(r.memory).diagnostics();
    expect([a.clusterShadowInstances, a.clusterShadowLayers]).toEqual([0xdead, 0xdeae]);
    held.forEach((name, i) => expect(a[name], name).toBe(0xa000_0000 + i + 1));
    counters.forEach((name, i) => expect(a[name], name).toBe(0x8000_0000 + i + 1));
    since.forEach((name, i) => expect(a[name], name).toBe(0x9000_0000 + i + 1));
    // the words follow `shadersMade`, the record's last field before revision 11
    expect(f.gpuCulledInstances.offset).toBe(f.shadersMade.offset + 4);
    expect(f.terrainTiles.offset + 4).toBe(f.errorsReported.offset);
    expect([f.clusterShadowInstances.offset, f.clusterShadowLayers.offset, f.meshesHeld.offset]).toEqual([f.hostRefusals.offset + 4, f.hostRefusals.offset + 8, f.hostRefusals.offset + 12]);
    expect([f.texturesLive.offset, f.buffersLive.offset, f.rowsLiveTop.offset]).toEqual([f.meshesHeld.offset + 4, f.meshesHeld.offset + 8, f.meshesHeld.offset + 12]);
    // and a record of revision 10's fields alone reads each as 0: what today's core writes
    const empty = rig();
    const b = new Results(empty.memory).diagnostics();
    for (const name of [...counters, ...since, ...clusters, ...held]) expect(b[name], name).toBe(0);
  });

  it("reads the pipelines' three counts from their words, and settled as none pending in a module that makes pipelines (K45)", () => {
    const r = rig();
    const f = DIAGNOSTICS.fields;
    const put = (pending: number, done: number, failed: number): void => {
      u32(r, ARGS + f.pipelinesPending.offset, pending);
      u32(r, ARGS + f.pipelinesDone.offset, done);
      u32(r, ARGS + f.pipelinesFailed.offset, failed);
    };
    const results = new Results(r.memory);
    const read = () => (({ pipelinesPending, pipelinesDone, pipelinesFailed, pipelinesSettled }) => [pipelinesPending, pipelinesDone, pipelinesFailed, pipelinesSettled])(results.diagnostics());
    // the page's module of a core in a worker makes none, and has no warm-up: never settled, whatever its words say
    put(0, 0, 0);
    expect(read()).toEqual([0, 0, 0, false]);
    // a module that makes them: settled exactly while none is pending, made or failed ones aside
    (r.memory.call as { warm_progress?: (at: number) => number }).warm_progress = () => 0;
    expect(read()).toEqual([0, 0, 0, true]);
    put(0x8000_0002, 7, 3);
    expect(read()).toEqual([0x8000_0002, 7, 3, false]);
    put(0, 9, 3);
    expect(read()).toEqual([0, 9, 3, true]);
  });
});

describe("Results against the built module", () => {
  const made: CoreHost[] = [];
  afterEach(() => {
    for (const host of made.splice(0)) host.dispose();
  });
  const make = async (): Promise<CoreHost> => {
    const host = await CoreHost.create([]);
    made.push(host);
    return host;
  };

  it("reports the diagnostics record whole, with the packet counters and the high tables at 0", async () => {
    const host = await make();
    host.frame({ frame: 1, dt: 1 / 60, time: 0, origin: [0, 0, 0] });
    const d = host.diagnostics();
    expect(d.rowsLive.length).toBe(16);
    expect(d.rowsLiveHigh.length).toBe(32);
    expect([d.packetsDropped, d.packetsMerged, d.resultsLost, d.errorsLost]).toEqual([0, 0, 0, 0]);
    expect([d.pipelineFallbackDraws, d.pipelineSkippedDraws]).toEqual([0, 0]);
    expect(d.memoryBytes).toBeGreaterThan(0);
    expect(d.growCount).toBeGreaterThan(0);
    expect(d.rowsLiveHigh.every((rows) => rows === 0)).toBe(true);
  });

  it("fills the plan's counts from a real frame, and finds the ring empty", async () => {
    const host = await make();
    const summary = host.frame({ frame: 1, dt: 1 / 60, time: 0, origin: [0, 0, 0] });
    expect(summary.refused).toBe(false);
    const stats = createFrameStats();
    stats.drawCalls = 77;
    stats.shadersMade = 5;
    host.frameStats(stats);
    expect([stats.drawCalls, stats.triangles, stats.pipelinesMade, stats.shadersMade]).toEqual([summary.drawCalls, summary.triangles, 0, 5]);
    const listUs = summary.stageUs[3]! + summary.stageUs[4]! + summary.stageUs[5]!;
    expect(stats.drawListsMs).toBe(listUs / 1000);
    expect(host.readResults(() => undefined)).toBe(0);
    expect(stats.gpuMs).toBeNaN();
  });

  it("leaves the stats alone after a frame the core refused", async () => {
    const host = await make();
    host.beginFrame({ drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 1, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0 }, { frame: 1, dt: 0, time: 0, viewCount: 2, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false });
    expect(host.plan().refused).toBe(true);
    const stats = createFrameStats();
    stats.drawCalls = 42;
    host.frameStats(stats);
    expect(stats.drawCalls).toBe(42);
  });
});
