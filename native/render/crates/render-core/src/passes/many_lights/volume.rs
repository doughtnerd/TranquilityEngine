//! The froxel volume (`src/engine/render/manyLights/volume.ts`): the point and spot lights of the table in the air, sampled
//! and traced a froxel of half the fog's grid each way. The fog reads its light, and a blended surface how much of the
//! lights reaches it.

use render_abi::tables::fog_flags;

use super::chains::VolumeRoom;
use super::rules::Tier;
use crate::lights::fog_values;
use crate::FrameContext;

/// The words of `MlVolumeParams`.
const WORDS: usize = 16;
/// The lights a froxel weighs at most (`VOLUME_CANDIDATES`), and the froxels a cell of the volume's grid covers.
const CANDIDATES: f32 = 64.0;
const CELL: u32 = 8;

/// A lit view's volumetric fog, as `passes/froxels` planned it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Air {
    /// The view's row.
    pub view: u32,
    /// Its froxels: columns, rows, slices.
    pub grid: [u32; 3],
    /// The depths the first slice begins and the last ends at.
    pub range: [f32; 2],
}

/// Whether the frame's fog takes the volume: a froxel's light is one sample's, so it is taken where the fog's own frames
/// are blended, and the fog walks the lights itself where they are not.
pub fn asked(frame: &FrameContext, tier: &Tier) -> bool {
    tier.volume_samples != 0 && frame.settings.fog_flags & fog_flags::TEMPORAL != 0
}

/// The volume's froxels in a fog of `grid`, and how many of its slices stand in a row of the atlas.
pub fn half(grid: [u32; 3]) -> ([u32; 3], u32) {
    let half = grid.map(|side| side.div_ceil(2).max(1));
    let mut across = 1;
    while across * across < half[2] {
        across += 1;
    }
    (half, across)
}

/// The atlas's texels and the cells of the volume's own grid of lights.
pub fn room(grid: [u32; 3]) -> VolumeRoom {
    let ([x, y, z], across) = half(grid);
    VolumeRoom {
        atlas: [x * across, y * z.div_ceil(across)],
        cells: [x, y, z].map(|side| side.div_ceil(CELL)).iter().product(),
    }
}

/// The froxels of the volume.
pub fn froxels(grid: [u32; 3]) -> u32 {
    half(grid).0.iter().product()
}

/// The words of the volume's block for a view whose fog is `air`, in its frame `frame`.
pub fn params(air: &Air, tier: &Tier, context: &FrameContext) -> [u32; WORDS] {
    let frame = context.settings.frame;
    let ([x, y, z], across) = half(air.grid);
    let turn = (frame & 7) + 1;
    let [columns, rows, slices] = air.grid.map(|side| side as f32);
    [
        columns,
        rows,
        slices,
        air.range[0],
        air.range[1],
        fog_values(&context.settings).volumetric[1],
        tier.volume_samples as f32,
        CANDIDATES,
        x as f32,
        y as f32,
        z as f32,
        across as f32,
        halton(turn, 2),
        halton(turn, 3),
        halton(turn, 5),
        (frame & 0x00ff_ffff) as f32,
    ]
    .map(f32::to_bits)
}

/// The radical inverse of `index` in `base` (`volumetricGrid.ts`' `halton`).
fn halton(mut index: u32, base: u32) -> f32 {
    let (mut place, mut sum) = (1.0f64, 0.0f64);
    while index > 0 {
        place /= f64::from(base);
        sum += place * f64::from(index % base);
        index /= base;
    }
    sum as f32
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `volume.ts`' `volumeGrid` and `volumeCells`.
    #[test]
    fn a_volume_is_half_the_fogs_grid_each_way_its_slices_side_by_side() {
        assert_eq!(half([160, 90, 64]), ([80, 45, 32], 6));
        assert_eq!(room([160, 90, 64]).atlas, [480, 270]);
        assert_eq!(room([160, 90, 64]).cells, 10 * 6 * 4);
        assert_eq!(half([1, 3, 129]), ([1, 2, 65], 9));
        assert_eq!(room([1, 3, 129]).atlas, [9, 16]);
        assert_eq!(froxels([160, 90, 64]), 80 * 45 * 32);
    }

    #[test]
    fn a_froxels_place_goes_through_the_halton_points() {
        assert_eq!([1, 2, 3, 4, 8].map(|index| halton(index, 2)), [0.5, 0.25, 0.75, 0.125, 0.0625]);
        let thirds = [1, 2, 3, 5].map(|index| halton(index, 3));
        assert_eq!(thirds, [1.0 / 3.0, 2.0 / 3.0, 1.0 / 9.0, 7.0 / 9.0]);
        assert_eq!(halton(6, 5), 0.24);
    }
}
