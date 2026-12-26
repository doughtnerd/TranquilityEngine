// The core frame's opaque lit fragment for the basic PBR surface (ADR 0827, task F5's shader half; core-frame.md
// section 3, f1, design row F5): the colour pass (`render-core/src/passes/colour.rs`, wave 4) draws every opaque and
// cutout basic material with it into `scene_colour` (rgba16float, linear HDR, before the tone map).
//
// THE SURFACE IS THE GEOMETRY TEMPLATE'S. This module defines GEOMETRY_LIBRARY and includes `geometry.wgsl`: the same
// bindings (groups 0 to 2), the same vertex stage (`vertex_all`, `vertex_plain`, `vertex_mirrored`, whose `@invariant`
// clip position meets the geometry pass's depth) and `evaluate_surface`, so the surface (base colour, alpha and cutout,
// normal and normal map, metal, roughness, F0, F90, emissive) is evaluated by the one text both passes compile. Compose
// it with the template as an include (`render_shader::geometry::MODULE`, `SOURCE`) and a `GeometryVariant`'s defines:
// every variant the geometry pass draws has its colour twin.
//
// THE PIPELINE (the pass's, not this text's): depth test less-or-equal against the geometry pass's `depth`, no depth
// write; one colour target, `scene_colour`, no blend; the cull and front face of the geometry pass's pipeline for the
// same variant and entry point.
//
// THE LIGHTING IS BABYLON'S, so the core's `scene_colour` and Babylon's can be compared (core-frame.md section 4): the
// built-in material is Babylon 9.32.0's PBRMaterial in its metallic workflow (`src/engine/render/babylon/
// builtinMaterials.ts` 154-186 on `enginePbr.ts` 22-29), drawn by its WGSL shader (`node_modules/@babylonjs/core/
// ShadersWGSL/`). As in `geometry.wgsl`, "lightFragment 137" means line 137 of the shader text (the template string)
// of `ShadersWGSL/ShadersInclude/lightFragment.js`, "pbr.fragment 545" that of `ShadersWGSL/pbr.fragment.js`. The
// defines in force for a built-in lit material, and why:
//   METALLICWORKFLOW, LEGACY_SPECULAR_ENERGY_CONSERVATION (pbrBRDFConfiguration.js 164, 235: on by default)
//   BRDF_V_HEIGHT_CORRELATED, MS_BRDF_ENERGY_CONSERVATION (pbrBRDFConfiguration.js 159-160, 208, 213)
//   BASE_DIFFUSE_MODEL = BRDF_DIFFUSE_MODEL_EON (pbrBRDFConfiguration.js 239: 0; pbrBRDFFunctions 2), with the base
//     diffuse roughness 0 (pbrBaseMaterial.pure.js 1675: `_baseDiffuseRoughness || 0`; a built-in never sets it)
//   SPECULARAA (enginePbr.ts 37; pbrBaseMaterial.pure.js 1403)
//   ENVIRONMENTBRDF (pbrBaseMaterial.pure.js 1366-1367: the scene's BRDF texture, always made, 693)
//   SPECULARTERM while the sun's specular colour is not black (materialHelper.functions.js 887-889; the sun's specular
//     is its colour, lighting.ts 858, 868): `Lighting.sun_radiance.w`
//   USEGLTFLIGHTFALLOFF (enginePbr.ts 48): the sun's radius widens its roughness (pbrDirectLightingFunctions 19-20)
//   not REFLECTION in CM1 (the sky and image-based light are CM4's: the slot is named in `colour` below), not AMBIENT,
//   not ALPHABLEND (opaque and cutout only), no clear coat, sheen, iridescence, anisotropy or sub-surface (basic).
// `vLightingIntensity` is (1, 1, 1, 1) for a built-in material (pbrBaseMaterial.pure.js 277-299, 1677-1681: direct,
// emissive, environment and specular intensities, none set by the engine) and `vAmbientColor` is black (the scene's
// ambient colour times the material's, 1683, the material's never set): neither is written below.
//
// THE PURE FUNCTIONS (`view_direction` to `compose_colour`) are each `let` statements and one `return` over their
// parameters, calling no other function of this file or the template (builtins only), as the template's are:
// `render-shader/tests/colour_lighting.rs` evaluates each with naga's constant evaluator against oracles written in
// the test. Keep them so. `colour` (the entry point) only wires them.

