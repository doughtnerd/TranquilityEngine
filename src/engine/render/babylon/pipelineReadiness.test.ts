// ADR 0616 §1: a load's readiness phases on Babylon's NullEngine, driven through PipelineReadiness as the renderer
// drives it (frames drawn, the lighting it reports): the lighting phase waits for the renderer's lighting, the frame
// phase for a drawn frame that compiled nothing, and both end by their deadlines (fake timers).
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultGraphics, pipelineTierKey } from "../../core/graphics";
import type { LoadPhase } from "../../core/loadProgress";
import { LOAD_DEADLINE_MS, PHASE_STALL_MS } from "../../core/phaseRun";
import { Graphics } from "../Graphics";
import { PipelineReadiness, type LightingReadiness } from "./pipelineReadiness";
import type { WarmMaterials } from "./warmUp";

describe("load readiness on Babylon (ADR 0616 §1)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let lighting: { done: number; total: number; captured: number; waitingOn: string };
  let readiness: PipelineReadiness;
  let reports: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    engine = new NullEngine();
    scene = new Scene(engine);
    new FreeCamera("camera", new Vector3(0, 0, -5), scene);
    lighting = { done: 0, total: 1, captured: 0, waitingOn: 'the environment map "sky.hdr"' };
    readiness = new PipelineReadiness(engine, scene, {
      materials: { loading: () => false } as unknown as WarmMaterials, // nothing is warmed here
      probeVariants: () => [],
      describe: () => null,
      lighting: (): LightingReadiness => lighting,
    });
    reports = [];
  });
  afterEach(() => {
    readiness.dispose();
    scene.dispose();
    engine.dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const report = (phase: LoadPhase, done: number, total: number) => reports.push(`${phase} ${done}/${total}`);
  const ready = (lightingPhase = true) => {
    const state = { ready: false };
    void readiness.ready({ what: "test load", deadlineAt: Date.now() + LOAD_DEADLINE_MS, report, lighting: lightingPhase }).then(() => (state.ready = true));
    return state;
  };
  /** A frame as the renderer draws it. */
  const frame = () => {
    readiness.drawFrame(true, () => (scene.render(), true), () => true);
    readiness.afterFrame();
  };
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it("waits for the renderer's lighting, then for a drawn frame that compiled nothing", async () => {
    const state = ready();
    await settle();
    expect(reports).toEqual(["shaders 0/0", "lighting 0/1"]); // nothing to warm: shaders are done at once
    frame();
    frame();
    await settle();
    expect(state.ready).toBe(false); // the environment map hasn't settled
    lighting.done = 1;
    frame(); // lighting settles: the frame phase starts with the next frame
    await settle();
    expect(reports.at(-1)).toBe("frame 0/1");
    expect(state.ready).toBe(false);
    frame();
    await settle();
    expect(state.ready).toBe(true);
    expect(reports).toEqual(["shaders 0/0", "lighting 0/1", "lighting 1/1", "frame 0/1", "frame 1/1"]);
  });

  it("doesn't count a frame that compiled a shader as the first clean frame", async () => {
    const state = ready(false);
    await settle();
    const box = CreateBox("box", {}, scene);
    box.material = new StandardMaterial("m", scene); // its effect is made by the next frame's draw
    frame();
    await settle();
    expect(state.ready).toBe(false);
    frame(); // nothing new to compile
    await settle();
    expect(state.ready).toBe(true);
  });

  it("waits for the warm-up of the probes' copies once probes have captured", async () => {
    lighting = { done: 3, total: 3, captured: 2, waitingOn: "" };
    const state = ready();
    frame();
    frame();
    await settle();
    expect(state.ready).toBe(false); // two probes captured but their copies weren't warmed
    readiness.probesCaptured(2);
    frame();
    frame();
    await settle();
    expect(state.ready).toBe(true);
  });

  it("counts a stalled phase as done after 5 s, warning what it waited on", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const state = ready();
    frame();
    await vi.advanceTimersByTimeAsync(PHASE_STALL_MS);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('the lighting phase made no progress for 5 s, waiting on the environment map "sky.hdr"'));
    expect(state.ready).toBe(false);
    frame();
    await settle();
    expect(state.ready).toBe(true);
  });

  it("makes the pipelines listed for the scene and tier part of the shaders phase: a number known before a frame draws (ADR 0821, gap 19)", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const list = {
      groups: [] as string[],
      listed: 0,
      finished: 0,
      asked: 0,
      pending: 0,
      counts: { opened: false, listed: 0, made: 0, dropped: 0, asked: 0 },
      ready: () => null,
      use(group: string) {
        list.groups.push(group);
        list.listed = list.pending = 3; // three pipelines an earlier run listed
        list.counts = { opened: true, listed: 3, made: 0, dropped: 0, asked: 0 };
      },
    };
    readiness.dispose();
    readiness = new PipelineReadiness(engine, scene, {
      materials: { loading: () => false } as unknown as WarmMaterials,
      probeVariants: () => [],
      describe: () => null,
      lighting: (): LightingReadiness => ({ done: 1, total: 1, captured: 0, waitingOn: "" }),
      listed: list,
      sceneKey: () => "demo|runtime|scenes/harbor.scene.json",
    });
    const state = ready();
    await settle();
    expect(list.groups).toEqual([`demo|runtime|scenes/harbor.scene.json|${pipelineTierKey(Graphics.tier)}`]);
    expect(reports).toEqual(["shaders 0/3"]);
    for (let i = 0; i < 4; i++) frame();
    await settle();
    expect(state.ready).toBe(false); // frames draw clean, and the list still compiles
    list.finished = 2;
    list.pending = 1;
    frame();
    await settle();
    expect(reports.at(-1)).toBe("shaders 2/3");
    list.finished = 3;
    list.pending = 0;
    list.asked = 3;
    list.counts = { opened: true, listed: 3, made: 2, dropped: 1, asked: 2 };
    for (let i = 0; i < 4; i++) {
      frame();
      await settle();
    }
    expect(state.ready).toBe(true);
    expect(list.groups).toHaveLength(1); // told once
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/test load was ready in \d+\.\d s: .*shader\(s\) made in \d+ ms \(0 from code kept by an earlier run\).*; 2 of 3 listed pipeline\(s\) made ahead \(2 drawn with, 1 dropped: /));
  });

  it("gets ready even when no frame is ever drawn", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const state = ready();
    await vi.advanceTimersByTimeAsync(2 * PHASE_STALL_MS); // the lighting phase, then the frame phase, stall
    expect(state.ready).toBe(true);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenLastCalledWith(expect.stringContaining("the frame phase made no progress"));
  });

  it("ends readiness when the renderer is disposed", async () => {
    const state = ready();
    readiness.dispose();
    await settle();
    expect(state.ready).toBe(true);
  });
});

