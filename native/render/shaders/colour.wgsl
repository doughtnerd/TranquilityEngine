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
//     is its colour, lighting.ts 858, 868): `LIGHTING_SPECULAR`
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

// One directional light (48 bytes).
struct Sun {
    // xyz: the direction the light travels, world space (Babylon's `DirectionalLight.direction`, sent as
    // `vLightData.xyz`, light.js 323 and lightFragment 43; the engine sets it to minus the light's direction to it,
    // lighting.ts 856), not necessarily of length 1: the shader normalises it and reads its length as Babylon does
    // (pbrDirectLightingSetupFunctions 28). w: the light's radius, Babylon's `Light.radius` (0.00001 by default,
    // light.js 252; the engine never sets it), sent as `vLightSpecular.a` (light.js 328): it widens the roughness.
    direction: vec4f,
    // rgb: the light's radiance, its linear colour times its intensity (`vLightDiffuse.rgb`, light.js 322-325: the
    // photometric scale of a directional light is 1, light.js 717-721). w: 0.
    radiance: vec4f,
    // x: its row in the light table (0: the default rig's). y: its slot in `shadows` plus one, 0 with no map
    // (`render_shader::lighting::sun_shadow_of`): whose shadow `sun_shadow` reads. z: the layers it lights. w: 0.
    which: vec4u,
}

// What the view is lit by (one row a view, at a dynamic offset). `render_shader::lighting::LightingRow` is the same
// struct and says what each member is; an input a frame has not is told by a clear flag, a count of 0 or a layer of -1.
struct Lighting {
    suns: array<Sun, 4>,
    // xyz: the ambient light's direction, of length 1 (Babylon's `HemisphericLight.direction` normalised,
    // hemisphericLight.pure.js 87-88; the engine's is +Y, lighting.ts 1103).
    ambient_direction: vec4f,
    // rgb: the ambient light's radiance, its linear colour times its intensity: the hemispheric light's sky colour
    // (`vLightDiffuse.rgb`) and its ground colour (`vLightGround`, hemisphericLight.pure.js 89), which the engine sets
    // equal (lighting.ts 1134-1136: "the same from every direction"); black when there is none.
    ambient_radiance: vec4f,
    // x `LIGHTING_*` bits, y the suns, z the view's local lights, w the view's row.
    counts: vec4u,
    clusters: vec4u,
    cluster_refs: vec4u,
    cluster_scale: vec4f,
    environment: vec4f,
    irradiance: array<vec4f, 9>,
    captures: vec4u,
    capture_first: vec4u,
    fog_colour: vec4f,
    fog: vec4f,
    height_fog: vec4f,
    height_fog_colour: vec4f,
    fog_light: vec4f,
    froxels: vec4f,
    screen_shadow: vec4i,
    screen_indirect: vec4i,
    screen_other: vec4i,
    rect: vec4f,
}

// Babylon's SPECULARTERM: a light's specular colour is not black. With it clear no light has a specular term, the
// ambient light's included.
const LIGHTING_SPECULAR: u32 = 1u;

@group(3) @binding(0) var<uniform> lighting: Lighting;
// Babylon's environment BRDF table (the scene's `environmentBRDFTexture`, brdfTextureTools.js 25-45): the weights of
// the height-correlated split-sum reflectance (Smith GGX), x of F90 - F0 and y of F0, so the reflectance is
// `(F90 - F0) * x + F0 * y` (pbrBRDFFunctions' `getReflectanceFromBRDFLookup`, BRDF_V_HEIGHT_CORRELATED), y being the
// directional albedo; read at (NdotV, perceptual roughness) (pbrBRDFFunctions 24). The pass binds the same table as Babylon's: decoded from its RGBD form (Babylon expands it,
// brdfTextureTools.js 45), one level, row 0 at roughness 0 (made with no Y flip, 32), sampled bilinear with clamped
// edges (32, 41-42). Only y is read in CM1 (the energy conservation of multiple scattering); x joins with CM4's
// image-based light.
@group(3) @binding(1) var lighting_luts: texture_2d<f32>;
// Trilinear, clamped: what every float texture of the group is read with.
@group(3) @binding(2) var linear_clamp: sampler;

// THE SHADOW RECEIVER (milestone CM2; seam S0a's contract, `render_shader::colour::pack_shadows`, `shadows_offset`;
// task D7' reads it: `sun_shadow` below). The values are the ones Babylon's `CascadedShadowGenerator.bindShadowLight`
// binds a light (`cascadedShadowGenerator.pure.js` 671-727), named as there; the lookup is Babylon's cascaded receiver,
// see "The sun's shadow" below.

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
    // x the light's row in the light table; y 1 for a plain map (one row, `matrices[0]`, layer `params.y`: "A plain
    // directional map" below), 0 for cascades; z, w 0.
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
// The rest of the frame's group (`layouts.md` section 27; `render_shader::lighting::bind` says what each holds, and
// what is bound where a frame has none).
@group(3) @binding(7) var<storage, read> lights: array<vec4u>;
@group(3) @binding(8) var<storage, read> clusters: array<u32>;
@group(3) @binding(9) var<storage, read> light_shadows: array<vec4u>;
@group(3) @binding(10) var<storage, read> captures: array<vec4u>;
@group(3) @binding(11) var spot_shadows: texture_depth_2d_array;
@group(3) @binding(12) var point_shadows: texture_depth_cube_array;
@group(3) @binding(13) var sky_cube: texture_cube<f32>;
@group(3) @binding(14) var capture_cubes: texture_cube_array<f32>;
@group(3) @binding(15) var light_atlas: texture_2d_array<f32>;
@group(3) @binding(16) var screen_light: texture_2d_array<f32>;
@group(3) @binding(17) var screen_bits: texture_2d_array<u32>;
@group(3) @binding(18) var froxels: texture_3d<f32>;
@group(3) @binding(19) var irradiance_volume: texture_3d<f32>;

