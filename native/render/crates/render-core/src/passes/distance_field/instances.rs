//! The field's instances (`src/engine/render/distanceField/instances.ts`, ADR 0784 §2): the kernels' row of each, what
//! changed since the field last took it, and which of them move.
//!
//! **Still and moving** are the TypeScript's rules. An instance is still until its matrix changes, then moving until it
//! has been unchanged for `STILL_FRAMES` frames. A still one that is added, removed, or starts to move makes its box
//! dirty (the still content must merge again with or without it); one that settles makes the box it settled in dirty.
//! A moving one that is removed makes nothing dirty: the still content never held it.
//!
//! **Rows are the caller's** (the scene table's own row numbers), so a kernel's row and a scene's are one number.
//!
//! **Which still instances are near a region** ([`Instances::still_near`]) is answered by a loose grid of levels, not by
//! a walk of the table as the TypeScript does: an instance is in the cell of its box's centre, at the level whose cell
//! is at least as large as its box, so a region's instances are in the cells within half a cell of it. Each level keeps
//! the bounds of the cells it ever used, so a flat world costs one layer of cells and an empty level nothing. Where the
//! cells would be more than the instances, all are walked.

use alloc::vec::Vec;

use super::clipmap::CLIPMAPS;
use crate::kernels::field::layout;

/// Words of a kernel's row.
pub const ROW_WORDS: usize = layout::instance::WORDS as usize;
/// Links end here.
const END: u32 = u32::MAX;
/// The grid's finest cell, metres: a level's is this times a power of two.
const CELL: f64 = 4.0;
/// Levels of the grid. The coarsest cell is 131 km; anything larger is in it too, and is found by every search.
const LEVELS: usize = 16;

const BOX_MIN: usize = layout::instance::BOX_MIN as usize;
const BOX_MAX: usize = layout::instance::BOX_MAX as usize;
const SOURCE: usize = layout::instance::SOURCE as usize;
const FLAGS: usize = layout::instance::FLAGS as usize;
const MOVING: u32 = layout::instance_flags::MOVING;

/// A world box: its minimum, then its maximum.
pub type Bounds = [f32; 6];

/// What an instance is, besides its matrix.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Shape {
    /// `layout::instance_source`: the kind in the top bits and its index.
    pub source: u32,
    /// Its local box: minimum, maximum.
    pub bounds: Bounds,
    /// 1 for opaque, less for a cutout.
    pub coverage: f32,
    /// `layout::instance_flags`; `MOVING` is the table's own.
    pub flags: u32,
    pub material: u32,
}

/// A model-to-world matrix's three columns and its translation, twelve numbers.
pub type Matrix = [f32; 12];

/// The twelve numbers of a column-major 4 × 4 that are not its last row.
pub fn matrix_of(m: &[f32; 16]) -> Matrix {
    core::array::from_fn(|i| m[i / 3 * 4 + i % 3])
}

#[derive(Clone, Copy, Debug)]
struct Held {
    matrix: Matrix,
    bounds: Bounds,
    live: bool,
    changed: bool,
    /// Its place in the moving list; [`END`]: still.
    moving: u32,
    /// The frame of its last move.
    moved: u32,
    /// Its place in the grid: the level, the cell, and its neighbours in the cell's bucket.
    level: u8,
    cell: [i32; 3],
    next: u32,
    before: u32,
}

const NOTHING: Held = Held {
    matrix: [0.0; 12],
    bounds: [0.0; 6],
    live: false,
    changed: false,
    moving: END,
    moved: 0,
    level: 0,
    cell: [0; 3],
    next: END,
    before: END,
};

/// One level of the grid: its still instances and the cells they were ever in.
#[derive(Clone, Copy, Debug)]
struct Level {
    count: u32,
    lo: [i32; 3],
    hi: [i32; 3],
}

const EMPTY: Level = Level {
    count: 0,
    lo: [i32::MAX; 3],
    hi: [i32::MIN; 3],
};

/// The instances.
#[derive(Debug)]
pub struct Instances {
    rows: Vec<[u32; ROW_WORDS]>,
    held: Vec<Held>,
    changed: Vec<u32>,
    dirty: Vec<Bounds>,
    moving: Vec<u32>,
    frame: u32,
    count: u32,
    /// One past the highest row ever live.
    used: usize,
    /// The grid's buckets (a power of two), and its levels.
    buckets: Vec<u32>,
    levels: [Level; LEVELS],
}

