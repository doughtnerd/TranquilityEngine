//! Where a view's froxels are (CM4, task D12a): the numbers of `src/engine/render/volumetricGrid.ts`, Unreal's
//! (`r.VolumetricFog.GridPixelSize`, `GridSizeZ`, `DepthDistributionScale`, `Jitter`), and how the grids of one picture
//! stand side by side in one volume. Pure functions; `shaders/fog/grid.wgsl` is their other half.

/// The most froxels a volume has each way: WebGPU's least `maxTextureDimension3D`.
pub const SIDE_MOST: u32 = 2048;
/// The nearest the slices start, metres: a camera's near plane is often closer, and thin slices there would be wasted.
const START_LEAST: f64 = 0.1;
/// The slices from one depth to twice it.
pub const SLICES_A_DOUBLING: f64 = 32.0;
/// The frames the places a froxel is read at go round in.
const TURNS: u32 = 8;

/// How fine a quality tier's froxels are.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Quality {
    /// The pixels a froxel covers each way.
    pub pixels: u32,
    pub slices: u32,
}

/// The froxels of the tier's volumetric fog: 1 low, 2 medium, 3 high (`FrameSettings.fog_grid`). Any other
/// number is the high tier's: Unreal's own grid.
pub fn quality(tier: f32) -> Quality {
    let (pixels, slices) = match tier as i32 {
        1 => (16, 64),
        2 => (12, 96),
        _ => (8, 128),
    };
    Quality { pixels, slices }
}

/// A view's froxels: its box of the volume of its target set.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Grid {
    /// Columns, rows and slices.
    pub size: [u32; 3],
    /// Its first column in the volume.
    pub first: u32,
    /// The pixels a froxel covers each way.
    pub pixels: u32,
}

impl Grid {
    /// The grid of a view of `size` pixels in a volume of `fit`, from column `first`.
    pub fn of(size: [u32; 2], fit: Fit, first: u32) -> Grid {
        let [columns, rows] = across(size, fit.pixels);
        Grid { size: [columns, rows, fit.volume[2]], first, pixels: fit.pixels }
    }
}

/// How the grids of a target set's views fit into its volume.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Fit {
    /// The pixels a froxel covers each way.
    pub pixels: u32,
    /// The volume's size: the grids side by side.
    pub volume: [u32; 3],
}

/// The columns and rows of `pixels` pixels that cover `size`.
fn across(size: [u32; 2], pixels: u32) -> [u32; 2] {
    size.map(|side| side.div_ceil(pixels).max(1))
}

/// Fits the grids of views of `sizes` pixels side by side into one volume. Their froxels are `quality`'s, or as much
/// larger, a pixel at a time, as it takes for them to fit.
pub fn fit(sizes: impl Iterator<Item = [u32; 2]> + Clone, quality: Quality) -> Fit {
    let volume = |pixels: u32| {
        sizes.clone().fold([0, 0], |[columns, rows], size| {
            let [wide, high] = across(size, pixels);
            [columns + wide, rows.max(high)]
        })
    };
    let mut pixels = quality.pixels;
    let mut whole = volume(pixels);
    // (255: what `lighting.froxels` has room for; thirty views across the widest target need fewer)
    while whole.iter().any(|&side| side > SIDE_MOST) && pixels < 255 {
        pixels += 1;
        whole = volume(pixels);
    }
    Fit { pixels, volume: [whole[0], whole[1], quality.slices] }
}

/// Where `slices` slices stand in a view from `near` to `far` (0: no end) with fog up to `distance`, metres: the depth
/// the first begins at, the scale of their logarithm, and the depth the last ends at.
pub fn slicing(slices: u32, near: f32, far: f32, distance: f32) -> [f32; 3] {
    let start = f64::from(near).max(START_LEAST);
    let far = if far > 0.0 { f64::from(far) } else { f64::INFINITY };
    let end = f64::from(distance).max(0.0).min(far).max(start * 1.001);
    let doubled = libm::exp2(f64::from(slices) / SLICES_A_DOUBLING) - 1.0;
    [start as f32, (doubled / (end - start).max(1e-6)) as f32, end as f32]
}

