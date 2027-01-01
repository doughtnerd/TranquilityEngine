//! The World's light on the CPU (`src/engine/render/gi/worldSchedule.ts`, and of `create.ts` what is a schedule;
//! ADR 0784 §4–§5): where the clipmaps of voxels and of world probes stand this frame, which faces are lit again,
//! which probes trace, and the block of parameters that says all this to the kernels. Vectors hold it to the
//! TypeScript (`testdata/global_illumination/`).
//!
//! - **The voxels** follow the distance field's clipmaps: clipmap `k`'s voxel is `8 / m` of the field's, its corner the
//!   field's, so a voxel scrolls with the brick it is in, and the surface found when that brick merged stays true of it.
//!   Clipmap `k` lights its faces again over [`PERIODS`]`[k]` frames, in blocks of `GI_RELIGHT_BLOCK` neighbours.
//! - **The probes** stand round the eye, a probe every eight voxels of the field.
//! - **The schedule**: the probes that came in first (what is in their slot is another probe's), all of them after a
//!   cut, then a rotation through every one.
//!
//! Nothing here allocates once [`World::start`] has its room.

use alloc::vec::Vec;

use crate::kernels::gi::layout::{self, gi_clipmap_flags, gi_params, probe_clipmap, voxel_clipmap};
use crate::passes::distance_field::clipmap::{rebase_cells, voxel_of, CLIPMAPS};
use crate::passes::scene::fill;

/// Frames over which clipmap `k` lights all its faces again (`VOXEL_PERIODS`).
const PERIODS: [u32; CLIPMAPS] = [4, 8, 16, 32];
/// Cells of the lights' grid along each axis (`create.ts`' `LIGHT_GRID`), round voxel clipmap 1.
pub const LIGHT_GRID: [u32; 3] = [32, 16, 32];
/// Cells along a side of a workgroup of the grid's kernel.
const GRID_BLOCK: u32 = 4;
/// Voxels along a side of a brick of the field.
const BRICK: u32 = 8;
const WORDS: usize = gi_params::WORDS as usize;
/// The words of a light's or the sun's cookie (`lights/cookieRows.ts`: five `vec4`s).
pub const COOKIE_WORDS: usize = 20;

/// What of the tier's rules the World's light is sized by (`giRules.ts`' `world`, and the field's size).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Sizes {
    pub field_size: u32,
    pub voxels_per_brick: u32,
    /// Lights a face draws from its cell.
    pub voxel_lights: u32,
    pub probe_grid: [u32; 3],
    pub probes_per_frame: u32,
}

impl Sizes {
    /// Voxels along a side of a clipmap.
    pub fn voxels(&self) -> u32 {
        self.field_size / BRICK * self.voxels_per_brick
    }

    /// Probes of a clipmap.
    pub fn probes(&self) -> u32 {
        self.probe_grid.iter().product()
    }
}

/// The sun, as the kernels light the World by it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Sun {
    /// Towards the sun.
    pub direction: [f32; 3],
    pub irradiance: [f32; 3],
    /// Of half the sun's disc, for the cone of its ray.
    pub cone_tan: f32,
    /// Its cookie; zeros without one.
    pub cookie: [f32; COOKIE_WORDS],
}

/// The sky a ray that leaves the World finds.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Sky {
    /// 0 without one.
    pub intensity: f32,
    /// The level of the cube the probes read.
    pub mip: f32,
    /// The cosine and the sine of its turn about +Y.
    pub turn: [f32; 2],
}

/// A frame, as [`World::plan`] takes it.
#[derive(Clone, Copy, Debug)]
pub struct Frame<'a> {
    pub eye: [f64; 3],
    /// Nothing of the frame before holds.
    pub cut: bool,
    /// The frame's number; the first is 1.
    pub number: u32,
    /// The field's corners in its own voxels; none before its first merge ran.
    pub field: Option<&'a [[i32; 3]; CLIPMAPS]>,
    /// The bricks the field merges this frame.
    pub bricks: u32,
    pub lights: u32,
    /// The lights are not those of the frame before.
    pub lights_changed: bool,
    pub sun: Sun,
    pub sky: Sky,
    /// The side planes, pointing in, of each view that reads the probes through their volumes; none: every probe may
    /// be read. More than the kernels hold are as none.
    pub readers: Option<&'a [[[f32; 4]; 4]]>,
}

/// The workgroups of each kernel of a frame; 0 where it has nothing to do.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Groups {
    pub light_grid: u32,
    pub voxel_surface: u32,
    pub voxel_light: u32,
    pub probe_trace: u32,
    pub probe_publish: u32,
}

