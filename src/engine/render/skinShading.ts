/**
 * The skin shader's specular maths (ADR 0691 §2), renderer-neutral: written once in KSL (`shaderSource`, ADR 0250), so
 * the Babylon plugin (`babylon/skinMaterial.ts`) compiles it into WGSL and GLSL and the tests run the same text as
 * JavaScript.
 *
 * **Dual-lobe specular** (as Unreal's skin): each light's specular is the material's GGX lobe and a second, rougher one
 * (`secondaryRoughness`), mixed by `lobeMix`: `(1 − mix)·lobe₁ + mix·lobe₂`. Both lobes share Fresnel, attenuation, N·L
 * and the light's colour, so the second lobe goes in as a factor on Babylon's own specular (which holds the first):
 * `mycoSkinLobeFactor` = `(1 − mix) + mix · D₂V₂ / D₁V₁`, with GGX's distribution D and height-correlated Smith
 * visibility V at each lobe's roughness (Babylon's `convertRoughnessToAverageSlope`: α = r² + 0.0005). The image-based
 * light reads the environment a second time at the second roughness (the plugin's glue).
 *
 * The pre-integrated diffuse of the tier without the subsurface pass is a texture lookup (`subsurface.ts` bakes it): glue.
 */
import { shaderSource, type ShaderSource } from "./shaderSource/shaderSource";

/** Babylon's PBR floor on α (`MINIMUMVARIANCE`), which its lobes and the plugin's ratio share. */
const MINIMUM_VARIANCE = 0.0005;

/** The skin lobes in KSL: `mycoSkinGgx` (one lobe's D·V) and `mycoSkinLobeFactor` (the dual-lobe factor on Babylon's lobe). */
export const SKIN_SHADING: ShaderSource = shaderSource(/* KSL */ `
CONST(KF, MYCO_SKIN_PI) = 3.14159265;

FN(KF, mycoSkinGgx, KF NdotH, KF NdotL, KF NdotV, KF roughness) {
  VAR(KF, a) = roughness * roughness + ${MINIMUM_VARIANCE};
  VAR(KF, a2) = a * a;
  VAR(KF, d) = NdotH * NdotH * (a2 - 1.0) + 1.0;
  VAR(KF, gv) = NdotL * sqrt(NdotV * (NdotV - a2 * NdotV) + a2);
  VAR(KF, gl) = NdotV * sqrt(NdotL * (NdotL - a2 * NdotL) + a2);
  return (a2 / (MYCO_SKIN_PI * d * d)) * 0.5 / max(gv + gl, 0.0000001);
}

FN(KF, mycoSkinLobeFactor, KF NdotH, KF NdotL, KF NdotV, KF roughness, KF secondary, KF mixAmount) {
  VAR(KF, d1) = mycoSkinGgx(NdotH, NdotL, NdotV, roughness);
  VAR(KF, d2) = mycoSkinGgx(NdotH, NdotL, NdotV, secondary);
  return (1.0 - mixAmount) + mixAmount * d2 / max(d1, 0.0000000001);
}
`);
