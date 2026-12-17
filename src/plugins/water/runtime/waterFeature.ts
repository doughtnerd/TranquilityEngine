// The Water plugin's render feature (ADR 0140): `WaterFeature` (which draws with `BabylonWater`) built
// from the renderer's scene and probe lookup, with what its splash and impact bursts play through (ADR 0663 §3: the
// material library's textures and materials, the tier's particle budget), and the library's textures for the wakes'
// footprint images (ADR 0665, decoded as linear data). Loaded the first time a World has water (ADR 0083).
import { PARTICLE_SCALE } from "../../../engine/core/graphics";
import { libraryEffectHost } from "../../../engine/render/babylon/effectPlayer";
import type { BabylonFeatureFactory } from "../../../engine/render/babylon/feature";
import { WaterFeature } from "../../../engine/render/babylon/waterFeature";
import { Graphics } from "../../../engine/render/Graphics";
import { normalizeAssetPath } from "../../../engine/scene/Assets";

/** @internal Builds the feature from the renderer's shared services. */
export const createWaterFeature: BabylonFeatureFactory = (host) =>
  new WaterFeature(host.scene, (x, y, z) => host.probes.lookup(x, y, z), {
    ...libraryEffectHost(host.scene, host.materials),
    tierScale: () => PARTICLE_SCALE[Graphics.tier.particles] ?? 1,
    particleQuality: () => Graphics.tier.particles, // the bursts' effect type level (ADR 0671)
    warnOnce: (key, message) => host.warnOnce(key, message),
  }, (reference) => host.materials.texture(normalizeAssetPath(reference), "graphData", undefined, "surface"));
