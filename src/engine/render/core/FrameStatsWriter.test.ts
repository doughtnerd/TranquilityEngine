// The core frame's reading of the results ring (task C9; `FrameStatsWriter`'s `"passes"` source): `gpuMs` is the sum of
// the newest frame's `PassTime` records and `passMs` those records, with no `FrameDone`. The records are laid out in a
// ring as the core lays them (`resultsRig`), with the times the null device's clock gives a timed pass: the oracle is
// `render-null/src/lib.rs` lines 69 to 71, `PASS_NANOS` 10 000 ns a pass plus `DRAW_NANOS` 1 000 ns a draw.
import { describe, expect, it, onTestFinished } from "vitest";
import { counters, frameDone, passTime, pipelineDone, plan, rig, type Rig } from "../../tests/resultsRig";
import { createFrameStats } from "../frameStats";
import { Graphics } from "../Graphics";
import {
  COUNTERS_KIND_CLUSTERS,
  COUNTERS_KIND_MANY_LIGHTS,
  PASS_NAME_CLUSTER_SHADOW_CULL,
  PASS_NAME_CLUSTERS_EARLY,
  PASS_NAME_CLUSTERS_LATE,
  PASS_NAME_COLOUR,
  PASS_NAME_CROWD_SHADOW_CULL,
  PASS_NAME_CROWDS,
  PASS_NAME_AMBIENT_OCCLUSION,
  PASS_NAME_CLOUDS,
  PASS_NAME_CONTACT_SHADOWS,
  PASS_NAME_FOG,
  PASS_NAME_SKY,
  PASS_NAME_VIRTUAL_SHADOWS,
  PASS_NAME_VOLUMETRIC_FOG,
  PASS_NAME_DISTANCE_FIELD,
  PASS_NAME_MANY_LIGHTS,
  PASS_NAME_GLOBAL_ILLUMINATION,
  PASS_NAME_TEMPORAL,
  PASS_NAME_REFLECTION_RAYS,
  PASS_NAME_REFLECTION_FILTER,
  PASS_NAME_SCREEN_PROBES,
  PASS_NAME_SCREEN_PROBE_FILTER,
  PASS_NAME_GATHER,
  PASS_NAME_GATHER_HISTORY,
  PASS_NAME_REFLECTION_BLUR,
  PASS_NAME_MANY_LIGHTS_RAYS,
  PASS_NAME_MANY_LIGHTS_SHADE,
  PASS_NAME_MANY_LIGHTS_FILTER,
  PASS_NAME_DECALS,
  PASS_NAME_GEOMETRY,
  PASS_NAME_HAIR_PREPASS,
  PASS_NAME_INSTANCE_CULL,
  PASS_NAME_PRESENT,
  PASS_NAME_PYRAMID,
  PASS_NAME_SHADOW_FIRST,
  PASS_NAME_SHADOW_MOST,
  PASS_NAME_SKIN,
  PASS_NAME_TERRAIN,
  PASS_NAME_TERRAIN_DETAILS,
  PASS_NAME_TONEMAP,
  STATUS_OK,
} from "./abi";
import { FrameStatsWriter } from "./FrameStatsWriter";
import { PASS_NAMES } from "./passNames";
import { readRing } from "./rings";

/** The null device's time for a timed pass of `draws` draws, in whole microseconds (as a `PassTime` record carries it). */
const nullPassMicros = (draws: number): number => (10_000 + 1_000 * draws) / 1000;

/** One frame of the core frame's four passes as the null device times them: `geometry` draws `meshes`, one camera. */
function coreFrame(r: Rig, frame: number, meshes: number): void {
  passTime(r, PASS_NAME_GEOMETRY, nullPassMicros(meshes), frame);
  passTime(r, PASS_NAME_COLOUR, nullPassMicros(0), frame);
  passTime(r, PASS_NAME_TONEMAP, nullPassMicros(1), frame);
  passTime(r, PASS_NAME_PRESENT, nullPassMicros(1), frame);
}

const ring = (r: Rig): number => r.memory.call.results_ptr() >>> 0;