// `ShadowLight.params.z` of a light filtered with PCSS (`shadow_filter`: 0 PCF, 1 PCSS).
const SHADOW_FILTER_PCSS: u32 = 1u;
// Babylon's largest depth below 1 (shadowsFragmentFunctions 109).
const GREATEST_LESS_THAN_ONE: f32 = 0.99999994;
// Babylon's Poisson discs (shadowsFragmentFunctions 143-273), z 0 as there. `PoissonSamplers32` is declared there with
// 64 entries of which the last 32 are zero; no call reads past its 32nd (PCSS16 and PCSS32 tap at most 32 of it, and
// every blocker search at most 32), so it is written here with its 32.
const POISSON_32: array<vec3f, 32> = array<vec3f, 32>(
    vec3f(0.06407013, 0.05409927, 0.0), vec3f(0.7366577, 0.5789394, 0.0), vec3f(-0.6270542, -0.5320278, 0.0),
    vec3f(-0.4096107, 0.8411095, 0.0), vec3f(0.6849564, -0.4990818, 0.0), vec3f(-0.874181, -0.04579735, 0.0),
    vec3f(0.9989998, 0.0009880066, 0.0), vec3f(-0.004920578, -0.9151649, 0.0), vec3f(0.1805763, 0.9747483, 0.0),
    vec3f(-0.2138451, 0.2635818, 0.0), vec3f(0.109845, 0.3884785, 0.0), vec3f(0.06876755, -0.3581074, 0.0),
    vec3f(0.374073, -0.7661266, 0.0), vec3f(0.3079132, -0.1216763, 0.0), vec3f(-0.3794335, -0.8271583, 0.0),
    vec3f(-0.203878, -0.07715034, 0.0), vec3f(0.5912697, 0.1469799, 0.0), vec3f(-0.88069, 0.3031784, 0.0),
    vec3f(0.5040108, 0.8283722, 0.0), vec3f(-0.5844124, 0.5494877, 0.0), vec3f(0.6017799, -0.1726654, 0.0),
    vec3f(-0.5554981, 0.1559997, 0.0), vec3f(-0.3016369, -0.3900928, 0.0), vec3f(-0.5550632, -0.1723762, 0.0),
    vec3f(0.925029, 0.2995041, 0.0), vec3f(-0.2473137, 0.5538505, 0.0), vec3f(0.9183037, -0.2862392, 0.0),
    vec3f(0.2469421, 0.6718712, 0.0), vec3f(0.3916397, -0.4328209, 0.0), vec3f(-0.03576927, -0.6220032, 0.0),
    vec3f(-0.04661255, 0.7995201, 0.0), vec3f(0.4402924, 0.3640312, 0.0),
);
const POISSON_64: array<vec3f, 64> = array<vec3f, 64>(
    vec3f(-0.613392, 0.617481, 0.0), vec3f(0.170019, -0.040254, 0.0), vec3f(-0.299417, 0.791925, 0.0),
    vec3f(0.645680, 0.493210, 0.0), vec3f(-0.651784, 0.717887, 0.0), vec3f(0.421003, 0.027070, 0.0),
    vec3f(-0.817194, -0.271096, 0.0), vec3f(-0.705374, -0.668203, 0.0), vec3f(0.977050, -0.108615, 0.0),
    vec3f(0.063326, 0.142369, 0.0), vec3f(0.203528, 0.214331, 0.0), vec3f(-0.667531, 0.326090, 0.0),
    vec3f(-0.098422, -0.295755, 0.0), vec3f(-0.885922, 0.215369, 0.0), vec3f(0.566637, 0.605213, 0.0),
    vec3f(0.039766, -0.396100, 0.0), vec3f(0.751946, 0.453352, 0.0), vec3f(0.078707, -0.715323, 0.0),
    vec3f(-0.075838, -0.529344, 0.0), vec3f(0.724479, -0.580798, 0.0), vec3f(0.222999, -0.215125, 0.0),
    vec3f(-0.467574, -0.405438, 0.0), vec3f(-0.248268, -0.814753, 0.0), vec3f(0.354411, -0.887570, 0.0),
    vec3f(0.175817, 0.382366, 0.0), vec3f(0.487472, -0.063082, 0.0), vec3f(-0.084078, 0.898312, 0.0),
    vec3f(0.488876, -0.783441, 0.0), vec3f(0.470016, 0.217933, 0.0), vec3f(-0.696890, -0.549791, 0.0),
    vec3f(-0.149693, 0.605762, 0.0), vec3f(0.034211, 0.979980, 0.0), vec3f(0.503098, -0.308878, 0.0),
    vec3f(-0.016205, -0.872921, 0.0), vec3f(0.385784, -0.393902, 0.0), vec3f(-0.146886, -0.859249, 0.0),
    vec3f(0.643361, 0.164098, 0.0), vec3f(0.634388, -0.049471, 0.0), vec3f(-0.688894, 0.007843, 0.0),
    vec3f(0.464034, -0.188818, 0.0), vec3f(-0.440840, 0.137486, 0.0), vec3f(0.364483, 0.511704, 0.0),
    vec3f(0.034028, 0.325968, 0.0), vec3f(0.099094, -0.308023, 0.0), vec3f(0.693960, -0.366253, 0.0),
    vec3f(0.678884, -0.204688, 0.0), vec3f(0.001801, 0.780328, 0.0), vec3f(0.145177, -0.898984, 0.0),
    vec3f(0.062655, -0.611866, 0.0), vec3f(0.315226, -0.604297, 0.0), vec3f(-0.780145, 0.486251, 0.0),
    vec3f(-0.371868, 0.882138, 0.0), vec3f(0.200476, 0.494430, 0.0), vec3f(-0.494552, -0.711051, 0.0),
    vec3f(0.612476, 0.705252, 0.0), vec3f(-0.578845, -0.768792, 0.0), vec3f(-0.772454, -0.090976, 0.0),
    vec3f(0.504440, 0.372295, 0.0), vec3f(0.155736, 0.065157, 0.0), vec3f(0.391522, 0.849605, 0.0),
    vec3f(-0.620106, -0.328104, 0.0), vec3f(0.789239, -0.419965, 0.0), vec3f(-0.545396, 0.538133, 0.0),
    vec3f(-0.178564, -0.596057, 0.0),
);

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
// ambient colour term 0 (above), then the emissive added and the whole floored at 0. Bounded by the largest half
// float, 65504, too: past it `scene_colour` (rgba16float) would hold +Inf, which every later pass that weighs texels
// would spread (Babylon writes it: ruling R107).
fn compose_colour(diffuse_base: vec3f, specular_base: vec3f, albedo: vec3f, energy: vec3f, emissive: vec3f) -> vec3f {
    let final_diffuse = max(diffuse_base * albedo, vec3f(0.0));
    let final_specular = max(specular_base, vec3f(0.0)) * energy;
    return min(max(final_specular + final_diffuse + emissive, vec3f(0.0)), vec3f(65504.0));
}

