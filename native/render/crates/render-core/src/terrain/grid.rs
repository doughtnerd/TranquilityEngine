//! A terrain patch's geometry (task D17a): the 33 × 33 unit grid every patch shares, a skirt along each side, and
//! an index run a stitch mask. It is `plugins/terrain/runtime/patchIndices.ts` in Rust, vertex for vertex and
//! triangle for triangle (the plugin's file says why each part is there), because the patch list's `stitch` bits
//! (`patch_stitch`) are a contract on this mesh: an edge whose neighbour is a level coarser follows that
//! neighbour's edge exactly.
//!
//! - **Vertices** ([`VERTEX_COUNT`], `mesh_vertex_layout::POSITION_NORMAL`: the normal is zeros, the chunk makes
//!   it): grid vertex (i, j) at (i/32, 0, j/32), index `j * 33 + i`; then each side's 33 skirt vertices (−x, +x,
//!   −z, +z) at their edge vertex's place with y = −1, which the vertex stage drops by the patch's skirt depth.
//! - **Index runs** ([`RUNS`]): runs 0 to 15 are the stitch masks' meshes, skirts and all; run [`RUN_BARE`] is the
//!   unstitched grid with no skirt, which the shadow maps draw (their patches are of one level: no crack to hide).
//!
//! Triangles wind as the plugin's (and so as every mesh the engine hands the core).

use alloc::vec::Vec;

use render_abi::tables::patch_stitch;

use super::layout::TERRAIN_CELLS;

const CELLS: u32 = TERRAIN_CELLS as u32;
const VERTICES: u32 = CELLS + 1;
/// The grid's vertices alone.
pub const GRID_VERTICES: u32 = VERTICES * VERTICES;
/// The grid's and the four skirts'.
pub const VERTEX_COUNT: u32 = GRID_VERTICES + 4 * VERTICES;
/// Floats a vertex: position and normal.
pub const VERTEX_FLOATS: usize = 6;
/// Bytes of the vertex buffer.
pub const VERTEX_BYTES: u64 = VERTEX_COUNT as u64 * VERTEX_FLOATS as u64 * 4;

/// The index runs: one a stitch mask, and the bare grid's.
pub const RUNS: usize = 17;
/// The run of the unstitched grid without skirts.
pub const RUN_BARE: usize = 16;
/// The indices of a run at most (mask 0: 2,048 grid triangles and 512 skirt ones).
const RUN_INDICES_MOST: usize = (CELLS * CELLS * 2 * 3 + 4 * CELLS * 4 * 3) as usize;

const SIDE_BITS: [u8; 4] = [
    patch_stitch::NEG_X,
    patch_stitch::POS_X,
    patch_stitch::NEG_Z,
    patch_stitch::POS_Z,
];

/// Grid coordinates of vertex `k` along side `side` (0 −x, 1 +x, 2 −z, 3 +z).
fn side_vertex(side: usize, k: u32) -> (u32, u32) {
    match side {
        0 => (0, k),
        1 => (CELLS, k),
        2 => (k, 0),
        _ => (k, CELLS),
    }
}

/// The patch's vertices: [`VERTEX_COUNT`] of [`VERTEX_FLOATS`] floats.
pub fn vertices(out: &mut [f32]) {
    out.fill(0.0);
    let step = 1.0 / CELLS as f32;
    for j in 0..VERTICES {
        for i in 0..VERTICES {
            let v = (j * VERTICES + i) as usize * VERTEX_FLOATS;
            out[v] = i as f32 * step;
            out[v + 2] = j as f32 * step;
        }
    }
    for side in 0..4 {
        for k in 0..VERTICES {
            let (i, j) = side_vertex(side, k);
            let v = (GRID_VERTICES + side as u32 * VERTICES + k) as usize * VERTEX_FLOATS;
            out[v] = i as f32 * step;
            out[v + 1] = -1.0;
            out[v + 2] = j as f32 * step;
        }
    }
}

/// The patch's index runs, 16-bit: where each run starts and how many indices it has.
#[derive(Debug, Default)]
pub struct Indices {
    words: Vec<u16>,
    runs: [(u32, u32); RUNS],
}

impl Indices {
    /// Room for every run. False when there is no memory for it.
    pub fn reserve(&mut self) -> bool {
        let room = RUNS * RUN_INDICES_MOST;
        self.words.try_reserve_exact(room.saturating_sub(self.words.len())).is_ok()
    }

    /// Builds the runs, once (within [`Self::reserve`]'s room: nothing is allocated).
    pub fn build(&mut self) {
        if !self.words.is_empty() || self.words.capacity() < RUNS * RUN_INDICES_MOST {
            return;
        }
        for run in 0..RUNS {
            let first = self.words.len() as u32;
            let (mask, skirts) = if run == RUN_BARE { (0, false) } else { (run as u8, true) };
            mesh(mask, skirts, &mut self.words);
            self.runs[run] = (first, self.words.len() as u32 - first);
        }
    }

    /// Whether the runs are built.
    pub fn built(&self) -> bool {
        !self.words.is_empty()
    }

    /// Every run's indices, one after another.
    pub fn words(&self) -> &[u16] {
        &self.words
    }

    /// Run `run`'s first index and its count.
    pub fn run(&self, run: usize) -> (u32, u32) {
        self.runs[run]
    }

