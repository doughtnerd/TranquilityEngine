//! The shadow receiver's values for one cascaded light (task C17; `render_shader::lighting::ShadowLightInputs`): what
//! Babylon's `CascadedShadowGenerator.bindShadowLight` hands the lit material a light, worked out from the cascade
//! view rows task F8 writes and the light's own columns. Pure: no table, no device, no allocation.
//!
//! **Babylon's path** (`@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.pure.js` 671 to 727, with the engine's
//! settings from `src/engine/render/babylon/shadowPasses.ts` `addShadowTask` and `shadowFilter`, and
//! `src/engine/render/lights/lightRules.ts`):
//!
//! - `lightMatrix{i}`: a cascade's transform matrix, the cascade view row's `view_projection`;
//! - `viewFrustumZ{i}` and `frustumLengths{i}`: the cascade's far split, and its far less its near (`split`);
//! - `cascadeBlendFactor{i}`: `1 / cascadeBlendPercentage`, 10,000 for no blend (`FrameSettings.cascade_blend`);
//! - `shadowsInfo`: PCF (darkness, map size, 1 / map size, frustum edge falloff), PCSS (darkness, 1 / map size,
//!   `contactHardeningLightSizeUVRatio` × map size, frustum edge falloff). The engine never sets the darkness or the
//!   falloff, so both are Babylon's defaults, 0 (`shadowGenerator.js` 592 and 610);
//! - `lightSizeUVCorrection{i}` and `depthCorrection{i}` (PCSS): cascade 0's extent over cascade `i`'s in x and y,
//!   cascade `i`'s depth range over cascade 0's. An orthographic cascade's matrix scales x by `2 / width` and z by
//!   `1 / depth range`, and a view matrix's rotation keeps lengths, so the ratios are those of the lengths of the
//!   matrix's x and z rows ([`axis_scale`]): no extent need cross the table;
//! - `penumbraDarkness{i}`: 1, Babylon's default (`cascadedShadowGenerator.pure.js` 539);
//! - `depthValues`: the light's near and near plus far (`getDepthMinZ`, `getDepthMaxZ`), the row's `min_z` and
//!   `min_z + max_z`, which the caster shader's clamp reads too;
//! - the filter: PCSS where the light asks for it and the tier has soft shadows (`shadowFilterFor`), else PCF; the
//!   kernel (`filteringQuality`): PCSS's medium, PCF's from the light's softness (`shadowKernel`: below 0.15 low, to
//!   0.6 medium, above high), read by the receiver as `PCF1`, `PCF3`, `PCF5`.
//!
//! Not Babylon's: the light's normal bias, which there moves the casters and here is the receiver's (finding K126;
//! `lighting/cascades.wgsl`).

use render_abi::tables::{shadow_filter, tier_flags};
use render_shader::lighting::{ShadowLightInputs, SHADOW_CASCADES};

/// What a cascade view row gives the receiver.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct CascadeRow {
    /// `CascadeView.view_projection`.
    pub view_projection: [f32; 16],
    /// `CascadeView.split`: the cascade's near and far in the followed view's space.
    pub split: [f32; 2],
    /// `CascadeView.min_z` and `max_z`.
    pub min_z: f32,
    pub max_z: f32,
}

/// What the light's row and the frame give the receiver.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct LightInputs {
    /// The light's row in the light table.
    pub row: u32,
    /// `Light.shadow_filter`.
    pub filter: u8,
    /// `Light.shadow_params` z: the softness, 0 hard to 1.
    pub softness: f32,
    /// `Light.shadow_params` y: the normal bias, metres (`Light.shadowNormalBias`).
    pub normal_bias: f32,
    /// `Light.source_size`: a directional light's angular diameter, radians.
    pub source_size: f32,
    /// `FrameSettings.tier_flags`.
    pub tier_flags: u16,
    /// `FrameSettings.cascade_blend`.
    pub cascade_blend: f32,
    /// The width of the map the light's cascades are drawn into, texels.
    pub map_size: u32,
    /// The layer of the light's first cascade in `shadow.cascades`.
    pub first_layer: u32,
    /// A plain directional map (task C18): one row, read by Babylon's `ShadowGenerator` receiver (`bindShadowLight`
    /// hands it the same `shadowsInfo` and `depthValues`; its one matrix is `lightMatrix`).
    pub plain: bool,
}

