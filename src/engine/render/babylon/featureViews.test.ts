// ADR 0827 stage (a), task A2: a Babylon camera as the render interface's `ViewInfo` (`featureViews.ts`), and the frame
// as `afterPlan` reads it. One object a camera, refilled from it each time; its id resolves back to the camera while the
// camera lives.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BabylonFramePlan, cameraOfView, plannedViewOf, viewInfoOf } from "./featureViews";

describe("views on the Babylon backend (ADR 0827 A2)", () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = new NullEngine({ renderWidth: 800, renderHeight: 400, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
    scene = new Scene(engine);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  const eye = (position = new Vector3(0, 2, -10)) => {
    const camera = new FreeCamera("eye", position, scene);
    camera.setTarget(new Vector3(0, 2, 0));
    camera.minZ = 0.5;
    camera.maxZ = 200;
    camera.fov = 1;
    return camera;
  };
  const plus0 = (a: ArrayLike<number>) => Array.from(a, (v) => v + 0); // the view matrix can give -0

  it("fills a perspective camera's ViewInfo from it: eye, planes, field of view, drawn size", () => {
    const camera = eye();
    const info = viewInfoOf(camera);
    expect(info.id).not.toBe(0);
    expect(info).toMatchObject({ key: camera.id, kind: "camera", near: 0.5, far: 200, fovY: 1, orthoHalfHeight: 0, drawnWidth: 800, drawnHeight: 400 });
    expect(plus0(info.position)).toEqual([0, 2, -10]);
    expect(Array.from(info.viewProjection)).toEqual(Array.from(camera.getTransformationMatrix().m, Math.fround));
    // Inside every plane: a point in front of the eye; outside one: a point behind it.
    const inside = (x: number, y: number, z: number) => [0, 1, 2, 3, 4, 5].every((i) => info.planes[i * 4]! * x + info.planes[i * 4 + 1]! * y + info.planes[i * 4 + 2]! * z + info.planes[i * 4 + 3]! >= 0);
    expect(inside(0, 2, 0)).toBe(true);
    expect(inside(0, 2, -20)).toBe(false);
    camera.maxZ = 0; // Babylon's infinite far plane
    expect(viewInfoOf(camera).far).toBe(Infinity);
  });

  it("gives one camera one ViewInfo, refilled in place, and resolves its id back to the camera", () => {
    const camera = eye();
    const info = viewInfoOf(camera);
    camera.position.set(4, 2, -10);
    expect(viewInfoOf(camera)).toBe(info);
    expect(plus0(info.position)).toEqual([4, 2, -10]);
    expect(plannedViewOf(camera)).toBe(info);
    expect(cameraOfView(info)).toBe(camera);
    const other = eye();
    expect(viewInfoOf(other).id).not.toBe(info.id);
    expect(cameraOfView(null)).toBeNull();
    expect(plannedViewOf(null)).toBeNull();
    camera.dispose();
    expect(cameraOfView(info)).toBeNull(); // a gone camera's view names nothing
  });

  it("takes the frame's key, kind and drawn size, and keeps the size until the frame gives another", () => {
    const camera = eye();
    const info = viewInfoOf(camera, { key: "mirror", kind: "texture" }, 256, 128);
    expect(info).toMatchObject({ key: "mirror", kind: "texture", drawnWidth: 256, drawnHeight: 128 });
    viewInfoOf(camera);
    expect(info).toMatchObject({ key: "mirror", kind: "texture", drawnWidth: 256, drawnHeight: 128 });
  });

  it("fills an orthographic camera's half height, and a horizontal field of view as its vertical one", () => {
    const camera = eye();
    camera.mode = 1; // orthographic
    camera.orthoTop = 3;
    camera.orthoBottom = -3;
    expect(viewInfoOf(camera)).toMatchObject({ fovY: 0, orthoHalfHeight: 3 });
    camera.mode = 0;
    camera.fovMode = 1; // horizontal fixed
    expect(viewInfoOf(camera).fovY).toBeCloseTo(2 * Math.atan(Math.tan(0.5) * (400 / 800)), 6);
  });

  it("plans the frame's views for afterPlan, and refuses arena records until the backend draws them (A6)", () => {
    const a = viewInfoOf(eye()), b = viewInfoOf(eye());
    const plan = new BabylonFramePlan();
    plan.begin();
    plan.view(a);
    plan.view(b);
    plan.end();
    expect(plan.views).toEqual([a, b]);
    const views = plan.views;
    plan.begin();
    plan.view(b);
    plan.end();
    expect(plan.views).toEqual([b]);
    expect(plan.views).toBe(views); // the same list, refilled
    expect(plan.frame).toBe(2);
    expect([plan.drawCalls, plan.triangles, plan.instances, plan.pipelinesPending, plan.flags]).toEqual([0, 0, 0, 0, 0]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(plan.arena.quads.add({} as never)).toBe(false);
    expect(plan.arena.decals.add({} as never)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(() => plan.lodVisibility(1 as never)).toThrow(/LOD groups have no handles/);
  });
});
