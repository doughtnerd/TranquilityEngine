// The core frame's tone map and the finish's sRGB encode (task D11a′; `render-core/src/passes/tonemap.rs`): each
// camera's `scene_colour` (rgba16float, linear HDR) to its `finish` (rgba8unorm, tone-mapped and sRGB-encoded), one
// full-screen triangle a view, drawn in the view's rectangle.
//
// **What Babylon's frame does with post otherwise off**, read from `src/engine/render/babylon/` (never imported):
// every camera ends in the finish pass (`postChain.ts:191-198`), whose fragment (`finishShader.ts:201-220`) is
//   1. `gradeColor` (`finishShader.ts:154-169`): `max(source, 0)`, then the exposure (`exposureScale`, lines 83-86:
//      `tone.x`, the camera's exposure, with automatic exposure off), then `colorGrade` (`colorGrading.ts:38-46`) at
//      its neutral values (`postChain.ts:303-305`: grade 0, 0, 0, 0 and balance 1, 1, 1 with no colour grading),
//      where every step is the identity but the white balance's trip to LMS and back (`colorGrading.ts:26-29`) and the
//      `max(…, 0)` after it; bloom, the screen-space lens flare and the vignette off;
//   2. `displayColor` (`finishShader.ts:184-192`): the tone curve `tone.y` chooses (`TONE_MAPPING_CODE`, line 48:
//      none 0, ACES 1, AgX 2, Khronos PBR Neutral 3; `postChain.ts:307`), film grain and the lookup table off;
//   3. the sRGB encode, the exact piecewise curve (`srgb1`, `finishShader.ts:145-147`), in the shader, into an 8-bit
//      target that is not an sRGB format; alpha is the source's. No dither: the only noise is film grain, off.
// The curve and the exposure are the camera's PostProcessing component's (`postEffects.ts:301-306`: with none, curve
// "none" and exposure 1; `components.ts:366,374`: the component's defaults, AgX and 1), which the host writes into
// the view's row (layout revision 9's `View.tone_curve` and `View.exposure`).
//
// **The curve is a constant of the module**, `TONE_CURVE`, which the pass writes from its pipeline key (one module
// and one pipeline a curve, so the fragment has no branch at run time); the exposure is the uniform's, the view's own
// slot of it (bound at a dynamic offset a draw).
//
// **The maths' functions are `let` statements and one `return` over their parameters**, calling no other function of
// this file: `render-shader/tests/tonemap_oracle.rs` evaluates each with naga's constant evaluator against an oracle
// written from Babylon's lines. Keep them so.

// Written by the pass from the key (`tonemap.rs`, `module_text`): 0 none, 1 ACES, 2 AgX, 3 Khronos PBR Neutral.
const TONE_CURVE: u32 = 0u;

// The finish pass's uniform values. `exposure`: what linear colour is multiplied by before the curve. `scale`: the scene
// colour's size over the finish's, 1 but for the few frames before the anti-aliasing that makes them alike can run.
struct ToneValues {
    exposure: f32,
    pad0: f32,
    scale: vec2f,
}

@group(0) @binding(0) var scene_colour: texture_2d<f32>;
@group(0) @binding(1) var<uniform> values: ToneValues;

