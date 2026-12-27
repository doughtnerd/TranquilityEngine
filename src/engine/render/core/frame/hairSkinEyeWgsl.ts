/**
 * @internal The geometry halves of the hair, skin and eye shading models on the core frame's path (ADR 0691, ADR 0834;
 * task D18′): the WGSL each gives the frame's templates at the slots of its material shader, which `hairSkinEye.ts`
 * registers and turns on. What Babylon's plugins (`render/babylon/hairMaterial.ts`, `skinMaterial.ts`,
 * `eyeMaterial.ts`) do before their lights:
 *
 * - **Hair** (`HAIR_CODE`): the strand's direction at the pixel (`mycoHairT`, world space, unit, along the surface):
 *   the flow map's (`KW_FLOW_MAP`), or the tangent's. Its cut is the template's own cutout, hashed where the material
 *   row says so (`SURFACE_FLAGS.HASHED_ALPHA`): no code here.
 * - **Skin** (`SKIN_CODE`): F0 times the specular map's red (`KW_SPECULAR_MAP`), with the diffuse albedo's share of the
 *   energy following it as in Babylon's reflectivity block, and the curvature at the pixel (`mycoSkinCurv`, per mm): the
 *   curvature map's red (`KW_CURVATURE_MAP`), or the change of the mesh's normal over the change of the position.
 * - **Eye** (`EYE_CODE`): the cornea's refraction of the UV, the iris mask and the limbal ring (`eyeShading.ts`, the maths
 *   Babylon's plugin compiles), and the base colour from the iris and sclera maps (`KW_IRIS_MAP`, `KW_SCLERA_MAP`).
 *
 * **What the lights read waits for them.** The strand, the normal it lies on, the curvature and the eye's caustic
 * direction are private globals only the lighting lobes read (CM4's slots). They are written in the colour template
 * alone, and a variant whose lights read none of them drops them when it is compiled. No lobe, no profile target and no
 * cornea coat is here: the core refuses their slots by name until CM4 (`shaderRegistry.ts`).
 *
 * **UVs.** Hair's and skin's maps repeat with the material's tiling, as its other textures do and as `tiling` is
 * documented ("how often the textures repeat across the mesh"); Babylon's plugins read them untiled. The eye reads the
 * mesh's own UV, whose centre is the pupil whatever the tiling: it comes from the vertex stage in `own0`.
 *
 * **Screen derivatives.** The core draws the other way up from Babylon, so `dpdy` runs against Babylon's; nothing here
 * depends on that direction (each result keeps its value when the position's and the UV's y derivatives both turn).
 *
 * The casters take none of it (`TEMPLATE_CASTER`, `TEMPLATE_LOCAL_CASTER`): a shadow needs the cut alone. The maths is
 * KSL (ADR 0250), so the tests run it as JavaScript; the glue around it is WGSL. Nothing of Babylon is imported.
 */
import { EYE_SHADING } from "../../eyeShading";
import { shaderSource, type ShaderSource } from "../../shaderSource/shaderSource";
import { PREINTEGRATED_MAX_CURVATURE } from "../../subsurface";
import type { ShaderCode } from "./shaderRegistry";

/** The material's own texture slots (`MaterialColumns.textures`, slots 4 to 11) each model's maps take; 4 is the occlusion map's. */
export const HAIR_FLOW_SLOT = 5;
export const SKIN_SPECULAR_SLOT = 5;
export const SKIN_CURVATURE_SLOT = 6;
export const EYE_IRIS_SLOT = 5;
export const EYE_SCLERA_SLOT = 6;

/** Bytes of the eye's block (`MaterialColumns.values`): `MycoEyeValues`, two vec4. */
export const EYE_VALUES_BYTES = 32;

/** `code` in the two templates that draw the view (the geometry and colour passes'). */
const scene = (code: string): string => `#if defined(TEMPLATE_GEOMETRY) || defined(TEMPLATE_COLOUR)\n${code}\n#endif`;
/** `code` in the colour template alone. */
const colour = (code: string): string => `#ifdef TEMPLATE_COLOUR\n${code}\n#endif`;

