//! The clipmaps' geometry (`src/engine/render/distanceField/clipmapMath.ts`, ADR 0784 §2), in doubles as the
//! TypeScript computes it: each clipmap's voxel, its origin snapped to whole bricks around the camera, the texel a world
//! voxel always lives at, and the box rays may trust.
//!
//! Clipmap `k` spans 51.2 × 2^k m. World voxel `v` lives at texel `v mod size`, so a scroll leaves what stays where it
//! is and merges only the bricks that came in. The **valid box** shrinks to its overlap with the new box when the
//! clipmap scrolls, is empty after a cut, and is the whole box again once every brick that came in is merged.

use crate::kernels::field::layout;

/// Clipmaps around the camera.
pub const CLIPMAPS: usize = layout::FIELD_CLIPMAPS as usize;
/// Voxels along a brick's side.
pub const BRICK_VOXELS: i32 = layout::BRICK_VOXELS as i32;
/// Clipmap 0's side in metres. As the TypeScript has it: the f32 of the generated table is not the same double.
const EXTENT: f64 = 51.2;

/// Clipmap `k`'s voxel in metres, at `size` voxels a side.
pub fn voxel_of(k: usize, size: u32) -> f64 {
    EXTENT * f64::from(1u32 << k) / f64::from(size)
}

/// A clipmap's origin (its minimum corner) and its valid box (minimum inside, maximum outside), in whole voxels.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Clipmap {
    pub origin: [i32; 3],
    pub valid_min: [i32; 3],
    pub valid_max: [i32; 3],
    /// False until its first frame, which is a cut.
    pub placed: bool,
}

impl Clipmap {
    /// Whether the valid box holds no voxel.
    pub fn is_empty(&self) -> bool {
        (0..3).any(|a| self.valid_min[a] >= self.valid_max[a])
    }

    /// Whether the valid box is all of its `size` voxels a side.
    pub(super) fn is_whole(&self, size: i32) -> bool {
        (0..3).all(|a| self.valid_min[a] == self.origin[a] && self.valid_max[a] == self.origin[a] + size)
    }

    /// Moves it to `origin`: the valid box shrinks to its overlap with the new box, or is empty after a `cut` and the
    /// first time. Whether bricks came in.
    pub(super) fn scroll(&mut self, origin: [i32; 3], size: i32, cut: bool) -> bool {
        let moved = !self.placed || origin != self.origin;
        for a in 0..3 {
            if cut || !self.placed {
                self.valid_min[a] = origin[a];
                self.valid_max[a] = origin[a];
            } else {
                self.valid_min[a] = self.valid_min[a].max(origin[a]);
                self.valid_max[a] = self.valid_max[a].min(origin[a] + size);
            }
        }
        self.origin = origin;
        self.placed = true;
        moved || cut
    }

    /// Every brick is merged: the valid box is the whole clipmap.
    pub(super) fn complete(&mut self, size: i32) {
        self.valid_min = self.origin;
        self.valid_max = self.origin.map(|o| o + size);
    }

    /// Moves it by whole voxels with the space ([`rebase_cells`]).
    pub(super) fn shift(&mut self, cells: [i32; 3]) {
        for a in 0..3 {
            self.origin[a] -= cells[a];
            self.valid_min[a] -= cells[a];
            self.valid_max[a] -= cells[a];
        }
    }

    /// Its record of the uniform block (`layout::clipmap`).
    pub(super) fn write(&self, voxel: f64, size: u32, out: &mut [u32]) {
        use layout::clipmap as at;
        let metres = |v: i32| ((f64::from(v) * voxel) as f32).to_bits();
        for a in 0..3 {
            out[at::ORIGIN as usize + a] = metres(self.origin[a]);
            out[at::ORIGIN_VOXEL as usize + a] = self.origin[a] as u32;
            out[at::VALID_MIN as usize + a] = metres(self.valid_min[a]);
            out[at::VALID_MAX as usize + a] = metres(self.valid_max[a]);
        }
        out[at::VOXEL as usize] = (voxel as f32).to_bits();
        out[at::SIZE as usize] = size;
        out[at::INV_VOXEL as usize] = ((1.0 / voxel) as f32).to_bits();
        out[at::FLAGS as usize] = match self.placed && !self.is_empty() {
            true => layout::clipmap_flags::VALID,
            false => 0,
        };
    }
}

/// The origin of a clipmap of `size` voxels of `voxel` m around `eye`: a whole number of bricks, the eye in the brick at
/// the centre.
pub fn snap_origin(eye: [f64; 3], voxel: f64, size: u32) -> [i32; 3] {
    let brick = voxel * f64::from(BRICK_VOXELS);
    let half = size as i32 / 2 / BRICK_VOXELS;
    eye.map(|e| (libm::floor(e / brick) as i32 - half) * BRICK_VOXELS)
}

/// The whole cells of `cell` m in a move of the render origin by `delta` m; `None` when it is not a whole number.
pub(crate) fn rebase_cells(delta: f64, cell: f64) -> Option<i32> {
    let n = libm::round(delta / cell);
    let off = libm::fabs(n * cell - delta);
    (off <= 1e-9 * libm::fabs(delta).max(1.0)).then_some(n as i32)
}