#define GEOMETRY_LIBRARY
#include <geometry>

// ---------------------------------------------------------------------------------------------------------------------
// Group 3: the colour pass's lighting. Groups 0 to 2 are the template's (`render_shader::geometry::bind`: 0 the view,
// whose `eye` is the camera's position and whose matrices place the vertex; 1 the material; 2 the instances), bound as
// the geometry pass binds them. Group 3 is the last group WebGPU guarantees (maxBindGroups 4): the shadow maps (CM2)
// and the image-based light (CM4) are its later bindings.

// The lights of the view (one uniform a view; the pass writes it from the light rows, table 14, `frame/lightRows.ts`).
// 64 bytes.
struct Lighting {
    // xyz: the direction the sun's light travels, world space (Babylon's `DirectionalLight.direction`, sent as
    // `vLightData.xyz`, light.js 323 and lightFragment 43; the engine sets it to minus the sun's direction to the light,
    // lighting.ts 856), not necessarily of length 1: the shader normalises it and reads its length as Babylon does
    // (pbrDirectLightingSetupFunctions 28). w: the sun's radius, Babylon's `Light.radius` (0.00001 by default, light.js
    // 252; the engine never sets it), sent as `vLightSpecular.a` (light.js 328): it widens the roughness.
    sun_direction: vec4f,
    // rgb: the sun's radiance, its linear colour times its intensity (`vLightDiffuse.rgb`, light.js 322-325: the
    // photometric scale of a directional light is 1, light.js 717-721); black when there is no sun. w: Babylon's
    // SPECULARTERM, 1 when the sun's specular colour is not black (the engine's sun has its colour as its specular), 0
    // otherwise: with it 0 no light has a specular term, the ambient light's included.
    sun_radiance: vec4f,
    // xyz: the ambient light's direction, of length 1 (Babylon's `HemisphericLight.direction` normalised,
    // hemisphericLight.pure.js 87-88; the engine's is +Y, lighting.ts 1103). w: 0.
    ambient_direction: vec4f,
    // rgb: the ambient light's radiance, its linear colour times its intensity: the hemispheric light's sky colour
    // (`vLightDiffuse.rgb`) and its ground colour (`vLightGround`, hemisphericLight.pure.js 89), which the engine sets
    // equal (lighting.ts 1134-1136: "the same from every direction"); black when there is none. This is the
    // environment's ambient term in CM1, the constant ambient colour; the sky's and image-based light's irradiance and
    // radiance are CM4's (`colour` below). w: 0.
    ambient_radiance: vec4f,
}

@group(3) @binding(0) var<uniform> lighting: Lighting;
// Babylon's environment BRDF table (the scene's `environmentBRDFTexture`, brdfTextureTools.js 25-45): the weights of
// the height-correlated split-sum reflectance (Smith GGX), x of F90 - F0 and y of F0, so the reflectance is
// `(F90 - F0) * x + F0 * y` (pbrBRDFFunctions' `getReflectanceFromBRDFLookup`, BRDF_V_HEIGHT_CORRELATED), y being the
// directional albedo; read at (NdotV, perceptual roughness) (pbrBRDFFunctions 24). The pass binds the same table as Babylon's: decoded from its RGBD form (Babylon expands it,
// brdfTextureTools.js 45), one level, row 0 at roughness 0 (made with no Y flip, 32), sampled bilinear with clamped
// edges (32, 41-42). Only y is read in CM1 (the energy conservation of multiple scattering); x joins with CM4's
// image-based light.
@group(3) @binding(1) var environment_brdf: texture_2d<f32>;
@group(3) @binding(2) var environment_brdf_sampler: sampler;