describe("FrameStatsWriter on the core frame: gpuMs and passMs from the passes", () => {
  it("gives each pass's ms and their sum for a frame with a known number of draws", () => {
    const r = rig();
    const writer = new FrameStatsWriter("passes");
    const stats = createFrameStats();
    coreFrame(r, 7, 3);
    writer.write(stats, plan({ frame: 9 }), r.data, ring(r));
    expect(stats.passMs).toEqual({ "core / geometry": 0.013, "core / colour": 0.01, "core / tonemap": 0.011, "core / present": 0.011 });
    expect(stats.gpuMs).toBeCloseTo(0.045, 12);
  });

  it("reads one frame: an older frame's record is skipped and a newer frame's starts the sums again", () => {
    const r = rig();
    const writer = new FrameStatsWriter("passes");
    const stats = createFrameStats();
    coreFrame(r, 5, 2); // an older frame, read first
    coreFrame(r, 6, 4); // the newest: the one written
    passTime(r, PASS_NAME_GEOMETRY, 999, 5); // the older frame's again, after it: skipped
    writer.write(stats, plan({ frame: 8 }), r.data, ring(r));
    expect(stats.passMs!["core / geometry"]).toBe(0.014);
    expect(stats.gpuMs).toBeCloseTo(0.014 + 0.01 + 0.011 + 0.011, 12);
  });

  it("counts a pass that reads 0 µs as timed (Chrome's 100 µs quantization), with its key at 0", () => {
    const r = rig();
    const writer = new FrameStatsWriter("passes");
    const stats = createFrameStats();
    passTime(r, PASS_NAME_GEOMETRY, 200, 3);
    passTime(r, PASS_NAME_COLOUR, 0, 3);
    writer.write(stats, plan(), r.data, ring(r));
    expect(stats.passMs).toEqual({ "core / geometry": 0.2, "core / colour": 0 });
    expect(stats.gpuMs).toBe(0.2);
  });

  it("takes no FrameDone for the GPU time, which the hybrid reading takes alone", () => {
    const r = rig();
    const passes = new FrameStatsWriter("passes");
    const hybrid = new FrameStatsWriter();
    const a = createFrameStats();
    const b = createFrameStats();
    passTime(r, PASS_NAME_GEOMETRY, 30, 4);
    frameDone(r, 4, 5000);
    passes.write(a, plan(), r.data, ring(r));
    hybrid.write(b, plan(), r.data, ring(r));
    expect(a.gpuMs).toBe(0.03);
    expect(b.gpuMs).toBe(5);
  });

  it("keeps one passMs object for ever, holding the last frame measured while no record arrives", () => {
    const r = rig();
    const writer = new FrameStatsWriter("passes");
    const stats = createFrameStats();
    coreFrame(r, 1, 1);
    writer.write(stats, plan({ frame: 3 }), r.data, ring(r));
    const record = stats.passMs;
    r.consume(4);
    writer.write(stats, plan({ frame: 4 }), r.data, ring(r)); // nothing back this frame: the last frame's stay
    expect(stats.passMs).toBe(record);
    expect(stats.gpuMs).toBeCloseTo(0.043, 12);
    coreFrame(r, 3, 5);
    writer.write(stats, plan({ frame: 5 }), r.data, ring(r));
    expect(stats.passMs).toBe(record);
    expect(stats.passMs!["core / geometry"]).toBe(0.015);
  });

  it("leaves gpuMs NaN and passMs null where no pass is timed (a device without timestamp queries)", () => {
    const r = rig();
    const writer = new FrameStatsWriter("passes");
    const stats = createFrameStats();
    pipelineDone(r, STATUS_OK);
    writer.write(stats, plan({ drawCalls: 4 }), r.data, ring(r));
    expect(stats.gpuMs).toBeNaN();
    expect(stats.passMs).toBeNull();
    expect([stats.drawCalls, stats.pipelinesMade]).toEqual([4, 1]);
  });

  it("reads the same through begin, visit and finish as through write", () => {
    const r = rig();
    const writer = new FrameStatsWriter("passes");
    const stats = createFrameStats();
    coreFrame(r, 2, 0);
    writer.begin();
    writer.finish(stats, plan()); // nothing visited: nothing timed
    expect(stats.passMs).toBeNull();
    writer.begin();
    readRing(r.data, ring(r), writer.visit); // the ring walked by its reader, as `CoreHost.readResults` walks it
    writer.finish(stats, plan());
    expect(stats.gpuMs).toBeCloseTo(0.042, 12);
  });
});

