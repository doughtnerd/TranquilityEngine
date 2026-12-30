//! The environment's part of the row: its turn, its intensity and, with a filtered cube ([`Sky`], what the environment's
//! own module hands over), its irradiance and the cube's last level. Without one the flag is clear and the shader reads
//! neither.

use render_abi::FrameSettings;
use render_shader::lighting::{flag, LightingRow};

use crate::gpu::PooledTexture;

/// The environment as its module filtered it (task D13a).
#[derive(Clone, Copy, Debug)]
pub struct Sky {
    /// The prefiltered cube through a `Cube` view of every level: `sky_cube`.
    pub cube: PooledTexture,
    /// Its levels, by growing roughness.
    pub levels: u32,
    /// Its irradiance: nine spherical harmonics, linear rgb.
    pub irradiance: [[f32; 3]; 9],
}

/// Writes the environment into `row`. A turn or an intensity is the row's alone: the cube is not filtered again.
pub(super) fn pack(row: &mut LightingRow, sky: Option<&Sky>, settings: &FrameSettings) {
    let [intensity, _, _, turn] = settings.environment;
    let (sin, cos) = libm::sincosf(turn);
    row.environment = [cos, sin, intensity, 0.0];
    let Some(sky) = sky else {
        return;
    };
    row.counts[0] |= flag::ENVIRONMENT;
    row.environment[3] = sky.levels.saturating_sub(1) as f32;
    for (out, [r, g, b]) in row.irradiance.iter_mut().zip(sky.irradiance) {
        *out = [r, g, b, 0.0];
    }
}

#[cfg(test)]
mod tests {
    use render_device::texture_usage;
    use render_null::NullDevice;

    use super::*;
    use crate::gpu::{GpuContext, Label, TextureSpec};

    #[test]
    fn a_turn_and_an_intensity_are_written_without_a_cube_and_the_rest_with_one() {
        let settings = FrameSettings {
            environment: [0.75, 0.5, 0.25, core::f32::consts::FRAC_PI_2],
            ..FrameSettings::default()
        };
        let mut row = LightingRow::NONE;
        pack(&mut row, None, &settings);
        assert!(row.environment[0].abs() < 1e-7, "{:?}", row.environment);
        assert_eq!(row.environment[1..], [1.0, 0.75, 0.0]);
        assert_eq!(row.counts[0], 0);
        assert_eq!(row.irradiance, LightingRow::NONE.irradiance);

        let irradiance = core::array::from_fn(|at| [at as f32, 2.0, 3.0]);
        let spec = TextureSpec { width: 4, height: 4, depth_or_layers: 6, mip_levels: 3, usage: texture_usage::TEXTURE_BINDING, ..TextureSpec::default() };
        let label = Label::new("environment", "sky", "cube");
        let cube = GpuContext::default().texture(&mut NullDevice::new(), label, &spec).unwrap();
        let sky = Sky { cube, levels: 3, irradiance };
        pack(&mut row, Some(&sky), &settings);
        assert_eq!(row.counts[0], flag::ENVIRONMENT);
        assert_eq!(row.environment[3], 2.0);
        assert_eq!(row.irradiance[8], [8.0, 2.0, 3.0, 0.0]);
    }
}
