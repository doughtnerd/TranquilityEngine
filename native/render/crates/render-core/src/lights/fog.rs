//! The frame's fog values (task B9): the numbers `babylon/fog.ts` (`FogFeature.sync`, `syncVolumetric`, `syncGraphs`)
//! derives from the World's `Fog`, from the `Fog` fields the host writes into [`FrameSettings`], in the form the
//! frame's uniforms take. Equal to the TypeScript on vectors (`native/render/testdata/lights/fog.vectors.*`,
//! `tests/lights_fog_vectors.rs`) but for the linear colours: those are decoded by the sRGB curve
//! ([`crate::colour_space`], ruling R131), where the TypeScript raises them to 2.2.
//!
//! **What the host writes** (layout revision 6, raw component values, no clamping, no colour conversion):
//! `fog_mode` (`Fog.mode`: 0 none, 1 linear, 2 exponential; 0 with no `Fog`), `fog_flags` (`fog_flags`), `fog_color`
//! (`Fog.color`, sRGB 0 to 1), `fog_distance` (`near`, `far`, `density`, `skyboxFog`), `height_fog`
//! (`heightFogDensity`, `heightFogBase` origin-relative, `heightFogFalloff`), `volumetric_fog` (`volumetricDistance`,
//! `anisotropy`, `ambient`, `noise`), `fog_albedo` (`albedo` rgb, `noiseScale`), `fog_wind` (`wind`), `fog_light` (w one
//! less the camera's `IndoorFog` share).

use render_abi::tables::{fog_flags, fog_mode};
use render_abi::FrameSettings;

use crate::colour_space::srgb_to_linear;

/// The fog's values for the frame's uniforms. All zero (and every `on` false) without a `Fog`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct FogValues {
    /// Babylon's fog mode (`Scene.FOGMODE_*`, the uniform `vFogInfos.x`): 0 none, 2 exponential squared, 3 linear.
    pub mode: u32,
    /// Linear fog's start and end in metres (`Scene.fogStart`, `fogEnd`).
    pub start: f32,
    pub end: f32,
    /// The exponential-squared density per metre with PBR's power undone (`Scene.fogDensity`, ADR 0708).
    pub density: f32,
    /// The fog's colour as authored, sRGB (what Babylon is handed: `Scene.fogColor`).
    pub color: [f32; 3],
    /// The fog's linear colour: what height fog and PBR surfaces fog towards.
    pub linear: [f32; 3],
    /// How far the sky fades to the fog, 0 to 1 (`FogFeature.skyFog().amount`); 0 when it does not.
    pub sky: f32,
    /// Height fog on (`HeightFogState.on`).
    pub height_on: bool,
    /// Height fog's density, base height (origin-relative metres) and falloff (`HeightFogState`).
    pub height: [f32; 3],
    /// Height fog's colour (`HeightFogState.color`).
    pub height_color: [f32; 3],
    /// Volumetric fog runs (`setVolumetricFog` was given settings).
    pub volumetric_on: bool,
    /// Volumetric fog's distance, anisotropy and ambient share (`VolumetricFogSettings`).
    pub volumetric: [f32; 3],
    /// Volumetric fog's linear albedo.
    pub albedo: [f32; 3],
    /// The fog graph's values for the Fog (`VolumetricFogSettings.fog`, ADR 0676's layout, 16 floats).
    pub graph: [f32; 16],
}

/// √2.2 as `Math.sqrt(2.2)`: PBR raises the fog factor to 2.2 (ADR 0708).
fn pbr_fog_power_sqrt() -> f64 {
    libm::sqrt(2.2)
}

/// `Math.max(a, b)` for the numbers the fog clamps (no NaN, no signed zero).
fn max(a: f64, b: f64) -> f64 {
    if a > b {
        a
    } else {
        b
    }
}

/// `Math.min(a, b)`, as [`max`].
fn min(a: f64, b: f64) -> f64 {
    if a < b {
        a
    } else {
        b
    }
}

