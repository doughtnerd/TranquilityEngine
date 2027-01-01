// The suns' shadow maps: the cascaded receiver, and a plain directional map.
//
// THE SHADOW RECEIVER (milestone CM2; seam S0a's contract, `render_shader::lighting::pack_shadows`, `shadows_offset`;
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
    // directional map" below), 0 for cascades; z the light's normal bias, metres (an f32's bits); w 0.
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
// - **what a tap is compared with is the receiver's plane** (`SunPlane`, below), where Babylon compares every tap with
//   the pixel's own depth and moves the casters along their normals instead. The constant depth bias stays where
//   Babylon has it, where the map is drawn (`caster.wgsl`), and none of it is here;
// - `IS_NDC_HALF_ZRANGE` (WebGPU's, abstractEngine.pure.js 153): `getZInClip` is the clip space z.
// Which filter and kernel (lightFragment 244-261): PCF where `params.z` is PCF (`SHADOWPCF`), PCSS where it is PCSS
// (`SHADOWPCSS`: the light's filter is PCSS and the tier has soft shadows, `lightRules.ts`' `shadowFilterFor`, the
// receiver's `pcss`); `params.w` the quality (shadowGenerator.js 1361-1378 from `filteringQuality`, which
// `shadowPasses.ts` 474 sets: PCSS medium, PCF from the light's softness): 0 `SHADOWLOWQUALITY` (PCF1, PCSS16), 1
// `SHADOWMEDIUMQUALITY` (PCF3, PCSS32), else high (PCF5, PCSS64). Both are uniform, so a frame's branch is uniform.

// ---------------------------------------------------------------------------------------------------------------------
// THE BIAS (task K126): the receiver's, along its own plane; **no caster is moved**. Babylon pulls each vertex of a
// caster inward along its normal by the light's normal bias and 1 to 2 texels. A flat shaded mesh has a normal a
// face at each corner, so its faces part and the sun shines through the gaps (a smooth mesh's sharp dents open likewise),
// and the pull is too small for a wide filter on a slope, which shadows itself faintly. So the core frame's maps hold
// their casters where they are (`render_plan::shadows` writes a normal bias of 0 in every sun's row), and the rule is the
// local lights' (`local_shadows.wgsl`): a tap is compared with the depth the pixel's plane has at the tap, less what a
// texel cannot tell. Three parts:
//
// - along the plane: the depth changes by `slope` a map's width, so a tap beside the pixel has another depth to be
//   compared with. Only where the plane comes nearer the sun: a tap where it goes away keeps the pixel's own depth.
//   That holds a plane as well (its own texels there are farther still), and does not let the filter reach under what
//   stands on a slope: a caster a hair over the pixel shadows it whichever way it slopes.
// - a texel: a tap reads texels whose centres are up to one texel from it each way: `|slope.x| + |slope.y|` a texel,
//   which is exactly the most the plane's depth changes by over that. 0 for a plane that faces the sun.
// - the light's normal bias (`Light.shadowNormalBias`, metres): the plane moved that far along its normal times the sine of
//   its angle to the sun, as the casters' was, for what is not flat in a texel.
//
// With these a flat surface never shadows itself, whatever its slope, the kernel or the texel, and nothing grows with
// the kernel. A surface turned away from the sun (lit through, or by a normal map) is its plane all the same: from
// behind a thin sheet is not its own shadow, and a solid body's far side is in its near side's.

// What the taps of a pixel are compared with.
struct SunPlane {
    // The pixel's place in the map, and its depth less the biases.
    uv: vec2f,
    depth: f32,
    // What the plane's depth changes by over the map's width and height.
    slope: vec2f,
}

// The plane through the pixel at `position_from_light` across `normal`, seen through `matrix` (orthographic).
// `texel`: one over the map's size.
fn sun_plane(matrix: mat4x4f, position_from_light: vec4f, normal: vec3f, texel: f32, normal_bias: f32) -> SunPlane {
    let right = vec3f(matrix[0].x, matrix[1].x, matrix[2].x);
    let down = vec3f(matrix[0].y, matrix[1].y, matrix[2].y);
    let forward = vec3f(matrix[0].z, matrix[1].z, matrix[2].z);
    // clip units a metre along each of the map's axes
    let scale = vec3f(length(right), length(down), length(forward));
    let along = vec3f(dot(normal, right), dot(normal, down), dot(normal, forward)) / scale;
    let facing = select(1.0, -1.0, along.z < 0.0) * max(abs(along.z), LEAST_COSINE);
    // metres the plane goes away from the sun a metre along the map's axes
    let lean = -along.xy / facing;
    var plane: SunPlane;
    plane.uv = 0.5 * position_from_light.xy + vec2f(0.5);
    plane.slope = 2.0 * lean / scale.xy * scale.z;
    let bias = (abs(plane.slope.x) + abs(plane.slope.y)) * texel + normal_bias * length(lean) * scale.z;
    plane.depth = position_from_light.z - bias - DEPTH_ROUNDING;
    return plane;
}

