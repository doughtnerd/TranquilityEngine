//! Which froxels a view's volumetric fog has, for the sun's pages its columns read (ADR 0812): the fog's own grid
//! ([`grid`]). A frame without volumetric fog has none, and nothing marks for them.

use render_abi::tables::fog_flags;
use render_abi::FrameSettings;

use super::rows::Froxels;
use crate::passes::froxels::grid;
use crate::passes::kinds::screen_pass::Lens;

/// The froxels of a view of `size` pixels.
pub fn of(settings: &FrameSettings, lens: &Lens, size: [u32; 2]) -> Option<Froxels> {
    if settings.fog_flags & fog_flags::VOLUMETRIC == 0 {
        return None;
    }
    let fit = grid::fit(core::iter::once(size), grid::quality(settings.fog_wind[3]));
    let grid::Grid { size, .. } = grid::Grid::of(size, fit, 0);
    let [start, _, end] = grid::slicing(size[2], lens.near, lens.far, settings.volumetric_fog[0]);
    Some(Froxels { size, ends: [start, end], doubling: grid::SLICES_A_DOUBLING as f32 })
}