/// The engine's default share of a cascade blended into the next (`shadowPasses.ts`: `cascadeBlendPercentage` 0.1).
const BLEND_DEFAULT: f32 = 0.1;
/// Babylon's blend factor with no blend (`cascadeBlendPercentage === 0 ? 10000`).
const NO_BLEND: f32 = 10_000.0;
/// The softness at which a PCSS penumbra matches the light's physical size (`lightRules.ts`' `PHYSICAL_SOFTNESS`).
pub(in crate::passes) const PHYSICAL_SOFTNESS: f32 = 0.3;
/// The largest angular diameter `pcssLightSizeUV` takes, radians (45 degrees).
const LARGEST_SOURCE: f32 = core::f32::consts::FRAC_PI_4;

/// `cascadeBlendFactor` of `FrameSettings.cascade_blend`: the reciprocal of the share, 10 for a host that said
/// nothing (0, or a value that is not a share), 10,000 for the least normal `f32` (the host's "no blend").
pub(super) fn blend_factor(blend: f32) -> f32 {
    if blend > 0.0 && blend <= f32::MIN_POSITIVE {
        return NO_BLEND;
    }
    let share = if blend.is_finite() && blend > 0.0 && blend <= 1.0 {
        blend
    } else {
        BLEND_DEFAULT
    };
    1.0 / share
}

/// PCF's kernel of a light's softness (`lightRules.ts`' `shadowKernel`): 0 low (one tap), 1 medium (three by three),
/// 2 high (five by five).
pub(in crate::passes) fn kernel(softness: f32) -> u32 {
    if softness < 0.15 {
        0
    } else if softness <= 0.6 {
        1
    } else {
        2
    }
}

/// Whether the light filters with PCSS (`lightRules.ts`' `shadowFilterFor`; a local light of
/// either kind too, ruling R162: that rule leaves a point light's out for Babylon's cube maps alone).
pub(in crate::passes) fn pcss(filter: u8, tier: u16) -> bool {
    filter == shadow_filter::PCSS && tier & tier_flags::SOFT_SHADOWS != 0
}

/// `contactHardeningLightSizeUVRatio` of a directional light (`lightRules.ts`' `pcssLightSizeUV`): four times the
/// tangent of half its angular diameter (at most 45 degrees), times its softness over the physical softness.
pub(super) fn light_size_uv(source_size: f32, softness: f32) -> f32 {
    let scale = softness.clamp(0.0, 1.0) / PHYSICAL_SOFTNESS;
    let half = 0.5 * source_size.min(LARGEST_SOURCE).max(0.0);
    4.0 * libm::tanf(half) * scale
}

/// The lengths of a column-major matrix's x, y and z rows (what multiplies a position into clip x, y and z): an
/// orthographic cascade's `2 / width`, `2 / height` and `1 / depth range`, whatever its view matrix's rotation.
pub(super) fn axis_scale(m: &[f32; 16]) -> [f32; 3] {
    let length = |a: f32, b: f32, c: f32| libm::sqrtf(a * a + b * b + c * c);
    [
        length(m[0], m[4], m[8]),
        length(m[1], m[5], m[9]),
        length(m[2], m[6], m[10]),
    ]
}

/// The ratio `a / b`, 1 where `b` is no positive number (a degenerate cascade), as Babylon's cascade 0 has.
fn ratio(a: f32, b: f32) -> f32 {
    if b > 0.0 && a.is_finite() {
        a / b
    } else {
        1.0
    }
}