/// See the module.
#[derive(Debug)]
pub struct World {
    sizes: Sizes,
    /// Each clipmap's voxel of the field in metres, and the way between two probes.
    voxels: [f64; CLIPMAPS],
    spacing: [f32; CLIPMAPS],
    /// Each clipmap's first probe, in probes from the render origin, and that origin in them from the World's: a probe's own
    /// number, and so its slot, is the two together, and stays where the render origin moves.
    origins: [[i32; 3]; CLIPMAPS],
    shifts: [[i32; 3]; CLIPMAPS],
    /// The slots that came in and have yet to trace, oldest first, and whether a slot is among them.
    entered: Vec<u32>,
    waiting: Vec<bool>,
    entered_count: usize,
    cursor: u32,
    placed: bool,
    schedule: Vec<u32>,
    scheduled: usize,
    grid: [f64; 3],
    params: [u32; WORDS],
}

impl Default for World {
    fn default() -> Self {
        World {
            sizes: Sizes::default(),
            voxels: [0.0; CLIPMAPS],
            spacing: [0.0; CLIPMAPS],
            origins: [[0; 3]; CLIPMAPS],
            shifts: [[0; 3]; CLIPMAPS],
            entered: Vec::new(),
            waiting: Vec::new(),
            entered_count: 0,
            cursor: 0,
            placed: false,
            schedule: Vec::new(),
            scheduled: 0,
            grid: [f64::NAN; 3],
            params: [0; WORDS],
        }
    }
}

impl World {
    /// Starts anew with `sizes`. False when there is no memory.
    pub fn start(&mut self, sizes: Sizes) -> bool {
        let (probes, frame) = (CLIPMAPS * sizes.probes() as usize, sizes.probes_per_frame.max(1) as usize);
        if !fill(&mut self.entered, probes, 0) || !fill(&mut self.waiting, probes, false) || !fill(&mut self.schedule, frame, 0) {
            return false;
        }
        self.waiting.fill(false);
        for k in 0..CLIPMAPS {
            self.voxels[k] = voxel_of(k, sizes.field_size);
            self.spacing[k] = (f64::from(layout::PROBE_SPACING_VOXELS) * self.voxels[k]) as f32;
        }
        self.sizes = sizes;
        (self.origins, self.shifts) = ([[0; 3]; CLIPMAPS], [[0; 3]; CLIPMAPS]);
        (self.entered_count, self.cursor, self.placed, self.scheduled) = (0, 0, false, 0);
        self.grid = [f64::NAN; 3];
        self.params = [0; WORDS];
        true
    }

    pub fn sizes(&self) -> &Sizes {
        &self.sizes
    }

    /// The kernels' parameters (`GI_PARAMS`).
    pub fn params(&self) -> &[u32] {
        &self.params
    }

    /// The slots to trace this frame, those that came in flagged.
    pub fn schedule(&self) -> &[u32] {
        &self.schedule[..self.scheduled]
    }

    /// Where a frame seen from `eye` has clipmap `k`'s first probe, in metres, and the way between two.
    pub fn probes_about(&self, k: usize, eye: [f64; 3]) -> ([f32; 3], f32) {
        let spacing = f64::from(self.spacing[k]);
        (self.origin_about(k, eye).map(|o| ((f64::from(o) + 0.5) * spacing) as f32), self.spacing[k])
    }

    /// Whether every probe has been traced since it came in.
    pub fn settled(&self) -> bool {
        self.placed && self.entered_count == 0
    }

    /// Clipmap `k`'s first probe round `eye`, in probes from the render origin.
    fn origin_about(&self, k: usize, eye: [f64; 3]) -> [i32; 3] {
        let spacing = f64::from(self.spacing[k]);
        core::array::from_fn(|a| libm::floor(eye[a] / spacing - f64::from(self.sizes.probe_grid[a]) / 2.0) as i32)
    }

    fn total(&self) -> usize {
        CLIPMAPS * self.sizes.probes() as usize
    }

    /// The render origin moved by `by` metres: each clipmap goes with the space, and its probes keep their slots and
    /// what they hold. Where the move is no whole number of them, each comes in anew.
    pub fn rebase(&mut self, by: [f64; 3]) {
        if !self.placed || by == [0.0; 3] {
            return;
        }
        for k in 0..CLIPMAPS {
            let spacing = f64::from(layout::PROBE_SPACING_VOXELS) * self.voxels[k];
            let mut whole = true;
            for a in 0..3 {
                // (a move that is no whole number of probes leaves none of them where it was)
                let cells = rebase_cells(by[a], spacing);
                whole &= cells.is_some();
                self.origins[k][a] -= cells.unwrap_or(0);
                self.shifts[k][a] += cells.unwrap_or(0);
            }
            if !whole {
                let first = k as u32 * self.sizes.probes();
                for slot in first..first + self.sizes.probes() {
                    self.enter(slot);
                }
            }
        }
    }

