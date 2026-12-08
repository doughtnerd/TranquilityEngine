/**
 * Fixes for bugs in Babylon's shipped PBR shaders, applied to every PBR material as a material plugin (ADR 0222's
 * regular-expression patches, ADR 0225's plugin base). Each fix names the Babylon version it was found in; when an
 * upgrade fixes it upstream the pattern stops matching and the plugin's test fails, so the fix can be removed.
 *
 * - **Sheen with clustered lights (Babylon 9.32, GLSL and WGSL).** `computeClusteredLighting` in
 *   `pbrClusteredLightingFunctions` passes `normalW` to `computeSheenLighting`, but `normalW` isn't in scope there
 *   (the function takes the normal as `N`), so any material with sheen failed to compile in a scene with clustered
 *   lights, and the frame graph never became ready. The unrolled loop's call (`lightFragment`) is right and isn't
 *   touched: it passes `AARoughnessFactors.x`, the clustered one `AARoughnessFactor`.
 * - **Iridescence with area lights (Babylon 9.32, WGSL).** `preLightingInfo` in `pbrDirectLightingSetupFunctions` has
 *   no comma after its `iridescenceIntensity` member, so with an area light in the scene (`AREALIGHTUSED`, whose
 *   members follow it) any material with iridescence failed to parse ("expected '}' for struct declaration") and drew
 *   nothing. WGSL takes a trailing comma, so the member always gets one.
 *
 * Not public API (ADR 0010).
 */
import type { Material } from "@babylonjs/core/Materials/material.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";

/** The clustered loop's sheen call, as Babylon 9.32 ships it in both languages, and its fix. */
const CLUSTERED_SHEEN = "!computeSheenLighting\\(preInfo,normalW,sheenOut\\.sheenColor,specularEnvironmentR90,AARoughnessFactor,";
const CLUSTERED_SHEEN_FIXED = "computeSheenLighting(preInfo,N,sheenOut.sheenColor,specularEnvironmentR90,AARoughnessFactor,";
/** `preLightingInfo`'s iridescence member as Babylon 9.32 ships it in WGSL (no comma), and its fix. */
// Only the member, which ends its `#ifdef IRIDESCENCE` block: the other declarations of the name take a value or a comma.
const IRIDESCENCE_MEMBER = "!iridescenceIntensity: f32(?=\\s*#endif)";
const IRIDESCENCE_MEMBER_FIXED = "iridescenceIntensity: f32,";

/** @internal The fixes, on every PBR material. No defines, uniforms or samplers: only code replacements. */
export class MycoBabylonShaderFixes extends MycoMaterialPlugin {
  constructor(material: PBRMaterial) {
    super(material, "MycoBabylonShaderFixes", 10, {});
    this.register();
  }

  override getClassName(): string {
    return "MycoBabylonShaderFixes";
  }

  override getCustomCode(shaderType: string): { [point: string]: string } | null {
    return shaderType === "fragment" ? { [CLUSTERED_SHEEN]: CLUSTERED_SHEEN_FIXED, [IRIDESCENCE_MEMBER]: IRIDESCENCE_MEMBER_FIXED } : null;
  }
}

const registerFixes = (): void => RegisterMaterialPlugin("MycoBabylonShaderFixes", (material: Material) => (material instanceof PBRMaterial ? new MycoBabylonShaderFixes(material) : null));
registerFixes();
// Babylon drops every registered plugin when its last engine is disposed: register again after it does.
EngineStore.OnEnginesDisposedObservable.add(registerFixes);
