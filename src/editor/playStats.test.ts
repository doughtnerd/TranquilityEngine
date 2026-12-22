import { signal } from "@preact/signals";
import { describe, expect, it } from "vitest";
import { Engine } from "../engine";
import { addEditorOverlay } from "../engine/editor";
import { FakeRenderSurface } from "../engine/render/fakeViewport";
import { FrameWindow } from "./frameWindow";
import { GcWatch } from "./gcWatch";
import { LONG_STEP_MS, SLOW_STEP_MS, StatsCollector, clusterStatsRow, fieldStatsRow, lightRaysRow, sampledLightsRow, shadowPagesRow, takeSnapshot } from "./playStats";
import { playStatsTables } from "./contributions";
import { cleanPlayGizmos, installPlayGizmos, outlineShown, playGizmos, updatePlayGizmos } from "./playGizmos";
import type { PlaySession } from "./playMode";

/** The Gizmos settings a fresh editor starts with. */
const DEFAULT_PLAY_GIZMOS = { enabled: true, navigation: false, outline: true, other: true };

/** The many-lights counters of a frame without the pass (ADR 0783 §10). */
const NO_LIGHTS = { sampledLights: 0, lightGridIndices: 0, lightCappedCells: 0, lightPoolOverflowCells: 0, lightSamples: 0, lightRaysScreenBlocked: 0, lightRaysScreenClear: 0, lightRaysVirtualMap: 0, lightRaysDistanceField: 0, lightRaysUnknown: 0, lightRaysDuplicate: 0, lightPagesRequested: 0, lightListLength: 0, lightHistoryResets: 0, lightReferenceFrames: 0 };

describe("play stats: the frame window", () => {
  it("reports current, min and average fps over the window", () => {
    const w = new FrameWindow(1000);
    let now = 0;
    for (const dt of [10, 20, 10, 40]) w.push(dt, (now += dt));
    const s = w.summary(now)!;
    expect(s.frames).toBe(4);
    expect(s.fps).toBeCloseTo(25); // the latest frame: 40 ms
    expect(s.frameMs).toBe(40);
    expect(s.minFps).toBeCloseTo(25); // the longest frame
    expect(s.avgFps).toBeCloseTo(4000 / 80); // 4 frames in 80 ms
  });

  it("drops frames older than the window, and is empty after a pause", () => {
    const w = new FrameWindow(1000);
    w.push(100, 0); // a slow frame long ago
    for (let t = 1000; t <= 1900; t += 100) w.push(16, t);
    const s = w.summary(1950)!;
    expect(s.frames).toBe(10);
    expect(s.minFps).toBeCloseTo(1000 / 16);
    expect(w.summary(5000)).toBeNull();
  });

  it("ignores non-positive frame times", () => {
    const w = new FrameWindow();
    w.push(0, 1);
    w.push(-5, 2);
    expect(w.summary(3)).toBeNull();
  });
});

