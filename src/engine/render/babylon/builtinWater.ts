// The `water` builtin (ADR 0827 §2.3): `WaterFeature` (which draws with `BabylonWater`) from the renderer's scene and probe
// lookup, with what its splash and impact bursts play through (ADR 0663 §3) and the library's textures for the wakes'
// footprint images (ADR 0665, linear data), as the Water plugin built it. Loaded by `hostBuiltins.ts` on first need.
import { PARTICLE_SCALE } from "../../core/graphics";
import { normalizeAssetPath } from "../../scene/Assets";
import { Graphics } from "../Graphics";
import { facade, type BuiltinMaker } from "./builtinFacade";
import { libraryEffectHost } from "./effectPlayer";
import { WaterFeature } from "./waterFeature";

/** @internal */
export const make: BuiltinMaker<"water"> = ({ babylon: host }) =>
  facade(
    host,
    new WaterFeature(
      host.scene,
      (x, y, z) => host.probes.lookup(x, y, z),
      {
        ...libraryEffectHost(host.scene, host.materials),
        tierScale: () => PARTICLE_SCALE[Graphics.tier.particles] ?? 1,
        particleQuality: () => Graphics.tier.particles, // the bursts' effect type level (ADR 0671)
        warnOnce: (key, message) => host.warnOnce(key, message),
      },
      (reference) => host.materials.texture(normalizeAssetPath(reference), "graphData", undefined, "surface"),
    ),
  );