// The depth a tap at `uv` is compared with.
fn sun_depth(plane: SunPlane, uv: vec2f) -> f32 {
    return clamp(plane.depth + min(dot(plane.slope, uv - plane.uv), 0.0), 0.0, GREATEST_LESS_THAN_ONE);
}

// One comparison of a filter: how much of it is lit.
fn sun_tap(layer: i32, plane: SunPlane, uv: vec2f) -> f32 {
    return textureSampleCompareLevel(shadow_cascades, shadow_compare, uv, layer, sun_depth(plane, uv));
}

// `computeShadowWithCSMPCF1` (shadowsFragmentFunctions 111-112).
fn csm_pcf1(layer: i32, position_from_light: vec4f, plane: SunPlane, darkness: f32, frustum_edge_falloff: f32) -> f32 {
    let clip_space = position_from_light.xyz / position_from_light.w;
    var shadow = sun_tap(layer, plane, plane.uv);
    shadow = mix(darkness, 1.0, shadow);
    return shadow_fall_off(shadow, clip_space.xy, frustum_edge_falloff);
}

// `computeShadowWithCSMPCF3` (shadowsFragmentFunctions 113-119): four bilinear comparisons weighted to a 3x3 tent.
fn csm_pcf3(layer: i32, position_from_light: vec4f, plane: SunPlane, size_and_inverse: vec2f, darkness: f32, frustum_edge_falloff: f32) -> f32 {
    let clip_space = position_from_light.xyz / position_from_light.w;
    var uv = plane.uv * size_and_inverse.x;
    uv += 0.5;
    let st = fract(uv);
    var base_uv = floor(uv) - 0.5;
    base_uv *= size_and_inverse.y;
    let uvw0 = 3.0 - 2.0 * st;
    let uvw1 = 1.0 + 2.0 * st;
    let u = vec2f((2.0 - st.x) / uvw0.x - 1.0, st.x / uvw1.x + 1.0) * size_and_inverse.y;
    let v = vec2f((2.0 - st.y) / uvw0.y - 1.0, st.y / uvw1.y + 1.0) * size_and_inverse.y;
    var shadow = 0.0;
    shadow += uvw0.x * uvw0.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[0], v[0]));
    shadow += uvw1.x * uvw0.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[1], v[0]));
    shadow += uvw0.x * uvw1.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[0], v[1]));
    shadow += uvw1.x * uvw1.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[1], v[1]));
    shadow = shadow / 16.0;
    shadow = mix(darkness, 1.0, shadow);
    return shadow_fall_off(shadow, clip_space.xy, frustum_edge_falloff);
}

// `computeShadowWithCSMPCF5` (shadowsFragmentFunctions 120-126): nine bilinear comparisons weighted to a 5x5 tent.
fn csm_pcf5(layer: i32, position_from_light: vec4f, plane: SunPlane, size_and_inverse: vec2f, darkness: f32, frustum_edge_falloff: f32) -> f32 {
    let clip_space = position_from_light.xyz / position_from_light.w;
    var uv = plane.uv * size_and_inverse.x;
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
    shadow += uvw0.x * uvw0.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[0], v[0]));
    shadow += uvw1.x * uvw0.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[1], v[0]));
    shadow += uvw2.x * uvw0.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[2], v[0]));
    shadow += uvw0.x * uvw1.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[0], v[1]));
    shadow += uvw1.x * uvw1.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[1], v[1]));
    shadow += uvw2.x * uvw1.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[2], v[1]));
    shadow += uvw0.x * uvw2.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[0], v[2]));
    shadow += uvw1.x * uvw2.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[1], v[2]));
    shadow += uvw2.x * uvw2.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[2], v[2]));
    shadow = shadow / 144.0;
    shadow = mix(darkness, 1.0, shadow);
    return shadow_fall_off(shadow, clip_space.xy, frustum_edge_falloff);
}