describe("FrameStatsWriter on the core frame: the clusters' three keys of Graphics.frameStats (K-c)", () => {
  it("sets them from a Counters record of the clusters' kind, leaves them through a frame without one, and clears them with a record of zeros", () => {
    const writer = new FrameStatsWriter("passes");
    const stats = Graphics._frameStats;
    const { clusters, clusterTriangles, clusterInstances } = stats;
    onTestFinished(() => void Object.assign(stats, { clusters, clusterTriangles, clusterInstances }));
    const read = (): number[] => [Graphics.frameStats.clusters, Graphics.frameStats.clusterTriangles, Graphics.frameStats.clusterInstances];

    const drew = rig();
    counters(drew, 12, COUNTERS_KIND_MANY_LIGHTS, [1, 2, 3]); // another kind's record beside it
    counters(drew, 12, COUNTERS_KIND_CLUSTERS, [3, 35, 470]); // instances, clusters, triangles (`counterLanes.ts`)
    writer.write(stats, plan({ frame: 14 }), drew.data, ring(drew));
    expect(read()).toEqual([35, 470, 3]);

    const without = rig();
    passTime(without, PASS_NAME_COLOUR, 10, 13);
    counters(without, 13, COUNTERS_KIND_MANY_LIGHTS, [4, 5, 6]);
    writer.write(stats, plan({ frame: 15 }), without.data, ring(without));
    expect(read()).toEqual([35, 470, 3]);

    // the last cluster view gone: the core says so once, with zeros
    const gone = rig();
    counters(gone, 14, COUNTERS_KIND_CLUSTERS, [0, 0, 0]);
    writer.write(stats, plan({ frame: 16 }), gone.data, ring(gone));
    expect(read()).toEqual([0, 0, 0]);
  });
});

describe("FrameStatsWriter on the core frame: the shadow maps' names (layout revision 10)", () => {
  it("reads the pass names from PASS_NAME_SHADOW_FIRST on as shadow<i>, the order of the frame's shadowed lights, summed by light", () => {
    const r = rig();
    const writer = new FrameStatsWriter("passes");
    const stats = createFrameStats();
    passTime(r, PASS_NAME_SHADOW_FIRST, 300, 3); // the first shadowed light's map: `shadow0`, as Babylon's frame graph names its task
    passTime(r, PASS_NAME_SHADOW_FIRST + 2, 500, 3);
    passTime(r, PASS_NAME_SHADOW_FIRST, 100, 3); // a second pass of the same light's map sums into it
    passTime(r, PASS_NAME_SHADOW_FIRST + PASS_NAME_SHADOW_MOST - 1, 200, 3); // the last name the layout holds
    passTime(r, PASS_NAME_SHADOW_FIRST + PASS_NAME_SHADOW_MOST, 700, 3); // one past it is no shadow map (revision 11: the skin kernel)
    passTime(r, PASS_NAME_SHADOW_FIRST - 1, 900, 3); // nor the one before
    writer.write(stats, plan(), r.data, ring(r));
    expect(stats.passMs).toEqual({
      "core / shadow0": 0.4,
      "core / shadow2": 0.5,
      "core / shadow63": 0.2,
      "core / skin": 0.7,
      [`core / pass ${PASS_NAME_SHADOW_FIRST - 1}`]: 0.9,
    });
  });
});