impl Default for Instances {
    fn default() -> Self {
        Instances {
            rows: Vec::new(),
            held: Vec::new(),
            changed: Vec::new(),
            dirty: Vec::new(),
            moving: Vec::new(),
            frame: 0,
            count: 0,
            used: 0,
            buckets: Vec::new(),
            levels: [EMPTY; LEVELS],
        }
    }
}

impl Instances {
    /// Makes room for rows up to `rows` (excluded).
    pub fn reserve(&mut self, rows: usize) {
        if rows <= self.rows.len() {
            return;
        }
        let more = rows - self.rows.len();
        self.rows.reserve_exact(more);
        self.rows.resize(rows, [0; ROW_WORDS]);
        self.held.reserve_exact(more);
        self.held.resize(rows, NOTHING);
        self.changed.reserve(rows - self.changed.len());
        self.moving.reserve(rows - self.moving.len());
        self.dirty.reserve(rows.saturating_sub(self.dirty.len()).min(1024));
        let buckets = rows.next_power_of_two();
        self.buckets.clear();
        self.buckets.resize(buckets, END);
        self.levels = [EMPTY; LEVELS];
        for row in 0..self.used {
            if self.held[row].live && self.held[row].moving == END {
                self.enter(row);
            }
        }
    }

    /// Forgets every instance; the room stays.
    pub fn clear(&mut self) {
        self.rows.fill([0; ROW_WORDS]);
        self.held.fill(NOTHING);
        self.changed.clear();
        self.dirty.clear();
        self.moving.clear();
        self.count = 0;
        self.used = 0;
        self.buckets.fill(END);
        self.levels = [EMPTY; LEVELS];
    }

    /// The kernels' rows, those never used included (their source is none).
    pub fn rows(&self) -> &[[u32; ROW_WORDS]] {
        &self.rows
    }

    /// One past the highest row ever live.
    pub fn used(&self) -> usize {
        self.used
    }

    /// Instances in the field.
    pub fn count(&self) -> u32 {
        self.count
    }

    /// Rows changed since [`Self::taken`], each once, in no order.
    pub fn changed(&self) -> &[u32] {
        &self.changed
    }

    /// Boxes whose still content must merge again, since [`Self::taken`].
    pub fn dirty(&self) -> &[Bounds] {
        &self.dirty
    }

    /// The moving instances' rows.
    pub fn moving(&self) -> &[u32] {
        &self.moving
    }

    pub fn is_live(&self, row: usize) -> bool {
        self.held.get(row).is_some_and(|held| held.live)
    }

    pub fn is_moving(&self, row: usize) -> bool {
        self.held.get(row).is_some_and(|held| held.moving != END)
    }

    /// Its kind and index (`layout::instance_source`); 0 for no instance.
    pub fn source(&self, row: usize) -> u32 {
        self.rows.get(row).map_or(0, |words| words[SOURCE])
    }

    /// Its box in the world.
    pub fn bounds(&self, row: usize) -> Bounds {
        bounds_of(&self.rows[row])
    }

    pub fn matrix(&self, row: usize) -> &Matrix {
        &self.held[row].matrix
    }

    /// A new still instance in `row`, which must have none.
    pub fn add(&mut self, row: usize, matrix: Matrix, shape: &Shape) {
        self.reserve(row + 1);
        self.held[row] = Held {
            matrix,
            bounds: shape.bounds,
            live: true,
            changed: self.held[row].changed,
            ..NOTHING
        };
        self.count += 1;
        self.used = self.used.max(row + 1);
        self.describe(row, shape);
        self.write(row);
        self.enter(row);
        self.soil(row);
    }

    /// `row`'s instance leaves the field.
    pub fn remove(&mut self, row: usize) {
        if !self.is_live(row) {
            return;
        }
        if self.held[row].moving != END {
            self.settle(row);
        } else {
            self.soil(row);
            self.leave(row);
        }
        self.held[row].live = false;
        self.count -= 1;
        self.rows[row][SOURCE] = layout::instance_source::NONE;
        self.rows[row][FLAGS] = 0;
        self.rows[row][layout::instance::MATERIAL as usize] = layout::NONE;
        self.mark(row);
    }

