// The Sky plugin's render feature (ADR 0112, 0135): the procedural sky, drawn behind every camera,
// baked for lighting and driving the sun. Loaded on demand by the renderer (the plugin registers a
// loader for it), so the backend's drawing code stays out of the `myco` module. The drawing is the engine's own `sky`
// drawer (ADR 0827 §2.3): the plugin asks the render host for it by key (`makeBuiltin("sky")`) and hands it what only the
// plugin knows, the World's live sky control. No backend type here (ADR 0827 stage (a), task A7). Sky thumbnails draw
// through it in a headless World, as a World draws the sky (ADR 0189).
import { defineRenderFeature, type RenderFeatureFactory } from "../../../engine/render/feature";
import { worldSky } from "./Sky";

/** The sky's diagnostics (ADR 0112, 0154): drawn, bakes made, whether a bake lights the scene, its time of day, the last bake's CPU time. */
export interface SkyState {
  active: boolean;
  drawn: boolean;
  bakes: number;
  baked: boolean;
  time: number;
  lastBakeMs: number;
  /** Volumetric clouds were marched this frame (ADR 0689). */
  volumetricClouds: boolean;
  /** The sunlight volumetric clouds let through at the camera, 0–1 (1 without them). */
  cloudShadow: number;
}

declare module "../../../engine/render/RenderSurface" {
  interface RenderFeatureDiagnostics {
    /** The Sky plugin's state (ADR 0112), once its feature has loaded. */
    sky?: SkyState;
  }
}

/** @internal Builds the feature from the render host's `sky` drawer. */
export const createSkyFeature: RenderFeatureFactory = defineRenderFeature((host) => host.makeBuiltin("sky", { liveSky: worldSky }));
