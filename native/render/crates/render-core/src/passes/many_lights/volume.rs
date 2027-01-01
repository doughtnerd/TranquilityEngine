//! The froxel volume (`src/engine/render/manyLights/volume.ts`): the point and spot lights of the table in the air, sampled
//! and traced a froxel. The fog reads its light, and a blended surface how much of the lights reaches it.
//!
//! Its froxels are as wide as the fog's and two of its slices deep, where Unreal's (and `volume.ts`' `volumeGrid`) are two
//! of the fog's each way: a lamp's beam is a few of the fog's froxels wide near the lamp, and of froxels twice as wide it
//! was a smear that drifted (K134).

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
/// The most texels of its atlas each way: WebGPU's least `maxTextureDimension2D`.
const ATLAS_MOST: u32 = 8192;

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

/// How the volume's froxels lie in a fog.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Froxels {
    /// Columns, rows, slices.
    pub sides: [u32; 3],
    /// How many of its slices stand in a row of the atlas.
    pub across: u32,
    /// The fog's columns and rows a froxel covers: 1, or 2 in a fog so wide that the atlas would have no room.
    pub covers: u32,
}

impl Froxels {
    /// Those of a fog of `grid`.
    pub fn of(grid: [u32; 3]) -> Froxels {
        let slices = grid[2].div_ceil(2).max(1);
        let mut across = 1;
        while across * across < slices {
            across += 1;
        }
        let of = |covers: u32| {
            let side = |fogs: u32| fogs.div_ceil(covers).max(1);
            Froxels { sides: [side(grid[0]), side(grid[1]), slices], across, covers }
        };
        Some(of(1)).filter(|fine| fine.atlas().iter().all(|&side| side <= ATLAS_MOST)).unwrap_or_else(|| of(2))
    }

    /// The atlas's texels.
    pub fn atlas(&self) -> [u32; 2] {
        let [x, y, z] = self.sides;
        [x * self.across, y * z.div_ceil(self.across)]
    }

    /// The columns and rows of it that a blended surface reads (`lighting/screen.wgsl`'s `many_froxel`), two of the fog's
    /// each: the picture they are laid in (`resolve.rs`) is the view's size, which the finer ones may not fit in.
    pub fn laid(&self) -> [u32; 2] {
        let [x, y, _] = self.sides;
        if self.covers == 1 { [x.div_ceil(2), y.div_ceil(2)] } else { [x, y] }
    }

    /// The lights a froxel picks. Four of the finer ones stand where one did, and have as little noise with half the picks.
    fn picks(&self, tier: &Tier) -> u32 {
        if self.covers == 1 { tier.volume_samples.div_ceil(2) } else { tier.volume_samples }
    }
}

/// The atlas's texels and the cells of the volume's own grid of lights.
pub fn room(grid: [u32; 3]) -> VolumeRoom {
    let froxels = Froxels::of(grid);
    VolumeRoom { atlas: froxels.atlas(), cells: froxels.sides.map(|side| side.div_ceil(CELL)).iter().product() }
}

/// The froxels of the volume.
pub fn froxels(grid: [u32; 3]) -> u32 {
    Froxels::of(grid).sides.iter().product()
}

/// The words of the volume's block for a view whose fog is `air`, in its frame `frame`.
pub fn params(air: &Air, tier: &Tier, context: &FrameContext) -> [u32; WORDS] {
    let frame = context.settings.frame;
    let froxels = Froxels::of(air.grid);
    let [x, y, z] = froxels.sides;
    let turn = (frame & 7) + 1;
    let [columns, rows, slices] = air.grid.map(|side| side as f32);
    [
        columns,
        rows,
        slices,
        air.range[0],
        air.range[1],
        fog_values(&context.settings).volumetric[1],
        froxels.picks(tier) as f32,
        CANDIDATES,
        x as f32,
        y as f32,
        z as f32,
        froxels.across as f32,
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

    #[test]
    fn a_volumes_froxels_are_as_wide_as_the_fogs_and_two_slices_deep_its_slices_side_by_side() {
        assert_eq!(Froxels::of([160, 90, 64]), Froxels { sides: [160, 90, 32], across: 6, covers: 1 });
        assert_eq!(room([160, 90, 64]).atlas, [960, 540]);
        assert_eq!(room([160, 90, 64]).cells, 20 * 12 * 4);
        assert_eq!(Froxels::of([1, 3, 129]), Froxels { sides: [1, 3, 65], across: 9, covers: 1 });
        assert_eq!(room([1, 3, 129]).atlas, [9, 24]);
        assert_eq!(froxels([160, 90, 64]), 160 * 90 * 32);
    }

    #[test]
    fn a_fog_too_wide_for_the_atlas_has_froxels_of_two_each_way() {
        assert_eq!(Froxels::of([1024, 576, 128]).atlas(), [8192, 4608]);
        let wide = Froxels::of([1025, 576, 128]);
        assert_eq!(wide, Froxels { sides: [513, 288, 64], across: 8, covers: 2 });
        assert_eq!(wide.atlas(), [4104, 2304]);
    }

    #[test]
    fn a_blended_surface_reads_two_of_the_fogs_froxels_each_way_whatever_the_volume_has() {
        for (grid, laid) in [([160, 90, 64], [80, 45]), ([107, 61, 96], [54, 31]), ([1, 1, 1], [1, 1]), ([1025, 576, 128], [513, 288])] {
            assert_eq!(Froxels::of(grid).laid(), laid, "{grid:?}");
        }
    }

    #[test]
    fn a_finer_froxel_picks_half_the_lights_and_no_fewer_than_one() {
        let picks = |grid| [1, 2].map(|at| Froxels::of(grid).picks(&crate::passes::many_lights::rules::TIERS[at]));
        assert_eq!(picks([160, 90, 64]), [1, 1]);
        assert_eq!(picks([1025, 576, 128]), [1, 2]);
    }

    #[test]
    fn a_froxels_place_goes_through_the_halton_points() {
        assert_eq!([1, 2, 3, 4, 8].map(|index| halton(index, 2)), [0.5, 0.25, 0.75, 0.125, 0.0625]);
        let thirds = [1, 2, 3, 5].map(|index| halton(index, 3));
        assert_eq!(thirds, [1.0 / 3.0, 2.0 / 3.0, 1.0 / 9.0, 7.0 / 9.0]);
        assert_eq!(halton(6, 5), 0.24);
    }
}
