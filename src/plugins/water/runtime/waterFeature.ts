// The Water plugin's render feature (ADR 0140): the engine's own `water` drawer (ADR 0827 §2.3: `WaterFeature`, which
// draws with `BabylonWater`, with what its splash and impact bursts play through, ADR 0663 §3, and the library's
// textures for the wakes' footprint images, ADR 0665), asked of the render host by key. Loaded the first time a World has
// water (ADR 0083). No backend type here (ADR 0827 stage (a), task A7).
import { defineRenderFeature, type RenderFeatureFactory } from "../../../engine/render/feature";

/** @internal Builds the feature from the render host's `water` drawer. */
export const createWaterFeature: RenderFeatureFactory = defineRenderFeature((host) => host.makeBuiltin("water", {}));