describe("play stats: the collector (the Engine's timing hook)", () => {
  it("averages each World's phases and the step between reads, then starts again", () => {
    let now = 0;
    const c = new StatsCollector(() => now);
    now = 16;
    c.frame(16, 2);
    c.world("Default", 1, 2, 3);
    c.world("Server", 0.5, 0, 0);
    now = 32;
    c.frame(16, 4);
    c.world("Default", 3, 4, 5);
    const first = c.takePhases();
    expect(first.step).toBe(3);
    expect(first.worlds.get("Default")).toEqual({ fixedMs: 2, updateMs: 3, renderMs: 4 });
    expect(first.worlds.get("Server")).toEqual({ fixedMs: 0.5, updateMs: 0, renderMs: 0 });
    expect(c.frames.summary(now)!.avgFps).toBeCloseTo(62.5);
    const second = c.takePhases();
    expect(second.step).toBeNull();
    expect(second.worlds.size).toBe(0);
  });

  it("keeps the slowest step of the last seconds, with its Worlds' phases and the renderer's account of that frame (ADR 0821, gap 20)", () => {
    let now = 0;
    const parts = { cpuMs: 0, syncMs: 0, syncParts: "", prepareMs: 0, passesMs: 0, submitMs: 0, shadersMade: 0, pipelinesMade: 0, drawCalls: 0, triangles: 0 };
    const c = new StatsCollector(() => now, 1000, () => parts);
    expect(c.slowest()).toBeNull();
    /** A frame as the Engine reports it: each World's phases, then the step. */
    const frame = (dt: number, render: number, passes: number) => {
      now += dt;
      Object.assign(parts, { cpuMs: render, passesMs: passes, drawCalls: 1400 });
      c.world("Main", 1, 2, render);
      c.frame(dt, render + 3);
    };
    frame(33, 28, 20);
    frame(33, 140, 120); // the long one: the next frame is the last one when the panel reads
    frame(145, 28, 20);
    expect(c.slowest()).toEqual({ stepMs: 143, agoMs: 145, worlds: [{ name: "Main", fixedMs: 1, updateMs: 2, renderMs: 140 }], renderer: { ...parts, cpuMs: 140, passesMs: 120 } });
    // A slower one replaces it at once; a quicker one only once it is older than the window.
    frame(33, 200, 180);
    expect(c.slowest()!.stepMs).toBe(203);
    for (let i = 0; i < 4; i++) frame(1000, 28, 20);
    expect(c.slowest()!.stepMs).toBe(203);
    frame(1500, 28, 20);
    expect(c.slowest()!.stepMs).toBe(31);
  });

  it("counts the long steps of the last seconds beside the page's full garbage collections (ADR 0821, gap 20)", () => {
    let now = 0;
    let collected: () => void = () => {};
    const gc = new GcWatch(
      () => now,
      (c) => {
        collected = c;
        return { register: () => {} };
      },
    );
    const c = new StatsCollector(() => now, 1000, () => null, gc);
    expect(new StatsCollector(() => now).longSteps()).toEqual({ steps: 0, fullGcs: null }); // no watch: not counted
    const frame = (dt: number, step: number) => {
      now += dt;
      c.frame(dt, step);
    };
    frame(33, 30);
    frame(33, 147);
    collected(); // the page says it collected, a little after the long step
    frame(150, 30);
    frame(33, LONG_STEP_MS);
    expect(c.longSteps()).toEqual({ steps: 2, fullGcs: 1 });
    frame(SLOW_STEP_MS + 1, 30);
    expect(c.longSteps()).toEqual({ steps: 0, fullGcs: 0 });
  });

  it("measures the longest time between frames that no step accounts for (ADR 0821, gap 20)", () => {
    let now = 0;
    const c = new StatsCollector(() => now);
    expect(c.longestOutside()).toBeNull();
    const frame = (dt: number, step: number) => {
      now += dt;
      c.frame(dt, step);
    };
    frame(16, 10);
    expect(c.longestOutside()).toBeNull(); // nothing to compare the first frame with
    frame(16, 10); // 16 ms since a 10 ms step began: 6 outside
    frame(120, 10); // 120 ms since a 10 ms step began: the page was held for 110
    frame(16, 10);
    expect(c.longestOutside()).toBe(110);
  });
});

describe("play view gizmos settings", () => {
  it("shows a kind only with the master toggle on and the kind's box ticked", async () => {
    const engine = await Engine.create({ headless: true });
    const world = engine.world;
    const surface = new FakeRenderSurface(); // the game view: its viewport keeps the overlay it is given
    world.render = surface;
    // Each overlay's draw function records that it ran; `drawn` runs what the game view would draw this frame.
    const ran: string[] = [];
    for (const kind of ["navigation", "colliders", "other"] as const) addEditorOverlay(world, kind, () => (ran.push(kind), { lines: [], handles: [] }), kind);
    const drawn = (): string[] => {
      ran.length = 0;
      surface.adapter.overlay?.();
      return [...ran];
    };
    const stop = installPlayGizmos(signal<PlaySession | null>({ engine } as unknown as PlaySession));
    expect(drawn()).toEqual(["colliders", "other"]); // navigation's debug drawing only when asked for
    updatePlayGizmos({ navigation: true });
    expect(drawn()).toEqual(["navigation", "colliders", "other"]);
    updatePlayGizmos({ navigation: false });
    expect(drawn()).toEqual(["colliders", "other"]);
    updatePlayGizmos({ navigation: true, other: false });
    expect(drawn()).toEqual(["navigation", "colliders"]);
    updatePlayGizmos({ other: true, enabled: false });
    expect(drawn()).toEqual([]); // colliders too follow the master toggle
    stop();
    world.render = null;
    playGizmos.value = cleanPlayGizmos(null);
    engine.dispose();
    const off = { ...DEFAULT_PLAY_GIZMOS, enabled: false };
    expect(outlineShown(off)).toBe(false);
    expect(outlineShown({ ...DEFAULT_PLAY_GIZMOS, outline: false })).toBe(false);
    expect(outlineShown(DEFAULT_PLAY_GIZMOS)).toBe(true);
  });

  it("replaces unusable stored values with the defaults", () => {
    expect(cleanPlayGizmos(null)).toEqual(DEFAULT_PLAY_GIZMOS);
    expect(cleanPlayGizmos({ enabled: false, navigation: "yes" as unknown as boolean })).toEqual({ ...DEFAULT_PLAY_GIZMOS, enabled: false });
  });
});

