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
import type { LoadPhase } from "../../core/loadProgress";
import { LOAD_DEADLINE_MS, PHASE_STALL_MS } from "../../core/phaseRun";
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