/// The radical inverse of `index` in `base` (Halton's sequence).
fn halton(mut index: u32, base: u32) -> f32 {
    let (mut place, mut sum) = (1.0f64, 0.0f64);
    while index > 0 {
        place /= f64::from(base);
        sum += place * f64::from(index % base);
        index /= base;
    }
    sum as f32
}

/// The turn of frame `frame`: the middles of eight equal parts, in Halton's order.
fn turn(frame: u32) -> f32 {
    halton(frame % TURNS, 2) + 0.5 / TURNS as f32
}

/// Where in its column a froxel is read in frame `frame`, each way: its middle, or, where frames are blended, another
/// place each frame, whose mean is the middle.
pub fn place(frame: u32, blended: bool) -> [f32; 2] {
    if blended {
        [turn(frame), halton(frame % TURNS + 1, 3)]
    } else {
        [0.5; 2]
    }
}

/// How a froxel reads the fog in its slice (`Fog.volumetricSampling`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sampling {
    /// Four points that stand still.
    Stable,
    /// One that moves, and is lit where it is.
    Jittered,
    /// Four that move.
    Supersampled,
}

/// The points a froxel reads in frame `frame`, as `View.points` says them: how many, where the first is, 1 for another
/// place in every froxel, 1 to be lit at the point. Nothing moves where no frames are blended.
pub fn points(sampling: Sampling, frame: u32, blended: bool) -> [f32; 4] {
    let count = if sampling == Sampling::Jittered { 1.0 } else { 4.0 };
    let moves = blended && sampling != Sampling::Stable;
    [
        count,
        if moves { turn(frame) } else { 0.5 },
        f32::from(u8::from(moves)),
        f32::from(u8::from(count == 1.0)),
    ]
}

/// Where a froxel that the frame before did not have is lit in frame `frame`: in its column where the frames before
/// would have lit it, and one after another through its slice. None where no frames are blended: every frame lights a
/// froxel at the same place, and one more would not be what the next has.
pub fn misses(frame: u32, blended: bool) -> Option<[[f32; 4]; 4]> {
    blended.then(|| {
        core::array::from_fn(|at| {
            let [x, y] = place(frame.wrapping_sub(at as u32), true);
            [x, y, (at as f32 + 0.5) / 4.0, 0.0]
        })
    })
}

#[cfg(test)]
mod tests {
    //! The cases of `src/engine/tests/volumetricGrid.test.ts` that are the core's.
    use super::*;

    /// The grids of views of `sizes`, side by side, and their volume.
    fn laid<const N: usize>(sizes: [[u32; 2]; N], tier: f32) -> ([Grid; N], [u32; 3]) {
        let fit = fit(sizes.into_iter(), quality(tier));
        let mut first = 0;
        let grids = sizes.map(|size| {
            let grid = Grid::of(size, fit, first);
            first += grid.size[0];
            grid
        });
        assert_eq!(first, fit.volume[0]);
        (grids, fit.volume)
    }

    #[test]
    fn a_grid_has_a_column_for_each_of_its_tiers_froxels_rounded_up_to_cover_the_view() {
        for (size, tier, froxels) in [
            ([1920, 1080], 1.0, [120, 68, 64]),
            ([1920, 1080], 2.0, [160, 90, 96]),
            ([1920, 1080], 3.0, [240, 135, 128]),
            ([2560, 1440], 1.0, [160, 90, 64]),
            ([2560, 1440], 2.0, [214, 120, 96]),
            ([2560, 1440], 3.0, [320, 180, 128]),
            ([0, 0], 3.0, [1, 1, 128]),
        ] {
            assert_eq!(laid([size], tier).0[0].size, froxels, "{size:?} at {tier}");
        }
    }

    #[test]
    fn the_views_of_a_picture_stand_side_by_side_and_grow_until_they_fit() {
        let (grids, whole) = laid([[640, 360], [100, 720], [8, 8]], 3.0);
        assert_eq!(whole, [80 + 13 + 1, 90, 128]);
        assert_eq!(grids.map(|grid| grid.first), [0, 80, 93]);
        assert_eq!(grids.map(|grid| grid.size), [[80, 45, 128], [13, 90, 128], [1, 1, 128]]);

        let (grids, whole) = laid([[16384, 100]; 2], 3.0);
        assert_eq!((whole, grids[0].pixels), ([2048, 7, 128], 16));
        assert_eq!(grids[1], Grid { size: [1024, 7, 128], first: 1024, pixels: 16 });
    }