describe("play stats: plugin tables (T34)", () => {
  it("lists each registered table's rows on every World, and leaves out a table with none", async () => {
    const engine = await Engine.create({ headless: true });
    const off = [
      playStatsTables.register({ id: "test.rows", title: "Rows", rows: () => [{ label: "A", value: "1", detail: "one" }] }),
      playStatsTables.register({ id: "test.none", title: "None", rows: () => null }),
    ];
    try {
      const snapshot = takeSnapshot(engine, new StatsCollector());
      expect(snapshot.worlds[0]!.tables).toEqual([{ title: "Rows", rows: [{ label: "A", value: "1", detail: "one" }] }]);
    } finally {
      for (const o of off) o();
      engine.dispose();
    }
  });
});

describe("play stats: the Clusters row (ADR 0781 §7)", () => {
  const base = { drawCalls: 10, triangles: 5000, lines: 0, points: 0, geometries: 1, textures: 1, programs: 1, clusterInstances: 0, clusters: 0, clusterTriangles: 0, fieldInstances: 0, fieldInstancesWithoutField: 0, fieldBricksMerged: 0, fieldBricksPending: 0, fieldAtlasBytes: 0, vsmPagesRequested: 0, vsmPagesResident: 0, vsmPagesDrawn: 0, vsmPagesComposed: 0, vsmPageFailures: 0, vsmLodBias: 0, ...NO_LIGHTS };

  it("is left out when no cluster mesh drew", () => {
    expect(clusterStatsRow(base)).toBeNull();
  });

  it("shows the visible clusters, with the instances and their triangles beside them", () => {
    expect(clusterStatsRow({ ...base, clusterInstances: 12, clusters: 4096, clusterTriangles: 480000 })).toEqual({ clusters: (4096).toLocaleString(), detail: `instances 12 · triangles ${(480000).toLocaleString()}` });
    // Instances that drew no cluster (every cluster culled) still show the row.
    expect(clusterStatsRow({ ...base, clusterInstances: 3 })).toEqual({ clusters: "0", detail: "instances 3 · triangles 0" });
  });
});

describe("play stats: the Distance field row (ADR 0784 §11)", () => {
  const base = { drawCalls: 10, triangles: 5000, lines: 0, points: 0, geometries: 1, textures: 1, programs: 1, clusterInstances: 0, clusters: 0, clusterTriangles: 0, fieldInstances: 0, fieldInstancesWithoutField: 0, fieldBricksMerged: 0, fieldBricksPending: 0, fieldAtlasBytes: 0, vsmPagesRequested: 0, vsmPagesResident: 0, vsmPagesDrawn: 0, vsmPagesComposed: 0, vsmPageFailures: 0, vsmLodBias: 0, ...NO_LIGHTS };

  it("is left out without a field", () => {
    expect(fieldStatsRow(base)).toBeNull();
  });

  it("shows the instances, with the bricks, the atlas and the instances without a field beside them", () => {
    expect(fieldStatsRow({ ...base, fieldInstances: 1200, fieldBricksMerged: 64, fieldBricksPending: 3, fieldAtlasBytes: 3 * 1024 * 1024 })).toEqual({ instances: (1200).toLocaleString(), detail: "bricks merged 64 · pending 3 · atlas 3.0 MB" });
    expect(fieldStatsRow({ ...base, fieldInstances: 5, fieldInstancesWithoutField: 2 })!.detail).toBe("bricks merged 0 · pending 0 · atlas 0.0 MB · without a field 2");
    // A field still filling (nothing merged in yet) shows the row.
    expect(fieldStatsRow({ ...base, fieldBricksPending: 900 })!.instances).toBe("0");
  });
});

