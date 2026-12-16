/**
 * The texture mip bias of temporal upscaling (ADR 0780 §1.5), applied in the material shaders. A camera that renders at
 * an internal resolution below its output samples its materials' textures at a lower mip (more detail), as FSR 2's
 * README asks ("Mipmap biasing"): the bias is `mipBias` of `render/upscaling.ts`. WebGPU samplers have no LOD bias and
 * Babylon has no per-texture one, so the bias is one per-frame uniform, `mycoMipBias`, and this plugin rewrites the PBR
 * fragment stage's material-texture reads to biased ones: `textureSampleBias` in WGSL, `texture(s, uv, bias)` in GLSL.
 *
 * - **Biased:** the material's own textures (`BIASED_SAMPLERS`): albedo, opacity, normal (bump, its parallax reads
 *   included, so the height and the colour stay on one mip), metallic/roughness, reflectivity, ambient occlusion,
 *   emissive, detail, decal maps, and clear coat, sheen, anisotropy, iridescence, thickness and translucency maps.
 * - **Left alone:** lookups that aren't the surface's texels at screen frequency: the lightmap, the environment and its
 *   BRDF table, reflection and refraction probes, irradiance, shadow maps, light textures (IES, projection, clustered
 *   data) and every engine plugin's own (froxels, probe volumes, cloud shadows). Babylon's two explicit-LOD reads
 *   (`textureSampleLevel`) are lookups too.
 * - **Cost:** changing the bias is a uniform write each draw, no recompile, so dynamic resolution may move it every frame.
 *   Its one define is always on (one shader per material, biased by 0 when nothing upscales).
 *
 * Who sets the bias: the scene's camera that upscales, around its own passes (`setMipBias`, as `taaJitter.ts` does the
 * jitter), back to 0 after them, so previews and other views read 0. Wave 2 (ADR 0780 W2-A) wires that, calls
 * `registerMipBias()`, and adds `mycoMipBias` to the view values of `viewValues.ts` (it is a value of the view, the same
 * for every draw of a pass).
 *
 * Graph materials take the bias in their KSL texture-sample node instead (W2-C); terrain's layers sample with explicit
 * gradients, which the bias scales by `2^bias` (`terrain/terrainMaterial.ts`).
 *
 * Relies on the expanded text of Babylon 9.32's PBR fragment shader: an upgrade that renames a read makes the guard test
 * (`mipBias.test.ts`) fail. Not public API (ADR 0010).
 */
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { RegisterMaterialPlugin, UnregisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import type { Observer } from "@babylonjs/core/Misc/observable.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";

/** The uniform the biased reads add to their level of detail. */
export const MIP_BIAS_UNIFORM = "mycoMipBias";

/** The PBR material's own texture samplers (Babylon 9.32's names), whose fragment reads are biased. */
export const BIASED_SAMPLERS: readonly string[] = [
  "albedo",
  "baseWeight",
  "baseDiffuseRoughness",
  "opacity",
  "ambient",
  "bump",
  "emissive",
  "metallicReflectance",
  "reflectance",
  "reflectivity",
  "microSurface",
  "detail",
  "decal",
  "clearCoat",
  "clearCoatRoughness",
  "clearCoatBump",
  "clearCoatTint",
  "sheen",
  "sheenRoughness",
  "anisotropy",
  "iridescence",
  "iridescenceThickness",
  "thickness",
  "refractionIntensity",
  "translucencyIntensity",
  "translucencyColor",
  "geometryNormal",
  "geometryCoatNormal",
].map((name) => `${name}Sampler`);

const NAMES = BIASED_SAMPLERS.join("|");
/**
 * One material-texture read (`TEXRD`, Babylon's helper, or a plain sample) whose UV has no parentheses, as every one of
 * them in Babylon 9.32 is. GLSL: `TEXRD(s,uv)` / `texture2D(s,uv)`; WGSL: `TEXRD(t,ts,uv)` / `textureSample(t,ts,uv)`.
 * The match takes the rest of the read's statement too (a swizzle, then `;`; no call, so no second read): Babylon ends
 * every replacement with a newline, and a `;` left alone on the next line is dropped on WebGL2, breaking the shader.
 * The group always takes part (empty for a read inside a call, `perturbNormal(TBN,TEXRD(…).xyz,…)`): Babylon writes an
 * unmatched group's `$n` as "undefined".
 */
const REST = "([^;\\n()]*;|)";
const GLSL_READ = `!\\b(?:TEXRD|texture2D)\\((${NAMES}),([^;()]+)\\)${REST}`;
const GLSL_BIASED = `texture($1,$2,${MIP_BIAS_UNIFORM})$3`;
const WGSL_READ = `!\\b(?:TEXRD|textureSample)\\((${NAMES}),(\\1Sampler),([^;()]+)\\)${REST}`;
const WGSL_BIASED = `textureSampleBias($1,$2,$3,uniforms.${MIP_BIAS_UNIFORM})$4`;

/** The bias each scene's materials read now (0 unless an upscaling camera's passes are drawing). */
const biases = new WeakMap<Scene, { value: number }>();

/** The bias `scene`'s materials sample with until set again (an upscaling camera sets it around its passes, then 0). */
export function setMipBias(scene: Scene, bias: number): void {
  let b = biases.get(scene);
  if (!b) biases.set(scene, (b = { value: 0 }));
  b.value = Number.isFinite(bias) ? bias : 0;
}

/** The bias `scene`'s materials sample with now. */
export function mipBiasOf(scene: Scene): number {
  return biases.get(scene)?.value ?? 0;
}

/** @internal The mip bias on one PBR material (ADR 0780 §1.5). */
export class MycoMipBiasPlugin extends MycoMaterialPlugin {
  constructor(material: PBRMaterial) {
    // Last of the engine's plugins (they run in priority order), so the reads it rewrites are Babylon's final ones.
    // Its one define, always on, keeps its shaders apart from those of materials made before it was registered: Babylon
    // keys compiled effects by their defines, not their plugins, so a plugged material would reuse an unbiased effect.
    super(material, "MycoMipBias", 1000, { MYCO_MIP_BIAS: true });
    this.registerForExtraEvents = true; // `hardBindForSubMesh`, at every draw
    this.register();
  }

  override prepareDefines(defines: MaterialDefines): void {
    (defines as unknown as Record<string, unknown>).MYCO_MIP_BIAS = true;
  }

  override getClassName(): string {
    return "MycoMipBiasPlugin";
  }

  /** It binds the view's value only (ADR 0735). */
  override keptValues(): void {}

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; fragment: string } {
    return { ubo: [{ name: MIP_BIAS_UNIFORM, size: 1, type: "float" }], fragment: "" };
  }

  /** Every draw: the bias of the view drawing (its scene's, `setMipBias`). */
  override hardBindForSubMesh(ubo: UniformBuffer, scene: Scene): void {
    ubo.updateFloat(MIP_BIAS_UNIFORM, mipBiasOf(scene));
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    return shaderLanguage === ShaderLanguage.WGSL ? { [WGSL_READ]: WGSL_BIASED } : { [GLSL_READ]: GLSL_BIASED };
  }
}

const PLUGIN_NAME = "MycoMipBias";
const register = (): void => RegisterMaterialPlugin(PLUGIN_NAME, (material: Material) => (material instanceof PBRMaterial ? new MycoMipBiasPlugin(material) : null));
let registered: Observer<AbstractEngine> | null = null;

/**
 * Put the plugin on every PBR material made from now on (once; again after Babylon drops its plugins when its last engine
 * is disposed). Materials made before keep their shaders.
 */
export function registerMipBias(): void {
  if (registered) return;
  register();
  registered = EngineStore.OnEnginesDisposedObservable.add(register);
}

/** Stop putting the plugin on new materials (the counterpart of `registerMipBias`). */
export function unregisterMipBias(): void {
  if (!registered) return;
  EngineStore.OnEnginesDisposedObservable.remove(registered);
  registered = null;
  UnregisterMaterialPlugin(PLUGIN_NAME);
}