/// The receiver's values for a light of `cascades.len()` cascades (1 to [`SHADOW_CASCADES`]; more are left out).
pub(super) fn light_values(light: &LightInputs, cascades: &[CascadeRow]) -> ShadowLightInputs {
    let mut out = ShadowLightInputs::default();
    let count = cascades.len().min(SHADOW_CASCADES);
    let Some(first) = cascades.first() else {
        return out;
    };
    let near = axis_scale(&first.view_projection);
    for (at, cascade) in cascades[..count].iter().enumerate() {
        out.matrices[at] = cascade.view_projection;
        out.view_frustum_z[at] = cascade.split[1];
        out.frustum_lengths[at] = cascade.split[1] - cascade.split[0];
        if at == 0 {
            out.light_size_uv_correction[0] = [1.0, 1.0];
            out.depth_correction[0] = 1.0;
        } else {
            let scale = axis_scale(&cascade.view_projection);
            out.light_size_uv_correction[at] = [ratio(scale[0], near[0]), ratio(scale[1], near[1])];
            out.depth_correction[at] = ratio(near[2], scale[2]);
        }
    }
    let width = light.map_size.max(1) as f32;
    let soft = pcss(light.filter, light.tier_flags);
    out.info = if soft {
        [
            0.0,
            1.0 / width,
            light_size_uv(light.source_size, light.softness) * width,
            0.0,
        ]
    } else {
        [0.0, width, 1.0 / width, 0.0]
    };
    out.depth_values = [first.min_z, first.min_z + first.max_z];
    out.cascade_blend_factor = blend_factor(light.cascade_blend);
    out.penumbra_darkness = 1.0;
    out.cascade_count = count as u32;
    out.first_layer = light.first_layer;
    out.filter = u32::from(soft);
    out.kernel = if soft { 1 } else { kernel(light.softness) };
    out.light = light.row;
    out.plain = u32::from(light.plain);
    out.normal_bias = light.normal_bias;
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A column-major orthographic cascade `width` by `height` metres and `depth` deep (half-z), turned about y by a
    /// quarter turn and moved, as a stabilised cascade's view and projection give it.
    fn ortho(width: f32, height: f32, depth: f32, moved: f32) -> [f32; 16] {
        let (sx, sy, sz) = (2.0 / width, 2.0 / height, 1.0 / depth);
        // the view turns x into -z and z into x (a rotation), then the projection scales
        [
            0.0, 0.0, sz, 0.0, //
            0.0, sy, 0.0, 0.0, //
            -sx, 0.0, 0.0, 0.0, //
            moved, -moved, 0.5, 1.0,
        ]
    }

    #[test]
    fn the_blend_factor_is_babylons_reciprocal_with_the_engines_default_and_no_blend() {
        assert_eq!(blend_factor(0.1), 10.0);
        assert_eq!(blend_factor(0.25), 4.0);
        assert_eq!(
            blend_factor(0.0),
            10.0,
            "a host that said nothing: the engine's 0.1"
        );
        assert_eq!(blend_factor(f32::NAN), 10.0);
        assert_eq!(blend_factor(2.0), 10.0);
        assert_eq!(blend_factor(f32::MIN_POSITIVE), 10_000.0, "no blend");
    }

    #[test]
    fn the_kernel_follows_the_softness_as_shadow_kernel_does() {
        assert_eq!(
            [0.0, 0.149, 0.15, 0.3, 0.6, 0.61, 1.0].map(kernel),
            [0, 0, 1, 1, 1, 2, 2]
        );
    }

    #[test]
    fn pcss_needs_the_lights_filter_and_the_tiers_soft_shadows() {
        assert!(pcss(shadow_filter::PCSS, tier_flags::SOFT_SHADOWS));
        assert!(!pcss(shadow_filter::PCSS, 0));
        assert!(!pcss(shadow_filter::PCF, tier_flags::SOFT_SHADOWS));
    }

    #[test]
    fn the_light_size_is_pcss_light_size_uv_of_a_directional_light() {
        // the sun, 0.53 degrees, at the physical softness: 4 tan(0.265°)
        let sun = 0.53f32.to_radians();
        let want = 4.0 * libm::tan(0.265f64.to_radians());
        assert!((f64::from(light_size_uv(sun, 0.3)) - want).abs() < 1e-7);
        assert_eq!(light_size_uv(sun, 0.0), 0.0);
        // at most 45 degrees, softness at most 1
        let most = 4.0 * libm::tan(22.5f64.to_radians()) / 0.3;
        assert!((f64::from(light_size_uv(1.5, 5.0)) - most).abs() < 1e-5);
    }

    #[test]
    fn the_corrections_are_the_extents_ratios_babylon_works_out() {
        let near = ortho(10.0, 12.0, 40.0, 3.0);
        let far = ortho(40.0, 36.0, 80.0, -7.0);
        let scale = axis_scale(&far);
        assert!((scale[0] - 0.05).abs() < 1e-7 && (scale[2] - 1.0 / 80.0).abs() < 1e-7);
        let light = LightInputs {
            row: 3,
            filter: shadow_filter::PCSS,
            softness: 0.3,
            normal_bias: 0.02,
            source_size: 0.53f32.to_radians(),
            tier_flags: tier_flags::SOFT_SHADOWS,
            cascade_blend: 0.1,
            map_size: 2048,
            first_layer: 4,
            plain: false,
        };
        let rows = [
            CascadeRow {
                view_projection: near,
                split: [0.1, 8.0],
                min_z: -5.0,
                max_z: 60.0,
            },
            CascadeRow {
                view_projection: far,
                split: [8.0, 30.0],
                min_z: -5.0,
                max_z: 60.0,
            },
        ];
        let values = light_values(&light, &rows);
        // Babylon: (max0 - min0) / (maxi - mini) in x and y, (zmaxi - zmini) / (zmax0 - zmin0)
        assert_eq!(values.light_size_uv_correction[0], [1.0, 1.0]);
        let [x, y] = values.light_size_uv_correction[1];
        assert!((x - 10.0 / 40.0).abs() < 1e-6 && (y - 12.0 / 36.0).abs() < 1e-6);
        assert!((values.depth_correction[1] - 80.0 / 40.0).abs() < 1e-5);
        assert_eq!(values.view_frustum_z[..2], [8.0, 30.0]);
        assert_eq!(values.frustum_lengths[..2], [7.9, 22.0]);
        assert_eq!(values.matrices[1], far);
        assert_eq!(values.depth_values, [-5.0, 55.0]);
        assert_eq!(values.penumbra_darkness, 1.0);
        assert_eq!(values.cascade_blend_factor, 10.0);
        assert_eq!(
            (
                values.cascade_count,
                values.first_layer,
                values.filter,
                values.kernel,
                values.light
            ),
            (2, 4, 1, 1, 3)
        );
        assert_eq!(values.normal_bias, 0.02, "the light's own, in metres");
        let ratio = light_size_uv(light.source_size, 0.3);
        assert_eq!(values.info, [0.0, 1.0 / 2048.0, ratio * 2048.0, 0.0]);
    }

    #[test]
    fn a_pcf_light_has_babylons_pcf_info_and_its_softness_kernel() {
        let light = LightInputs {
            filter: shadow_filter::PCSS,
            softness: 0.9,
            map_size: 1024,
            ..LightInputs::default()
        };
        let rows = [CascadeRow::default()];
        let values = light_values(&light, &rows);
        // PCSS asked for, but the tier has no soft shadows
        assert_eq!(values.filter, 0);
        assert_eq!(values.kernel, 2);
        assert_eq!(values.info, [0.0, 1024.0, 1.0 / 1024.0, 0.0]);
        assert_eq!(light_values(&light, &[]), ShadowLightInputs::default());
    }
}