/** The declarations of own texture slot `slot` (`render_shader::geometry::bind::own_texture`, `own_sampler`), under `keyword`. */
const texture = (keyword: string, name: string, slot: number): string => {
  const binding = 10 + 2 * (slot - 4);
  return `#ifdef ${keyword}\n@group(1) @binding(${binding}) var ${name}: texture_2d<f32>;\n@group(1) @binding(${binding + 1}) var ${name}Sampler: sampler;\n#endif`;
};

/**
 * Hair's strand direction: `mycoHairStrand(N, tangent, dp1, dp2, duv1, duv2, flow)`. `tangent` the surface's (world
 * space, its handedness in w), or 0: then the direction the position moves in as u grows, from the screen derivatives of
 * position and UV. `flow` the flow map's red and green made -1 to 1 (u and v's directions in the surface), or 0 for none:
 * the strand then runs along the tangent. An 8-bit map has no exact 0.5, so a flow under 0.02 is none. The answer lies in
 * the surface (at right angles to `N`) and is unit length; 0 where the mesh has neither tangent nor UV.
 */
export const HAIR_STRAND: ShaderSource = shaderSource(/* KSL */ `
FN(KV3, mycoHairStrand, KV3 N, KV4 tangent, KV3 dp1, KV3 dp2, KV2 duv1, KV2 duv2, KV2 flow) {
  VAR(KV3, along) = KV3(tangent.x, tangent.y, tangent.z);
  VAR(KF, hand) = tangent.w;
  if (dot(along, along) < 0.25) {
    VAR(KF, turn) = select(1.0, -1.0, duv1.x * duv2.y - duv2.x * duv1.y < 0.0);
    along = (dp1 * duv2.y - dp2 * duv1.y) * turn;
    VAR(KV3, up) = (dp2 * duv1.x - dp1 * duv2.x) * turn;
    hand = select(1.0, -1.0, dot(cross(N, along), up) < 0.0);
  }
  along = along - N * dot(N, along);
  VAR(KF, size) = length(along);
  if (size < 1e-16) {
    return KV3(0.0, 0.0, 0.0);
  }
  along = along / size;
  if (dot(flow, flow) < 0.0004) {
    return along;
  }
  return normalize(along * flow.x + cross(N, along) * (hand * flow.y));
}
`);

/**
 * Skin's two rules: `mycoSkinCurvature(dn, dp)`, the surface's curvature per millimetre from how much its normal and its
 * position (metres) change over a pixel, and `mycoSkinDiffuse(f0, specular)`, what the diffuse albedo is multiplied by
 * when a dielectric F0 `f0` becomes `f0 * specular` (the albedo holds `1 - f0` of the base colour: `surface_albedo`).
 */
export const SKIN_SURFACE: ShaderSource = shaderSource(/* KSL */ `
FN(KF, mycoSkinCurvature, KV3 dn, KV3 dp) {
  return length(dn) / max(length(dp) * 1000.0, 0.00000001);
}

FN(KF, mycoSkinDiffuse, KF f0, KF specular) {
  return (1.0 - f0 * specular) / max(1.0 - f0, 0.0001);
}
`);

/** The hair shader's code. */
export const HAIR_CODE: readonly ShaderCode[] = [
  {
    slot: "fragment.definitions",
    source: "hair (fragment.definitions)",
    wgsl: colour([texture("KW_FLOW_MAP", "mycoHairFlow", HAIR_FLOW_SLOT), "var<private> mycoHairT: vec3f;", "var<private> mycoHairN: vec3f;", HAIR_STRAND.text("wgsl")].join("\n")),
  },
  {
    // The normal is final here (the normal map, a back face's turn, the kind's own surface).
    slot: "fragment.beforeLights",
    source: "hair (fragment.beforeLights)",
    wgsl: colour(`#ifdef KW_FLOW_MAP
let hair_flow = textureSample(mycoHairFlow, mycoHairFlowSampler, surface.uv).rg * 2.0 - vec2f(1.0);
#else
let hair_flow = vec2f(0.0);
#endif
mycoHairN = surface.normal_w;
mycoHairT = mycoHairStrand(surface.normal_w, surface.tangent, dpdx(surface.pos_w), dpdy(surface.pos_w), dpdx(surface.uv), dpdy(surface.uv), hair_flow);`),
  },
];

