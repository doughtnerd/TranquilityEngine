//! Which froxels a view's volumetric fog has, for the sun's pages its columns read (ADR 0812). A frame without
//! volumetric fog has none, and nothing marks for them.
//!
//! The numbers are `src/engine/render/volumetricGrid.ts`'. Task D12a's grid (`passes/froxels/grid.rs`) holds them for the
//! fog itself: once it is in the tree, this calls it, and a view's columns are the fog's by construction.

use render_abi::tables::fog_flags;
use render_abi::FrameSettings;

use super::rows::Froxels;
use crate::passes::kinds::screen_pass::Lens;

/// The nearest the slices start, metres.
const START_LEAST: f32 = 0.1;
/// The slices from one depth to twice it.
const SLICES_A_DOUBLING: f32 = 32.0;

/// The pixels a froxel covers each way and the slices, by the tier of the fog (`FrameSettings.fog_wind`'s w: 1 low, 2
/// medium, any other the high one's).
fn quality(tier: f32) -> (u32, u32) {
    match tier as i32 {
        1 => (16, 64),
        2 => (12, 96),
        _ => (8, 128),
    }
}

/// The froxels of a view of `size` pixels.
pub fn of(settings: &FrameSettings, lens: &Lens, size: [u32; 2]) -> Option<Froxels> {
    if settings.fog_flags & fog_flags::VOLUMETRIC == 0 {
        return None;
    }
    let (pixels, slices) = quality(settings.fog_wind[3]);
    let [columns, rows] = size.map(|side| side.div_ceil(pixels).max(1));
    let start = lens.near.max(START_LEAST);
    let end = settings.volumetric_fog[0].max(0.0).min(lens.far).max(start * 1.001);
    Some(Froxels { size: [columns, rows, slices], ends: [start, end], doubling: SLICES_A_DOUBLING })
}