// The cascade a pixel reads and the weight of that cascade's shadow against the next one's (lightFragment 226-243 and
// 266-267, as the engine's cascaded lights compile it): `SHADOWCSMUSESHADOWMAXZ` (cascadedShadowGenerator.pure.js
// 658-659: the generator's `shadowMaxZ`, the tier's shadow distance, `lighting.ts` 593, is at most the camera's far
// plane), not `SHADOWCSM_RIGHTHANDED` (the engine's views are left-handed, +Z forward), blended unless the blend factor
// is Babylon's "no blend" (`SHADOWCSMNOBLEND`, 661-662, where it binds 10,000: `diffRatio` is then never below 1, so
// the branch below is the same without the define). Babylon's loop takes the first cascade whose far split is at or
// beyond the view depth (`diff = viewFrustumZ[i] - z >= 0`): the selects below are that loop, nearest first, unrolled
// over the light's `count` cascades. x: the cascade, -1 for none (past the last split: Babylon leaves the light
// unshadowed); y: the cascade's own share, `diffRatio` where Babylon blends into the next cascade
// (`mix(nextShadow, shadow, diffRatio)`) and 1 where it does not (the last cascade, or `diffRatio >= 1`). `view_z` is
// `vPositionFromCamera.z` (shadowsVertex 6-10: the view matrix times the world position).
fn cascade_choice(view_z: f32, splits: vec4f, lengths: vec4f, count: u32, blend_factor: f32) -> vec2f {
    let diff = splits - vec4f(view_z);
    let i3 = select(-1, 3, (count > 3u) && (diff.w >= 0.0));
    let i2 = select(i3, 2, (count > 2u) && (diff.z >= 0.0));
    let i1 = select(i2, 1, (count > 1u) && (diff.y >= 0.0));
    let index = select(i1, 0, (count > 0u) && (diff.x >= 0.0));
    let pick = vec4f(f32(index == 0), f32(index == 1), f32(index == 2), f32(index == 3));
    let chosen_diff = dot(diff, pick);
    let chosen_length = select(1.0, dot(lengths, pick), index >= 0);
    let ratio = clamp(chosen_diff / chosen_length, 0.0, 1.0) * blend_factor;
    let blends = (index >= 0) && (index < i32(count) - 1) && (ratio < 1.0);
    return vec2f(f32(index), select(1.0, ratio, blends));
}

// Babylon's fade of a shadow towards the edge of the cascade's frustum (shadowsFragmentFunctions 9-10,
// `computeFallOff`): `frustum_edge_falloff` is `shadowsInfo.w`, 0 for every light of the engine's (no fade).
fn shadow_fall_off(value: f32, clip: vec2f, frustum_edge_falloff: f32) -> f32 {
    let mask = smoothstep(1.0 - frustum_edge_falloff, 1.00000012, clamp(dot(clip, clip), 0.0, 1.0));
    return mix(value, 1.0, mask);
}

// Babylon's pseudo-random number of a seed (helperFunctions 74, `getRand`), which turns PCSS's Poisson disc.
fn shadow_rand(seed: vec2f) -> f32 {
    return fract(sin(dot(seed.xy, vec2f(12.9898, 78.233))) * 43758.5453);
}

