//! The fog's part of the row: the World's distance and height fog as Babylon's shaders take them
//! ([`crate::lights::FogValues`]), whether the frame's lights light it, and each view's fog volumes, whose records stand
//! in the buffer of the captures ([`super::captures`]) behind them.

use render_abi::tables::fog_flags;
use render_abi::{FrameSettings, View};
use render_shader::lighting::{flag, LightingRow};

use super::captures::Captures;
use crate::lights::volumes::{medium, MAX_VOLUMES};
use crate::lights::FogValues;
use crate::FrameContext;

/// The words of a volume's record (`FOG_VOLUME_RECORD` of `shaders/lighting/fog.wgsl`), and the most a view's take.
const RECORD: usize = 20;
pub(super) const VIEW_WORDS: usize = MAX_VOLUMES * RECORD;

/// Writes the fog into `row`; nothing of a World with none.
pub(super) fn pack(row: &mut LightingRow, fog: &FogValues, settings: &FrameSettings) {
    let three = |[x, y, z]: [f32; 3], w: f32| [x, y, z, w];
    row.fog_colour = three(fog.linear, fog.mode as f32);
    row.fog = [fog.start, fog.end, fog.density, fog.sky];
    let lit = settings.fog_flags & fog_flags::LIT != 0;
    let forward = settings.volumetric_fog[1].clamp(-0.9, 0.9);
    row.fog_light = [f32::from(u8::from(lit)), forward, 0.0, 0.0];
    if fog.mode != 0 {
        row.counts[0] |= flag::FOG_DISTANCE;
    }
    if fog.height_on {
        row.height_fog = three(fog.height, 0.0);
        row.height_fog_colour = three(fog.height_color, 0.0);
        row.counts[0] |= flag::FOG_HEIGHT;
    }
}

/// The light a lit fog has with `row`, taken over every direction alike: `fog_radiance` of `lighting/fog.wgsl` in the mean.
pub(super) fn light(row: &LightingRow) -> [f32; 3] {
    let environment = if row.counts[0] & flag::ENVIRONMENT != 0 { row.environment.turn[2] } else { 0.0 };
    core::array::from_fn(|c| {
        let suns: f32 = row.suns[..row.counts[1] as usize].iter().map(|sun| sun.radiance[c]).sum();
        let around = row.environment.harmonics[0][c].max(0.0) * environment;
        row.ambient_radiance[c] + around + suns / (4.0 * core::f32::consts::PI)
    })
}

/// Writes what a view has of its own into its `row`: whether it is orthographic, and the fog volumes that the light
/// stage chose for it, their records put into `records`.
pub(super) fn pack_view(row: &mut LightingRow, view: u32, frame: &FrameContext, records: &mut Captures) {
    let views = frame.scene.views();
    // SAFETY: read between the plan that published the tables and the frame's last pass; nothing writes them.
    let (projection, chosen) =
        unsafe { (views.column(View::projection).get(view as usize), frame.lights.view_fog_volumes(view)) };
    row.height_fog[3] = f32::from(u8::from(projection.is_some_and(|projection| projection[15] == 1.0)));
    for volume in chosen.iter().filter_map(|&row| medium(frame, row as usize)) {
        let mut record = [0; RECORD];
        let values = volume.to_unit.iter().chain(&volume.look).chain(core::iter::once(&volume.falloff));
        for (word, value) in record.iter_mut().zip(values) {
            *word = value.to_bits();
        }
        let Some(first) = records.add(&record) else {
            return;
        };
        if row.fog_light[3] == 0.0 {
            row.fog_light[2] = first as f32;
        }
        row.fog_light[3] += 1.0;
    }
}