/// An authored colour (sRGB, as the component gives it: not clamped) as linear light.
fn to_linear(c: [f64; 3]) -> [f64; 3] {
    c.map(srgb_to_linear)
}

fn f32x3(c: [f64; 3]) -> [f32; 3] {
    [c[0] as f32, c[1] as f32, c[2] as f32]
}

/// The frame's fog values from `settings` (see the module's head). Allocates nothing.
///
/// A frame with `fog_mode` none and no `fog_flags` has no `Fog`, or one that draws nothing (no distance fog, height
/// fog, sky fade or volumetric fog): the layout cannot tell the two apart and their values are unseen, so both give
/// all zero.
///
/// The colours are the World's own, whatever `Fog.colorMode` is: what light reaches the fog is the lighting's to say
/// (`fog_flags::LIT`), which has the suns, the ambient light and the environment.
pub fn fog_values(settings: &FrameSettings) -> FogValues {
    let flags = settings.fog_flags;
    if settings.fog_mode == fog_mode::NONE && flags == 0 {
        return FogValues::default();
    }
    let d = settings.fog_distance.map(f64::from);
    let hf = settings.height_fog.map(f64::from);
    let vf = settings.volumetric_fog.map(f64::from);
    let al = settings.fog_albedo.map(f64::from);
    let wind = settings.fog_wind.map(f64::from);
    let c = settings.fog_color.map(f64::from);
    let exp = settings.fog_mode == fog_mode::EXPONENTIAL;
    let mode = match settings.fog_mode {
        fog_mode::NONE => 0,
        fog_mode::EXPONENTIAL => 2,
        _ => 3,
    };
    let color = [c[0], c[1], c[2]];
    let linear = to_linear(color);
    // The camera's share of the analytic fog in an `IndoorFog` (ADR 0814), which volumetric fog does without.
    let share = if flags & fog_flags::VOLUMETRIC != 0 {
        1.0
    } else {
        min(1.0, max(0.0, 1.0 - f64::from(settings.fog_light[3])))
    };
    let reach = 1.0 / max(share, 1e-6);
    let density = (max(0.0, d[2]) * share) / if exp { pbr_fog_power_sqrt() } else { 1.0 };
    let start = max(0.0, d[0]) * reach;
    let end = max(start + 1e-3, d[1] * reach);
    let sky = if flags & fog_flags::AFFECTS_SKYBOX != 0 {
        min(1.0, max(0.0, d[3]))
    } else {
        0.0
    };
    let height_on = flags & fog_flags::HEIGHT != 0;
    let height_density = max(0.0, hf[0]) * share;
    let height_falloff = max(1e-4, hf[2]);
    let mut out = FogValues {
        mode,
        start: start as f32,
        end: end as f32,
        density: density as f32,
        color: f32x3(color),
        linear: f32x3(linear),
        sky: sky as f32,
        height_on,
        height: [height_density as f32, hf[1] as f32, height_falloff as f32],
        height_color: f32x3(linear),
        ..FogValues::default()
    };
    if flags & fog_flags::VOLUMETRIC != 0 {
        let albedo = to_linear([al[0], al[1], al[2]]);
        out.volumetric_on = true;
        out.volumetric = [
            max(1.0, vf[0]) as f32,
            min(0.9, max(-0.9, vf[1])) as f32,
            min(1.0, max(0.0, vf[2])) as f32,
        ];
        out.albedo = f32x3(albedo);
        let g = &mut out.graph;
        g[0] = albedo[0] as f32;
        g[1] = albedo[1] as f32;
        g[2] = albedo[2] as f32;
        g[4] = if height_on {
            max(0.0, hf[0]) as f32
        } else {
            0.0
        };
        g[5] = hf[1] as f32;
        g[6] = height_falloff as f32;
        g[8] = min(1.0, max(0.0, vf[3])) as f32;
        g[9] = max(0.01, al[3]) as f32;
        g[12] = wind[0] as f32;
        g[13] = wind[1] as f32;
        g[14] = wind[2] as f32;
    }
    out
}
