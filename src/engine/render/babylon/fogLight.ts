/**
 * The light that reaches fog (ADR 0701): what volumetric fog scatters (ADR 0675) and what analytic fog in the `lit`
 * colour mode is tinted by. Linear, in the scene's light units (lux and nits with physical units, ADR 0686), so fog
 * keeps up with the lights it hangs in, as Unity HDRP's sky-coloured fog and Unreal's height fog lit by the sky do.
 */
import type { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import type { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight.js";
import { LightConstants } from "@babylonjs/core/Lights/lightConstants.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { cloudShadowAtCamera } from "./cloudShadowMaterial";

/** An isotropic phase function: the share of a light's illuminance scattered toward any one direction, per steradian. */
const ISOTROPIC = 1 / (4 * Math.PI);

/** The light the environment and ambient Lights give every direction (linear radiance). */
export function ambientRadiance(scene: Scene, out: Float32Array | number[]): void {
  out[0] = out[1] = out[2] = 0;
  for (const light of scene.lights) {
    if (light.getTypeID() !== LightConstants.LIGHTTYPEID_HEMISPHERICLIGHT || !light.isEnabled() || !(light.intensity > 0)) continue;
    const h = light as HemisphericLight;
    const i = light.intensity * 0.5;
    out[0]! += (h.diffuse.r + h.groundColor.r) * i;
    out[1]! += (h.diffuse.g + h.groundColor.g) * i;
    out[2]! += (h.diffuse.b + h.groundColor.b) * i;
  }
  // The environment's irradiance polynomial averaged over every direction (its x², y², z² terms; the rest average to 0).
  const sp = scene.environmentTexture?.sphericalPolynomial;
  if (sp) {
    const k = scene.environmentIntensity / 3;
    out[0]! += (sp.xx.x + sp.yy.x + sp.zz.x) * k;
    out[1]! += (sp.xx.y + sp.yy.y + sp.zz.y) * k;
    out[2]! += (sp.xx.z + sp.yy.z + sp.zz.z) * k;
  }
}

/**
 * ADR 0726: the share of `fogLight` that comes from directional lights (`out` rgb), and the way towards the brightest of
 * them (`toward`, unit; straight up without one): what analytic height fog scatters through its sun lobe.
 */
export function fogSunShare(scene: Scene, out: Float32Array | number[], toward: Float32Array | number[]): void {
  out[0] = out[1] = out[2] = 0;
  toward[0] = 0;
  toward[1] = 1;
  toward[2] = 0;
  let best = 0;
  for (const light of scene.lights) {
    if (light.getTypeID() !== LightConstants.LIGHTTYPEID_DIRECTIONALLIGHT || !light.isEnabled() || !(light.intensity > 0)) continue;
    const l = light as DirectionalLight, k = light.intensity * ISOTROPIC * cloudShadowAtCamera(scene, light);
    out[0]! += l.diffuse.r * k;
    out[1]! += l.diffuse.g * k;
    out[2]! += l.diffuse.b * k;
    if (k > best) {
      best = k;
      const d = l.direction, n = Math.hypot(d.x, d.y, d.z) || 1;
      toward[0] = -d.x / n;
      toward[1] = -d.y / n;
      toward[2] = -d.z / n;
    }
  }
}

/**
 * The radiance a white, thick fog sends toward the eye: the ambient radiance plus each lit directional light's
 * illuminance through an isotropic phase. Analytic fog has no view direction to aim a phase lobe with, nor shadows,
 * so this is the volumetric fog's lighting without its sunbeams. `cloudShadow` false leaves out the clouds' shadow at the
 * camera (ADR 0809: the sky bake's fog, which is lit for the whole scene, not where the camera is).
 */
export function fogLight(scene: Scene, out: Float32Array | number[], cloudShadow = true): void {
  ambientRadiance(scene, out);
  for (const light of scene.lights) {
    if (light.getTypeID() !== LightConstants.LIGHTTYPEID_DIRECTIONALLIGHT || !light.isEnabled() || !(light.intensity > 0)) continue;
    // ADR 0723: fog has no surface to read the clouds' shadow map at; the cloud-shadowed sun lights it as at the camera.
    const d = (light as DirectionalLight).diffuse, k = light.intensity * ISOTROPIC * (cloudShadow ? cloudShadowAtCamera(scene, light) : 1);
    out[0]! += d.r * k;
    out[1]! += d.g * k;
    out[2]! += d.b * k;
  }
}
