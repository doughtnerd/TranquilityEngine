// ADR 0821 gap 35: what measures detail in pixels (the water's grid, the mesh clusters) sees the size the frame draws the view at,
// not the canvas's, and follows dynamic resolution without a rebuild.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { drawnHeight, drawnViewport, recordDrawnView } from "./drawnSize";
import { ViewportScale } from "./viewportScale";

describe("the size a view draws at (ADR 0821 gaps 35, 38)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let camera: FreeCamera;
  beforeEach(() => {
    engine = new NullEngine({ renderWidth: 1920, renderHeight: 1080, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
    scene = new Scene(engine);
    camera = new FreeCamera("c", new Vector3(0, 5, -10), scene);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  it("is the canvas's for a camera no frame draws", () => {
    expect(drawnHeight(camera, engine.getRenderHeight())).toBe(1080);
    expect(drawnHeight(camera, 7)).toBe(7);
    expect(drawnHeight(null, 7)).toBe(7);
    expect(drawnViewport(null)).toBeNull();
  });

  it("is the view's internal size, and moves with dynamic resolution", () => {
    const viewport = new ViewportScale(1);
    viewport.configure(1920, 1080, 1);
    recordDrawnView(camera, viewport);
    expect(drawnHeight(camera, 7)).toBe(1080);
    viewport.setScale(0.5);
    expect(drawnHeight(camera, 7)).toBe(540);
    expect(drawnViewport(camera)?.width).toBe(960);
    expect(drawnViewport(camera)?.allocatedWidth).toBe(1920);
  });

  it("is the upscaler's size, not the canvas's, when the targets are allocated larger than the output's share", () => {
    const viewport = new ViewportScale(0.667);
    viewport.configure(1920, 1080, 0.667);
    recordDrawnView(camera, viewport);
    expect(drawnHeight(camera, 1080)).toBe(viewport.height);
    expect(viewport.height).toBeLessThan(1080);
  });
});
