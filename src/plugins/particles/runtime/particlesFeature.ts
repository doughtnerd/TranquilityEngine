// The Particles plugin's render feature (ADR 0057, 0130, 0135): plays a World's ParticleSystems through the host's
// `particles` built-in drawer (ADR 0827 §2.3). The drawer is the particle player (`BabylonParticles`, ADR 0153, which also
// plays the particle graph's preview and the thumbnails) as a feature: it builds the player's host from the renderer's core
// host, reads the editor's preview as render policy, and answers the renderer's generic hooks (warm items, a drawn object's
// description, its diagnostics, ADR 0154). It lives in the backend with the rest of the player (ADR 0075); the plugin keeps
// the Component it plays (`ParticleSystem`) and its registration. Names no backend.
import { defineRenderFeature, type RenderFeatureFactory } from "../../../engine/render/feature";
import type { ParticleStats } from "../../../engine/render/RenderSurface";

declare module "../../../engine/render/RenderSurface" {
  interface RenderFeatureDiagnostics {
    /** The Particles plugin's counts (ADR 0057), once its feature has loaded. */
    particles?: ParticleStats;
  }
}

/** @internal Builds the feature from the host's `particles` drawer. */
export const createParticlesFeature: RenderFeatureFactory = defineRenderFeature((host) => host.makeBuiltin("particles", {}));
