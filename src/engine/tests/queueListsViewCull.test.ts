// ADR 0816 §5: every list a view's pass draws from is made from that view's own cull of the same frame. A split render
// pass's later passes (the decals, the blended queues; ADR 0779 §2) draw from lists picked out of what the camera's cull
// task leaves. Babylon reads every object renderer's list at the top of `scene.render()`, before the graph runs
// (`FrameGraph.findMainObjectRenderer`, looking for the main camera): a list made on that read came from the cull of the
// frame before, and in a new graph's first frame from the whole scene (what the cull task holds until it first runs), so
// a second camera waking drew, and compiled for its projection, every blended mesh of the scene.
//
// A frame graph can't build on a NullEngine (it allocates no textures), so the build is stubbed and the test stands in
// for each cull task's pass: its output starts as Babylon's `record()` leaves it, and is written when the task runs.
// Everything else is the frame's own: `scene.render()` reads the lists and then runs the tasks in the graph's order.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphCullObjectsTask } from "@babylonjs/core/FrameGraph/Tasks/Misc/cullObjectsTask.js";
import type { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CameraView } from "../render/babylon/cameraView";
import { BabylonFrame } from "../render/babylon/frameGraph";
import { stampDrawRole, stampSurface } from "../render/babylon/queues";
import { surfaceOf } from "../render/surfaceRules";

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const d of disposers.splice(0).reverse()) d();
});

/**
 * A frame with two cameras over a scene with a wall (opaque), a glass pane (transmissive) and a decal, so each camera's
 * render pass splits. `kept` says what each camera's cull keeps in the frames drawn from then on.
 */
function setup() {
  const engine = new NullEngine({ renderWidth: 640, renderHeight: 360, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
  (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => []; // the object renderer's constructor uses it; NullEngine lacks it
  const scene = new Scene(engine);
  const cameras = [new TargetCamera("village", Vector3.Zero(), scene), new TargetCamera("arcade", new Vector3(5000, 0, 0), scene)];
  const frame = new BabylonFrame(scene);
  const plane = (name: string, material: PBRMaterial): AbstractMesh => {
    const m = CreatePlane(name, { size: 1 }, scene);
    m.material = material;
    return m;
  };
  const wall = plane("wall", new PBRMaterial("wall", scene));
  const glassMaterial = new PBRMaterial("glass", scene);
  glassMaterial.alpha = 0.5;
  glassMaterial.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
  stampSurface(glassMaterial, surfaceOf("transparent", "alpha", false, 0, true));
  const glass = plane("glass", glassMaterial);
  const decalMaterial = new PBRMaterial("decal", scene);
  decalMaterial.alpha = 0.5;
  decalMaterial.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
  stampDrawRole(decalMaterial, "decal");
  const decal = plane("decal", decalMaterial);

  const views: CameraView[] = cameras.map((camera, i) => ({ camera, viewport: { x: i * 0.5, y: 0, width: 0.5, height: 1 }, clear: new Color4(0, 0, 0, 1), effects: null, toneMapping: "agx", exposure: 1 }));
  const kept: AbstractMesh[][] = [[], []];
  const added = vi.spyOn(FrameGraph.prototype, "addTask");
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const build = vi.spyOn(FrameGraph.prototype, "buildAsync").mockImplementation(function (this: FrameGraph) {
    for (const task of this.tasks) {
      const n = /^cull(\d)$/.exec(task.name);
      if (!n) continue;
      const cull = task as FrameGraphCullObjectsTask;
      // What `FrameGraphCullObjectsTask.record()` leaves until the task first runs: the list it culls, the whole scene.
      cull.outputObjectList.meshes = cull.objectList.meshes;
      // What its pass does each time it runs: a new array of what the camera sees.
      cull.onBeforeTaskExecute.add(() => (cull.outputObjectList.meshes = kept[Number(n[1])]!.slice()));
    }
    return Promise.resolve();
  });
  const named = <T>(name: string): T => added.mock.calls.map(([t]) => t).find((t) => t.name === name) as unknown as T;
  /** Records, each time pass `name` runs, the names of the meshes its list holds then (what its renderer is handed). */
  const drawnFrom = (name: string): string[][] => {
    const task = named<FrameGraphObjectRendererTask>(name);
    const seen: string[][] = [];
    task.onBeforeTaskExecute.add(() => seen.push(task.objectList.meshes!.map((m) => m.name)));
    return seen;
  };
  /** Builds the graph (the first call of `render` starts it; nothing is drawn until it is ready). */
  const start = async () => {
    frame.render(views, [], [], 1);
    await vi.waitFor(() => expect(frame.ready).toBe(true));
  };
  const draw = () => frame.render(views, [], [], 1);
  disposers.push(() => {
    build.mockRestore();
    added.mockRestore();
    logged.mockRestore();
    frame.dispose();
    scene.dispose();
    engine.dispose();
  });
  return { scene, cameras, wall, glass, decal, kept, named, drawnFrom, start, draw };
}

describe("a split render pass's queue lists (ADR 0816 §5)", () => {
  it("hold only what the view's own cull kept, in the first frame of a new graph", async () => {
    const s = setup();
    await s.start();
    // The village camera sees everything; the arcade camera, thousands of units away, sees none of it.
    s.kept[0] = [s.wall, s.glass, s.decal];
    s.kept[1] = [];
    const village = { blended: s.drawnFrom("renderTransparent0"), decals: s.drawnFrom("decals0") };
    const arcade = { blended: s.drawnFrom("renderTransparent1"), decals: s.drawnFrom("decals1") };
    s.draw();
    expect(village.blended).toEqual([["glass"]]);
    expect(village.decals).toEqual([["decal"]]);
    expect(arcade.blended).toEqual([[]]);
    expect(arcade.decals).toEqual([[]]);
  });

  it("follow the cull of the same frame, not the one before", async () => {
    const s = setup();
    await s.start();
    s.kept[0] = [s.wall, s.glass, s.decal];
    s.draw();
    const village = { blended: s.drawnFrom("renderTransparent0"), decals: s.drawnFrom("decals0") };
    const arcade = { blended: s.drawnFrom("renderTransparent1"), decals: s.drawnFrom("decals1") };
    // The glass and the decal leave the village camera's view and enter the arcade camera's.
    s.kept[0] = [s.wall];
    s.kept[1] = [s.glass, s.decal];
    s.draw();
    expect(village.blended).toEqual([[]]);
    expect(village.decals).toEqual([[]]);
    expect(arcade.blended).toEqual([["glass"]]);
    expect(arcade.decals).toEqual([["decal"]]);
    // And out of both.
    s.kept[1] = [];
    s.draw();
    expect(arcade.blended[1]).toEqual([]);
    expect(arcade.decals[1]).toEqual([]);
  });

  it("are kept from frame to frame (Babylon watches a pass's list: a new array each frame would mark the scene dirty)", async () => {
    const s = setup();
    await s.start();
    s.kept[0] = [s.wall, s.glass, s.decal];
    const transparent = s.named<FrameGraphObjectRendererTask>("renderTransparent0");
    const lists: (AbstractMesh[] | null)[] = [];
    transparent.onBeforeTaskExecute.add(() => lists.push(transparent.objectList.meshes));
    s.draw();
    s.draw();
    expect(lists[0]).toEqual([s.glass]);
    expect(lists[1]).toBe(lists[0]);
  });

  it("leave the first camera the frame's main one", async () => {
    const s = setup();
    await s.start();
    s.kept[0] = [s.wall, s.glass, s.decal];
    s.draw();
    expect(s.scene.frameGraph!.findMainCamera()).toBe(s.cameras[0]);
  });
});