// THE SHADOW RECEIVER'S CONTRACT (milestone CM2's seam S0a; `render_shader::colour::pack_shadows`, `shadows_offset`).
// Bindings 3 to 6 are declared and bound from S0a on; nothing reads them until task D7' replaces `let shadow = 1.0`
// in `colour` below with Babylon's cascaded receiver (`ShadersWGSL/ShadersInclude/shadowsFragmentFunctions.js`'
// `computeShadowWithCSMPCF1`, `PCF3`, `PCF5` and `computeShadowWithCSMPCSS16`; `shadowsFragment.js` for the cascade
// choice and the blend into the next). The values are the ones Babylon's `CascadedShadowGenerator.bindShadowLight`
// binds a light (`cascadedShadowGenerator.pure.js` 675-727), named as there.

// One cascaded light (400 bytes).
struct ShadowLight {
    // A cascade's light matrix (`lightMatrix{X}[i]`): world space to the cascade's clip space.
    matrices: array<mat4x4f, 4>,
    // A cascade's far split in the followed view's space (`viewFrustumZ{X}`), a lane a cascade.
    view_frustum_z: vec4f,
    // A cascade's far less near split (`frustumLengths{X}`).
    frustum_lengths: vec4f,
    // A cascade's PCSS light size correction (`lightSizeUVCorrection{X}`): cascades 0 and 1 in [0], 2 and 3 in [1].
    light_size_uv_correction: array<vec4f, 2>,
    // A cascade's PCSS depth correction (`depthCorrection{X}`).
    depth_correction: vec4f,
    // `shadowsInfo{X}`: PCF (darkness, map size, 1 / map size, frustum edge falloff); PCSS (darkness, 1 / map size,
    // light size UV ratio times map size, frustum edge falloff).
    info: vec4f,
    // x, y `depthValues{X}` (near, near + far); z `cascadeBlendFactor{X}`; w `penumbraDarkness{X}`.
    depth_values: vec4f,
    // x cascades (1 to 4), y the first layer in `shadow_cascades`, z the filter (0 PCF, 1 PCSS), w PCF's kernel (0
    // PCF1, 1 PCF3, 2 PCF5).
    params: vec4u,
    // x the light's row in the light table; y, z, w 0.
    light: vec4u,
}

// The frame's cascaded lights (1,616 bytes): `counts.x` of them, slot 0 the main light when it has cascades.
struct Shadows {
    counts: vec4u,
    lights: array<ShadowLight, 4>,
}

@group(3) @binding(3) var<uniform> shadows: Shadows;
// `shadow.cascades`: every cascaded light's cascades, a layer each (a 1x1 layer at the far plane with none).
@group(3) @binding(4) var shadow_cascades: texture_depth_2d_array;
// PCF's comparison sampler (less, linear, clamped).
@group(3) @binding(5) var shadow_compare: sampler_comparison;
// PCSS's blocker search reads the same depth through a non-filtering sampler.
@group(3) @binding(6) var shadow_depth_sampler: sampler;

// Babylon's base diffuse roughness for a built-in material (above): 0, with which the EON diffuse is Lambert's but for
// its multiple-scattering term's epsilon.
const DIFFUSE_ROUGHNESS: f32 = 0.0;

// ---------------------------------------------------------------------------------------------------------------------
// The pure functions. Epsilon (helperFunctions 2) is 0.0000001, MINIMUMVARIANCE (pbrHelperFunctions 1) 0.0005, PI and
// RECIPROCAL_PI as helperFunctions 1 writes them; `pow5(x)` (helperFunctions 65) is written out as it is there,
// `(x * x) * (x * x) * x`; `saturateEps(x)` (helperFunctions 5) is `clamp(x, Epsilon, 1)`.

// The direction from the pixel to the camera (pbrBlockNormalGeometric 1).
fn view_direction(eye: vec3f, position: vec3f) -> vec3f {
    return normalize(eye - position);
}

// NdotV (pbrBlockGeometryInfo 1: `absEps(dot(normalW, viewDirectionW))`, helperFunctions 8).
fn normal_dot_view(normal: vec3f, view_dir: vec3f) -> f32 {
    return abs(dot(normal, view_dir)) + 0.0000001;
}