// ---------------------------------------------------------------------------------------------------------------------
// The sun's shadow: Babylon's cascaded receiver (lightFragment 222-290 with SHADOWCSM, the functions of
// shadowsFragmentFunctions 101-294), ported line for line, constants kept. What differs, and why it changes no value:
// - the light-space positions are worked out here from the interpolated world position, where Babylon interpolates
//   `vPositionFromLight` and `vDepthMetric` from the vertex stage (shadowsVertex 11-40): both are affine in the world
//   position (a cascade's matrix is orthographic, w 1), so they differ by rounding only;
// - every lookup reads level 0 explicitly (`textureSampleCompareLevel`, `textureSampleLevel`) where Babylon's CSM
//   functions call `textureSampleCompare` and `textureSample` with `DISABLE_UNIFORMITY_ANALYSIS`: the cascades have
//   one level, so the implicit level is level 0, and the explicit form is valid in the per-pixel cascade's branch;
// - PCSS's blocker search reads `shadow_cascades` through the non-filtering sampler where Babylon binds the map a
//   second time as a float texture (`depthTexture`): the same texels, nearest;
// - no depth bias and no normal bias here: Babylon applies both where the map is drawn (the shadow map shader's
//   `biasAndScaleSM` and normal offset; the cascade pass's `caster.wgsl` 69-83 and 175), none at the lookup;
// - `IS_NDC_HALF_ZRANGE` (WebGPU's, abstractEngine.pure.js 153): `getZInClip` is the clip space z.
// Which filter and kernel (lightFragment 244-261): PCF where `params.z` is PCF (`SHADOWPCF`), PCSS where it is PCSS
// (`SHADOWPCSS`: the light's filter is PCSS and the tier has soft shadows, `lightRules.ts`' `shadowFilterFor`, the
// receiver's `pcss`); `params.w` the quality (shadowGenerator.js 1361-1378 from `filteringQuality`, which
// `shadowPasses.ts` 474 sets: PCSS medium, PCF from the light's softness): 0 `SHADOWLOWQUALITY` (PCF1, PCSS16), 1
// `SHADOWMEDIUMQUALITY` (PCF3, PCSS32), else high (PCF5, PCSS64). Both are uniform, so a frame's branch is uniform.

// `computeShadowWithCSMPCF1` (shadowsFragmentFunctions 111-112).
fn csm_pcf1(layer: i32, position_from_light: vec4f, darkness: f32, frustum_edge_falloff: f32) -> f32 {
    let clip_space = position_from_light.xyz / position_from_light.w;
    var uv_depth = vec3f(0.5 * clip_space.xyz + vec3f(0.5));
    uv_depth.z = clamp(clip_space.z, 0.0, GREATEST_LESS_THAN_ONE);
    var shadow = textureSampleCompareLevel(shadow_cascades, shadow_compare, uv_depth.xy, layer, uv_depth.z);
    shadow = mix(darkness, 1.0, shadow);
    return shadow_fall_off(shadow, clip_space.xy, frustum_edge_falloff);
}

// `computeShadowWithCSMPCF3` (shadowsFragmentFunctions 113-119): four bilinear comparisons weighted to a 3x3 tent.
fn csm_pcf3(layer: i32, position_from_light: vec4f, size_and_inverse: vec2f, darkness: f32, frustum_edge_falloff: f32) -> f32 {
    let clip_space = position_from_light.xyz / position_from_light.w;
    var uv_depth = vec3f(0.5 * clip_space.xyz + vec3f(0.5));
    uv_depth.z = clamp(clip_space.z, 0.0, GREATEST_LESS_THAN_ONE);
    var uv = uv_depth.xy * size_and_inverse.x;
    uv += 0.5;
    let st = fract(uv);
    var base_uv = floor(uv) - 0.5;
    base_uv *= size_and_inverse.y;
    let uvw0 = 3.0 - 2.0 * st;
    let uvw1 = 1.0 + 2.0 * st;
    let u = vec2f((2.0 - st.x) / uvw0.x - 1.0, st.x / uvw1.x + 1.0) * size_and_inverse.y;
    let v = vec2f((2.0 - st.y) / uvw0.y - 1.0, st.y / uvw1.y + 1.0) * size_and_inverse.y;
    var shadow = 0.0;
    shadow += uvw0.x * uvw0.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[0], v[0]), layer, uv_depth.z);
    shadow += uvw1.x * uvw0.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[1], v[0]), layer, uv_depth.z);
    shadow += uvw0.x * uvw1.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[0], v[1]), layer, uv_depth.z);
    shadow += uvw1.x * uvw1.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[1], v[1]), layer, uv_depth.z);
    shadow = shadow / 16.0;
    shadow = mix(darkness, 1.0, shadow);
    return shadow_fall_off(shadow, clip_space.xy, frustum_edge_falloff);
}

