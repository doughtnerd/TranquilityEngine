// A camera's render pass without a diffuse target draws into its image alone (ADR 0691 §2 has the second target only
// with skin's subsurface pass). Render pass ids are reused (ADR 0716), and Babylon looks a pass's colour targets up by
// that id, so a pass must never draw with a setup another pass left on its id: the first lit draw would begin the pass
// with targets it doesn't have. A frame graph can't build on a NullEngine, so these drive the pass's object renderer as
// the frame graph's render context does (`hairPrepass.test.ts`).
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { FrameGraphCullObjectsTask } from "@babylonjs/core/FrameGraph/Tasks/Misc/cullObjectsTask.js";
import { MaterialHelperGeometryRendering } from "@babylonjs/core/Materials/materialHelper.geometryrendering.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { ObjectRenderer } from "@babylonjs/core/Rendering/objectRenderer.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { addViewTargets } from "../render/babylon/geometryPasses";
import { addScenePasses } from "../render/babylon/scenePasses";
import { planCameraPasses } from "../render/passPlan";

function setup(name: number, diffuse: FrameGraphTextureHandle | null) {
  const engine = new NullEngine();
  (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => []; // used by the object renderer's constructor; NullEngine lacks it
  const scene = new Scene(engine);
  const camera = new FreeCamera("view", new Vector3(0, 0, -5), scene);
  const graph = new FrameGraph(scene, false);
  const cull = new FrameGraphCullObjectsTask("cull", graph, scene);
  const objects = cull.outputObjectList; // what the cull leaves: every mesh (its pass can't run here)
  objects.meshes = scene.meshes;
  objects.particleSystems = [];
  const plan = planCameraPasses(null, false, null, false, null, 0, 0, false);
  const { clear } = addViewTargets(graph, { index: name, size: { width: 4, height: 4 }, plan, samples: 1, depth: true, overdraw: false });
  const { render } = addScenePasses(graph, scene, { index: name, camera, clear, depth: clear.outputDepthTexture, cull, shadowGenerators: [], reads: [], beforeDraw: () => {}, splitTransparent: null, diffuse, prepass: null });
  const renderer: ObjectRenderer = render.objectRenderer;
  /** Begins and ends the pass's drawing, as the frame graph's render context does each frame. */
  const run = (): void => {
    renderer.renderList = objects.meshes;
    renderer.prepareRenderList();
    renderer.initRender(4, 4);
    renderer.finishRender();
  };
  const dispose = (): void => {
    render.dispose();
    graph.dispose();
    scene.dispose();
    engine.dispose();
  };
  return { id: renderer.renderPassId, run, dispose };
}

/** What a pass with a diffuse target registers for its id: the image and the second target. */
function leave(id: number): void {
  const configuration = MaterialHelperGeometryRendering.CreateConfiguration(id);
  configuration.defines["PREPASS_COLOR_INDEX"] = 0;
  configuration.defines["PREPASS_IRRADIANCE_INDEX"] = 1;
  MaterialHelperGeometryRendering._PrepareConfiguration(id, [1, 2], [1, 0]);
}

describe("a render pass's colour targets", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  afterEach(() => warn.mockClear());
  afterAll(() => warn.mockRestore());

  it("drops a second target another pass left on its render pass id, and says so once", () => {
    const s = setup(7, null);
    try {
      s.run();
      expect(warn).not.toHaveBeenCalled();
      leave(s.id);
      s.run();
      expect(MaterialHelperGeometryRendering.GetConfiguration(s.id)).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toMatch(/render7.*PREPASS_IRRADIANCE_INDEX/);
      leave(s.id);
      s.run();
      expect(MaterialHelperGeometryRendering.GetConfiguration(s.id)).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      s.dispose();
    }
  });

  it("keeps the setup of a pass that has a diffuse target", () => {
    const s = setup(8, 1 as FrameGraphTextureHandle);
    try {
      leave(s.id); // what recording the pass registers (a frame graph can't be built here)
      s.run();
      expect(MaterialHelperGeometryRendering.GetConfiguration(s.id)).toBeDefined();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      MaterialHelperGeometryRendering.DeleteConfiguration(s.id);
      s.dispose();
    }
  });
});