describe("play stats: the Shadow pages row (ADR 0782 §8, wave 3 T19)", () => {
  const base = { drawCalls: 10, triangles: 5000, lines: 0, points: 0, geometries: 1, textures: 1, programs: 1, clusterInstances: 0, clusters: 0, clusterTriangles: 0, fieldInstances: 0, fieldInstancesWithoutField: 0, fieldBricksMerged: 0, fieldBricksPending: 0, fieldAtlasBytes: 0, vsmPagesRequested: 0, vsmPagesResident: 0, vsmPagesDrawn: 0, vsmPagesComposed: 0, vsmPageFailures: 0, vsmLodBias: 0, ...NO_LIGHTS };

  it("is left out without virtual shadow maps", () => {
    expect(shadowPagesRow(base)).toBeNull();
  });

  it("shows the pages requested, with resident, drawn and composed beside them; failures and pool pressure only when there are any", () => {
    expect(shadowPagesRow({ ...base, vsmPagesRequested: 1800, vsmPagesResident: 2048, vsmPagesDrawn: 40, vsmPagesComposed: 12 })).toEqual({ pages: (1800).toLocaleString(), detail: `resident ${(2048).toLocaleString()} · drawn 40 · composed 12` });
    expect(shadowPagesRow({ ...base, vsmPagesRequested: 4100, vsmPagesResident: 4096, vsmPageFailures: 90, vsmLodBias: 0.5 })!.detail).toBe(`resident ${(4096).toLocaleString()} · drawn 0 · composed 0 · no page 90 · pool pressure +0.50 levels`);
    // The pool still filling from rest (no request read back yet) shows the row.
    expect(shadowPagesRow({ ...base, vsmPagesResident: 64 })!.pages).toBe("0");
  });
});

describe("play stats: the Sampled lights and Light rays rows (ADR 0783 §10, T25)", () => {
  const base = { drawCalls: 10, triangles: 5000, lines: 0, points: 0, geometries: 1, textures: 1, programs: 1, clusterInstances: 0, clusters: 0, clusterTriangles: 0, fieldInstances: 0, fieldInstancesWithoutField: 0, fieldBricksMerged: 0, fieldBricksPending: 0, fieldAtlasBytes: 0, vsmPagesRequested: 0, vsmPagesResident: 0, vsmPagesDrawn: 0, vsmPagesComposed: 0, vsmPageFailures: 0, vsmLodBias: 0, ...NO_LIGHTS };

  it("are left out without the many-lights pass", () => {
    expect(sampledLightsRow(base)).toBeNull();
    expect(lightRaysRow(base)).toBeNull();
  });

  it("shows the table's lights with the grid, samples, list length and resets; capped cells, a full pool and reference frames only when there are any", () => {
    const on = { ...base, sampledLights: 520, lightGridIndices: 41000, lightSamples: 820000, lightListLength: 6.25, lightHistoryResets: 1200 };
    expect(sampledLightsRow(on)).toEqual({ lights: "520", detail: `grid ${(41000).toLocaleString()} · samples ${(820000).toLocaleString()} · list 6.3 · history resets ${(1200).toLocaleString()}` });
    expect(sampledLightsRow({ ...on, lightCappedCells: 3, lightPoolOverflowCells: 2, lightReferenceFrames: 64 })!.detail).toBe(`grid ${(41000).toLocaleString()} · samples ${(820000).toLocaleString()} · list 6.3 · history resets ${(1200).toLocaleString()} · capped cells 3 · pool full 2 · reference 64 frames`);
    // A table read back before any sample (the first frames): the row shows.
    expect(sampledLightsRow({ ...base, sampledLights: 12 })!.lights).toBe("12");
  });

  it("totals the rays and splits them by the source that answered; shared rays and pages only when there are any", () => {
    const on = { ...base, sampledLights: 8, lightRaysScreenBlocked: 100, lightRaysScreenClear: 300, lightRaysVirtualMap: 40, lightRaysDistanceField: 0, lightRaysUnknown: 60 };
    expect(lightRaysRow(on)).toEqual({ rays: "500", detail: "screen blocked 100 · clear 300 · map 40 · field 0 · unknown 60" });
    expect(lightRaysRow({ ...on, lightRaysDuplicate: 25, lightPagesRequested: 7 })!.detail).toBe("screen blocked 100 · clear 300 · map 40 · field 0 · unknown 60 · shared 25 · pages 7");
  });
});