// `computeShadowWithCSMPCF5` (shadowsFragmentFunctions 120-126): nine bilinear comparisons weighted to a 5x5 tent.
fn csm_pcf5(layer: i32, position_from_light: vec4f, size_and_inverse: vec2f, darkness: f32, frustum_edge_falloff: f32) -> f32 {
    let clip_space = position_from_light.xyz / position_from_light.w;
    var uv_depth = vec3f(0.5 * clip_space.xyz + vec3f(0.5));
    uv_depth.z = clamp(clip_space.z, 0.0, GREATEST_LESS_THAN_ONE);
    var uv = uv_depth.xy * size_and_inverse.x;
    uv += 0.5;
    let st = fract(uv);
    var base_uv = floor(uv) - 0.5;
    base_uv *= size_and_inverse.y;
    let uvw0 = 4.0 - 3.0 * st;
    let uvw1 = vec2f(7.0);
    let uvw2 = 1.0 + 3.0 * st;
    let u = vec3f((3.0 - 2.0 * st.x) / uvw0.x - 2.0, (3.0 + st.x) / uvw1.x, st.x / uvw2.x + 2.0) * size_and_inverse.y;
    let v = vec3f((3.0 - 2.0 * st.y) / uvw0.y - 2.0, (3.0 + st.y) / uvw1.y, st.y / uvw2.y + 2.0) * size_and_inverse.y;
    var shadow = 0.0;
    shadow += uvw0.x * uvw0.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[0], v[0]), layer, uv_depth.z);
    shadow += uvw1.x * uvw0.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[1], v[0]), layer, uv_depth.z);
    shadow += uvw2.x * uvw0.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[2], v[0]), layer, uv_depth.z);
    shadow += uvw0.x * uvw1.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[0], v[1]), layer, uv_depth.z);
    shadow += uvw1.x * uvw1.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[1], v[1]), layer, uv_depth.z);
    shadow += uvw2.x * uvw1.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[2], v[1]), layer, uv_depth.z);
    shadow += uvw0.x * uvw2.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[0], v[2]), layer, uv_depth.z);
    shadow += uvw1.x * uvw2.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[1], v[2]), layer, uv_depth.z);
    shadow += uvw2.x * uvw2.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[2], v[2]), layer, uv_depth.z);
    shadow = shadow / 144.0;
    shadow = mix(darkness, 1.0, shadow);
    return shadow_fall_off(shadow, clip_space.xy, frustum_edge_falloff);
}

// `computeShadowWithCSMPCSS` (shadowsFragmentFunctions 273-276), with the tap counts and disc of PCSS16 (16, 16,
// `PoissonSamplers32`), PCSS32 (16, 32, `PoissonSamplers32`) or PCSS64 (32, 64, `PoissonSamplers64`: `disc_64`),
// 289-294. The blocker search reads `PoissonSamplers32` whatever the disc, as Babylon's does.
fn csm_pcss(layer: i32, position_from_light: vec4f, depth_metric: f32, map_size_inverse: f32, light_size_uv: f32, darkness: f32, frustum_edge_falloff: f32, search_tap_count: i32, pcf_tap_count: i32, disc_64: bool, light_size_uv_correction: vec2f, depth_correction: f32, penumbra_darkness: f32) -> f32 {
    let clip_space = position_from_light.xyz / position_from_light.w;
    var uv_depth = vec3f(0.5 * clip_space.xyz + vec3f(0.5));
    uv_depth.z = clamp(clip_space.z, 0.0, GREATEST_LESS_THAN_ONE);
    let uv_depth_layer = vec4f(uv_depth.x, uv_depth.y, f32(layer), uv_depth.z);
    var blocker_depth = 0.0;
    var sum_blocker_depth = 0.0;
    var num_blocker = 0.0;
    for (var i: i32 = 0; i < search_tap_count; i++) {
        blocker_depth = textureSampleLevel(shadow_cascades, shadow_depth_sampler, uv_depth.xy + (light_size_uv * light_size_uv_correction * map_size_inverse * POISSON_32[i].xy), layer, 0);
        num_blocker += select(0.0, 1.0, blocker_depth < depth_metric);
        sum_blocker_depth += select(0.0, blocker_depth, blocker_depth < depth_metric);
    }
    let avg_blocker_depth = sum_blocker_depth / num_blocker;
    let aa_offset = map_size_inverse * 10.0;
    let penumbra_ratio = ((depth_metric - avg_blocker_depth) * depth_correction + aa_offset);
    let filter_radius = vec4f(penumbra_ratio * light_size_uv * light_size_uv_correction * map_size_inverse, 0.0, 0.0);
    let random = shadow_rand(position_from_light.xy);
    let rotation_angle = random * 3.1415926;
    let rotation_vector = vec2f(cos(rotation_angle), sin(rotation_angle));
    var shadow = 0.0;
    for (var i: i32 = 0; i < pcf_tap_count; i++) {
        var offset = vec4f(select(POISSON_32[min(i, 31)], POISSON_64[i], disc_64), 0.0);
        offset = vec4f(offset.x * rotation_vector.x - offset.y * rotation_vector.y, offset.y * rotation_vector.x + offset.x * rotation_vector.y, 0.0, 0.0);
        let coords = uv_depth_layer + offset * filter_radius;
        shadow += textureSampleCompareLevel(shadow_cascades, shadow_compare, coords.xy, i32(coords.z), coords.w);
    }
    shadow /= f32(pcf_tap_count);
    shadow = mix(shadow, 1.0, min((depth_metric - avg_blocker_depth) * depth_correction * penumbra_darkness, 1.0));
    shadow = mix(darkness, 1.0, shadow);
    return select(shadow_fall_off(shadow, clip_space.xy, frustum_edge_falloff), 1.0, num_blocker < 1.0);
}