    /// `froxel_depth`.
    fn depth(slice: f32, [start, scale, _]: [f32; 3]) -> f32 {
        start + ((slice / 32.0).exp2() - 1.0) / scale
    }

    #[test]
    fn the_slices_go_from_the_near_plane_to_the_fogs_distance_and_double_every_thirty_two() {
        let ends = |near, far, distance| {
            let [start, _, end] = slicing(64, near, far, distance);
            [start, end]
        };
        assert_eq!(ends(0.01, 1000.0, 100.0), [0.1, 100.0]);
        assert_eq!(ends(0.5, 1000.0, 100.0), [0.5, 100.0]);
        assert_eq!(ends(0.5, 60.0, 100.0), [0.5, 60.0]);
        assert_eq!(ends(0.5, 0.0, 100.0), [0.5, 100.0]);
        let [start, end] = ends(5.0, 1000.0, 1.0);
        assert!(end > start);

        let stand = slicing(128, 0.1, 1000.0, 180.0);
        assert!((depth(0.0, stand) - 0.1).abs() < 1e-6);
        assert!((depth(128.0, stand) - 180.0).abs() < 1e-3);
        let deep = |slice: f32| depth(slice + 1.0, stand) - depth(slice, stand);
        for slice in [0.0, 10.0, 50.0, 90.0] {
            assert!((deep(slice + 32.0) / deep(slice) - 2.0).abs() < 1e-3, "{slice}");
        }
        assert!(deep(0.0) > 0.25);
        // few slices are nearly even
        for slice in 0..=4u8 {
            let slice = f32::from(slice);
            assert!((depth(slice, slicing(4, 1.0, 100.0, 9.0)) - (1.0 + 2.0 * slice)).abs() < 0.5);
        }
    }

    #[test]
    fn a_froxel_goes_round_its_column_in_eight_frames_and_is_its_middle_on_average() {
        let steps: [[f32; 2]; 8] = core::array::from_fn(|frame| place(frame as u32, true));
        assert_eq!(steps.map(|step| step[0] * 16.0), [1.0, 9.0, 5.0, 13.0, 3.0, 11.0, 7.0, 15.0]);
        let thirds = [3.0, 6.0, 1.0, 4.0, 7.0, 2.0, 5.0, 8.0];
        for axis in 0..2 {
            let mean: f32 = steps.iter().map(|step| step[axis]).sum::<f32>() / 8.0;
            assert!((mean - 0.5).abs() < 1e-6);
        }
        for (step, third) in steps.iter().zip(thirds) {
            assert!((step[1] - third / 9.0).abs() < 1e-6);
        }
        assert_eq!(place(1003, true), steps[3]);
        assert_eq!(place(5, false), [0.5; 2]);
    }

    #[test]
    fn a_froxel_that_is_new_is_lit_at_four_places_the_frames_before_would_have_had() {
        assert_eq!(misses(5, false), None);
        for frame in [0, 5, u32::MAX] {
            let places = misses(frame, true).unwrap();
            for (at, [x, y, z, _]) in places.into_iter().enumerate() {
                assert_eq!([x, y], place(frame.wrapping_sub(at as u32), true));
                assert_eq!(z * 8.0, [1.0, 3.0, 5.0, 7.0][at]);
            }
        }
    }

    #[test]
    fn the_points_in_a_slice_are_the_sampling_methods() {
        use Sampling::{Jittered, Stable, Supersampled};
        for frame in [0, 3, 7] {
            assert_eq!(points(Stable, frame, true), [4.0, 0.5, 0.0, 0.0]);
        }
        assert_eq!(points(Jittered, 5, true), [1.0, turn(5), 1.0, 1.0]);
        assert_eq!(points(Supersampled, 2, true), [4.0, turn(2), 1.0, 0.0]);
        assert_eq!(points(Jittered, 5, false), [1.0, 0.5, 0.0, 1.0]);
        assert_eq!(points(Supersampled, 5, false), [4.0, 0.5, 0.0, 0.0]);
    }
}