// ACES (fitted, as three.js writes it): `finishShader.ts:102-109`. Column-major, as KSL's `KM3`.
const ACES_INPUT = mat3x3f(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
const ACES_OUTPUT = mat3x3f(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);

// AgX: `finishShader.ts:111-128`.
const AGX_TO_REC2020 = mat3x3f(0.6274, 0.0691, 0.0164, 0.3293, 0.9195, 0.0880, 0.0433, 0.0113, 0.8956);
const AGX_FROM_REC2020 = mat3x3f(1.6605, -0.1246, -0.0182, -0.5876, 1.1329, -0.1006, -0.0728, -0.0083, 1.1187);
const AGX_INSET = mat3x3f(0.856627153315983, 0.137318972929847, 0.11189821299995, 0.0951212405381588, 0.761241990602591, 0.0767994186031903, 0.0482516061458583, 0.101439036467562, 0.811302368396859);
const AGX_OUTSET = mat3x3f(1.1271005818144368, -0.1413297634984383, -0.14132976349843826, -0.11060664309660323, 1.157823702216272, -0.11060664309660294, -0.016493938717834573, -0.016493938717834257, 1.2519364065950405);

// Khronos PBR Neutral's start of compression: `finishShader.ts:136`.
const NEUTRAL_START: f32 = 0.76;

// The scene colour exposed and graded at the grade's neutral values (`finishShader.ts:155-162`,
// `colorGrading.ts:26-29,38-46`): `max(source, 0) * exposure`, the white balance's trip through LMS with a scale of 1
// (Unity's LIN_2_LMS_MAT and LMS_2_LIN_MAT), then `max(…, 0)`. The source is bounded first by the largest half float,
// 65504: a texel past the target's range holds +Inf, of which the balance's negative terms make `Inf - Inf`, not a
// number, drawn black (Babylon's does: ruling R107). A texel in range keeps its value.
fn exposed(source: vec3f, exposure: f32) -> vec3f {
    let c = min(max(source, vec3f(0.0)), vec3f(65504.0)) * exposure;
    let lms = vec3f(dot(vec3f(0.390405, 0.549941, 0.00892632), c), dot(vec3f(0.0708416, 0.963172, 0.00135775), c), dot(vec3f(0.0231082, 0.128021, 0.936245), c));
    let back = vec3f(dot(vec3f(2.85847, -1.62879, -0.024891), lms), dot(vec3f(-0.210182, 1.1582, 0.000324281), lms), dot(vec3f(-0.041812, -0.118169, 1.06867), lms));
    return max(back, vec3f(0.0));
}

// Curve 0, none: clamped (`finishShader.ts:187`, the last branch).
fn curve_none(c: vec3f) -> vec3f {
    return clamp(c, vec3f(0.0), vec3f(1.0));
}

// Curve 1, ACES: `finishShader.ts:102-109`.
fn curve_aces(c0: vec3f) -> vec3f {
    let c = ACES_INPUT * (c0 / 0.6);
    let a = c * (c + 0.0245786) - 0.000090537;
    let b = c * (0.983729 * c + 0.4329510) + 0.238081;
    return clamp(ACES_OUTPUT * (a / b), vec3f(0.0), vec3f(1.0));
}

// Curve 2, AgX: `finishShader.ts:111-128` (`agxContrast`, lines 111-115, written in place).
fn curve_agx(c0: vec3f) -> vec3f {
    let inset = AGX_INSET * (AGX_TO_REC2020 * c0);
    let encoded = clamp((log2(max(inset, vec3f(1e-10))) + 12.47393) / (4.026069 + 12.47393), vec3f(0.0), vec3f(1.0));
    let x2 = encoded * encoded;
    let x4 = x2 * x2;
    let contrast = 15.5 * x4 * x2 - 40.14 * x4 * encoded + 31.96 * x4 - 6.868 * x2 * encoded + 0.4298 * x2 + 0.1191 * encoded - 0.00232;
    let outset = pow(max(vec3f(0.0), AGX_OUTSET * contrast), vec3f(2.2));
    return clamp(AGX_FROM_REC2020 * outset, vec3f(0.0), vec3f(1.0));
}

// Curve 3, Khronos PBR Neutral, clamped: `finishShader.ts:130-143` and its clamp at line 187. Babylon returns early
// under `NEUTRAL_START`; here both results are worked and the early one chosen there, with the compressing branch's
// divisions kept off zero where it is not chosen (`max(peak, NEUTRAL_START)` is `peak` wherever it is).
fn curve_neutral(c0: vec3f) -> vec3f {
    let x = min(c0.x, min(c0.y, c0.z));
    let offset = select(0.04, x - 6.25 * x * x, x < 0.08);
    let c = c0 - offset;
    let peak = max(c.x, max(c.y, c.z));
    let d = 1.0 - NEUTRAL_START;
    let high = max(peak, NEUTRAL_START);
    let new_peak = 1.0 - d * d / (high + d - NEUTRAL_START);
    let g = 1.0 - 1.0 / (0.15 * (high - new_peak) + 1.0);
    // `mix(c * (new_peak / high), vec3f(new_peak), g)`, written out as WGSL defines it (naga cannot evaluate `mix`)
    let compressed = c * (new_peak / high) * (1.0 - g) + vec3f(new_peak) * g;
    return clamp(select(compressed, c, peak < NEUTRAL_START), vec3f(0.0), vec3f(1.0));
}

// The sRGB encode, the exact piecewise curve: `finishShader.ts:145-151`.
fn srgb_encode(c: vec3f) -> vec3f {
    let high = 1.055 * pow(max(c, vec3f(0.0)), vec3f(1.0 / 2.4)) - 0.055;
    return select(high, c * 12.92, c <= vec3f(0.0031308));
}

// A triangle over the whole target; the view's rectangle is the pass's viewport.
@vertex
fn vs_fullscreen(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    let x = f32((index << 1u) & 2u);
    let y = f32(index & 2u);
    return vec4f(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
}

// `finishShader.ts:201-220` with post otherwise off: the scene colour's texel at this pixel (the finish is the scene
// colour's size but as `ToneValues.scale` says, so a load is Babylon's sample at the texel's centre), exposed, the curve, the encode; alpha kept.
@fragment
fn fs_tonemap(@builtin(position) at: vec4f) -> @location(0) vec4f {
    let source = textureLoad(scene_colour, vec2i(at.xy * values.scale), 0);
    let c = exposed(source.rgb, values.exposure);
    var mapped = curve_none(c);
    switch TONE_CURVE {
        case 1u: { mapped = curve_aces(c); }
        case 2u: { mapped = curve_agx(c); }
        case 3u: { mapped = curve_neutral(c); }
        default: {}
    }
    return vec4f(srgb_encode(mapped), source.a);
}
