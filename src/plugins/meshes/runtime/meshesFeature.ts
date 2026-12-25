// The Meshes plugin's render feature (ADR 0140): the engine's `meshes` drawer (the material library, the probe lookup, the
// scene view's visibility tools from the render policy, and its lightmap debug view, ADR 0690 §8), asked of the host by key
// (ADR 0827 §2.3). Loaded on demand (before the renderer starts: it's eager), so Babylon stays out of `myco`.
import { defineRenderFeature, type RenderFeatureFactory } from "../../../engine/render/feature";

/** @internal Builds the feature from the renderer's shared services. */
export const createMeshesFeature: RenderFeatureFactory = defineRenderFeature((host) => host.makeBuiltin("meshes", {}));
