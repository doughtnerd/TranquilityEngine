//! The fog's part of the row: the World's distance and height fog as Babylon's shaders take them
//! ([`crate::lights::FogValues`]), and the light reaching it.

use render_abi::FrameSettings;
use render_shader::lighting::{flag, LightingRow};

use crate::lights::FogValues;

/// Writes the fog into `row`; nothing of a World with none.
pub(super) fn pack(row: &mut LightingRow, fog: &FogValues, settings: &FrameSettings) {
    let three = |[x, y, z]: [f32; 3], w: f32| [x, y, z, w];
    row.fog_colour = three(fog.linear, fog.mode as f32);
    row.fog = [fog.start, fog.end, fog.density, fog.sky];
    row.fog_light = settings.fog_light;
    if fog.mode != 0 {
        row.counts[0] |= flag::FOG_DISTANCE;
    }
    if fog.height_on {
        row.height_fog = three(fog.height, 0.0);
        row.height_fog_colour = three(fog.height_color, 0.0);
        row.counts[0] |= flag::FOG_HEIGHT;
    }
}
