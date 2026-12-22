// ADR 0821 (camera cuts): what the Babylon camera rig tells the frame graph about a canvas view beside its camera. The
// image-only post passes of the view's slot are those any canvas camera of the World has on, whichever one draws; and a
// frame whose drawing camera isn't the one that drew the slot last is a cut. Headless, on Babylon's NullEngine.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ComponentInit } from "../core/GameObject";
import { World } from "../core/World";
import { Assets, Camera, Engine, GameObject, SceneManager } from "../index";
import { BabylonCameras } from "../render/babylon/cameraRig";
import type { CameraView } from "../render/babylon/cameraView";
import { BabylonRenderTextures } from "../render/babylon/renderTextures";
import { PostProcessing } from "../render/components";
import { planFrame } from "../render/framePlan";
import { Graphics } from "../render/Graphics";
import { planCameraPasses } from "../render/passPlan";
import { noPlannedPasses } from "../render/postEffects";

describe("a canvas view's slot on the Babylon camera rig (ADR 0821)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;
  let rig: BabylonCameras;
  let quality: string;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "tv.rendertexture.json": { width: 300, height: 100 } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    quality = Graphics.quality;
    Graphics._apply("Ultra");
    babylon = new NullEngine();
    scene = new Scene(babylon);
    rig = new BabylonCameras({ scene, renderTextures: new BabylonRenderTextures(scene), pixelGrid: () => ({ width: 640, height: 360, pixelRatio: 1 }), sceneLayers: () => -1, tier: () => Graphics.tier });
  });
  afterEach(() => {
    Graphics._apply(quality);
    scene.dispose();
    babylon.dispose();
    engine.dispose();
  });

  /** One frame as the renderer makes it: the cameras synced, the frame planned, each planned view mapped. */
  const frame = (): CameraView[] => {
    const world = World.require();
    rig.syncAll(world);
    const plan = planFrame({ cameras: rig.frameCameras(world), clearColor: [0, 0, 0], skyFog: null, tier: Graphics.tier, sceneView: false, overlay: false, preview: null });
    return plan.map((v) => rig.view(v)).filter((v): v is CameraView => v !== null);
  };
  const shot = (name: string, post: ComponentInit<PostProcessing> | null, camera: ComponentInit<Camera> = {}) => {
    const c = GameObject.create(name).addBehavior(Camera, { projection: "perspective", ...camera });
    const p = post ? c.node.addBehavior(PostProcessing, post) : null;
    return { camera: c, post: p, node: c.node };
  };
  const key = (v: CameraView) => planCameraPasses(v.effects, false, null, false, null, 0, 0, false, false, false, null, null, v.planned ?? null).key;

  it("has the passes any canvas camera of the World has, drawing or not: a cut between them keeps the pass plan", () => {
    const a = shot("wide", { bloom: true });
    const b = shot("close", { depthOfField: true, exposureMode: "automatic" });
    b.node.setActive(false); // a shot camera waiting for its cut: its node is off, its component's own switch on
    const wide = frame();
    expect(wide).toHaveLength(1);
    expect(wide[0]!.planned).toEqual({ ...noPlannedPasses(), bloom: true, depthOfField: true, autoExposure: true });
    expect(wide[0]!.effects?.depthOfField).toBeNull(); // the drawing camera's own values
    const before = key(wide[0]!);

    a.node.setActive(false); // the cut
    b.node.setActive(true);
    const close = frame();
    expect(close[0]!.camera).toBe(wide[0]!.camera); // ADR 0717: the slot's Babylon camera
    expect(close[0]!.effects?.depthOfField).not.toBeNull();
    expect(close[0]!.planned).toEqual({ ...noPlannedPasses(), bloom: true, depthOfField: true, autoExposure: true });
    expect(key(close[0]!)).toBe(before);
  });

  it("has the lighting passes and Panini of any canvas camera too, at the tier's quality; another anti-aliasing mode is still another plan", () => {
    const a = shot("plain", { bloom: true });
    const b = shot("lit", { ambientOcclusion: true, screenSpaceReflections: true, screenSpaceGI: true, panini: true });
    b.node.setActive(false);
    const tier = Graphics.tier;
    const set = { ...noPlannedPasses(), bloom: true, panini: true, ambientOcclusion: tier.ambientOcclusion, ssr: tier.ssr, ssgi: tier.ssgi };
    const plain = frame();
    expect(plain[0]!.planned).toEqual(set);
    expect(plain[0]!.effects?.ambientOcclusion).toBeNull(); // the drawing camera's own values
    const before = key(plain[0]!);
    a.node.setActive(false); // the cut
    b.node.setActive(true);
    const lit = frame();
    expect(lit[0]!.effects?.ambientOcclusion).not.toBeNull();
    expect(lit[0]!.planned).toEqual(set);
    expect(key(lit[0]!)).toBe(before);

    // An orthographic camera takes SMAA where the tier says TAA: its plan is its own, whatever the slot holds.
    b.camera.projection = "orthographic";
    const flat = frame();
    expect(flat[0]!.planned).toEqual(set);
    expect(key(flat[0]!)).not.toBe(before);
  });

  it("counts only what could draw in the slot: not a render-texture camera's passes, a switched-off component's, or what the tier doesn't run", () => {
    shot("main", { bloom: true });
    shot("tv", { chromaticAberration: true }, { targetTexture: "tv.rendertexture.json" });
    const off = shot("off", { depthOfField: true, motionBlur: true });
    off.post!.enabled = false;
    off.camera.enabled = false;
    const planned = () => frame().find((v) => !v.target)!.planned;
    expect(planned()).toEqual({ ...noPlannedPasses(), bloom: true });
    off.post!.enabled = true; // its camera still off: it could draw the slot later
    expect(planned()).toEqual({ ...noPlannedPasses(), bloom: true, depthOfField: true, motionBlur: true });
    Graphics._apply("Medium"); // bloom only: no depth of field or motion blur
    expect(planned()).toEqual({ ...noPlannedPasses(), bloom: true });
  });

  it("marks the frame a slot's drawing camera changes as a cut: that frame only, and not while one camera keeps drawing", () => {
    const a = shot("a", null);
    const b = shot("b", null);
    b.camera.enabled = false;
    const cuts = () => frame().map((v) => !!v.cut);
    expect(cuts()).toEqual([false]); // the slot's first frame: its histories start clean anyway
    expect(cuts()).toEqual([false]);
    a.camera.enabled = false;
    b.camera.enabled = true;
    expect(cuts()).toEqual([true]);
    expect(cuts()).toEqual([false]);
    b.node.transform!.position.set(50, 0, 0); // a move isn't the rig's cut (the histories' own detectors see a jump)
    expect(cuts()).toEqual([false]);
    a.camera.enabled = true; // both draw: a (first in the World) takes the first slot back, b the second for its first time
    b.camera.depth = 1;
    expect(cuts()).toEqual([true, false]);
    expect(cuts()).toEqual([false, false]);
  });

  it("cuts when the camera that drew a slot was destroyed and another draws it", () => {
    const a = shot("a", null);
    expect(frame().map((v) => !!v.cut)).toEqual([false]);
    const b = shot("b", null);
    World.require()._removeComponentImmediate(a.camera);
    rig.release(a.camera); // as the renderer does for a removed component
    expect(b.camera.isActiveAndEnabled).toBe(true);
    expect(frame().map((v) => !!v.cut)).toEqual([true]);
  });

  it("leaves a view that isn't a canvas slot as it was (the camera preview's inset): no slot set, never a cut", () => {
    shot("main", { bloom: true });
    const inset = shot("inset", { depthOfField: true });
    inset.camera.enabled = false;
    rig.syncAll(World.require());
    const view = rig.view({ camera: inset.camera, output: { kind: "preview", rect: { x: 0, y: 0, width: 0.25, height: 0.25 }, aspect: 1 }, clear: [0, 0, 0], backdrop: null, post: { composer: null, toneMapping: "none", exposure: 1 }, ui: null, overlay: false, editorContent: false })!;
    expect(view.planned).toBeUndefined();
    expect(view.cut).toBeUndefined();
  });
});
describe("a cut a script asks for: `Camera.markCut` (ADR 0821)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;
  let rig: BabylonCameras;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "tv.rendertexture.json": { width: 300, height: 100 } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    babylon = new NullEngine();
    scene = new Scene(babylon);
    rig = new BabylonCameras({ scene, renderTextures: new BabylonRenderTextures(scene), pixelGrid: () => ({ width: 640, height: 360, pixelRatio: 1 }), sceneLayers: () => -1, tier: () => Graphics.tier });
  });
  afterEach(() => {
    scene.dispose();
    babylon.dispose();
    engine.dispose();
  });

  /** One frame's views, as the renderer maps them. */
  const frame = (): CameraView[] => {
    const world = World.require();
    rig.syncAll(world);
    const plan = planFrame({ cameras: rig.frameCameras(world), clearColor: [0, 0, 0], skyFog: null, tier: Graphics.tier, sceneView: false, overlay: false, preview: null });
    return plan.map((v) => rig.view(v)).filter((v): v is CameraView => v !== null);
  };
  const cuts = () => frame().map((v) => !!v.cut);
  const camera = (name: string, init: ComponentInit<Camera> = {}) => GameObject.create(name).addBehavior(Camera, { projection: "perspective", ...init });

  it("marks the camera's next drawn frame, that frame only", () => {
    const main = camera("main");
    expect(cuts()).toEqual([false]);
    main.markCut(); // a teleport of a metre, a whip turn: nothing the histories' own detectors see
    expect(cuts()).toEqual([true]);
    expect(cuts()).toEqual([false]);
    main.markCut();
    main.markCut(); // asked twice before a frame: still one cut
    expect(cuts()).toEqual([true]);
    expect(cuts()).toEqual([false]);
  });

  it("waits for the frame that draws the camera when it isn't drawn the frame it is asked", () => {
    const main = camera("main");
    const other = camera("other", { depth: 1 });
    expect(cuts()).toEqual([false, false]);
    other.enabled = false;
    other.markCut();
    expect(cuts()).toEqual([false]); // the other camera's frames aren't its cut
    expect(cuts()).toEqual([false]);
    other.enabled = true;
    expect(cuts()).toEqual([false, true]);
    expect(cuts()).toEqual([false, false]);
    expect(main.enabled).toBe(true);
  });

  it("reaches a render-texture camera's own view, and adds to the rig's own cut between two cameras", () => {
    const main = camera("main");
    const tv = camera("tv", { targetTexture: "tv.rendertexture.json" });
    const of = (views: CameraView[]) => ({ canvas: !!views.find((v) => !v.target)!.cut, texture: !!views.find((v) => v.target)!.cut });
    expect(of(frame())).toEqual({ canvas: false, texture: false });
    tv.markCut();
    expect(of(frame())).toEqual({ canvas: false, texture: true });
    expect(of(frame())).toEqual({ canvas: false, texture: false });
    // Another camera takes the canvas and asks too: one cut.
    const next = camera("next");
    main.enabled = false;
    next.markCut();
    expect(of(frame())).toEqual({ canvas: true, texture: false });
    expect(of(frame())).toEqual({ canvas: false, texture: false });
  });

  it("isn't taken by the editor's preview inset: it waits for the camera's own view", () => {
    camera("main");
    const shown = camera("shown", { depth: 1 });
    shown.enabled = false;
    expect(cuts()).toEqual([false]);
    shown.markCut();
    const inset = rig.view({ camera: shown, output: { kind: "preview", rect: { x: 0, y: 0, width: 0.25, height: 0.25 }, aspect: 1 }, clear: [0, 0, 0], backdrop: null, post: { composer: null, toneMapping: "none", exposure: 1 }, ui: null, overlay: false, editorContent: false })!;
    expect(inset.cut).toBeUndefined();
    shown.enabled = true; // its own view's first frame
    expect(cuts()).toEqual([false, true]);
    expect(cuts()).toEqual([false, false]);
  });
});
