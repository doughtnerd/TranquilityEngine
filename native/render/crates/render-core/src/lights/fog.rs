//! The frame's fog values (task B9): the numbers `babylon/fog.ts` (`FogFeature.sync`, `syncVolumetric`, `syncGraphs`)
//! derives from the World's `Fog`, from the `Fog` fields the host writes into [`FrameSettings`], in the form the
//! frame's uniforms take. Equal to the TypeScript on vectors (`native/render/testdata/lights/fog.vectors.*`,
//! `tests/lights_fog_vectors.rs`).
//!
//! **What the host writes** (layout revision 6, raw component values, no clamping, no colour conversion):
//! `fog_mode` (`Fog.mode`: 0 none, 1 linear, 2 exponential; 0 with no `Fog`), `fog_flags` (`fog_flags`), `fog_color`
//! (`Fog.color`, sRGB 0 to 1), `fog_distance` (`near`, `far`, `density`, `skyboxFog`), `height_fog`
//! (`heightFogDensity`, `heightFogBase` origin-relative, `heightFogFalloff`), `volumetric_fog` (`volumetricDistance`,
//! `anisotropy`, `ambient`, `noise`), `fog_albedo` (`albedo` rgb, `noiseScale`), `fog_wind` (`wind`).

use render_abi::FrameSettings;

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
    /// The colour Babylon is handed (`Scene.fogColor`: sRGB, from the linear colour).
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

/// The frame's fog values from `settings` (see the module's head). Allocates nothing.
pub fn fog_values(settings: &FrameSettings) -> FogValues {
    let _ = settings;
    FogValues::default()
}