describe("FrameStatsWriter on the core frame: the kinds' passes (layout revision 11, names 80 to 90; revision 15, 91 to 94)", () => {
  it("reads each of the kinds' pass names under the name its key range has, and the ids around them as pass <id>", () => {
    const r = rig(4096);
    const writer = new FrameStatsWriter("passes");
    const stats = createFrameStats();
    const named: [number, string][] = [
      [PASS_NAME_SKIN, "skin"],
      [PASS_NAME_INSTANCE_CULL, "instanceCull"],
      [PASS_NAME_PYRAMID, "pyramid"],
      [PASS_NAME_CLUSTERS_EARLY, "clustersEarly"],
      [PASS_NAME_CLUSTERS_LATE, "clustersLate"],
      [PASS_NAME_CLUSTER_SHADOW_CULL, "clusterShadowCull"],
      [PASS_NAME_CROWD_SHADOW_CULL, "crowdShadowCull"],
      [PASS_NAME_CROWDS, "crowds"],
      [PASS_NAME_TERRAIN, "terrain"],
      [PASS_NAME_TERRAIN_DETAILS, "terrainDetails"],
      [PASS_NAME_HAIR_PREPASS, "hairPrepass"],
      [PASS_NAME_DECALS, "decals"],
      [PASS_NAME_AMBIENT_OCCLUSION, "ambientOcclusion"],
      [PASS_NAME_CONTACT_SHADOWS, "contactShadows"],
      [PASS_NAME_VOLUMETRIC_FOG, "volumetricFog"],
      [PASS_NAME_VIRTUAL_SHADOWS, "virtualShadows"],
      [PASS_NAME_FOG, "fogOver"],
      [PASS_NAME_SKY, "sky"],
      [PASS_NAME_CLOUDS, "clouds"],
      [PASS_NAME_DISTANCE_FIELD, "distanceField"],
      [PASS_NAME_MANY_LIGHTS, "manyLights"],
      [PASS_NAME_GLOBAL_ILLUMINATION, "globalIllumination"],
      [PASS_NAME_TEMPORAL, "temporal"],
      [PASS_NAME_REFLECTION_RAYS, "reflectionRays"],
      [PASS_NAME_REFLECTION_FILTER, "reflectionFilter"],
      [PASS_NAME_SCREEN_PROBES, "screenProbes"],
      [PASS_NAME_SCREEN_PROBE_FILTER, "screenProbeFilter"],
      [PASS_NAME_GATHER, "gather"],
      [PASS_NAME_GATHER_HISTORY, "gatherHistory"],
      [PASS_NAME_REFLECTION_BLUR, "reflectionBlur"],
      [PASS_NAME_MANY_LIGHTS_RAYS, "manyLightsRays"],
      [PASS_NAME_MANY_LIGHTS_SHADE, "manyLightsShade"],
      [PASS_NAME_MANY_LIGHTS_FILTER, "manyLightsFilter"],
    ];
    expect(named.map(([id]) => id)).toEqual([80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112]);
    const expected: Record<string, number> = {};
    named.forEach(([id, name], at) => {
      passTime(r, id, 100 * (at + 1), 5);
      expected[`core / ${name}`] = 0.1 * (at + 1);
    });
    passTime(r, PASS_NAME_INSTANCE_CULL, 50, 5); // a module's second pass of the frame (the cull, then its draw) sums into its name
    expected["core / instanceCull"] = 0.25;
    const past = Math.max(...PASS_NAMES.keys()) + 1;
    passTime(r, past, 900, 5); // one past the last is no kind's
    expected[`core / pass ${past}`] = 0.9;
    writer.write(stats, plan(), r.data, ring(r));
    const got = stats.passMs!;
    expect(Object.keys(got).sort()).toEqual(Object.keys(expected).sort());
    for (const key of Object.keys(expected)) expect(got[key]).toBeCloseTo(expected[key]!, 12);
  });

  it("keeps a name of its own for every pass the core can name at once: the fixed six, the kinds' twenty and every shadow map", () => {
    const r = rig(4096); // room for 82 records
    const writer = new FrameStatsWriter("passes");
    const stats = createFrameStats();
    const ids = [PASS_NAME_GEOMETRY, PASS_NAME_COLOUR, PASS_NAME_TONEMAP, PASS_NAME_PRESENT];
    for (let id = PASS_NAME_SKIN; id <= PASS_NAME_MANY_LIGHTS_FILTER; id++) ids.push(id);
    for (let light = 0; light < PASS_NAME_SHADOW_MOST; light++) ids.push(PASS_NAME_SHADOW_FIRST + light);
    for (const id of ids) passTime(r, id, 100, 7);
    writer.write(stats, plan(), r.data, ring(r));
    const keys = Object.keys(stats.passMs!);
    expect(keys).toHaveLength(ids.length);
    expect(keys).not.toContain("core / other");
    expect(keys).toContain("core / hairPrepass");
    expect(keys).toContain("core / shadow63");
  });
});
