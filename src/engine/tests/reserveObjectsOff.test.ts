// ADR 0827 (task B15, seam T12): with every `Graphics.renderCore` switch off a renderer has no core host, and
// `reserveObjects` does nothing and loads nothing: the core's module is never imported. The module's own import is what is
// watched (a mock factory runs when the module is first imported), in a file of its own so no other test has loaded it.
import type { SurfaceHandle } from "../render/feature/surfaceHandle";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../core/World";
import { Assets, Engine, Graphics, SceneManager } from "../../myco";
import { BabylonRenderer } from "../render/babylon/BabylonRenderer";

const loaded = vi.hoisted(() => ({ coreHost: 0 }));
const engines = vi.hoisted(() => [] as NullEngine[]);
vi.mock("../render/babylon/createEngine", async () => {
  const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
  return { createEngine: async () => engines[engines.push(new NullEngine()) - 1] };
});
vi.mock("../render/babylon/studioCube", () => ({ createStudioTexture: () => ({ isReady: () => false, dispose() {} }) }));
vi.mock("../render/core/CoreHost", async (original) => {
  loaded.coreHost++;
  return original();
});

describe("BabylonRenderer.reserveObjects with every render core switch off (ADR 0827)", () => {
  let engine: Engine;
  let renderer: BabylonRenderer;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    renderer = await BabylonRenderer.create({} as SurfaceHandle, World.require().settings);
  });
  afterEach(() => {
    renderer.dispose();
    for (const e of engines.splice(0)) e.dispose();
    engine.dispose();
    Assets.clearSources();
  });

  it("does nothing, counts nothing, and the core's module is never imported, before or after frames (run first: the control loads it)", async () => {
    const count = vi.fn(() => ({ drawables: 5000, meshes: 10, submeshes: 20, materials: 30 }));
    expect(() => renderer.reserveObjects(count, null)).not.toThrow();
    for (let i = 0; i < 2; i++) {
      engine.step(1 / 60);
      renderer.sync(World.require());
      renderer.render(World.require());
      renderer.reserveObjects(count, null);
    }
    await new Promise((r) => setTimeout(r, 20));
    expect(count).not.toHaveBeenCalled(); // the loader's count is never asked for
    expect(loaded.coreHost).toBe(0);
  });

  it("the control: the same frames with a switch on do import it", async () => {
    Graphics.renderCore.extraction = true;
    try {
      for (let i = 0; i < 3; i++) {
        engine.step(1 / 60);
        renderer.sync(World.require());
        renderer.render(World.require());
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(loaded.coreHost).toBeGreaterThan(0);
    } finally {
      Graphics.renderCore.extraction = false;
    }
  });
});
