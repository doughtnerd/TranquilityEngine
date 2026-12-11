// ADR 0371 (T24): the Camera fields a glTF camera animation drives (vertical field of view, near, far, orthographic
// size) reach the Babylon camera on every sync, set in place. Run headless on Babylon's NullEngine through a
// thumbnail renderer's `sync` (the same camera sync as a World's).
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../core/World";
import { Assets, Camera, Engine, GameObject, SceneManager, Vector2 } from "../index";
import { BabylonRenderer } from "../render/babylon/BabylonRenderer";

describe("Camera fields on the Babylon backend (ADR 0371, T24)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let renderer: BabylonRenderer;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "tv.rendertexture.json": { width: 300, height: 100 } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    babylon = new NullEngine();
    renderer = BabylonRenderer.forThumbnail(babylon, World.require().settings, [], { studio: null });
  });
  afterEach(() => {
    renderer.dispose();
    babylon.dispose();
    engine.dispose();
  });

  const babylonCamera = (name: string) => renderer.scene.getCameraByName(`camera:${name}`)! as TargetCamera;

  it("follows a perspective camera's field of view, near and far each frame", () => {
    const c = GameObject.create("persp").addBehavior(Camera, { projection: "perspective", fieldOfView: 60 });
    renderer.sync(World.require());
    const cam = babylonCamera("persp");
    expect(cam.fov).toBeCloseTo(Math.PI / 3);
    for (let i = 1; i <= 5; i++) {
      c.fieldOfView = 60 - 5 * i;
      c.near = 0.1 * i;
      c.far = 100 * i;
      renderer.sync(World.require());
      expect(babylonCamera("persp")).toBe(cam); // the same Babylon camera
      expect(cam.fov).toBeCloseTo(((60 - 5 * i) * Math.PI) / 180);
      expect(cam.minZ).toBeCloseTo(0.1 * i);
      expect(cam.maxZ).toBeCloseTo(100 * i);
    }
  });

  it("keeps a perspective near plane in front of the eye and the far plane past it, the same every frame", () => {
    const c = GameObject.create("clip").addBehavior(Camera, { projection: "perspective", near: 0, far: 100 });
    renderer.sync(World.require());
    const cam = babylonCamera("clip");
    for (let i = 0; i < 3; i++) {
      renderer.sync(World.require());
      cam.getProjectionMatrix(true); // Babylon's own maths used to swap a non-positive near for 0.1 here
      expect(cam.minZ).toBeCloseTo(0.01);
      renderer.sync(World.require());
      expect(cam.minZ).toBeCloseTo(0.01); // not back to 0 before the next draw
    }
    c.near = -1;
    c.far = 0;
    renderer.sync(World.require());
    expect(cam.minZ).toBeCloseTo(0.01);
    expect(cam.maxZ).toBeGreaterThan(cam.minZ); // 0 would be Babylon's infinite far plane; below near draws nothing
    c.near = Number.NaN;
    c.far = Number.NaN;
    renderer.sync(World.require());
    expect(Number.isFinite(cam.minZ) && Number.isFinite(cam.maxZ) && cam.maxZ > cam.minZ).toBe(true);
    // An orthographic camera may clip behind its eye.
    c.projection = "orthographic";
    c.near = -5;
    c.far = 50;
    renderer.sync(World.require());
    expect(cam.minZ).toBe(-5);
    expect(cam.maxZ).toBe(50);
  });

  it("follows an orthographic camera's size each frame", () => {
    const c = GameObject.create("ortho").addBehavior(Camera, { projection: "orthographic", orthographicSize: 5 });
    renderer.sync(World.require());
    const cam = babylonCamera("ortho");
    for (let i = 1; i <= 5; i++) {
      c.orthographicSize = 5 + i;
      c.near = 0.5 * i;
      renderer.sync(World.require());
      expect(cam.orthoTop).toBeCloseTo(5 + i);
      expect(cam.orthoBottom).toBeCloseTo(-(5 + i));
      expect(cam.orthoRight).toBeCloseTo(-cam.orthoLeft!);
      expect(cam.minZ).toBeCloseTo(0.5 * i);
    }
  });

  it("draws a camera into a render texture at the frustum its rays use (ADR 0558)", () => {
    for (const pixelPerfect of [false, true]) {
      const name = `tv${pixelPerfect}`;
      const c = GameObject.create(name).addBehavior(Camera, { projection: "orthographic", orthographicSize: 5, pixelPerfect, targetTexture: "tv.rendertexture.json" });
      renderer.sync(World.require());
      const cam = babylonCamera(name);
      const node = c.node.transform!.worldPosition;
      expect(cam.orthoRight).toBeCloseTo(c.viewportPointToRay(new Vector2(1, 0.5)).origin.x - node.x);
      expect(cam.orthoTop).toBeCloseTo(c.viewportPointToRay(new Vector2(0.5, 1)).origin.y - node.y);
      expect(cam.orthoRight! / cam.orthoTop!).toBeCloseTo(3); // the texture's 300 x 100
    }
  });

  it("draws the canvas through one Babylon camera across a switch of camera, with the drawn camera's view (ADR 0717)", () => {
    const a = GameObject.create("shotA").addBehavior(Camera, { projection: "perspective", fieldOfView: 60, far: 500 });
    a.node.transform!.position.set(1, 2, 3);
    renderer.sync(World.require());
    const view = babylonCamera("view0");
    expect(view.fov).toBeCloseTo(Math.PI / 3);
    expect(view.position.asArray()).toEqual([1, 2, 3]);

    const b = GameObject.create("shotB").addBehavior(Camera, { projection: "perspective", fieldOfView: 30, far: 80 });
    b.node.transform!.position.set(-4, 5, 6);
    a.enabled = false; // the cut
    renderer.sync(World.require());
    expect(babylonCamera("view0")).toBe(view); // the same camera draws the canvas: the frame graph keeps its passes
    expect(view.fov).toBeCloseTo(Math.PI / 6);
    expect(view.maxZ).toBeCloseTo(80);
    expect(view.position.asArray()).toEqual([-4, 5, 6]);

    b.enabled = false; // back to the first
    a.enabled = true;
    renderer.sync(World.require());
    expect(babylonCamera("view0")).toBe(view);
    expect(view.position.asArray()).toEqual([1, 2, 3]);
    expect(view.fov).toBeCloseTo(Math.PI / 3);
  });
});