// Geometric specular anti-aliasing (SPECULARAA; pbrHelperFunctions 9-11, `getAARoughnessFactors`, Kaplanyan's): from
// the shading normal's screen derivatives, x the roughness the direct lights' specular is at least (lightFragment 137
// passes it, pbrDirectLightingFunctions 65), y the widening of the average slope (pbrBlockGeometryInfo 3, read by the
// image-based light: CM4).
fn specular_aa(normal_dx: vec3f, normal_dy: vec3f) -> vec2f {
    let slope_square = max(dot(normal_dx, normal_dx), dot(normal_dy, normal_dy));
    let geometric_roughness = pow(saturate(slope_square), 0.333);
    let geometric_alpha_g = sqrt(slope_square) * 0.75;
    return vec2f(geometric_roughness, geometric_alpha_g);
}

// A directional light's L and its distance (pbrDirectLightingSetupFunctions 28: `lightDistance = length(-lightData.xyz)`,
// `L = normalize(-lightData.xyz)`): xyz L, w the distance.
fn directional_light(direction: vec3f) -> vec4f {
    return vec4f(normalize(-direction), length(-direction));
}

// A directional light's NdotL (pbrDirectLightingSetupFunctions 28: `saturateEps(dot(N, L))`).
fn directional_n_dot_l(normal: vec3f, l: vec3f) -> f32 {
    return clamp(dot(normal, l), 0.0000001, 1.0);
}

// A hemispheric light's NdotL, wrapped (pbrDirectLightingSetupFunctions 29: `saturateEps(dot(N, lightData.xyz) * 0.5 +
// 0.5)`), which both its diffuse mix and its specular term read.
fn hemispheric_n_dot_l(normal: vec3f, direction: vec3f) -> f32 {
    return clamp(dot(normal, direction) * 0.5 + 0.5, 0.0000001, 1.0);
}

// The roughness a light of `radius` at `distance` is lit at (pbrDirectLightingFunctions 18-24, USEGLTFLIGHTFALLOFF:
// `saturate(lightRadius / lightDistance + roughness)`; lightFragment 100 for the sun; a hemispheric light keeps the
// surface's, lightFragment 96).
fn light_roughness(roughness: f32, radius: f32, distance: f32) -> f32 {
    return saturate(radius / distance + roughness);
}

// One light's specular term (lightFragment 129 and 137; pbrDirectLightingFunctions 65-75, `computeSpecularLighting`,
// attenuation 1 for the sun and the hemispheric light, lightFragment 93): Schlick's Fresnel at VdotH between F0 and F90
// (pbrBRDFFunctions 61-62; H and VdotH, pbrDirectLightingSetupFunctions 28 and 31), the GGX distribution
// (pbrBRDFFunctions 98-99) and the height-correlated Smith visibility (pbrBRDFFunctions 112, not MOBILE) at the average
// slope (pbrHelperFunctions 6-7) of the light's roughness or the anti-aliasing roughness, whichever is larger; times
// NdotL and the light's colour (its diffuse colour: lightFragment 137 passes `diffuse{X}.rgb`).
fn specular_lighting(normal: vec3f, view_dir: vec3f, l: vec3f, n_dot_l: f32, n_dot_v: f32, roughness: f32, aa_roughness: f32, f0: vec3f, f90: vec3f, colour: vec3f) -> vec3f {
    let h = normalize(view_dir + l);
    let v_dot_h = saturate(dot(view_dir, h));
    let grazing = 1.0 - v_dot_h;
    let grazing_squared = grazing * grazing;
    let fresnel = f0 + (f90 - f0) * (grazing_squared * grazing_squared * grazing);
    let n_dot_h = clamp(dot(normal, h), 0.0000001, 1.0);
    let lit_roughness = max(roughness, aa_roughness);
    let alpha_g = lit_roughness * lit_roughness + 0.0005;
    let a2 = alpha_g * alpha_g;
    let d = n_dot_h * n_dot_h * (a2 - 1.0) + 1.0;
    let distribution = a2 / (3.1415926535897932384626433832795 * d * d);
    let ggx_v = n_dot_l * sqrt(n_dot_v * (n_dot_v - a2 * n_dot_v) + a2);
    let ggx_l = n_dot_v * sqrt(n_dot_l * (n_dot_l - a2 * n_dot_l) + a2);
    let visibility = 0.5 / (ggx_v + ggx_l);
    return fresnel * distribution * visibility * n_dot_l * colour;
}

