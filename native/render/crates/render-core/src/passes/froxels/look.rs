//! What the fog's kernels are told of a view (`View` of `shaders/fog/view.wgsl`; CM4, task D12a). Pure functions.

use render_abi::tables::fog_flags;
use render_abi::FrameSettings;

use super::grid::{self, Grid, Sampling};
use super::media::Held;
use crate::lights::FogValues;
use crate::passes::kinds::screen_pass::{Kept, Lens};

/// The words of a view's block.
pub const VIEW_WORDS: usize = render_shader::fog::VIEW_BYTES / 4;
/// The word that says the frame before's fog is this view's.
pub const REMEMBERS: usize = 78;
/// How much of the frame before a froxel keeps: Unreal's `r.VolumetricFog.HistoryWeight`.
const KEPT: f32 = 0.9;

/// What the frame before's fog was made with.
#[derive(Clone, Copy, Debug)]
pub struct Before {
    pub seen: Kept,
    pub grid: Grid,
    /// Where its slices stood.
    pub slicing: [f32; 3],
}

impl Before {
    /// Whether the fog of `now` goes on from this: the view does, and its froxels are the same ones.
    pub fn goes_on(&self, now: &Before, shift: [f32; 4]) -> bool {
        self.seen.goes_on(&now.seen, shift) && self.grid == now.grid && self.slicing == now.slicing
    }
}

/// A view's block.
pub struct Look<'a> {
    pub settings: &'a FrameSettings,
    pub fog: &'a FogValues,
    pub lens: &'a Lens,
    pub now: &'a Before,
    /// The world to the clip space of the frame before, and how far the render origin moved since.
    pub previous: &'a [f32; 16],
    pub shift: [f32; 4],
    pub media: Held,
}

/// Where noise of `scale` metres a patch that drifts with `wind` is met: `position * w + xyz`, for an origin-relative
/// position. Worked out in doubles, for the origin and the time are large, and brought back into the noise's own period:
/// its hash takes a cell's number times 0.1031, whole every ten thousand.
pub fn drift(settings: &FrameSettings, wind: [f32; 3], scale: f32) -> [f32; 4] {
    const PERIOD: f64 = 10_000.0;
    let scale = f64::from(scale).max(0.01);
    let at = |axis: usize| {
        let cells = (settings.render_origin[axis] - f64::from(wind[axis]) * settings.time) / scale;
        (cells - libm::floor(cells / PERIOD) * PERIOD) as f32
    };
    [at(0), at(1), at(2), (1.0 / scale) as f32]
}

impl Look<'_> {
    /// Its words; [`REMEMBERS`] is left 0.
    pub fn words(&self) -> [u32; VIEW_WORDS] {
        let Look { settings, fog, lens, now, media, .. } = self;
        let (p, graph) = (&lens.projection, &fog.graph);
        let flat = lens.is_orthographic();
        let [x, y, width, height] = now.seen.rect.map(|pixels| pixels as f32);
        // the clip space's x is `p0 x + p8 z` over z in a perspective view, `p0 x + p12` in an orthographic one
        let middle = if flat { [p[12], p[13]] } else { [p[8], p[9]] };
        let place = [
            2.0 / (width * p[0]),
            -2.0 / (height * p[5]),
            (-1.0 - middle[0]) / p[0],
            (1.0 - middle[1]) / p[5],
        ];
        let [ex, ey, ez] = now.seen.eye;
        let has = |flag: u8| settings.fog_flags & flag != 0;
        let blended = has(fog_flags::TEMPORAL);
        let sampling = if has(fog_flags::SAMPLING_SUPERSAMPLED) {
            Sampling::Supersampled
        } else if has(fog_flags::SAMPLING_JITTERED) {
            Sampling::Jittered
        } else {
            Sampling::Stable
        };
        let [across, down] = grid::place(settings.frame, blended);
        let [start, scale, end] = now.slicing;
        let [_, forward, ambient] = fog.volumetric;
        let (to_previous, previous_depth) = lens.to_previous(self.previous, self.shift);
        let mut out = [0u32; VIEW_WORDS];
        let mut at = 0;
        let mut floats = |values: &[f32]| {
            for value in values {
                out[at] = value.to_bits();
                at += 1;
            }
        };
        floats(&lens.view);
        floats(&lens.world());
        floats(&to_previous);
        floats(&previous_depth);
        floats(&[ex, ey, ez, f32::from(u8::from(flat))]);
        floats(&place);
        floats(&[0.0; 4]);
        floats(&[start, scale, end, now.grid.pixels as f32]);
        floats(&[x, y, width, height]);
        floats(&grid::points(sampling, settings.frame, blended));
        floats(&[across, down, 0.0, KEPT]);
        floats(&[graph[4], graph[5], graph[6], graph[8]]);
        floats(&drift(settings, [graph[12], graph[13], graph[14]], graph[9]));
        floats(&[graph[0], graph[1], graph[2], forward]);
        floats(&[0.0; 4]);
        let misses = grid::misses(settings.frame, blended);
        let places = misses.map_or(1.0, |places| places.len() as f32);
        floats(&[ambient, f32::from(u8::from(media.particles.is_some())), places, 0.0]);
        misses.unwrap_or_default().iter().for_each(|place| floats(place));
        out[60..63].copy_from_slice(&now.grid.size);
        out[63] = now.grid.first;
        let [records, lists] = media.particles.unwrap_or_default();
        out[92..96].copy_from_slice(&[media.volumes, media.count, records, lists]);
        out
    }
}