// One cascade's shadow of light `slot` at `world` (lightFragment 244-261 for `index{X}`): its light-space position
// (`lightMatrix{X}[i] * worldPos`) and depth metric (shadowsVertex 12-16, not USE_REVERSE_DEPTHBUFFER:
// `(z + depthValues.x) / depthValues.y`), the filter and kernel of the light (above), `shadowsInfo` and the PCSS
// corrections of the cascade as Babylon passes them.
fn cascade_shadow(slot: u32, cascade: i32, world: vec4f) -> f32 {
    let position_from_light = shadows.lights[slot].matrices[cascade] * world;
    let depth_values = shadows.lights[slot].depth_values;
    let depth_metric = (position_from_light.z + depth_values.x) / depth_values.y;
    let info = shadows.lights[slot].info;
    let params = shadows.lights[slot].params;
    let layer = i32(params.y) + cascade;
    if (params.z == SHADOW_FILTER_PCSS) {
        let pair = shadows.lights[slot].light_size_uv_correction[cascade / 2];
        let correction = select(pair.xy, pair.zw, (cascade & 1) == 1);
        let depth_correction = shadows.lights[slot].depth_correction[cascade];
        let penumbra = depth_values.w;
        if (params.w == 0u) {
            return csm_pcss(layer, position_from_light, depth_metric, info.y, info.z, info.x, info.w, 16, 16, false, correction, depth_correction, penumbra);
        }
        if (params.w == 1u) {
            return csm_pcss(layer, position_from_light, depth_metric, info.y, info.z, info.x, info.w, 16, 32, false, correction, depth_correction, penumbra);
        }
        return csm_pcss(layer, position_from_light, depth_metric, info.y, info.z, info.x, info.w, 32, 64, true, correction, depth_correction, penumbra);
    }
    if (params.w == 0u) {
        return csm_pcf1(layer, position_from_light, info.x, info.w);
    }
    if (params.w == 1u) {
        return csm_pcf3(layer, position_from_light, info.yz, info.x, info.w);
    }
    return csm_pcf5(layer, position_from_light, info.yz, info.x, info.w);
}

// ---------------------------------------------------------------------------------------------------------------------
// A plain directional map (task C18): Babylon's `ShadowGenerator` receiver (lightFragment 292-341 without SHADOWCSM,
// shadowsFragmentFunctions' `computeShadowWithPCF1/3/5` and `computeShadowWithPCSS`), for a sun that is not cascaded
// (`ShadowLight.light.y` 1): one matrix (`lightMatrix{X}`, `matrices[0]`), one layer (`params.y`). What differs from
// the cascaded functions above, as Babylon's do: a pixel whose depth metric is outside [0, 1] or whose map position is
// outside the map reads 1 (lit); the depth is not clamped; PCSS has no per-cascade correction, returns 1 where no
// blocker is found and lightens the penumbra by the depth difference alone. The rest is as "The sun's shadow" says.

// Whether a plain map has no answer at a pixel (shadowsFragmentFunctions' plain functions' first test): 1 there.
fn plain_outside(uv_depth: vec3f, depth_metric: f32) -> bool {
    return depth_metric < 0.0 || depth_metric > 1.0 || uv_depth.x < 0.0 || uv_depth.x > 1.0 || uv_depth.y < 0.0 || uv_depth.y > 1.0;
}

// `computeShadowWithPCF1`.
fn plain_pcf1(layer: i32, position_from_light: vec4f, depth_metric: f32, darkness: f32, frustum_edge_falloff: f32) -> f32 {
    let clip_space = position_from_light.xyz / position_from_light.w;
    let uv_depth = vec3f(0.5 * clip_space.xyz + vec3f(0.5));
    let z = clip_space.z;
    if (plain_outside(uv_depth, depth_metric)) {
        return 1.0;
    }
    var shadow = textureSampleCompareLevel(shadow_cascades, shadow_compare, uv_depth.xy, layer, z);
    shadow = mix(darkness, 1.0, shadow);
    return shadow_fall_off(shadow, clip_space.xy, frustum_edge_falloff);
}

// `computeShadowWithPCF3`: four bilinear comparisons weighted to a 3x3 tent.
fn plain_pcf3(layer: i32, position_from_light: vec4f, depth_metric: f32, size_and_inverse: vec2f, darkness: f32, frustum_edge_falloff: f32) -> f32 {
    let clip_space = position_from_light.xyz / position_from_light.w;
    let uv_depth = vec3f(0.5 * clip_space.xyz + vec3f(0.5));
    let z = clip_space.z;
    if (plain_outside(uv_depth, depth_metric)) {
        return 1.0;
    }
    var uv = uv_depth.xy * size_and_inverse.x;
    uv += 0.5;
    let st = fract(uv);
    var base_uv = floor(uv) - 0.5;
    base_uv *= size_and_inverse.y;
    let uvw0 = 3.0 - 2.0 * st;
    let uvw1 = 1.0 + 2.0 * st;
    let u = vec2f((2.0 - st.x) / uvw0.x - 1.0, st.x / uvw1.x + 1.0) * size_and_inverse.y;
    let v = vec2f((2.0 - st.y) / uvw0.y - 1.0, st.y / uvw1.y + 1.0) * size_and_inverse.y;
    var shadow = 0.0;
    shadow += uvw0.x * uvw0.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[0], v[0]), layer, z);
    shadow += uvw1.x * uvw0.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[1], v[0]), layer, z);
    shadow += uvw0.x * uvw1.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[0], v[1]), layer, z);
    shadow += uvw1.x * uvw1.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[1], v[1]), layer, z);
    shadow = shadow / 16.0;
    shadow = mix(darkness, 1.0, shadow);
    return shadow_fall_off(shadow, clip_space.xy, frustum_edge_falloff);
}

