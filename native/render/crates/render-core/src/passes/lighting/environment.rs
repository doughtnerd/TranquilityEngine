//! The environment's part of the row: what its own module (`passes/environment/`, task D13a) says this frame is lit by
//! ([`Sky`]), copied whole. Without one, or at an intensity of 0, the flag is clear and the shader reads none of it.
//!
//! A turn or an intensity is the row's alone: the cube is not filtered again.

use render_device::TextureViewId;
use render_shader::lighting::{flag, EnvironmentLight, LightingRow};

/// The environment as its module filtered it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sky {
    /// The view of the prefiltered cube, for `sky_cube`, and its generation.
    pub cube: (TextureViewId, u32),
    pub light: EnvironmentLight,
}

/// Writes the environment into `row`.
pub(super) fn pack(row: &mut LightingRow, sky: Option<&Sky>) {
    let Some(sky) = sky.filter(|sky| sky.light.turn[2] > 0.0) else {
        return;
    };
    row.counts[0] |= flag::ENVIRONMENT;
    row.environment = sky.light;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_environment_that_gives_light_is_in_the_row_whole_and_another_not_at_all() {
        let light = EnvironmentLight {
            harmonics: core::array::from_fn(|at| [at as f32, 2.0, 3.0, 0.0]),
            turn: [0.6, 0.8, 0.75, 256.0],
            levels: [8.0, 0.0, 0.0, 0.0],
        };
        let sky = Sky { cube: (TextureViewId::NULL, 0), light };
        let mut row = LightingRow::NONE;
        pack(&mut row, Some(&sky));
        assert_eq!(row, LightingRow { counts: [flag::ENVIRONMENT, 0, 0, 0], environment: light, ..LightingRow::NONE });

        let black = Sky { light: EnvironmentLight { turn: [0.6, 0.8, 0.0, 256.0], ..light }, ..sky };
        for none in [None, Some(&black)] {
            let mut row = LightingRow::NONE;
            pack(&mut row, none);
            assert_eq!(row, LightingRow::NONE);
        }
    }
}
