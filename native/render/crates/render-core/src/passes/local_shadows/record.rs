//! The record a lit pass reads a local light's map by (task D9s): `LocalMap` of `shaders/lighting/local_shadows.wgsl`,
//! [`WORDS`] words, one a light with a map, in `names::LIGHT_SHADOWS`. Pure: no table, no device, no allocation.
//!
//! Everything about the map comes from the matrix it was drawn with, so what the receiver works out is what the map
//! holds, to the matrix's own rounding: with `x`, `y`, `z`, `w` its rows (what makes clip x, y, z and w of a world
//! position), `w` is the view's forward axis and gives the distance `m` along it; `x` and `y` are the axes to the right
//! and up times `1 / tan(half the angle)`; and `z = C w + D`, so the depth a map holds is `C + D / m`.
//!
//! | words | member | |
//! |---|---|---|
//! | 0..3, 3 | `right`, `place` | across the map, of length 1; the layer of `shadow.spot`, or the cube of `shadow.point` |
//! | 4..7, 7 | `down`, `filtering` | down the map (`v` grows with it), of length 1; [`CUBE`], and the kernel or [`PCSS`] below it |
//! | 8..11, 11 | `forward`, `texel` | the view's axis; a texel's width a metre from the light, `2 tan / size` |
//! | 12..14, 14, 15 | `depth`, `tangent`, `reach` | `C` and `D`; the tangent of half the angle; metres |
//! | 16, 17, 18, 19 | `bias`, `slope_bias`, `emitter`, - | the Light's two biases over their defaults; the light's radius, metres |
//!
//! A cube's axes are the world's, by the face a direction falls in: its first three vectors are not read.

use crate::passes::shadows::{kernel, pcss, PHYSICAL_SOFTNESS};

/// The words of a record.
pub(super) const WORDS: usize = 20;
/// `filtering`'s bit of a point light's cube.
const CUBE: u32 = 1 << 8;
/// `filtering`'s low byte of a PCSS light (0, 1 and 2: PCF's kernels, `receiver::kernel`).
const PCSS: u32 = 3;
/// The engine's defaults of `Light.shadowBias` and `shadowNormalBias`: what the two are a scale over (the shader's
/// head: a bias of the default is the rule's own, twice it doubles it, 0 takes it away).
const DEFAULT_BIAS: f32 = 0.0005;
const DEFAULT_NORMAL_BIAS: f32 = 0.02;

/// What a light's row, its (first) view's row and the frame give its record.
pub(super) struct Inputs<'a> {
    /// `CascadeView.view_projection`: a spot light's, or a point light's first face's.
    pub view_projection: &'a [f32; 16],
    /// The map is drawn upside down (`cascade_flags::FLIP_Y`).
    pub flipped: bool,
    pub cube: bool,
    /// The layer of a spot map, the cube of a point light.
    pub layer: u32,
    /// The map's width, texels.
    pub size: u32,
    /// The view's far distance, metres.
    pub reach: f32,
    /// `Light.shadow_filter`, and `FrameSettings.tier_flags`.
    pub filter: u8,
    pub tier_flags: u16,
    /// `Light.shadow_params`: the depth bias, the normal bias, the softness.
    pub bias: f32,
    pub normal_bias: f32,
    pub softness: f32,
    /// `Light.source_size` of a local light: the emitter's radius, metres.
    pub source_radius: f32,
}

/// The record of `map`.
pub(super) fn words(map: &Inputs<'_>) -> [u32; WORDS] {
    let m = map.view_projection;
    let row = |at: usize| [m[at], m[at + 4], m[at + 8], m[at + 12]].map(f64::from);
    let along = |a: [f64; 4], b: [f64; 4]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let [x, y, z, w] = [row(0), row(1), row(2), row(3)];
    // x and y are as long as the cotangent of half the angle, w as long as 1
    let cotangent = libm::sqrt(along(x, x)).max(f64::MIN_POSITIVE);
    let tangent = 1.0 / cotangent;
    let c = along(z, w) / along(w, w).max(f64::MIN_POSITIVE);
    // z's axis is C times w's, so what is left of its last column is D
    let d = z[3] - c * w[3];
    // `v` grows downwards, and clip y upwards; a map drawn upside down turns that
    let down = if map.flipped { tangent } else { -tangent };
    let filtering = if pcss(map.filter, map.tier_flags) {
        PCSS
    } else {
        kernel(map.softness)
    };
    let scale = |bias: f32, of: f32| if bias.is_finite() { bias.max(0.0) / of } else { 1.0 };
    let emitter = map.source_radius.max(0.0) * map.softness.clamp(0.0, 1.0) / PHYSICAL_SOFTNESS;
    let f = |value: f64| (value as f32).to_bits();
    [
        f(x[0] * tangent),
        f(x[1] * tangent),
        f(x[2] * tangent),
        map.layer,
        f(y[0] * down),
        f(y[1] * down),
        f(y[2] * down),
        filtering | if map.cube { CUBE } else { 0 },
        f(w[0]),
        f(w[1]),
        f(w[2]),
        f(2.0 * tangent / f64::from(map.size.max(1))),
        f(c),
        f(d),
        f(tangent),
        map.reach.to_bits(),
        scale(map.bias, DEFAULT_BIAS).to_bits(),
        scale(map.normal_bias, DEFAULT_NORMAL_BIAS).to_bits(),
        emitter.to_bits(),
        0,
    ]
}