// `computeShadowWithPCF5`: nine bilinear comparisons weighted to a 5x5 tent.
fn plain_pcf5(layer: i32, position_from_light: vec4f, depth_metric: f32, size_and_inverse: vec2f, darkness: f32, frustum_edge_falloff: f32) -> f32 {
    let clip_space = position_from_light.xyz / position_from_light.w;
    let uv_depth = vec3f(0.5 * clip_space.xyz + vec3f(0.5));
    let z = clip_space.z;
    if (plain_outside(uv_depth, depth_metric)) {
        return 1.0;
    }
    var uv = uv_depth.xy * size_and_inverse.x;
    uv += 0.5;
    let st = fract(uv);
    var base_uv = floor(uv) - 0.5;
    base_uv *= size_and_inverse.y;
    let uvw0 = 4.0 - 3.0 * st;
    let uvw1 = vec2f(7.0);
    let uvw2 = 1.0 + 3.0 * st;
    let u = vec3f((3.0 - 2.0 * st.x) / uvw0.x - 2.0, (3.0 + st.x) / uvw1.x, st.x / uvw2.x + 2.0) * size_and_inverse.y;
    let v = vec3f((3.0 - 2.0 * st.y) / uvw0.y - 2.0, (3.0 + st.y) / uvw1.y, st.y / uvw2.y + 2.0) * size_and_inverse.y;
    var shadow = 0.0;
    shadow += uvw0.x * uvw0.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[0], v[0]), layer, z);
    shadow += uvw1.x * uvw0.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[1], v[0]), layer, z);
    shadow += uvw2.x * uvw0.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[2], v[0]), layer, z);
    shadow += uvw0.x * uvw1.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[0], v[1]), layer, z);
    shadow += uvw1.x * uvw1.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[1], v[1]), layer, z);
    shadow += uvw2.x * uvw1.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[2], v[1]), layer, z);
    shadow += uvw0.x * uvw2.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[0], v[2]), layer, z);
    shadow += uvw1.x * uvw2.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[1], v[2]), layer, z);
    shadow += uvw2.x * uvw2.y * textureSampleCompareLevel(shadow_cascades, shadow_compare, base_uv.xy + vec2f(u[2], v[2]), layer, z);
    shadow = shadow / 144.0;
    shadow = mix(darkness, 1.0, shadow);
    return shadow_fall_off(shadow, clip_space.xy, frustum_edge_falloff);
}

// `computeShadowWithPCSS`, with the tap counts and disc of `computeShadowWithPCSS16` (16, 16, `PoissonSamplers32`),
// `32` (16, 32, `PoissonSamplers32`) or `64` (32, 64, `PoissonSamplers64`: `disc_64`).
fn plain_pcss(layer: i32, position_from_light: vec4f, depth_metric: f32, map_size_inverse: f32, light_size_uv: f32, darkness: f32, frustum_edge_falloff: f32, search_tap_count: i32, pcf_tap_count: i32, disc_64: bool) -> f32 {
    let clip_space = position_from_light.xyz / position_from_light.w;
    let uv_depth = vec3f(0.5 * clip_space.xyz + vec3f(0.5));
    let z = clip_space.z;
    if (plain_outside(uv_depth, depth_metric)) {
        return 1.0;
    }
    var blocker_depth = 0.0;
    var sum_blocker_depth = 0.0;
    var num_blocker = 0.0;
    for (var i: i32 = 0; i < search_tap_count; i++) {
        blocker_depth = textureSampleLevel(shadow_cascades, shadow_depth_sampler, uv_depth.xy + (light_size_uv * map_size_inverse * POISSON_32[i].xy), layer, 0);
        num_blocker += select(0.0, 1.0, blocker_depth < depth_metric);
        sum_blocker_depth += select(0.0, blocker_depth, blocker_depth < depth_metric);
    }
    if (num_blocker < 1.0) {
        return 1.0;
    }
    let avg_blocker_depth = sum_blocker_depth / num_blocker;
    let aa_offset = map_size_inverse * 10.0;
    let penumbra_ratio = ((depth_metric - avg_blocker_depth) + aa_offset);
    let filter_radius = penumbra_ratio * light_size_uv * map_size_inverse;
    let random = shadow_rand(position_from_light.xy);
    let rotation_angle = random * 3.1415926;
    let rotation_vector = vec2f(cos(rotation_angle), sin(rotation_angle));
    var shadow = 0.0;
    for (var i: i32 = 0; i < pcf_tap_count; i++) {
        var offset = select(POISSON_32[min(i, 31)], POISSON_64[i], disc_64);
        offset = vec3f(offset.x * rotation_vector.x - offset.y * rotation_vector.y, offset.y * rotation_vector.x + offset.x * rotation_vector.y, 0.0);
        let coords = vec3f(uv_depth.xy, z) + offset * filter_radius;
        shadow += textureSampleCompareLevel(shadow_cascades, shadow_compare, coords.xy, layer, coords.z);
    }
    shadow /= f32(pcf_tap_count);
    shadow = mix(shadow, 1.0, depth_metric - avg_blocker_depth);
    shadow = mix(darkness, 1.0, shadow);
    return shadow_fall_off(shadow, clip_space.xy, frustum_edge_falloff);
}