    /// `row`'s matrix. The same: nothing happens. A `jump` is no motion (a still instance stays still, its old and its
    /// new box merge again); otherwise it moves from this frame on.
    pub fn place(&mut self, row: usize, matrix: Matrix, jump: bool) {
        if !self.is_live(row) || self.held[row].matrix == matrix {
            return;
        }
        let still = self.held[row].moving == END;
        if still {
            self.soil(row);
            self.leave(row);
        }
        self.held[row].matrix = matrix;
        if !jump {
            self.held[row].moved = self.frame;
            if still {
                self.held[row].moving = self.moving.len() as u32;
                self.moving.push(row as u32);
            }
        }
        self.write(row);
        if jump && still {
            self.enter(row);
            self.soil(row);
        }
    }

    /// What `row`'s instance is, changed.
    pub fn reshape(&mut self, row: usize, shape: &Shape) {
        if !self.is_live(row) {
            return;
        }
        let still = self.held[row].moving == END;
        if still {
            self.soil(row);
            self.leave(row);
        }
        self.held[row].bounds = shape.bounds;
        self.describe(row, shape);
        self.write(row);
        if still {
            self.enter(row);
            self.soil(row);
        }
    }

    /// The render origin moved by `by` m (new − old): every matrix and box moves the other way with the space. No
    /// instance moves and nothing gets dirty: the clipmaps move too (`Schedule::rebase`).
    pub fn rebase(&mut self, by: [f64; 3]) {
        if by == [0.0; 3] {
            return;
        }
        self.buckets.fill(END);
        self.levels = [EMPTY; LEVELS];
        for row in 0..self.used {
            if !self.held[row].live {
                continue;
            }
            for (a, by) in by.iter().enumerate() {
                let at = &mut self.held[row].matrix[9 + a];
                *at = (f64::from(*at) - by) as f32;
            }
            self.write(row);
            if self.held[row].moving == END {
                self.enter(row);
            }
        }
        for bounds in &mut self.dirty {
            shift_bounds(bounds, by);
        }
    }

    /// `row`'s matrix as the host writes it after [`Self::rebase`]: the same place to its own rounding, so no motion.
    pub fn adopt(&mut self, row: usize, matrix: Matrix) {
        if self.held[row].matrix == matrix {
            return;
        }
        let still = self.held[row].moving == END;
        if still {
            self.leave(row);
        }
        self.held[row].matrix = matrix;
        self.write(row);
        if still {
            self.enter(row);
        }
    }

    /// Ends the frame: an instance unchanged for `STILL_FRAMES` frames is still again.
    pub fn end_frame(&mut self) {
        for at in (0..self.moving.len()).rev() {
            let row = self.moving[at] as usize;
            if self.frame.wrapping_sub(self.held[row].moved) >= layout::STILL_FRAMES {
                self.settle(row);
                self.write(row);
                self.enter(row);
                self.soil(row);
            }
        }
        self.frame = self.frame.wrapping_add(1);
    }

    /// The changed rows were taken.
    pub fn rows_taken(&mut self) {
        for &row in &self.changed {
            self.held[row as usize].changed = false;
        }
        self.changed.clear();
    }

    /// The dirty boxes were taken.
    pub fn dirty_taken(&mut self) {
        self.dirty.clear();
    }