// A directional light's diffuse term (lightFragment 120; pbrDirectLightingFunctions 29-37, `computeDiffuseLighting`,
// BRDF_DIFFUSE_MODEL_EON, attenuation 1): Babylon's energy-preserving Oren-Nayar (pbrBRDFFunctions 147-164,
// `diffuseBRDF_EON`, its `E_FON_approx`, 147-150, written out for both directions with its 2x2 matrix product expanded,
// column by column) of the
// diffuse albedo clamped to [0.1, 1], divided by that albedo again (the albedo multiplies later, pbrBlockFinalUnlitComponents
// 1), times NdotL and the light's colour. `albedo` is the legacy-conserved diffuse albedo (pbrBlockReflectivity 93,
// `Surface.albedo`), `l_dot_v` the light's `dot(L, V)` (pbrDirectLightingSetupFunctions 28).
fn diffuse_lighting(albedo: vec3f, diffuse_roughness: f32, n_dot_l: f32, n_dot_v: f32, l_dot_v: f32, colour: vec3f) -> vec3f {
    let rho = clamp(albedo, vec3f(0.1), vec3f(1.0));
    let sigma = diffuse_roughness;
    let constant1 = 0.5 - 2.0 / (3.0 * 3.1415926535897932384626433832795);
    let constant2 = 2.0 / 3.0 - 28.0 / (15.0 * 3.1415926535897932384626433832795);
    let s = l_dot_v - n_dot_l * n_dot_v;
    let s_over_t = select(s, s / max(n_dot_l, n_dot_v), s > 0.0);
    let af = 1.0 / (1.0 + constant1 * sigma);
    let f_ss = (rho * 0.3183098861837907) * af * (1.0 + sigma * s_over_t);
    let comp_o = 1.0 - n_dot_v;
    let comp_o2 = comp_o * comp_o;
    let g_o = (0.0571085289 * comp_o + 0.491881867 * comp_o2) * 1.0 + (-0.332181442 * comp_o + 0.0714429953 * comp_o2) * comp_o2;
    let ef_o = (1.0 + sigma * g_o) / (1.0 + constant1 * sigma);
    let comp_i = 1.0 - n_dot_l;
    let comp_i2 = comp_i * comp_i;
    let g_i = (0.0571085289 * comp_i + 0.491881867 * comp_i2) * 1.0 + (-0.332181442 * comp_i + 0.0714429953 * comp_i2) * comp_i2;
    let ef_i = (1.0 + sigma * g_i) / (1.0 + constant1 * sigma);
    let avg_ef = af * (1.0 + constant2 * sigma);
    let rho_ms = (rho * rho) * avg_ef / (vec3f(1.0) - rho * (1.0 - avg_ef));
    let f_ms = (rho_ms * 0.3183098861837907) * max(1.0e-7, 1.0 - ef_o) * max(1.0e-7, 1.0 - ef_i) / max(1.0e-7, 1.0 - avg_ef);
    let term = (f_ss + f_ms) / rho;
    return term * n_dot_l * colour;
}

// A hemispheric light's diffuse term (lightFragment 110; pbrDirectLightingFunctions 25: `mix(groundColor, lightColor,
// NdotL)` at the wrapped NdotL, `mix` written as WGSL defines it, `a * (1 - t) + b * t`). With the engine's equal sky
// and ground colours it is the constant ambient colour.
fn hemispheric_diffuse(sky: vec3f, ground: vec3f, n_dot_l: f32) -> vec3f {
    return ground * (1.0 - n_dot_l) + sky * n_dot_l;
}

// The energy conservation of multiple scattering (MS_BRDF_ENERGY_CONSERVATION; pbrBlockFinalLitComponents 4,
// pbrBRDFFunctions 12: `1 + F0 * (1 / environmentBrdf.y - 1)`), of the coloured F0 (`clearcoatOut.specularEnvironmentR0`,
// which is `colorReflectanceF0` without a clear coat, pbr.fragment 422, pbrBlockReflectance0 1).
fn energy_conservation(f0: vec3f, brdf_bias: f32) -> vec3f {
    return 1.0 + f0 * (1.0 / brdf_bias - 1.0);
}