// `computeShadowWithCSMPCSS` (shadowsFragmentFunctions 273-276), with the tap counts and disc of PCSS16 (16, 16,
// `PoissonSamplers32`), PCSS32 (16, 32, `PoissonSamplers32`) or PCSS64 (32, 64, `PoissonSamplers64`: `disc_64`),
// 289-294. The blocker search reads `PoissonSamplers32` whatever the disc, as Babylon's does.
fn csm_pcss(layer: i32, position_from_light: vec4f, plane: SunPlane, depth_metric: f32, map_size_inverse: f32, light_size_uv: f32, darkness: f32, frustum_edge_falloff: f32, search_tap_count: i32, pcf_tap_count: i32, disc_64: bool, light_size_uv_correction: vec2f, depth_correction: f32, penumbra_darkness: f32) -> f32 {
    let clip_space = position_from_light.xyz / position_from_light.w;
    var blocker_depth = 0.0;
    var sum_blocker_depth = 0.0;
    var num_blocker = 0.0;
    for (var i: i32 = 0; i < search_tap_count; i++) {
        let uv = plane.uv + light_size_uv * light_size_uv_correction * map_size_inverse * POISSON_32[i].xy;
        blocker_depth = textureSampleLevel(shadow_cascades, shadow_depth_sampler, uv, layer, 0);
        let blocks = blocker_depth < sun_depth(plane, uv);
        num_blocker += select(0.0, 1.0, blocks);
        sum_blocker_depth += select(0.0, blocker_depth, blocks);
    }
    let avg_blocker_depth = sum_blocker_depth / max(num_blocker, 1.0);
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
        shadow += sun_tap(layer, plane, plane.uv + offset.xy * filter_radius.xy);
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
fn cascade_shadow(slot: u32, cascade: i32, world: vec4f, normal: vec3f) -> f32 {
    let position_from_light = shadows.lights[slot].matrices[cascade] * world;
    let depth_values = shadows.lights[slot].depth_values;
    let depth_metric = (position_from_light.z + depth_values.x) / depth_values.y;
    let info = shadows.lights[slot].info;
    let params = shadows.lights[slot].params;
    let layer = i32(params.y) + cascade;
    let texel = select(info.z, info.y, params.z == SHADOW_FILTER_PCSS);
    let plane = sun_plane(shadows.lights[slot].matrices[cascade], position_from_light, normal, texel, bitcast<f32>(shadows.lights[slot].light.z));
    if (params.z == SHADOW_FILTER_PCSS) {
        let pair = shadows.lights[slot].light_size_uv_correction[cascade / 2];
        let correction = select(pair.xy, pair.zw, (cascade & 1) == 1);
        let depth_correction = shadows.lights[slot].depth_correction[cascade];
        let penumbra = depth_values.w;
        if (params.w == 0u) {
            return csm_pcss(layer, position_from_light, plane, depth_metric, info.y, info.z, info.x, info.w, 16, 16, false, correction, depth_correction, penumbra);
        }
        if (params.w == 1u) {
            return csm_pcss(layer, position_from_light, plane, depth_metric, info.y, info.z, info.x, info.w, 16, 32, false, correction, depth_correction, penumbra);
        }
        return csm_pcss(layer, position_from_light, plane, depth_metric, info.y, info.z, info.x, info.w, 32, 64, true, correction, depth_correction, penumbra);
    }
    if (params.w == 0u) {
        return csm_pcf1(layer, position_from_light, plane, info.x, info.w);
    }
    if (params.w == 1u) {
        return csm_pcf3(layer, position_from_light, plane, info.yz, info.x, info.w);
    }
    return csm_pcf5(layer, position_from_light, plane, info.yz, info.x, info.w);
}

// ---------------------------------------------------------------------------------------------------------------------
// A plain directional map (task C18): Babylon's `ShadowGenerator` receiver (lightFragment 292-341 without SHADOWCSM,
// shadowsFragmentFunctions' `computeShadowWithPCF1/3/5` and `computeShadowWithPCSS`), for a sun that is not cascaded
// (`ShadowLight.light.y` 1): one matrix (`lightMatrix{X}`, `matrices[0]`), one layer (`params.y`). What differs from
// the cascaded functions above, as Babylon's do: a pixel whose depth metric is outside [0, 1] or whose map position is
// outside the map reads 1 (lit); PCSS has no per-cascade correction, returns 1 where no
// blocker is found and lightens the penumbra by the depth difference alone. The rest is as "The sun's shadow" says.

// Whether a plain map has no answer at a pixel (shadowsFragmentFunctions' plain functions' first test): 1 there.
fn plain_outside(uv: vec2f, depth_metric: f32) -> bool {
    return depth_metric < 0.0 || depth_metric > 1.0 || uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0;
}

// `computeShadowWithPCF1`.
fn plain_pcf1(layer: i32, position_from_light: vec4f, plane: SunPlane, depth_metric: f32, darkness: f32, frustum_edge_falloff: f32) -> f32 {
    let clip_space = position_from_light.xyz / position_from_light.w;
    if (plain_outside(plane.uv, depth_metric)) {
        return 1.0;
    }
    var shadow = sun_tap(layer, plane, plane.uv);
    shadow = mix(darkness, 1.0, shadow);
    return shadow_fall_off(shadow, clip_space.xy, frustum_edge_falloff);
}

// `computeShadowWithPCF3`: four bilinear comparisons weighted to a 3x3 tent.
fn plain_pcf3(layer: i32, position_from_light: vec4f, plane: SunPlane, depth_metric: f32, size_and_inverse: vec2f, darkness: f32, frustum_edge_falloff: f32) -> f32 {
    let clip_space = position_from_light.xyz / position_from_light.w;
    if (plain_outside(plane.uv, depth_metric)) {
        return 1.0;
    }
    var uv = plane.uv * size_and_inverse.x;
    uv += 0.5;
    let st = fract(uv);
    var base_uv = floor(uv) - 0.5;
    base_uv *= size_and_inverse.y;
    let uvw0 = 3.0 - 2.0 * st;
    let uvw1 = 1.0 + 2.0 * st;
    let u = vec2f((2.0 - st.x) / uvw0.x - 1.0, st.x / uvw1.x + 1.0) * size_and_inverse.y;
    let v = vec2f((2.0 - st.y) / uvw0.y - 1.0, st.y / uvw1.y + 1.0) * size_and_inverse.y;
    var shadow = 0.0;
    shadow += uvw0.x * uvw0.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[0], v[0]));
    shadow += uvw1.x * uvw0.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[1], v[0]));
    shadow += uvw0.x * uvw1.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[0], v[1]));
    shadow += uvw1.x * uvw1.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[1], v[1]));
    shadow = shadow / 16.0;
    shadow = mix(darkness, 1.0, shadow);
    return shadow_fall_off(shadow, clip_space.xy, frustum_edge_falloff);
}