    /// Appends the rows of still instances whose box may touch `region` to `out`, each once and in no order; what it
    /// appends may be a few more than touch it. Returns the cells and instances it looked at.
    pub fn still_near(&self, region: &[f64; 6], out: &mut Vec<u32>) -> u64 {
        let still = self.count as u64 - self.moving.len() as u64;
        if still == 0 {
            return 0;
        }
        let mut spans = [([0i32; 3], [0i32; 3]); LEVELS];
        let mut cells = 0u64;
        for (level, span) in spans.iter_mut().enumerate() {
            let held = &self.levels[level];
            let cell = cell_of(level);
            let mut n = u64::from(held.count > 0);
            for a in 0..3 {
                // The coarsest level holds what is larger than its cells too.
                let (lo, hi) = match level + 1 == LEVELS {
                    true => (held.lo[a], held.hi[a]),
                    false => (
                        held.lo[a].max(floor(region[a] / cell - 0.5)),
                        held.hi[a].min(floor(region[a + 3] / cell + 0.5)),
                    ),
                };
                span.0[a] = lo;
                span.1[a] = hi;
                n = n.saturating_mul((i64::from(hi) - i64::from(lo) + 1).max(0) as u64);
            }
            if n == 0 {
                span.1 = [i32::MIN; 3];
            }
            cells = cells.saturating_add(n);
        }
        if cells >= still {
            for (row, held) in self.held[..self.used].iter().enumerate() {
                if held.live && held.moving == END {
                    out.push(row as u32);
                }
            }
            return self.used as u64;
        }
        let mut looked = cells;
        for (level, (lo, hi)) in spans.iter().enumerate() {
            if hi[0] == i32::MIN {
                continue;
            }
            for z in lo[2]..=hi[2] {
                for y in lo[1]..=hi[1] {
                    for x in lo[0]..=hi[0] {
                        let cell = [x, y, z];
                        let mut row = self.buckets[self.bucket(level as u8, cell)];
                        while row != END {
                            let held = &self.held[row as usize];
                            looked += 1;
                            if held.level == level as u8 && held.cell == cell {
                                out.push(row);
                            }
                            row = held.next;
                        }
                    }
                }
            }
        }
        looked
    }

    fn bucket(&self, level: u8, cell: [i32; 3]) -> usize {
        let mut h = u32::from(level).wrapping_mul(0x9E37_79B1);
        for c in cell {
            h = (h ^ c as u32).wrapping_mul(0x85EB_CA77);
            h ^= h >> 15;
        }
        h as usize & (self.buckets.len() - 1)
    }

    /// Puts a still instance into the grid.
    fn enter(&mut self, row: usize) {
        let b = self.bounds(row);
        let extent = (0..3).fold(0.0f64, |most, a| most.max(f64::from(b[a + 3]) - f64::from(b[a])));
        let mut level = 0;
        while level + 1 < LEVELS && cell_of(level) < extent {
            level += 1;
        }
        let cell = cell_of(level);
        let at = core::array::from_fn(|a| floor((f64::from(b[a]) + f64::from(b[a + 3])) / 2.0 / cell));
        let kept = &mut self.levels[level];
        kept.count += 1;
        for a in 0..3 {
            kept.lo[a] = kept.lo[a].min(at[a]);
            kept.hi[a] = kept.hi[a].max(at[a]);
        }
        let bucket = self.bucket(level as u8, at);
        let first = core::mem::replace(&mut self.buckets[bucket], row as u32);
        if first != END {
            self.held[first as usize].before = row as u32;
        }
        let held = &mut self.held[row];
        held.level = level as u8;
        held.cell = at;
        held.next = first;
        held.before = END;
    }

    /// Takes a still instance out of the grid.
    fn leave(&mut self, row: usize) {
        let Held {
            level,
            cell,
            next,
            before,
            ..
        } = self.held[row];
        let kept = &mut self.levels[level as usize];
        kept.count -= 1;
        if kept.count == 0 {
            *kept = EMPTY;
        }
        if next != END {
            self.held[next as usize].before = before;
        }
        match before {
            END => {
                let bucket = self.bucket(level, cell);
                self.buckets[bucket] = next;
            }
            before => self.held[before as usize].next = next,
        }
    }

    /// Takes a moving instance off the moving list. It is in no grid.
    fn settle(&mut self, row: usize) {
        let at = core::mem::replace(&mut self.held[row].moving, END) as usize;
        self.moving.swap_remove(at);
        if let Some(&last) = self.moving.get(at) {
            self.held[last as usize].moving = at as u32;
        }
    }

    fn describe(&mut self, row: usize, shape: &Shape) {
        let words = &mut self.rows[row];
        words[SOURCE] = shape.source;
        words[layout::instance::COVERAGE as usize] = shape.coverage.to_bits();
        words[FLAGS] = shape.flags & !MOVING;
        words[layout::instance::MATERIAL as usize] = shape.material;
    }

    /// Adds `row`'s box to the dirty ones.
    fn soil(&mut self, row: usize) {
        let bounds = self.bounds(row);
        self.dirty.push(bounds);
    }

