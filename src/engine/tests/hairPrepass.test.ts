// ADR 0691 §3: hair's depth prepass. A frame graph can't build on a NullEngine (it has no render targets), so these drive
// each task's object renderer as the frame graph's render context does (its list, then init, render, finish), in the
// order the graph runs them, and record the state of every draw: which pass it's in, the colour and depth writes, and
// whether Babylon compiled its depth-only variant.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphCullObjectsTask } from "@babylonjs/core/FrameGraph/Tasks/Misc/cullObjectsTask.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { ObjectRenderer } from "@babylonjs/core/Rendering/objectRenderer.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import { addViewTargets } from "../render/babylon/geometryPasses";
import { addHairPrepass, type FrameGraphHairPrepassTask } from "../render/babylon/hairPrepass";
import { hairPlugin, setHair, type HairParams } from "../render/babylon/hairMaterial";
import { addScenePasses, type ScenePasses } from "../render/babylon/scenePasses";
import { planCameraPasses } from "../render/passPlan";

const PARAMS: HairParams = { primaryShift: -0.1, secondaryShift: 0.1, primaryRoughness: 0.3, secondaryRoughness: 0.5, transmission: 0.5, alphaCutoff: 0.5, rimTint: [1, 1, 1] };

interface Draw {
  mesh: string;
  pass: number;
  color: boolean;
  depthWrite: boolean;
  depthOnly: boolean;
}

