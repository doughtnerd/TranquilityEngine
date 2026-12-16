/**
 * The contract between a skin material and the subsurface pass (ADR 0691 §2): what the material's fragment shader
 * writes into the render pass's second colour target, the diffuse target.
 *
 * **How the target is written.** When a camera's pass plan has the `subsurface` pass, its render pass (opaque surfaces)
 * draws into two colour targets: the image, and the diffuse target (half-float RGBA, cleared to 0 each frame). The
 * render pass registers a Babylon geometry-rendering configuration for itself (`scenePasses.ts`): PBR materials compile
 * with `PREPASS`, `PREPASS_COLOR_INDEX` 0 and `PREPASS_IRRADIANCE_INDEX` 1, so they write the lit colour to the image and
 * Babylon's irradiance (diffuse light, after albedo; alpha 0 or 1) to the diffuse target. Every other material (shader
 * materials, sprites, the sky) draws into the image alone: Babylon binds just the first attachment for an effect that
 * isn't multi-target.
 *
 * **What a skin material adds.** Its material plugin:
 * 1. sets the define `SUBSURFACE_DEFINE` on its shaders (the tier runs the pass: `QualityTier.subsurface` isn't "off");
 * 2. computes, anywhere before the end of the fragment shader, its diffuse light **before albedo** (direct, IBL, probe
 *    volumes and lightmaps; e.g. at the `finalDiffuse` point of ADR 0691 §3) and its profile id from the frame's
 *    `SubsurfaceProfileTable` (a uniform);
 * 3. returns `subsurfaceFragmentOutput(language, diffuse, profile)` as its code for Babylon's `CUSTOM_FRAGMENT_MAIN_END`
 *    point, which overwrites the irradiance Babylon wrote with `vec4(diffuse, SUBSURFACE_ID_BASE + profile)`.
 * The pass then blurs those pixels and adds `(blurred − diffuse) × albedo` to the image, which holds
 * `diffuse × albedo + specular` already. Outside the render pass (shadow maps, the geometry pass, a camera without the
 * pass) `PREPASS_IRRADIANCE` isn't defined and the code compiles to nothing.
 *
 * **How the renderer learns skin is visible.** Each frame, before `BabylonFrame.render`, the renderer sets
 * `BabylonFrame.subsurface` to `{ samples: SUBSURFACE_SAMPLES[tier.subsurface], profiles }` while a skin draw is visible
 * (the material library knows which materials are skin), else null; the pass plan has the pass only then.
 */
import { SUBSURFACE_ID_BASE, SUBSURFACE_MASK_RANGE } from "../subsurface";

/** The define a skin material's plugin sets while its shaders write the diffuse target. */
export const SUBSURFACE_DEFINE = "MYCO_SUBSURFACE";

/** How many colour targets the render pass's geometry configuration can name (Babylon's `SCENE_MRT_COUNT` limit). */
const MAX_TARGETS = 8;

/**
 * The code for Babylon's `CUSTOM_FRAGMENT_MAIN_END` point that writes a subsurface pixel into the diffuse target:
 * `diffuse` (a vec3 expression: diffuse light before albedo, or before √albedo for a `prePostScatter` profile),
 * `profile` (a float expression: the profile id, 0–15) and, when given, `mask` (a float expression, 0–1: the subsurface
 * mask, ADR 0785 §5.2; without it the pixel blurs fully, as skin), in the shader's language. Compiles to nothing
 * without `SUBSURFACE_DEFINE` and Babylon's `PREPASS_IRRADIANCE`.
 */
export function subsurfaceFragmentOutput(language: "wgsl" | "glsl", diffuse: string, profile: string, mask?: string): string {
  const guard = `#if defined(${SUBSURFACE_DEFINE}) && defined(PREPASS_IRRADIANCE)`;
  const masked = mask ? ` + ${SUBSURFACE_MASK_RANGE.toFixed(2)} * (1.0 - clamp(${mask}, 0.0, 1.0))` : "";
  const alpha = `${SUBSURFACE_ID_BASE.toFixed(1)} + (${profile})${masked}`;
  if (language === "glsl") return `${guard}\nWRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_IRRADIANCE_INDEX, vec4((${diffuse}), ${alpha}));\n#endif\n`;
  // Babylon's WGSL keeps the outputs in `fragmentOutputs.fragData<N>`, each named by its index.
  let out = `${guard}\n`;
  for (let i = 0; i < MAX_TARGETS; i++) out += `#if PREPASS_IRRADIANCE_INDEX==${i}\nfragmentOutputs.fragData${i} = vec4f((${diffuse}), ${alpha});\n#endif\n`;
  return `${out}#endif\n`;
}