    fn mark(&mut self, row: usize) {
        if !core::mem::replace(&mut self.held[row].changed, true) {
            self.changed.push(row as u32);
        }
    }

    /// Writes `row`'s inverse matrix, box and scales from its matrix and local box, and its flag.
    fn write(&mut self, row: usize) {
        let held = &self.held[row];
        let words = &mut self.rows[row];
        transform(&held.matrix, &held.bounds, words);
        words[FLAGS] = words[FLAGS] & !MOVING | if held.moving != END { MOVING } else { 0 };
        self.mark(row);
    }
}

/// `bounds` in a space whose origin moved by `by`.
pub(super) fn shift_bounds(bounds: &mut Bounds, by: [f64; 3]) {
    for (a, value) in bounds.iter_mut().enumerate() {
        *value = (f64::from(*value) - by[a % 3]) as f32;
    }
}

fn floor(x: f64) -> i32 {
    libm::floor(x) as i32
}

fn cell_of(level: usize) -> f64 {
    CELL * f64::from(1u32 << level)
}

pub(super) fn bounds_of(words: &[u32; ROW_WORDS]) -> Bounds {
    core::array::from_fn(|i| f32::from_bits(words[if i < 3 { BOX_MIN + i } else { BOX_MAX + i - 3 }]))
}

/// The longest side of a box.
pub(super) fn extent_of(bounds: &Bounds) -> f64 {
    (0..3).fold(0.0, |most: f64, a| most.max(f64::from(bounds[a + 3]) - f64::from(bounds[a])))
}

/// Whether clipmap `k` leaves an instance of this longest side out (`mergeRules.ts`' `fieldSkipSmall`).
pub(super) fn skipped(k: usize, extent: f64, voxel: f64) -> bool {
    debug_assert!(k < CLIPMAPS);
    k >= 2 && extent < voxel
}

fn transform(m: &Matrix, local: &Bounds, words: &mut [u32; ROW_WORDS]) {
    let m = m.map(f64::from);
    let [a, d, g, b, e, h, c, f, i, tx, ty, tz] = m;
    let (ca, cb, cc) = (e * i - f * h, f * g - d * i, d * h - e * g);
    let det = a * ca + b * cb + c * cc;
    let k = if det != 0.0 { 1.0 / det } else { 0.0 };
    let inverse = [
        [ca * k, (c * h - b * i) * k, (b * f - c * e) * k],
        [cb * k, (a * i - c * g) * k, (c * d - a * f) * k],
        [cc * k, (b * g - a * h) * k, (a * e - b * d) * k],
    ];
    let mut put = |at: u32, value: f64| words[at as usize] = (value as f32).to_bits();
    use layout::instance as at;
    for (row, r) in inverse.iter().enumerate() {
        let first = at::WORLD_TO_LOCAL + row as u32 * 4;
        put(first, r[0]);
        put(first + 1, r[1]);
        put(first + 2, r[2]);
        put(first + 3, -(r[0] * tx + r[1] * ty + r[2] * tz));
    }
    // The world box: the local one's centre through the matrix, its half-size through the matrix' magnitudes.
    let l = local.map(f64::from);
    let centre: [f64; 3] = core::array::from_fn(|a| (l[a] + l[a + 3]) / 2.0);
    let half: [f64; 3] = core::array::from_fn(|a| (l[a + 3] - l[a]) / 2.0);
    let axes = [[a, b, c, tx], [d, e, f, ty], [g, h, i, tz]];
    for (n, r) in axes.iter().enumerate() {
        let at_centre = r[0] * centre[0] + r[1] * centre[1] + r[2] * centre[2] + r[3];
        let reach = libm::fabs(r[0]) * half[0] + libm::fabs(r[1]) * half[1] + libm::fabs(r[2]) * half[2];
        put(at::BOX_MIN + n as u32, at_centre - reach);
        put(at::BOX_MAX + n as u32, at_centre + reach);
    }
    let length = |x: f64, y: f64, z: f64| libm::sqrt(x * x + y * y + z * z);
    let scales = [length(a, d, g), length(b, e, h), length(c, f, i)];
    put(at::SCALE_MIN, scales[0].min(scales[1]).min(scales[2]));
    put(at::SCALE_MAX, scales[0].max(scales[1]).max(scales[2]));
}