/** A scene with a hair card in front of a wall, and camera `index`'s render pass (with the prepass when `prepass`). */
function setup() {
  const engine = new NullEngine();
  (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => []; // used by the object renderer's constructor; NullEngine lacks it
  const scene = new Scene(engine);
  const camera = new FreeCamera("view", new Vector3(0, 0, -5), scene);
  camera.setTarget(Vector3.Zero());
  const hair = CreatePlane("hair", { size: 1 }, scene);
  const hairMaterial = new PBRMaterial("hair", scene);
  setHair(hairMaterial, PARAMS);
  hair.material = hairMaterial;
  const wall = CreatePlane("wall", { size: 1 }, scene);
  wall.position.z = 1;
  wall.material = new PBRMaterial("wall", scene);
  const graph = new FrameGraph(scene, false);
  const cull = new FrameGraphCullObjectsTask("cull", graph, scene);
  const objects = cull.outputObjectList; // what the cull leaves: every mesh (its pass can't run here)
  objects.meshes = scene.meshes;
  objects.particleSystems = [];

  const camera_ = (index: number, prepass: boolean): { render: ScenePasses; prepass: FrameGraphHairPrepassTask | null } => {
    const plan = planCameraPasses(null, false, null, false, null, 0, 0, prepass);
    const { clear } = addViewTargets(graph, { index, size: { width: 4, height: 4 }, plan, samples: 1, depth: true, overdraw: false });
    let task: FrameGraphHairPrepassTask | null = null;
    const render = addScenePasses(graph, scene, {
      index,
      camera,
      clear,
      depth: clear.outputDepthTexture,
      cull,
      shadowGenerators: [],
      reads: [],
      beforeDraw: () => {},
      splitTransparent: null,
      diffuse: null,
      prepass: plan.hairPrepass ? (r) => (task = addHairPrepass(graph, scene, { index, camera, color: clear.outputTexture, depth: clear.outputDepthTexture, objects, shadowGenerators: [], colourPass: r.objectRenderer.renderPassId })) : null,
    });
    return { render, prepass: task };
  };

  const draws: Draw[] = [];
  for (const m of [hair, wall] as Mesh[]) {
    m.onBeforeDrawObservable.add(() => draws.push({ mesh: m.name, pass: engine.currentRenderPassId, color: engine.getColorWrite(), depthWrite: engine.getDepthWrite(), depthOnly: /#define DEPTHPREPASS\b/.test(m.subMeshes[0].effect?.defines ?? "") }));
  }
  /** Runs `renderer` as the frame graph's render context does. */
  const run = (renderer: ObjectRenderer): void => {
    renderer.renderList = objects.meshes; // what the task's pass hands it
    scene.incrementRenderId();
    scene.resetCachedMaterial();
    renderer.prepareRenderList();
    renderer.initRender(4, 4);
    renderer.render();
    renderer.finishRender();
  };
  /**
   * Draws one engine frame of `steps` (object renderers run in order, or other work) until `expected` meshes draw in it
   * (shaders compile asynchronously).
   */
  const frame = async (steps: (ObjectRenderer | (() => void))[], expected: number): Promise<Draw[]> => {
    for (let tries = 0; tries < 200; tries++) {
      draws.length = 0;
      engine.beginFrame();
      for (const step of steps) {
        if (typeof step === "function") step();
        else run(step);
      }
      engine.endFrame();
      if (draws.length >= expected) return [...draws];
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`the frame never drew ${expected} meshes: ${JSON.stringify(draws)}`);
  };
  const dispose = () => {
    graph.dispose();
    scene.dispose();
    engine.dispose();
  };
  return { engine, scene, camera: camera_, frame, dispose, hairMaterial, hair };
}

describe("hair's depth prepass (ADR 0691 §3)", () => {
  it("draws only hair, depth only, then the render pass draws hair without writing depth and everything else as before", async () => {
    const s = setup();
    try {
      const { render, prepass } = s.camera(0, true);
      expect(prepass).not.toBeNull();
      const pre = prepass!.objectRenderer.renderPassId;
      const main = render.render.objectRenderer.renderPassId;
      const draws = await s.frame([prepass!.objectRenderer, render.render.objectRenderer], 3);
      expect(draws).toEqual([
        // Babylon's depth-only variant of the hair material (its alpha test and nothing after), colour writes off.
        { mesh: "hair", pass: pre, color: false, depthWrite: true, depthOnly: true },
        { mesh: "wall", pass: main, color: true, depthWrite: true, depthOnly: false },
        // The lit hair, over the depth the prepass wrote: only the nearest layer passes the less-or-equal test.
        { mesh: "hair", pass: main, color: true, depthWrite: false, depthOnly: false },
      ]);
      // Each draw puts the state back: colour writes after the prepass, depth writes after the hair.
      expect(s.engine.getColorWrite()).toBe(true);
      expect(s.engine.getDepthWrite()).toBe(true);
      // The material's own setting is untouched: a pass that reads it (the geometry pass skips materials that don't write
      // depth) still draws the hair.
      expect(s.hairMaterial.disableDepthWrite).toBe(false);
    } finally {
      s.dispose();
    }
  });

  it("writes hair's depth as before in a frame the prepass skips, and in another camera's render pass", async () => {
    const s = setup();
    try {
      const first = s.camera(0, true);
      const second = s.camera(1, false);
      const main = first.render.render.objectRenderer.renderPassId;
      // Skipped (the task disabled: its object renderer doesn't run): the render pass draws hair as it always has.
      let draws = await s.frame([first.render.render.objectRenderer], 2);
      expect(draws.find((d) => d.mesh === "hair")).toEqual({ mesh: "hair", pass: main, color: true, depthWrite: true, depthOnly: false });
      // Run, then another camera's pass after this camera's: there the hair writes its depth.
      draws = await s.frame([first.prepass!.objectRenderer, first.render.render.objectRenderer, second.render.render.objectRenderer], 5);
      const hair = draws.filter((d) => d.mesh === "hair");
      expect(hair.map((d) => [d.pass, d.depthWrite])).toEqual([
        [first.prepass!.objectRenderer.renderPassId, true],
        [main, false],
        [second.render.render.objectRenderer.renderPassId, true],
      ]);
    } finally {
      s.dispose();
    }
  });

  it("writes hair's depth again in a frame whose prepass skips, after one that ran it", async () => {
    const s = setup();
    try {
      const { render, prepass } = s.camera(0, true);
      const main = render.render.objectRenderer.renderPassId;
      let draws = await s.frame([prepass!.objectRenderer, render.render.objectRenderer], 3);
      expect(draws.find((d) => d.mesh === "hair" && d.pass === main)?.depthWrite).toBe(false);
      draws = await s.frame([render.render.objectRenderer], 2); // the next frame, the task disabled: last frame's marks don't count
      expect(draws.find((d) => d.mesh === "hair")?.depthWrite).toBe(true);
    } finally {
      s.dispose();
    }
  });

  it("does the same for a hair draw that isn't bound: depth writes off after the prepass, and a played-back draw is that kind there alone (ADR 0821, gap 27)", async () => {
    const s = setup();
    try {
      const first = s.camera(0, true);
      const second = s.camera(1, false);
      const pre = first.prepass!.objectRenderer.renderPassId;
      const main = first.render.render.objectRenderer.renderPassId;
      const other = second.render.render.objectRenderer.renderPassId;
      const plugin = hairPlugin(s.hairMaterial)!;
      const subMesh = s.hair.subMeshes[0]!;
      // Asked in each pass, where a played-back draw is: which kind of draw the hair is there.
      const kinds: [number, number][] = [];
      s.hair.onBeforeDrawObservable.add(() => kinds.push([s.engine.currentRenderPassId, plugin.keptDraw(subMesh, s.scene, s.engine, true)]));
      // A draw that keeps its values, in the render pass after the prepass: what the hard bind does, and its unbind.
      let kept: [number, boolean, boolean] | null = null;
      const keptDraw = () => {
        const pass = s.engine.currentRenderPassId;
        s.engine.currentRenderPassId = main;
        const kind = plugin.keptDraw(subMesh, s.scene, s.engine, false);
        const during = s.engine.getDepthWrite();
        s.hairMaterial.unbind();
        kept = [kind, during, s.engine.getDepthWrite()];
        s.engine.currentRenderPassId = pass;
      };
      await s.frame([first.prepass!.objectRenderer, first.render.render.objectRenderer, keptDraw, second.render.render.objectRenderer], 5);
      expect(kinds).toEqual([
        [pre, 0],
        [main, 1],
        [other, 0],
      ]);
      expect(kept).toEqual([1, false, true]);
      // Asking as a played-back draw set no state.
      expect(s.engine.getDepthWrite()).toBe(true);
      // The next frame, the prepass skipped: the same draw is the kind that writes depth, so it isn't played back.
      kinds.length = 0;
      await s.frame([first.render.render.objectRenderer], 2);
      expect(kinds).toEqual([[main, 0]]);
    } finally {
      s.dispose();
    }
  });

  it("isn't a run when Babylon only checks it's ready, and leaves colour writes on after the check", async () => {
    const s = setup();
    try {
      const { render, prepass } = s.camera(0, true);
      const main = render.render.objectRenderer.renderPassId;
      const check = () => {
        prepass!.objectRenderer.isReadyForRendering(4, 4);
        expect(s.engine.getColorWrite()).toBe(true);
      };
      const draws = await s.frame([prepass!.objectRenderer, check, render.render.objectRenderer], 3);
      expect(draws.find((d) => d.mesh === "hair" && d.pass === main)?.depthWrite).toBe(false);
    } finally {
      s.dispose();
    }
  });
});