    /// Plans `frame`: [`World::params`], [`World::schedule`] and how much each kernel runs.
    pub fn plan(&mut self, frame: &Frame<'_>) -> Groups {
        let faces = self.place_voxels(frame);
        self.place_probes(frame.eye, frame.cut);
        self.fill_schedule();
        let moved = self.place_grid(frame.eye);
        self.write(frame);
        let blocks: u32 = LIGHT_GRID.iter().map(|cells| cells.div_ceil(GRID_BLOCK)).product();
        Groups {
            light_grid: if frame.lights > 0 && (frame.lights_changed || moved) { blocks } else { 0 },
            voxel_surface: frame.bricks,
            voxel_light: faces.div_ceil(layout::GI_WORKGROUP),
            probe_trace: if frame.field.is_some() { self.scheduled as u32 } else { 0 },
            probe_publish: (self.total() as u32).div_ceil(layout::GI_WORKGROUP),
        }
    }

    /// The voxels' clipmaps on the field's corners; the faces this frame lights.
    fn place_voxels(&mut self, frame: &Frame<'_>) -> u32 {
        use voxel_clipmap as at;
        let (m, n) = (self.sizes.voxels_per_brick, self.sizes.voxels());
        let mut first = 0;
        for k in 0..CLIPMAPS {
            let out = &mut self.params[gi_params::VOXEL_CLIPMAPS as usize + k * at::WORDS as usize..];
            let voxel = self.voxels[k] * f64::from(BRICK) / f64::from(m);
            let (period, phase) = (PERIODS[k], frame.number % PERIODS[k]);
            for a in 0..3 {
                let origin = frame.field.map_or(0, |field| field[k][a] / BRICK as i32 * m as i32);
                out[at::ORIGIN_VOXEL as usize + a] = origin as u32;
                out[at::ORIGIN as usize + a] = ((f64::from(origin) * voxel) as f32).to_bits();
            }
            out[at::VOXEL as usize] = (voxel as f32).to_bits();
            out[at::SIZE as usize] = n;
            out[at::PERIOD as usize] = period;
            out[at::PHASE as usize] = phase;
            out[at::FLAGS as usize] = if frame.field.is_some() { gi_clipmap_flags::VALID } else { 0 };
            self.params[gi_params::FACE_FIRST as usize + k] = first;
            if frame.field.is_some() {
                let blocks = (layout::VOXEL_FACES * n.pow(3)).div_ceil(layout::GI_RELIGHT_BLOCK);
                first += blocks.saturating_sub(phase).div_ceil(period) * layout::GI_RELIGHT_BLOCK;
            }
        }
        self.params[gi_params::FACE_TOTAL as usize] = first;
        first
    }

    fn place_probes(&mut self, eye: [f64; 3], cut: bool) {
        use probe_clipmap as at;
        let everything = cut || !self.placed;
        for k in 0..CLIPMAPS {
            let spacing = f64::from(self.spacing[k]);
            let origins = self.origin_about(k, eye);
            let mut moved = false;
            for a in 0..3 {
                let (cells, origin) = (self.sizes.probe_grid[a], origins[a]);
                let (old, shift) = (self.origins[k][a], self.shifts[k][a]);
                if self.placed && origin != old {
                    moved = true;
                    if !everything {
                        self.enter_slab(k, a, old + shift, origin + shift);
                    }
                }
                self.origins[k][a] = origin;
                let out = &mut self.params[gi_params::PROBE_CLIPMAPS as usize + k * at::WORDS as usize..];
                out[at::ORIGIN_PROBE as usize + a] = (origin + shift) as u32;
                out[at::ORIGIN as usize + a] = (((f64::from(origin) + 0.5) * spacing) as f32).to_bits();
                out[at::GRID as usize + a] = cells;
            }
            let out = &mut self.params[gi_params::PROBE_CLIPMAPS as usize + k * at::WORDS as usize..];
            out[at::SPACING as usize] = self.spacing[k].to_bits();
            out[at::PROBES as usize] = self.sizes.probes();
            out[at::FLAGS as usize] = gi_clipmap_flags::VALID | if moved { gi_clipmap_flags::SCROLLED } else { 0 };
        }
        if everything {
            // (the nearest clipmap first)
            self.entered_count = 0;
            self.waiting.fill(false);
            for slot in 0..self.total() as u32 {
                self.enter(slot);
            }
        }
        self.placed = true;
    }

    /// `slot` holds a probe that is new, unless it waits already.
    fn enter(&mut self, slot: u32) {
        if !core::mem::replace(&mut self.waiting[slot as usize], true) {
            self.entered[self.entered_count] = slot | layout::GI_SCHEDULE_ENTERED;
            self.entered_count += 1;
        }
    }

