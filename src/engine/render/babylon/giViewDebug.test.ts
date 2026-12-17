// ADR 0784 §11: why the scene view's GI views and reference mode can't be shown, the View menu's reason for disabling
// them (`giViewsUnsupported`, behind `EditorViewport.giViewsUnavailable`): WebGL2, GI switched off, a scene keeping its
// bake, a tier without GI, a tier without TAA; none where the camera's GI pass runs.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine, GameObject, Graphics } from "../../index";
import { Environment } from "../components";
import { giViewsUnsupported } from "./giViewDebug";

describe("the GI views' disabled reason (ADR 0784 §11)", () => {
  let game: Engine;
  /** An engine as `giViewsUnsupported` reads it: WebGPU with a device. */
  const webgpu = { isWebGPU: true, _device: {} } as unknown as AbstractEngine;
  beforeEach(async () => {
    game = await Engine.create({ headless: true });
  });
  afterEach(() => {
    Graphics.globalIllumination = true;
    Graphics.quality = Graphics.defaultQuality;
    game.dispose();
  });

  it("says GI runs on WebGPU only on WebGL2 (or without a device)", () => {
    const engine = new NullEngine();
    expect(giViewsUnsupported(engine, game.world)).toBe("Global illumination runs on WebGPU only.");
    expect(giViewsUnsupported({ isWebGPU: true } as unknown as AbstractEngine, game.world)).toBe("Global illumination runs on WebGPU only.");
    engine.dispose();
  });

  it("allows the views on the tiers whose cameras run the GI pass (High, Ultra), with or without a world", () => {
    for (const tier of ["High", "Ultra"]) {
      Graphics.quality = tier;
      expect(giViewsUnsupported(webgpu, game.world)).toBeNull();
      expect(giViewsUnsupported(webgpu, null)).toBeNull();
    }
  });

  it("names the tier without GI (Low) and the tier with GI but no TAA (Medium)", () => {
    Graphics.quality = "Low";
    expect(giViewsUnsupported(webgpu, game.world)).toBe("This graphics tier has no dynamic global illumination.");
    Graphics.quality = "Medium";
    expect(giViewsUnsupported(webgpu, game.world)).toBe("The global illumination pass needs TAA anti-aliasing on this graphics tier.");
  });

  it("names GI switched off, and a scene whose Environment keeps its bake", () => {
    Graphics.quality = "High";
    Graphics.globalIllumination = false;
    expect(giViewsUnsupported(webgpu, game.world)).toBe("Global illumination is switched off (Graphics.globalIllumination).");
    Graphics.globalIllumination = true;
    const env = GameObject.create("env").addComponent(Environment);
    env.indirectLighting = "baked";
    expect(giViewsUnsupported(webgpu, game.world)).toBe("This scene keeps its baked indirect light (its Environment's Indirect lighting is Baked).");
    env.indirectLighting = "auto";
    expect(giViewsUnsupported(webgpu, game.world)).toBeNull();
  });
});