    /// Bytes of the index buffer that holds every run (a multiple of four).
    pub const BYTES: u64 = ((RUNS * RUN_INDICES_MOST * 2) as u64).next_multiple_of(4);
}

/// The triangles of stitch mask `mask`, with the skirts when `skirts`, appended to `out`.
fn mesh(mask: u8, skirts: bool, out: &mut Vec<u16>) {
    let snap = |mut i: u32, mut j: u32| -> u16 {
        if i == 0 && mask & patch_stitch::NEG_X != 0 && j & 1 != 0 {
            j -= 1;
        } else if i == CELLS && mask & patch_stitch::POS_X != 0 && j & 1 != 0 {
            j -= 1;
        } else if j == 0 && mask & patch_stitch::NEG_Z != 0 && i & 1 != 0 {
            i -= 1;
        } else if j == CELLS && mask & patch_stitch::POS_Z != 0 && i & 1 != 0 {
            i -= 1;
        }
        (j * VERTICES + i) as u16
    };
    let mut tri = |a: u16, b: u16, c: u16| {
        if a != b && b != c && a != c {
            out.extend_from_slice(&[a, b, c]);
        }
    };
    for j in 0..CELLS {
        for i in 0..CELLS {
            let (a, d, b, c) = (snap(i, j), snap(i + 1, j), snap(i, j + 1), snap(i + 1, j + 1));
            tri(a, d, b);
            tri(b, d, c);
        }
    }
    if !skirts {
        return;
    }
    for (side, bit) in SIDE_BITS.iter().enumerate() {
        let stitched = mask & bit != 0;
        let base = GRID_VERTICES + side as u32 * VERTICES;
        let along = |k: u32| if stitched && k & 1 != 0 { k - 1 } else { k };
        for k in 0..CELLS {
            let (k0, k1) = (along(k), along(k + 1));
            if k0 == k1 {
                continue;
            }
            let ((i0, j0), (i1, j1)) = (side_vertex(side, k0), side_vertex(side, k1));
            let (e0, e1) = ((j0 * VERTICES + i0) as u16, (j1 * VERTICES + i1) as u16);
            let (s0, s1) = ((base + k0) as u16, (base + k1) as u16);
            tri(e0, e1, s1);
            tri(e0, s1, s0);
            tri(e0, s1, e1);
            tri(e0, s0, s1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn built() -> Indices {
        let mut indices = Indices::default();
        assert!(indices.reserve());
        indices.build();
        indices
    }

    #[test]
    fn the_runs_have_the_plugins_counts() {
        // `patchIndices.ts`: mask 0 is every cell's two triangles and every skirt segment's four; a stitched side
        // drops 16 grid triangles (two collapse into one at each of its 16 odd vertices) and half its skirt's
        let indices = built();
        assert_eq!(indices.run(0), (0, (2048 + 512) * 3));
        assert_eq!(indices.run(1).1, (2048 - 16 + 512 - 64) * 3);
        assert_eq!(indices.run(15).1, (2048 - 64 + 512 - 256) * 3);
        assert_eq!(indices.run(RUN_BARE).1, 2048 * 3);
        let total: u32 = (0..RUNS).map(|run| indices.run(run).1).sum();
        assert_eq!(total as usize, indices.words().len());
        assert!(indices.words().len() * 2 <= Indices::BYTES as usize);
    }

    #[test]
    fn a_stitched_edge_has_no_odd_vertex_and_the_bare_run_no_skirt() {
        let indices = built();
        let (first, count) = indices.run(patch_stitch::POS_X as usize);
        let run = &indices.words()[first as usize..(first + count) as usize];
        let odd_on_edge = |index: u16| {
            let (i, j) = (u32::from(index) % VERTICES, u32::from(index) / VERTICES);
            u32::from(index) < GRID_VERTICES && i == CELLS && j & 1 != 0
        };
        assert!(!run.iter().any(|&index| odd_on_edge(index)));
        // the other edges keep theirs
        assert!(run.iter().any(|&index| u32::from(index) % VERTICES == 0 && u32::from(index) / VERTICES == 1));
        let (first, count) = indices.run(RUN_BARE);
        let bare = &indices.words()[first as usize..(first + count) as usize];
        assert!(bare.iter().all(|&index| u32::from(index) < GRID_VERTICES));
    }

    #[test]
    fn the_vertices_are_the_unit_grid_then_the_skirts_at_minus_one() {
        let mut floats = [0.0f32; VERTEX_COUNT as usize * VERTEX_FLOATS];
        vertices(&mut floats);
        let at = |v: u32| {
            let v = v as usize * VERTEX_FLOATS;
            [floats[v], floats[v + 1], floats[v + 2]]
        };
        assert_eq!(at(0), [0.0, 0.0, 0.0]);
        assert_eq!(at(VERTICES * VERTICES - 1), [1.0, 0.0, 1.0]);
        assert_eq!(at(33 + 16), [0.5, 0.0, 1.0 / 32.0]);
        // +x side's vertex 32, and −z side's vertex 16
        assert_eq!(at(GRID_VERTICES + VERTICES + 32), [1.0, -1.0, 1.0]);
        assert_eq!(at(GRID_VERTICES + 2 * VERTICES + 16), [0.5, -1.0, 0.0]);
    }
}