    /// The probes of clipmap `k` that came in along axis `a` as its first went from number `from` to `to`.
    fn enter_slab(&mut self, k: usize, a: usize, from: i32, to: i32) {
        let grid = self.sizes.probe_grid;
        let along = grid[a] as i32;
        let count = to.abs_diff(from).min(grid[a]) as i32;
        let start = if to > from { (from + along).max(to) } else { to };
        let (b, c) = ((a + 1) % 3, (a + 2) % 3);
        let first = k as u32 * self.sizes.probes();
        for i in 0..count {
            let mut t = [0u32; 3];
            t[a] = (start + i).rem_euclid(along) as u32;
            for u in 0..grid[b] {
                for v in 0..grid[c] {
                    (t[b], t[c]) = (u, v);
                    self.enter(first + t[0] + grid[0] * (t[1] + grid[1] * t[2]));
                }
            }
        }
    }

    fn fill_schedule(&mut self) {
        let most = (self.sizes.probes_per_frame.max(1) as usize).min(self.total());
        let take = most.min(self.entered_count);
        for i in 0..take {
            let word = self.entered[i];
            self.waiting[(word & !layout::GI_SCHEDULE_ENTERED) as usize] = false;
            self.schedule[i] = word;
        }
        self.scheduled = take;
        if take > 0 {
            self.entered.copy_within(take..self.entered_count, 0);
            self.entered_count -= take;
            // (none of the rotation with them: a probe in two workgroups would be written by both)
            return;
        }
        let total = self.total() as u32;
        for slot in &mut self.schedule[..most] {
            *slot = self.cursor;
            self.cursor = (self.cursor + 1) % total;
        }
        self.scheduled = most;
    }

    /// The lights' grid round the eye, as wide as the field's clipmap 1. Whether it moved.
    fn place_grid(&mut self, eye: [f64; 3]) -> bool {
        let cell = self.voxels[1] * f64::from(self.sizes.field_size) / f64::from(LIGHT_GRID[0]);
        let mut moved = false;
        for a in 0..3 {
            let origin = (libm::floor(eye[a] / cell) - f64::from(LIGHT_GRID[a] / 2)) * cell;
            moved |= origin != self.grid[a];
            self.grid[a] = origin;
            self.params[gi_params::GRID_ORIGIN as usize + a] = (origin as f32).to_bits();
            self.params[gi_params::GRID_SIZE as usize + a] = LIGHT_GRID[a];
        }
        self.params[gi_params::GRID_CELL as usize] = (cell as f32).to_bits();
        self.params[gi_params::CELL_LIGHTS as usize] = layout::CELL_LIGHTS;
        moved
    }

    /// The rest of the parameters.
    fn write(&mut self, frame: &Frame<'_>) {
        let Frame { sun, sky, .. } = frame;
        let out = &mut self.params;
        let mut floats = |at: u32, values: &[f32]| {
            for (out, value) in out[at as usize..].iter_mut().zip(values) {
                *out = value.to_bits();
            }
        };
        floats(gi_params::SUN_DIRECTION, &sun.direction);
        floats(gi_params::SUN_COLOR, &sun.irradiance);
        floats(gi_params::SUN_CONE_TAN, &[sun.cone_tan]);
        floats(gi_params::SUN_COOKIE, &sun.cookie);
        // (the frame's colour is the light itself: no exposure is in it, and none in what the kernels keep)
        floats(gi_params::PRE_EXPOSURE, &[1.0]);
        floats(gi_params::SKY_INTENSITY, &[sky.intensity]);
        floats(gi_params::SKY_MIPS, &[sky.mip]);
        floats(gi_params::SKY_TURN, &sky.turn);
        floats(gi_params::HYSTERESIS, &[if frame.cut { 0.0 } else { layout::PROBE_HYSTERESIS }]);
        let readers = frame.readers.filter(|views| views.len() <= layout::GI_READER_VIEWS as usize);
        for (k, plane) in readers.into_iter().flatten().flatten().enumerate() {
            floats(gi_params::READER_PLANES + 4 * k as u32, plane);
        }
        for (at, word) in [
            (gi_params::LIGHT_COUNT, frame.lights),
            (gi_params::VOXEL_LIGHTS, self.sizes.voxel_lights),
            (gi_params::FRAME, frame.number),
            (gi_params::SCHEDULED, self.scheduled as u32),
            (gi_params::PROBES_PER_CLIPMAP, self.sizes.probes()),
            (gi_params::BRICKS, frame.bricks),
            (gi_params::VOXELS_PER_BRICK, self.sizes.voxels_per_brick),
            (gi_params::SKY_RGBD, 0),
            (gi_params::READER_VIEWS, readers.map_or(layout::GI_ALL_READERS, |views| views.len() as u32)),
        ] {
            out[at as usize] = word;
        }
    }
}
