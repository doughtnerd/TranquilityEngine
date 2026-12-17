/**
 * The decisions the crowd kernels make (ADR 0786 §4.4, §4.5; wave 2, T18), as KSL, so the palette pass (`palette.ts`)
 * and the culling kernels (`culling.ts`) compile them (`CROWD_RULES.text("wgsl")`) and the tests run them as
 * JavaScript (`CROWD_RULES.js()`):
 * - **Sampling a clip:** the baked frames around a phase (`crowdFrame0`, `crowdFrame1`, looping) and the fraction
 *   between them (`crowdFrameT`); a bone row blended from clips A and B (`crowdBlendRow`).
 * - **When a palette is made:** tier 1 every frame, tier 2 every second frame (half the agents each frame, by index),
 *   others never (`crowdPaletteDue`).
 * - **Culling:** a sphere outside a plane (`crowdOutside`), past the draw distance (`crowdTooFar`).
 * - **Bins:** the LOD slot of a tier and distance (`crowdLodSlot`: tier 1 at LOD0 then LOD1 past `lod1`, tier 2 at
 *   LOD2, tier 3 vertex animation, tier 4 impostors) and the bin map entry of an archetype, slot and material variant
 *   (`crowdBinEntry`).
 * - **Occlusion:** the pyramid level where a box spans at most two texels a side (`crowdPyramidLevel`) and whether its
 *   nearest depth is behind the pyramid's farthest (`crowdBehind`), as 0781's `OCCLUSION_WGSL`.
 * Renderer-neutral. Internal: not public API.
 *
 * References: Dudash, "Animated Crowd Rendering", GPU Gems 3 ch. 2 (frames of bone matrices sampled per instance,
 * blended linearly); Karis et al., "Nanite: A Deep Dive", SIGGRAPH 2021 (the depth pyramid test).
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { PYRAMID_LEVELS } from "../visibility/pyramid";
import { CROWD_TIER } from "./layout";

/** A bin map entry, or a culled agent's bin: no bin. */
export const CROWD_NO_BIN = 0xffffffff;

/** The LOD slots a bin map has per archetype (§4.4's tiers, tier 1 split at its LOD1 distance). */
export const CROWD_LOD = { SKINNED_LOD0: 0, SKINNED_LOD1: 1, SKINNED_FAR: 2, VERTEX_ANIMATED: 3, IMPOSTOR: 4, SLOTS: 5 } as const;

export const CROWD_RULES: ShaderSource = shaderSource(/* KSL */ `
FN(KU, crowdFrame0, KF phase, KU frames) {
  VAR(KU, f) = KU(floor(fract(phase) * KF(frames)));
  return min(f, max(frames, 1u) - 1u);
}
FN(KU, crowdFrame1, KF phase, KU frames) {
  return (crowdFrame0(phase, frames) + 1u) % max(frames, 1u);
}
FN(KF, crowdFrameT, KF phase, KU frames) {
  return fract(fract(phase) * KF(frames));
}
FN(KV4, crowdBlendRow, KV4 a0, KV4 a1, KF ta, KV4 b0, KV4 b1, KF tb, KF blend) {
  return mix(mix(a0, a1, KV4(ta)), mix(b0, b1, KV4(tb)), KV4(blend));
}
FN(KB, crowdPaletteDue, KU tier, KU frame, KU agent) {
  if (tier == ${CROWD_TIER.SKINNED}u) {
    return true;
  }
  if (tier == ${CROWD_TIER.SKINNED_FAR}u) {
    return ((frame + agent) % 2u) == 0u;
  }
  return false;
}
FN(KB, crowdOutside, KV4 plane, KV3 centre, KF radius) {
  return dot(plane.xyz, centre) + plane.w < -radius;
}
FN(KB, crowdTooFar, KV3 centre, KV3 eye, KF maxDistance) {
  VAR(KV3, d) = centre - eye;
  return maxDistance > 0.0 && dot(d, d) > maxDistance * maxDistance;
}
FN(KI, crowdLodSlot, KU tier, KF distance, KF lod1) {
  if (tier == ${CROWD_TIER.SKINNED}u) {
    return select(${CROWD_LOD.SKINNED_LOD0}, ${CROWD_LOD.SKINNED_LOD1}, distance >= lod1);
  }
  if (tier == ${CROWD_TIER.SKINNED_FAR}u) {
    return ${CROWD_LOD.SKINNED_FAR};
  }
  if (tier == ${CROWD_TIER.VERTEX_ANIMATED}u) {
    return ${CROWD_LOD.VERTEX_ANIMATED};
  }
  if (tier == ${CROWD_TIER.IMPOSTOR}u) {
    return ${CROWD_LOD.IMPOSTOR};
  }
  return -1;
}
FN(KU, crowdBinEntry, KU archetype, KI slot, KU variant, KU variants) {
  VAR(KU, v) = min(variant, max(variants, 1u) - 1u);
  return (archetype * ${CROWD_LOD.SLOTS}u + KU(slot)) * max(variants, 1u) + v;
}
FN(KI, crowdPyramidLevel, KF across) {
  return min(KI(ceil(log2(max(across, 1.0)))), ${PYRAMID_LEVELS - 1});
}
FN(KB, crowdBehind, KF nearest, KF far) {
  return nearest > far * 1.002 + 0.05;
}
`);