// The final colour (pbrBlockFinalUnlitComponents 1 and 8, pbrBlockFinalLitComponents 51 and 53,
// pbrBlockFinalColorComposition 1-30, 40 and 42): the lights' diffuse sum times the diffuse albedo, the lights' specular
// sum times the energy conservation (each floored at 0, the intensities 1, the ambient occlusion 1 without a map), the
// ambient colour term 0 (above), then the emissive added and the whole floored at 0.
fn compose_colour(diffuse_base: vec3f, specular_base: vec3f, albedo: vec3f, energy: vec3f, emissive: vec3f) -> vec3f {
    let final_diffuse = max(diffuse_base * albedo, vec3f(0.0));
    let final_specular = max(specular_base, vec3f(0.0)) * energy;
    return max(final_specular + final_diffuse + emissive, vec3f(0.0));
}

// ---------------------------------------------------------------------------------------------------------------------
// The fragment stage.

// The lit colour of the pixel, linear HDR, alpha the surface's (1 for an opaque surface and a kept cutout pixel). A
// cutout's pixel that fails its test is discarded by `evaluate_surface`.
@fragment
fn colour(in: VertexOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
    let surface = evaluate_surface(in, front);
    let n = surface.normal;
    let v = view_direction(view.eye.xyz, in.world_position);
    let n_dot_v = normal_dot_view(n, v);
    // `getAARoughnessFactors(normalW)` (pbrBlockGeometryInfo 1): the final shading normal's derivatives.
    let aa = specular_aa(dpdx(n), dpdy(n));
    // `getBRDFLookup(NdotV, roughness)` (pbrBlockGeometryInfo 6), the perceptual roughness (pbrBlockReflectivity 156).
    // One level, so the explicit level is the implicit one's value.
    let brdf = textureSampleLevel(environment_brdf, environment_brdf_sampler, vec2f(n_dot_v, surface.roughness), 0.0);
    let specular_on = lighting.sun_radiance.w;

    // The sun (lightFragment 43-137, DIRLIGHT).
    let sun = directional_light(lighting.sun_direction.xyz);
    let sun_n_dot_l = directional_n_dot_l(n, sun.xyz);
    let sun_roughness = light_roughness(surface.roughness, lighting.sun_direction.w, sun.w);
    let sun_diffuse = diffuse_lighting(surface.albedo, DIFFUSE_ROUGHNESS, sun_n_dot_l, n_dot_v, dot(sun.xyz, v), lighting.sun_radiance.rgb);
    let sun_specular = specular_lighting(n, v, sun.xyz, sun_n_dot_l, n_dot_v, sun_roughness, aa.x, surface.f0, surface.f90, lighting.sun_radiance.rgb);
    // The sun's shadow (lightFragment 340: 1 for a light without a shadow generator). The slot of CM2's cascades:
    // task D7' reads `shadows` (group 3, bindings 3 to 6, above) here.
    let shadow = 1.0;

    // The ambient light (lightFragment 41-137, HEMILIGHT): its diffuse mix and, with the specular term on, its specular
    // lobe about its direction, as Babylon draws the engine's ambient Light.
    let ambient = normalize(lighting.ambient_direction.xyz);
    let ambient_n_dot_l = hemispheric_n_dot_l(n, lighting.ambient_direction.xyz);
    let ambient_diffuse = hemispheric_diffuse(lighting.ambient_radiance.rgb, lighting.ambient_radiance.rgb, ambient_n_dot_l);
    let ambient_specular = specular_lighting(n, v, ambient, ambient_n_dot_l, n_dot_v, surface.roughness, aa.x, surface.f0, surface.f90, lighting.ambient_radiance.rgb);

    // The sums (lightFragment 370 and 376).
    let diffuse_base = sun_diffuse * shadow + ambient_diffuse;
    let specular_base = (sun_specular * shadow + ambient_specular) * specular_on;
    // The environment's irradiance and radiance (REFLECTION: pbrBlockFinalLitComponents 17-49 and 59-67), the sky and
    // the image-based light, are CM4's slots: none in CM1.
    let energy = energy_conservation(surface.f0, brdf.y);
    let lit = compose_colour(diffuse_base, specular_base, surface.albedo, energy, surface.emissive);
    return vec4f(lit, surface.alpha);
}