// A plain map's shadow of light `slot` at `world` (lightFragment 292-341): its light-space position and depth metric
// as a cascade's (`cascade_shadow`), the filter and kernel of the light, `shadowsInfo` as Babylon passes it.
fn plain_shadow(slot: u32, world: vec4f) -> f32 {
    let position_from_light = shadows.lights[slot].matrices[0] * world;
    let depth_values = shadows.lights[slot].depth_values;
    let depth_metric = (position_from_light.z + depth_values.x) / depth_values.y;
    let info = shadows.lights[slot].info;
    let params = shadows.lights[slot].params;
    let layer = i32(params.y);
    if (params.z == SHADOW_FILTER_PCSS) {
        if (params.w == 0u) {
            return plain_pcss(layer, position_from_light, depth_metric, info.y, info.z, info.x, info.w, 16, 16, false);
        }
        if (params.w == 1u) {
            return plain_pcss(layer, position_from_light, depth_metric, info.y, info.z, info.x, info.w, 16, 32, false);
        }
        return plain_pcss(layer, position_from_light, depth_metric, info.y, info.z, info.x, info.w, 32, 64, true);
    }
    if (params.w == 0u) {
        return plain_pcf1(layer, position_from_light, depth_metric, info.x, info.w);
    }
    if (params.w == 1u) {
        return plain_pcf3(layer, position_from_light, depth_metric, info.yz, info.x, info.w);
    }
    return plain_pcf5(layer, position_from_light, depth_metric, info.yz, info.x, info.w);
}

// The sun's shadow at `world` (lightFragment 226-290): 1 when the sun has no map (`Sun.which.y`
// 0: Babylon's `shadow = 1.` for a light without a generator, 343); a plain map's (`plain_shadow`) when the sun is not
// cascaded; else the cascade `cascade_choice` picks, blended into the next over the cascade's blend share. It
// multiplies the sun's diffuse and specular terms only (lightFragment 349-356).
fn sun_shadow(world: vec3f) -> f32 {
    let sun = lighting.suns[0].which.y;
    if (sun == 0u || sun > min(shadows.counts.x, 4u)) {
        return 1.0;
    }
    let slot = sun - 1u;
    let position = vec4f(world, 1.0);
    if (shadows.lights[slot].light.y == 1u) {
        return plain_shadow(slot, position);
    }
    let view_z = (view.view * position).z;
    let count = min(shadows.lights[slot].params.x, 4u);
    let choice = cascade_choice(view_z, shadows.lights[slot].view_frustum_z, shadows.lights[slot].frustum_lengths, count, shadows.lights[slot].depth_values.z);
    let index = i32(choice.x);
    if (index < 0) {
        return 1.0;
    }
    let shadow = cascade_shadow(slot, index, position);
    if (choice.y < 1.0) {
        let next_shadow = cascade_shadow(slot, index + 1, position);
        return mix(next_shadow, shadow, choice.y);
    }
    return shadow;
}

// ---------------------------------------------------------------------------------------------------------------------
// The fragment stage.

// The lit colour of the pixel, linear HDR, alpha the surface's (1 for an opaque surface and a kept cutout pixel). A
// cutout's pixel that fails its test is discarded by `evaluate_surface`.
@fragment
fn colour(in: VertexOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
#ifdef SLOTS_SURFACE
    var surface = evaluate_surface(in, front);
#else
    let surface = evaluate_surface(in, front);
#endif
    let n = surface.normal;
    let v = view_direction(view.eye.xyz, in.world_position);
    let n_dot_v = normal_dot_view(n, v);
    // `getAARoughnessFactors(normalW)` (pbrBlockGeometryInfo 1): the final shading normal's derivatives.
    let aa = specular_aa(dpdx(n), dpdy(n));
    // `getBRDFLookup(NdotV, roughness)` (pbrBlockGeometryInfo 6), the perceptual roughness (pbrBlockReflectivity 156).
    // One level, so the explicit level is the implicit one's value.
    let brdf = textureSampleLevel(lighting_luts, linear_clamp, vec2f(n_dot_v, surface.roughness), 0.0);
    let specular_on = select(0.0, 1.0, (lighting.counts.x & LIGHTING_SPECULAR) != 0u);

    // The sun (lightFragment 43-137, DIRLIGHT).
    let sun = directional_light(lighting.suns[0].direction.xyz);
    let sun_n_dot_l = directional_n_dot_l(n, sun.xyz);
    let sun_roughness = light_roughness(surface.roughness, lighting.suns[0].direction.w, sun.w);
    let sun_diffuse = diffuse_lighting(surface.albedo, DIFFUSE_ROUGHNESS, sun_n_dot_l, n_dot_v, dot(sun.xyz, v), lighting.suns[0].radiance.rgb);
    let sun_specular = specular_lighting(n, v, sun.xyz, sun_n_dot_l, n_dot_v, sun_roughness, aa.x, surface.f0, surface.f90, lighting.suns[0].radiance.rgb);
    // The sun's shadow from its cascades (`sun_shadow`, above; 1 for a sun without them, lightFragment 343).
    let shadow = sun_shadow(in.world_position);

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
#ifdef SLOTS_SURFACE
    // The output's slots (seam S0h; `geometry.wgsl`'s head): the surface is lit, so of what a slot writes here the
    // alpha alone reaches the target. The lighting slots (the light loop's, the environment's, the totals') have no
    // point until CM4's lighting (task D5b): the composer refuses code for one by name.
    {
        let made = &surface;
        var surface = slots_surface(*made, true, in);
        //@slot fragment.beforeFog
        //@slot fragment.beforeOutput
        slots_keep(surface, true, made);
        //@slot fragment.end
    }
#endif
    return vec4f(lit, surface.alpha);
}