// `computeShadowWithPCF5`: nine bilinear comparisons weighted to a 5x5 tent.
fn plain_pcf5(layer: i32, position_from_light: vec4f, plane: SunPlane, depth_metric: f32, size_and_inverse: vec2f, darkness: f32, frustum_edge_falloff: f32) -> f32 {
    let clip_space = position_from_light.xyz / position_from_light.w;
    if (plain_outside(plane.uv, depth_metric)) {
        return 1.0;
    }
    var uv = plane.uv * size_and_inverse.x;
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
    shadow += uvw0.x * uvw0.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[0], v[0]));
    shadow += uvw1.x * uvw0.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[1], v[0]));
    shadow += uvw2.x * uvw0.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[2], v[0]));
    shadow += uvw0.x * uvw1.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[0], v[1]));
    shadow += uvw1.x * uvw1.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[1], v[1]));
    shadow += uvw2.x * uvw1.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[2], v[1]));
    shadow += uvw0.x * uvw2.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[0], v[2]));
    shadow += uvw1.x * uvw2.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[1], v[2]));
    shadow += uvw2.x * uvw2.y * sun_tap(layer, plane, base_uv.xy + vec2f(u[2], v[2]));
    shadow = shadow / 144.0;
    shadow = mix(darkness, 1.0, shadow);
    return shadow_fall_off(shadow, clip_space.xy, frustum_edge_falloff);
}

