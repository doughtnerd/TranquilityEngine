// ADR 0779 §2: the order a camera draws its queues in, as Godot 4 Forward+'s `_render_scene` does: opaque, cutout, the
// sky last of the opaque queues; decals on the opaque image before anything finishes it; the scene colour copy once it
// is finished; then the transmissive queue before the transparent one. Also §4's depth prepass for transparent surfaces
// (the geometry pass), and §5's bands for particles.
//
// A frame graph can't build on a NullEngine (no render targets), so, as `renderQueueSort.test.ts`, these drive the
// passes' object renderers as the frame graph's render context does, and record the meshes in the order they draw; the
// passes themselves are read from the order `addScenePasses` adds them to the graph.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphCullObjectsTask } from "@babylonjs/core/FrameGraph/Tasks/Misc/cullObjectsTask.js";
import type { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { ObjectRenderer } from "@babylonjs/core/Rendering/objectRenderer.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import { drawDepthPrepassTransparents } from "../render/babylon/depthPrepassAlpha";
import { addViewTargets } from "../render/babylon/geometryPasses";
import { layeredQuadMaterial, placeParticles } from "../render/babylon/layeredQuads";
import { blendedDepthPrepass, stampDrawRole, stampSurface } from "../render/babylon/queues";
import { addScenePasses, type ScenePasses, type ScenePassOptions } from "../render/babylon/scenePasses";
import { planCameraPasses } from "../render/passPlan";
import { surfaceOf } from "../render/surfaceRules";

/** A NullEngine scene with a camera at the origin looking down +z, and camera 0's passes over every mesh. */
function setup(options: Partial<ScenePassOptions> = {}) {
  const engine = new NullEngine();
  (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => []; // the object renderer's constructor uses it; NullEngine lacks it
  const scene = new Scene(engine);
  const camera = new FreeCamera("view", Vector3.Zero(), scene);
  camera.setTarget(new Vector3(0, 0, 1));
  const graph = new FrameGraph(scene, false);
  const added: string[] = [];
  const addTask = graph.addTask.bind(graph);
  graph.addTask = (task: FrameGraphTask) => {
    added.push(task.name);
    addTask(task);
  };
  const cull = new FrameGraphCullObjectsTask("cull", graph, scene);
  const objects = cull.outputObjectList; // what the cull leaves: every mesh (its pass can't run here)
  objects.meshes = scene.meshes;
  objects.particleSystems = [];
  const plan = planCameraPasses(null);
  const { clear } = addViewTargets(graph, { index: 0, size: { width: 4, height: 4 }, plan, samples: 1, depth: true, overdraw: false });
  added.length = 0;
  const passes = addScenePasses(graph, scene, { index: 0, camera, clear, depth: clear.outputDepthTexture, cull, shadowGenerators: [], reads: [], beforeDraw: () => {}, splitTransparent: null, diffuse: null, prepass: null, ...options });
  const drawn: AbstractMesh[] = [];
  const watched = new Set<AbstractMesh>();
  const watch = (mesh: Mesh): void => {
    if (watched.has(mesh)) return;
    watched.add(mesh);
    mesh.onBeforeDrawObservable.add(() => drawn.push(mesh));
  };
  /** Runs `renderer` over `meshes` as the frame graph's render context does. */
  const run = (renderer: ObjectRenderer, meshes: AbstractMesh[]): void => {
    renderer.renderList = meshes;
    renderer.activeCamera = camera;
    for (const m of scene.meshes) m.computeWorldMatrix(true);
    scene.incrementRenderId();
    scene.resetCachedMaterial();
    renderer.prepareRenderList();
    renderer.initRender(4, 4);
    renderer.render();
    renderer.finishRender();
  };
  /** The meshes `pass`'s renderer draws in one frame, in order, once `expected` of them draw (shaders compile asynchronously). */
  const frame = async (renderer: ObjectRenderer, meshes: () => AbstractMesh[], expected: number): Promise<string[]> => {
    for (let tries = 0; tries < 200; tries++) {
      drawn.length = 0;
      engine.beginFrame();
      cull.onAfterTaskExecute.notifyObservers(cull); // the camera's cull has run: a split pass's queue lists are made from what it left
      run(renderer, meshes());
      engine.endFrame();
      if (drawn.length >= expected) return drawn.map((m) => m.name);
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`the frame never drew ${expected} meshes: ${drawn.map((m) => m.name).join(", ")}`);
  };
  /** A 1 m plane `z` metres in front of the camera, drawn with `material`. */
  const plane = (name: string, z: number, material: BabylonMaterial): Mesh => {
    const m = CreatePlane(name, { size: 1 }, scene);
    m.position.z = z;
    m.material = material;
    watch(m);
    return m;
  };
  const dispose = () => {
    graph.dispose();
    scene.dispose();
    engine.dispose();
  };
  return { engine, scene, passes: passes as ScenePasses, added, frame, plane, watch, dispose };
}

type Setup = ReturnType<typeof setup>;

const opaque = (s: Setup, name: string): PBRMaterial => new PBRMaterial(name, s.scene);
const cutout = (s: Setup, name: string): PBRMaterial => {
  const m = new PBRMaterial(name, s.scene);
  m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
  stampSurface(m, surfaceOf("cutout"));
  return m;
};
/** The sky's material as the environment rig makes it: alpha-tested (Babylon's second opaque list), no depth write. */
const sky = (s: Setup): PBRMaterial => {
  const m = new PBRMaterial("sky", s.scene);
  m.transparencyMode = BabylonMaterial.MATERIAL_ALPHATEST;
  m.disableDepthWrite = true;
  stampDrawRole(m, "sky");
  return m;
};
const blended = (s: Setup, name: string, transmissive = false, priority = 0): PBRMaterial => {
  const m = new PBRMaterial(name, s.scene);
  m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
  stampSurface(m, surfaceOf("transparent", "alpha", false, priority, transmissive));
  return m;
};
const decal = (s: Setup, name: string): PBRMaterial => {
  const m = new PBRMaterial(name, s.scene);
  m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
  stampSurface(m, surfaceOf("transparent"));
  stampDrawRole(m, "decal");
  return m;
};

describe("the queues' order in one render pass (ADR 0779 §2)", () => {
  let s: Setup;
  afterEach(() => s.dispose());

  it("draws the sky last of the opaque queues, after cutout, before every blended draw", async () => {
    s = setup();
    s.plane("glass", 1, blended(s, "glass"));
    s.plane("sky", 2, sky(s));
    s.plane("leaves", 50, cutout(s, "leaves"));
    s.plane("wall", 30, opaque(s, "wall"));
    const order = await s.frame(s.passes.render.objectRenderer, () => s.scene.meshes, 4);
    expect(order).toEqual(["wall", "leaves", "sky", "glass"]);
  });

  it("draws decals first of the blended draws, then the transmissive queue, then the transparent one", async () => {
    s = setup();
    s.plane("smoke", 50, blended(s, "smoke", false, -5)); // farthest, lowest priority: still after the glass
    s.plane("glass", 2, blended(s, "glass", true, 9));
    s.plane("decal", 1, decal(s, "decal"));
    const order = await s.frame(s.passes.render.objectRenderer, () => s.scene.meshes, 3);
    expect(order).toEqual(["decal", "glass", "smoke"]);
  });

  it("keeps particles of any render order in the 3D band, after the decals", async () => {
    s = setup();
    const p = s.plane("particles", 2, layeredQuadMaterial("particles", s.scene, null));
    placeParticles(p, -100);
    s.plane("decal", 30, decal(s, "decal"));
    const order = await s.frame(s.passes.render.objectRenderer, () => s.scene.meshes, 2);
    expect(order).toEqual(["decal", "particles"]);
  });
});

describe("a split render pass (ADR 0779 §2)", () => {
  let s: Setup;
  afterEach(() => s.dispose());

  it("adds the decals after the render pass, the finishing passes, then the scene colour copy before the blended queues", () => {
    const finishing: string[] = [];
    s = setup({ decals: true, transmissive: true, splitTransparent: () => finishing.push("finish") });
    expect(s.added).toEqual(["render0", "decals0", "sceneColor0", "renderTransparent0"]);
    expect(finishing).toEqual(["finish"]); // called between the decals and the copy
    expect(s.passes.decals?.name).toBe("decals0");
    expect(s.passes.sceneColor?.name).toBe("sceneColor0");
  });

  it("splits for the transmissive queue alone, and draws no decal pass without decals", () => {
    s = setup({ transmissive: true });
    expect(s.added).toEqual(["render0", "sceneColor0", "renderTransparent0"]);
    expect(s.passes.decals).toBeNull();
  });

  it("stays one pass with decals alone: they draw first of its blended draws", () => {
    s = setup({ decals: true });
    expect(s.added).toEqual(["render0"]);
    expect(s.passes.transparent).toBeNull();
  });

  it("draws the opaque queues, the decals and the blended queues each in their own pass", async () => {
    s = setup({ decals: true, transmissive: true, splitTransparent: () => {} });
    s.plane("wall", 30, opaque(s, "wall"));
    s.plane("sky", 40, sky(s));
    s.plane("decal", 3, decal(s, "decal"));
    s.plane("glass", 2, blended(s, "glass", true));
    s.plane("smoke", 1, blended(s, "smoke"));
    const { render, decals, transparent } = s.passes;
    expect(await s.frame(render.objectRenderer, () => s.scene.meshes, 2)).toEqual(["wall", "sky"]);
    expect(await s.frame(decals!.objectRenderer, () => decals!.objectList.meshes!, 1)).toEqual(["decal"]);
    expect(await s.frame(transparent!.objectRenderer, () => transparent!.objectList.meshes!, 2)).toEqual(["glass", "smoke"]);
  });
});

describe("transparent surfaces with a depth prepass (ADR 0779 §4)", () => {
  let s: Setup;
  afterEach(() => s.dispose());

  it("draw a depth-only pass first in the colour pass", () => {
    s = setup();
    const m = blended(s, "foliage");
    stampSurface(m, surfaceOf("transparent", "alpha", true));
    const mesh = s.plane("foliage", 2, m);
    expect(blendedDepthPrepass(mesh.subMeshes[0]!)).toBe(true);
    stampSurface(m, surfaceOf("transparent"));
    expect(blendedDepthPrepass(mesh.subMeshes[0]!)).toBe(false);
  });

  it("are the only transparent draws a geometry pass draws", async () => {
    s = setup();
    const prepassed = blended(s, "foliage");
    stampSurface(prepassed, surfaceOf("transparent", "alpha", true));
    s.plane("wall", 30, opaque(s, "wall"));
    s.plane("foliage", 2, prepassed);
    s.plane("smoke", 1, blended(s, "smoke"));
    // A geometry pass's transparent draws: the render pass's renderer, made to draw as a geometry pass does.
    const renderer = s.passes.render.objectRenderer;
    drawDepthPrepassTransparents(renderer);
    const order = await s.frame(renderer, () => s.scene.meshes, 2);
    expect(order).toEqual(["wall", "foliage"]);
  });
});
