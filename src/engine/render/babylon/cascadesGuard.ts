import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.js";

/**
 * Babylon asks the engine created last, whichever scene the shadows are for, whether it can draw cascades. While that
 * one is still starting (a preview's WebGPU engine, whose features aren't set yet), the question throws ("reading
 * 'supportCSM'") from the middle of building the scene's frame graph, and the scene view stops drawing for good.
 * Every engine the factory makes (WebGPU, WebGL2; ADR 0244) can, so an engine that can't say yet counts as able.
 * Imported for its effect by what makes cascaded shadows.
 */
Object.defineProperty(CascadedShadowGenerator, "IsSupported", {
  configurable: true,
  get: (): boolean => {
    const engine = EngineStore.LastCreatedEngine as { _features?: { supportCSM: boolean } } | null;
    return engine?._features?.supportCSM ?? true;
  },
});
