// What a surface reflects of a light: Babylon's terms, unchanged (`colour.wgsl`'s head says which defines are in force
// and how the shader's lines are cited).
//
// THE PURE FUNCTIONS are each `let` statements and one `return` over their parameters, calling no other function of the
// module (builtins only), as the geometry template's are: `render-shader/tests/colour_lighting.rs` evaluates each with
// naga's constant evaluator against oracles written in the test. Keep them so.

// Babylon's base diffuse roughness for a built-in material: 0, with which the EON diffuse is Lambert's but for
// its multiple-scattering term's epsilon.
const DIFFUSE_ROUGHNESS: f32 = 0.0;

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

// What a surface reflects of light from everywhere (pbrBRDFFunctions 32-38, `getReflectanceFromBRDFWithEnvLookup`,
// BRDF_V_HEIGHT_CORRELATED), `brdf` the table's texel (`lighting_luts`).
fn environment_reflectance(f0: vec3f, f90: vec3f, brdf: vec2f) -> vec3f {
    return (f90 - f0) * brdf.x + f0 * brdf.y;
}

// The roughness the environment's level is chosen by: the average slope widened by the anti-aliasing's (`aa.y`,
// pbrBlockGeometryInfo 3), as a perceptual roughness again.
fn indirect_roughness(roughness: f32, slope: f32) -> f32 {
    return sqrt(saturate(roughness * roughness + slope));
}

// A lit surface's direct terms: the lights' diffuse sum times the diffuse albedo (pbrBlockFinalUnlitComponents 1 and
// 8), and their specular sum times the energy conservation (pbrBlockFinalLitComponents 51 and 53), each floored at 0.
fn final_diffuse(diffuse_base: vec3f, albedo: vec3f) -> vec3f {
    return max(diffuse_base * albedo, vec3f(0.0));
}

fn final_specular(specular_base: vec3f, energy: vec3f) -> vec3f {
    return max(specular_base, vec3f(0.0)) * energy;
}

// The final colour (pbrBlockFinalColorComposition 1-30, 40 and 42): the terms' sum in Babylon's order, the emitted
// light last, floored at 0. Bounded by the largest half float, 65504, too: past it `scene_colour` (rgba16float) would
// hold +Inf, which every later pass that weighs texels would spread (Babylon writes it: ruling R107).
fn compose_colour(irradiance: vec3f, specular: vec3f, radiance: vec3f, diffuse: vec3f, emissive: vec3f) -> vec3f {
    return min(max(irradiance + specular + radiance + diffuse + emissive, vec3f(0.0)), vec3f(65504.0));
}