// `computeShadowWithPCSS`, with the tap counts and disc of `computeShadowWithPCSS16` (16, 16, `PoissonSamplers32`),
// `32` (16, 32, `PoissonSamplers32`) or `64` (32, 64, `PoissonSamplers64`: `disc_64`).
fn plain_pcss(layer: i32, position_from_light: vec4f, plane: SunPlane, depth_metric: f32, map_size_inverse: f32, light_size_uv: f32, darkness: f32, frustum_edge_falloff: f32, search_tap_count: i32, pcf_tap_count: i32, disc_64: bool) -> f32 {
    let clip_space = position_from_light.xyz / position_from_light.w;
    if (plain_outside(plane.uv, depth_metric)) {
        return 1.0;
    }
    var blocker_depth = 0.0;
    var sum_blocker_depth = 0.0;
    var num_blocker = 0.0;
    for (var i: i32 = 0; i < search_tap_count; i++) {
        let uv = plane.uv + light_size_uv * map_size_inverse * POISSON_32[i].xy;
        blocker_depth = textureSampleLevel(shadow_cascades, shadow_depth_sampler, uv, layer, 0);
        let blocks = blocker_depth < sun_depth(plane, uv);
        num_blocker += select(0.0, 1.0, blocks);
        sum_blocker_depth += select(0.0, blocker_depth, blocks);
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
        shadow += sun_tap(layer, plane, plane.uv + offset.xy * filter_radius);
    }
    shadow /= f32(pcf_tap_count);
    shadow = mix(shadow, 1.0, depth_metric - avg_blocker_depth);
    shadow = mix(darkness, 1.0, shadow);
    return shadow_fall_off(shadow, clip_space.xy, frustum_edge_falloff);
}

// A plain map's shadow of light `slot` at `world` (lightFragment 292-341): its light-space position and depth metric
// as a cascade's (`cascade_shadow`), the filter and kernel of the light, `shadowsInfo` as Babylon passes it.
fn plain_shadow(slot: u32, world: vec4f, normal: vec3f) -> f32 {
    let position_from_light = shadows.lights[slot].matrices[0] * world;
    let depth_values = shadows.lights[slot].depth_values;
    let depth_metric = (position_from_light.z + depth_values.x) / depth_values.y;
    let info = shadows.lights[slot].info;
    let params = shadows.lights[slot].params;
    let layer = i32(params.y);
    let texel = select(info.z, info.y, params.z == SHADOW_FILTER_PCSS);
    let plane = sun_plane(shadows.lights[slot].matrices[0], position_from_light, normal, texel, bitcast<f32>(shadows.lights[slot].light.z));
    if (params.z == SHADOW_FILTER_PCSS) {
        if (params.w == 0u) {
            return plain_pcss(layer, position_from_light, plane, depth_metric, info.y, info.z, info.x, info.w, 16, 16, false);
        }
        if (params.w == 1u) {
            return plain_pcss(layer, position_from_light, plane, depth_metric, info.y, info.z, info.x, info.w, 16, 32, false);
        }
        return plain_pcss(layer, position_from_light, plane, depth_metric, info.y, info.z, info.x, info.w, 32, 64, true);
    }
    if (params.w == 0u) {
        return plain_pcf1(layer, position_from_light, plane, depth_metric, info.x, info.w);
    }
    if (params.w == 1u) {
        return plain_pcf3(layer, position_from_light, plane, depth_metric, info.yz, info.x, info.w);
    }
    return plain_pcf5(layer, position_from_light, plane, depth_metric, info.yz, info.x, info.w);
}

// A sun's shadow at `world` of a surface with the geometric normal `normal` (of length 1; lightFragment 226-290), `sun` its slot in `shadows` plus one (`Sun.which.y`): 1 when it
// has no map (0: Babylon's `shadow = 1.` for a light without a generator, 343); a plain map's (`plain_shadow`) when it
// is not cascaded; else the cascade `cascade_choice` picks, blended into the next over the cascade's blend share. It
// multiplies the sun's diffuse and specular terms only (lightFragment 349-356).
fn sun_shadow(sun: u32, world: vec3f, normal: vec3f) -> f32 {
    if (sun == 0u || sun > min(shadows.counts.x, 4u)) {
        return 1.0;
    }
    let slot = sun - 1u;
    let position = vec4f(world, 1.0);
    if (shadows.lights[slot].light.y == 1u) {
        return plain_shadow(slot, position, normal);
    }
    let view_z = (view.view * position).z;
    let count = min(shadows.lights[slot].params.x, 4u);
    let choice = cascade_choice(view_z, shadows.lights[slot].view_frustum_z, shadows.lights[slot].frustum_lengths, count, shadows.lights[slot].depth_values.z);
    let index = i32(choice.x);
    if (index < 0) {
        return 1.0;
    }
    let shadow = cascade_shadow(slot, index, position, normal);
    if (choice.y < 1.0) {
        let next_shadow = cascade_shadow(slot, index + 1, position, normal);
        return mix(next_shadow, shadow, choice.y);
    }
    return shadow;
}