// ADR 0821 (gap 17): a quality tier chosen after frames were drawn is waited for like a load.
describe("a quality change's readiness on Babylon (ADR 0821, gap 17)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let lighting: { done: number; total: number; captured: number; waitingOn: string };
  let readiness: PipelineReadiness;

  const make = () =>
    new PipelineReadiness(engine, scene, {
      materials: { loading: () => false } as unknown as WarmMaterials,
      probeVariants: () => [],
      describe: () => null,
      lighting: (): LightingReadiness => lighting,
    });
  /** The two tiers of the default settings whose pipelines differ most: the lowest and the highest. */
  const tiers = () => [Graphics.tiers[0]!, Graphics.tiers.at(-1)!] as const;

  beforeEach(() => {
    vi.useFakeTimers();
    Graphics._configure(defaultGraphics());
    Graphics._apply(tiers()[1]);
    engine = new NullEngine();
    scene = new Scene(engine);
    const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
    lighting = { done: 1, total: 1, captured: 0, waitingOn: "" };
    readiness = make();
    frame = () => {
      readiness.beforeFrame(camera, []);
      readiness.drawFrame(true, () => (scene.render(), true), () => true);
      readiness.afterFrame();
    };
  });
  afterEach(() => {
    readiness.dispose();
    scene.dispose();
    engine.dispose();
    Graphics._configure(defaultGraphics());
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** A frame as the renderer draws it. */
  let frame: () => void;
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const ask = () => readiness.settingsReadiness("test quality change", Date.now() + LOAD_DEADLINE_MS);

  it("has nothing to wait for while the tier stays, or before a frame was drawn", () => {
    expect(ask()).toBeNull();
    Graphics._apply(tiers()[0]); // the first frames are made in this tier: no other was shown
    expect(ask()).toBeNull();
    frame();
    expect(ask()).toBeNull();
  });

  it("waits for a tier chosen between frames until a frame drew clean, once", async () => {
    frame();
    frame();
    Graphics._apply(tiers()[0]);
    const run = ask();
    expect(run).not.toBeNull();
    expect(ask()).toBeNull(); // the same change: one wait
    let done = false;
    void run!.then(() => (done = true));
    await settle();
    expect(done).toBe(false);
    frame(); // the lighting phase sees a frame drawn; the frame phase starts with the next
    await settle();
    expect(done).toBe(false);
    frame();
    await settle();
    expect(done).toBe(true);
  });

  it("waits for a tier a frame already drew in, when asked after", async () => {
    frame();
    Graphics._apply(tiers()[0]);
    frame(); // the renderer's frame follows the tier first (set by a script in the step before it)
    const run = ask();
    expect(run).not.toBeNull();
    let done = false;
    void run!.then(() => (done = true));
    frame();
    frame();
    await settle();
    expect(done).toBe(true);
    expect(ask()).toBeNull();
  });

  it("says before a frame that it is the first under another tier's pipelines", () => {
    expect(readiness.tierChanging).toBe(false);
    Graphics._apply(tiers()[0]);
    expect(readiness.tierChanging).toBe(false); // nothing drawn yet: no picture of another tier to keep
    frame();
    Graphics._apply(tiers()[1]);
    expect(readiness.tierChanging).toBe(true);
    frame();
    expect(readiness.tierChanging).toBe(false);
    Graphics.upscaling = "quality"; // a setting outside the tier's pipelines
    expect(readiness.tierChanging).toBe(false);
    Graphics.upscaling = null;
  });

  it("waits for the frame graph to be built in the new tier's passes, and says how long the change took", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    frame();
    Graphics._apply(tiers()[0]);
    let done = false;
    void ask()!.then(() => (done = true));
    const building = () => readiness.drawFrame(true, () => false, () => true); // a rebuild's frame: the graph didn't run
    for (let i = 0; i < 4; i++) {
      building();
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(done).toBe(false);
    frame();
    frame();
    frame();
    await settle();
    expect(done).toBe(true);
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/test quality change was ready in \d+\.\d s: \d+ frame\(s\) drawn/));
  });

  it("waits for the new tier's lighting", async () => {
    frame();
    Graphics._apply(tiers()[0]);
    lighting.done = 0;
    lighting.waitingOn = "2 reflection probes to capture";
    let done = false;
    void ask()!.then(() => (done = true));
    frame();
    frame();
    frame();
    await settle();
    expect(done).toBe(false);
    lighting.done = 1;
    frame();
    frame();
    await settle();
    expect(done).toBe(true);
  });
});