/** The skin shader's code. */
export const SKIN_CODE: readonly ShaderCode[] = [
  {
    slot: "fragment.definitions",
    source: "skin (fragment.definitions)",
    wgsl: scene(
      [
        texture("KW_SPECULAR_MAP", "mycoSkinSpecular", SKIN_SPECULAR_SLOT),
        colour(`${texture("KW_CURVATURE_MAP", "mycoSkinCurvatureMap", SKIN_CURVATURE_SLOT)}\nvar<private> mycoSkinCurv: f32;`),
        SKIN_SURFACE.text("wgsl"),
      ].join("\n"),
    ),
  },
  {
    // The mesh's normal, for the curvature: not the normal map's, whose bumps are no curvature.
    slot: "vertex.end",
    source: "skin (vertex.end)",
    wgsl: colour("vertex.own1 = vec4f(vertex.normal, 0.0);"),
  },
  {
    slot: "fragment.begin",
    source: "skin (fragment.begin)",
    wgsl: colour(`#ifdef KW_CURVATURE_MAP
mycoSkinCurv = textureSample(mycoSkinCurvatureMap, mycoSkinCurvatureMapSampler, surface.uv).r * ${PREINTEGRATED_MAX_CURVATURE.toFixed(6)};
#elif defined(NORMAL)
mycoSkinCurv = mycoSkinCurvature(fwidth(surface.own1.xyz), fwidth(surface.pos_w));
#endif`),
  },
  {
    // `material.extra.y` is the dielectric F0 the template made the albedo and F0 from.
    slot: "reflectanceFactors",
    source: "skin (reflectanceFactors)",
    wgsl: scene(`#ifdef KW_SPECULAR_MAP
let skin_f0 = material.extra.y;
let skin_specular = textureSample(mycoSkinSpecular, mycoSkinSpecularSampler, surface.uv).r;
surface.albedo = surface.albedo * mycoSkinDiffuse(skin_f0, skin_specular);
surface.reflectivity = surface.reflectivity - vec3f(skin_f0 * (1.0 - skin_specular) * (1.0 - surface.metallic));
#endif`),
  },
];

/** The eye shader's code. */
export const EYE_CODE: readonly ShaderCode[] = [
  {
    slot: "fragment.definitions",
    source: "eye (fragment.definitions)",
    wgsl: scene(
      [
        // shape: the iris's radius (UV), its depth (mm), the pupil's scale, the cornea's index of refraction
        // ring: the limbal ring's colour (linear) and its half width (iris radii)
        "struct MycoEyeValues {\n  shape: vec4f,\n  ring: vec4f,\n}\n@group(1) @binding(9) var<uniform> mycoEyeValues: MycoEyeValues;",
        texture("KW_IRIS_MAP", "mycoEyeIrisMap", EYE_IRIS_SLOT),
        texture("KW_SCLERA_MAP", "mycoEyeScleraMap", EYE_SCLERA_SLOT),
        EYE_SHADING.text("wgsl"),
      ].join("\n"),
    ),
  },
  { slot: "vertex.end", source: "eye (vertex.end)", wgsl: scene("vertex.own0 = vec4f(vertex.uv, 0.0, 0.0);\nvertex.own1 = vec4f(vertex.normal, 0.0);") },
  {
    // The mesh's normal: the cornea is the mesh's surface, which the normal map does not shape.
    slot: "fragment.begin",
    source: "eye (fragment.begin)",
    wgsl: scene(`#ifdef NORMAL
let eye_uv = surface.own0.xy;
mycoEyeResolve(eye_uv, normalize(surface.own1.xyz), surface.view_dir, dpdx(surface.pos_w), dpdy(surface.pos_w), dpdx(eye_uv), dpdy(eye_uv), mycoEyeValues.shape, mycoEyeValues.ring.w);
#endif`),
  },
  {
    slot: "albedoBlock",
    source: "eye (albedoBlock)",
    wgsl: scene(`var eye_iris = vec3f(1.0);
#ifdef KW_IRIS_MAP
eye_iris = textureSample(mycoEyeIrisMap, mycoEyeIrisMapSampler, mycoEyeIris).rgb;
#endif
var eye_sclera = vec3f(1.0);
#ifdef KW_SCLERA_MAP
eye_sclera = textureSample(mycoEyeScleraMap, mycoEyeScleraMapSampler, surface.own0.xy).rgb;
#endif
surface.albedo = mix(surface.albedo * mix(eye_sclera, eye_iris, mycoEyeMask), mycoEyeValues.ring.rgb, mycoEyeRing);`),
  },
];
