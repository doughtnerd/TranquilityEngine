// A frame graph's history textures go with the graph, on Babylon's NullEngine.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { RenderTargetWrapper } from "@babylonjs/core/Engines/renderTargetWrapper.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { FrameGraphClearTextureTask } from "@babylonjs/core/FrameGraph/Tasks/Texture/clearTextureTask.js";
import { InternalTexture, InternalTextureSource } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "./historyTextureGuard";

describe("a frame graph's history textures", () => {
  let engine: NullEngine, scene: Scene;
  const live = new Set<InternalTexture>();
  beforeEach(() => {
    engine = new NullEngine();
    // What NullEngine lacks of drawing into textures.
    Object.assign(engine, {
      buildTextureLayout: () => [],
      bindAttachments: () => {},
      restoreSingleAttachment: () => {},
      createMultipleRenderTarget: (size: { width: number; height: number }) => new RenderTargetWrapper(true, false, size, engine),
      _createInternalTexture: () => {
        const t = new InternalTexture(engine, InternalTextureSource.Unknown);
        live.add(t);
        return t;
      },
      _releaseTexture: (t: InternalTexture) => live.delete(t),
    });
    scene = new Scene(engine);
  });
  afterEach(() => {
    live.clear();
    scene.dispose();
    engine.dispose();
  });

  /** A graph of `writers` passes clearing one history texture. */
  const graph = async (writers: number): Promise<FrameGraph> => {
    const g = new FrameGraph(scene);
    const history: FrameGraphTextureHandle = g.textureManager.createRenderTargetTexture("history", {
      size: { width: 8, height: 8 },
      sizeIsPercentage: false,
      isHistoryTexture: true,
      options: { createMipMaps: false, samples: 1, types: [0], formats: [5], useSRGBBuffers: [false], labels: ["history"] },
    });
    for (let i = 0; i < writers; i++) {
      const task = new FrameGraphClearTextureTask(`write${i}`, g);
      task.targetTexture = history;
      g.addTask(task);
    }
    await g.buildAsync();
    return g;
  };

  it.each([0, 1, 2, 3])("are all freed with it, whichever was drawn into last (%i frames)", async (frames) => {
    for (const writers of [1, 2]) {
      const g = await graph(writers);
      expect(live.size).toBe(2);
      for (let i = 0; i < frames; i++) g.execute();
      expect(live.size).toBe(2); // both held while it draws
      g.dispose();
      expect(live.size).toBe(0);
    }
  });
});
