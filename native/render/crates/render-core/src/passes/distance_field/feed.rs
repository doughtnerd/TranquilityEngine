//! The field's instances from the scene's tables (`src/engine/render/babylon/distanceFieldFeed.ts`): which rows of the
//! field instance table (33) are in the field, and as what. A row's number in the table is its number in the kernels'
//! buffer, its lists and its `MATERIAL` word, so whoever reads a hit's row finds its colour and its light in table 33.
//!
//! **A row is read when something of it changed**: itself, its drawable, its drawable's mesh or that mesh's voxels, its
//! static block, its terrain or that terrain's heights. A frame in which nothing did compares the tables' generation
//! columns, to find what was freed, and looks at no row.
//!
//! **What is in the field.** A row that is live and enabled, whose drawable is live and
//! - whose mesh is a built-in shape (`Mesh.field_shape`), or has voxels that were sent ([`super::meshes`]); a mesh whose
//!   voxels are not there yet leaves the row out, counted ([`Counts::without_voxels`]), and their arrival brings it in;
//! - whose static block shows: an HLOD proxy and the cells it stands for are never both in it ([`shows`]);
//!
//! or whose terrain is live and has its heights ([`super::heights`]).

use alloc::vec::Vec;

use render_abi::tables::{
    drawable_flags, field_instance_flags, field_shape, mesh_flags, static_block_flags, terrain_flags,
};
use render_abi::{Drawable, FieldInstance, Mesh, StaticBlock, Terrain};

use super::heights::{Heights, Map};
use super::atlas::Atlas;
use super::instances::{matrix_of, Bounds, Instances, Matrix, Shape};
use super::meshes::Meshes;
use super::schedule::Schedule;
use crate::kernels::field::layout::{instance_flags, instance_source};
use crate::scene::handles::{generation_of, index_of};
use crate::scene::SceneOut;

/// Metres a matrix may be written off by after a move of the render origin and still be at the same place.
const SAME_PLACE: f32 = 1e-3;

/// What the rows that are to be in the field are.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Counts {
    /// Rows in the field.
    pub instances: u32,
    /// Rows left out because their mesh has no voxels, or not yet.
    pub without_voxels: u32,
    /// Terrains left out because their heights are not read yet, or their texture is not there.
    pub without_heights: u32,
    /// Terrains left out because [`super::heights::MAPS`] of them, or the samples' room, are taken.
    pub without_room: u32,
}

/// Why a row that is live and enabled is or is not in the field.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum State {
    /// Not to be there: free, disabled, hidden by its block, of a mesh that is nothing in the field.
    #[default]
    Out,
    In,
    Voxels,
    Heights,
    Room,
}

/// What a row was made from.
#[derive(Clone, Copy, Debug, Default)]
struct Held {
    drawable: u32,
    mesh: u32,
    block: u32,
    terrain: u32,
    state: State,
    marked: bool,
    /// Its own row was written; its terrain's heights were read.
    written: bool,
    renewed: bool,
}

/// The tables followed, by row.
#[derive(Debug, Default)]
pub struct Feed {
    held: Vec<Held>,
    shapes: Vec<Shape>,
    /// The field row of each drawable; 0: none.
    row_of: Vec<u32>,
    marked: Vec<u32>,
    /// Whether each block shows; which meshes, blocks and terrains changed.
    shown: Vec<bool>,
    meshes: Vec<bool>,
    blocks: Vec<bool>,
    terrains: Vec<bool>,
    any: bool,
    /// The generation columns as last seen: the field's rows, drawables, meshes, terrains.
    seen: [Vec<u16>; 4],
    counts: Counts,
    /// Nothing is followed yet: every row is read.
    fresh: bool,
}

/// What the rows go into.
pub struct Into<'a> {
    pub instances: &'a mut Instances,
    pub schedule: &'a mut Schedule,
    pub atlas: &'a mut Atlas,
    pub meshes: &'a mut Meshes,
    pub heights: &'a mut Heights,
}

/// Whether a static block is in the field: it is live, shows a layer, and of a proxy and the cells it stands for the one
/// that covers more. A `fade` below 0 comes in at that opacity, one above 0 goes out and is what is gone of it; the two
/// sides of a crossfade carry one number with both signs, so just one of them is in.
fn shows(flags: u16, layers: u32, fade: f32) -> bool {
    let covers = if fade < 0.0 { -fade >= 0.5 } else { fade < 0.5 };
    flags & static_block_flags::LIVE != 0 && layers != 0 && covers
}

/// The local box and the flags of a built-in shape (`scene/builtinMeshes.ts`), and the kernels' kind of it.
fn shape_of(shape: u8) -> Option<(u32, Bounds, u32)> {
    let around = |x: f32, y: f32, z: f32| [-x, -y, -z, x, y, z];
    Some(match shape {
        field_shape::BOX => (instance_source::BOX, around(0.5, 0.5, 0.5), 0),
        field_shape::SPHERE => (instance_source::SPHERE, around(0.5, 0.5, 0.5), 0),
        field_shape::CAPSULE => (instance_source::CAPSULE, around(0.5, 1.0, 0.5), 0),
        field_shape::CYLINDER => (instance_source::CYLINDER, around(0.5, 1.0, 0.5), 0),
        field_shape::PLANE => (instance_source::PLANE, around(5.0, 0.0, 5.0), instance_flags::TWO_SIDED),
        field_shape::QUAD => (instance_source::QUAD, around(0.5, 0.5, 0.0), instance_flags::TWO_SIDED),
        _ => return None,
    })
}

/// `a` × `b`, the twelve numbers of an affine matrix, in doubles.
fn times(a: &[f32; 16], b: &[f32; 16]) -> Matrix {
    core::array::from_fn(|i| {
        let (column, row) = (i / 3, i % 3);
        (0..4).map(|k| f64::from(a[k * 4 + row]) * f64::from(b[column * 4 + k])).sum::<f64>() as f32
    })
}

/// The columns read of the tables, once a frame.
struct Tables<'a> {
    flags: &'a [u16],
    drawable: &'a [u32],
    terrain: &'a [u32],
    heights: &'a [[f32; 2]],
    albedo: &'a [[f32; 4]],
    emission: &'a [[f32; 3]],
    d_flags: &'a [u16],
    d_world: &'a [[f32; 16]],
    d_mesh: &'a [u32],
    d_block: &'a [u32],
    m_flags: &'a [u16],
    m_shape: &'a [u8],
    t_flags: &'a [u16],
    t_size: &'a [[f32; 4]],
    t_height: &'a [u32],
    t_world: &'a [[f32; 16]],
    generations: [&'a [u16]; 4],
}

impl Feed {
    /// Room for `rows` field rows, `drawables`, `meshes`, `blocks` and `terrains`; the only call that allocates.
    pub fn reserve(&mut self, [rows, drawables, meshes, blocks, terrains]: [usize; 5]) {
        fn grow<T: Clone + Default>(list: &mut Vec<T>, rows: usize) {
            if rows > list.len() {
                list.reserve_exact(rows - list.len());
                list.resize(rows, T::default());
            }
        }
        grow(&mut self.held, rows);
        grow(&mut self.shapes, rows);
        self.marked.reserve(rows - self.marked.len().min(rows));
        grow(&mut self.row_of, drawables);
        grow(&mut self.meshes, meshes);
        grow(&mut self.shown, blocks);
        grow(&mut self.blocks, blocks);
        grow(&mut self.terrains, terrains);
        for (seen, rows) in self.seen.iter_mut().zip([rows, drawables, meshes, terrains]) {
            grow(seen, rows);
        }
    }

    /// Forgets what it followed: the next frame reads every row.
    pub fn clear(&mut self) {
        self.held.fill(Held::default());
        self.row_of.fill(0);
        self.marked.clear();
        self.counts = Counts::default();
        self.fresh = true;
    }

    pub fn counts(&self) -> Counts {
        self.counts
    }

    fn mark(&mut self, row: usize) {
        if row != 0 && row < self.held.len() && !core::mem::replace(&mut self.held[row].marked, true) {
            self.marked.push(row as u32);
        }
    }

    /// Brings the field's instances to what the tables say now. `shifted`: the render origin moved this frame, so a
    /// matrix written anew at the same place is no motion. Whether the set of rows, or what one of them is, changed.
    pub fn follow(&mut self, scene: &SceneOut, shifted: bool, mut into: Into<'_>) -> bool {
        let rows = |id: u32| scene.rows(id) as usize;
        self.reserve([
            rows(FieldInstance::DESC.id),
            rows(Drawable::DESC.id),
            rows(Mesh::DESC.id),
            rows(StaticBlock::DESC.id),
            rows(Terrain::DESC.id),
        ]);
        let field = scene.field_instances();
        let (drawables, meshes) = (scene.drawables(), scene.meshes());
        let (blocks, terrains) = (scene.static_blocks(), scene.terrains());
        // SAFETY: after the plan nothing writes the tables until the next frame begins (R38).
        let t = unsafe {
            Tables {
                flags: field.column(FieldInstance::flags),
                drawable: field.column(FieldInstance::drawable),
                terrain: field.column(FieldInstance::terrain),
                heights: field.column(FieldInstance::heights),
                albedo: field.column(FieldInstance::albedo),
                emission: field.column(FieldInstance::emission),
                d_flags: drawables.column(Drawable::flags),
                d_world: drawables.column(Drawable::world),
                d_mesh: drawables.column(Drawable::mesh),
                d_block: drawables.column(Drawable::block),
                m_flags: meshes.column(Mesh::flags),
                m_shape: meshes.column(Mesh::field_shape),
                t_flags: terrains.column(Terrain::flags),
                t_size: terrains.column(Terrain::size),
                t_height: terrains.column(Terrain::height),
                t_world: terrains.column(Terrain::world),
                generations: [
                    field.column(FieldInstance::gen),
                    drawables.column(Drawable::gen),
                    meshes.column(Mesh::gen),
                    terrains.column(Terrain::gen),
                ],
            }
        };
        // SAFETY: as above.
        let (b_flags, b_layers, b_fade) = unsafe {
            (
                blocks.column(StaticBlock::flags),
                blocks.column(StaticBlock::layer_mask),
                blocks.column(StaticBlock::fade),
            )
        };
        let mut changed = false;
        into.meshes.follow(t.generations[2], scene.new_page);
        while let Some(mesh) = into.meshes.next_told() {
            if let Some(mark) = self.meshes.get_mut(mesh) {
                into.atlas.set(mesh, into.meshes.field(mesh).copied());
                (*mark, self.any, changed) = (true, true, true);
            }
        }

        let fresh = core::mem::replace(&mut self.fresh, false);
        if fresh {
            for (seen, now) in self.seen.iter_mut().zip(t.generations) {
                seen[..now.len()].copy_from_slice(now);
            }
            for row in 0..b_flags.len() {
                self.shown[row] = shows(b_flags[row], b_layers[row], b_fade[row]);
            }
            while into.heights.next_told().is_some() {}
            (1..t.flags.len()).filter(|&row| t.flags[row] != 0).for_each(|row| self.mark(row));
        } else {
            self.freed(&t);
            let written = |id: u32| {
                // SAFETY: between the plan that published this and the next `frame_begin`.
                unsafe { scene.written(id).rows() }
            };
            for &row in written(FieldInstance::DESC.id) {
                self.held[row as usize].written = true;
                self.mark(row as usize);
            }
            for &row in written(Drawable::DESC.id) {
                self.mark(self.row_of[row as usize] as usize);
            }
            for &row in written(Mesh::DESC.id) {
                self.meshes[row as usize] = true;
                self.any = true;
            }
            for &row in written(Terrain::DESC.id) {
                self.terrains[row as usize] = true;
                self.any = true;
            }
            // (a block's bounds move with the render origin, and a fade is written every frame of it)
            for &row in written(StaticBlock::DESC.id) {
                let row = row as usize;
                let now = shows(b_flags[row], b_layers[row], b_fade[row]);
                if core::mem::replace(&mut self.shown[row], now) != now {
                    self.blocks[row] = true;
                    self.any = true;
                }
            }
            while let Some(row) = into.heights.next_told() {
                self.held[row].renewed = true;
                self.mark(row);
            }
        }
        self.spread();

        for at in 0..self.marked.len() {
            let row = self.marked[at] as usize;
            self.held[row].marked = false;
            changed |= self.read(row, &t, shifted, &mut into);
        }
        self.marked.clear();
        self.counts.instances = into.instances.count();
        changed
    }

    /// Marks what was freed since the frame before: a row's generation steps then, and only then.
    fn freed(&mut self, t: &Tables<'_>) {
        for (table, now) in t.generations.into_iter().enumerate() {
            if self.seen[table][..now.len()] == *now {
                continue;
            }
            for (row, &generation) in now.iter().enumerate() {
                if core::mem::replace(&mut self.seen[table][row], generation) == generation {
                    continue;
                }
                match table {
                    0 => self.mark(row),
                    1 => self.mark(self.row_of[row] as usize),
                    2 => (self.meshes[row], self.any) = (true, true),
                    _ => (self.terrains[row], self.any) = (true, true),
                }
            }
        }
    }

    /// Marks the rows of the meshes, blocks and terrains that changed: one walk of the rows, whatever changed.
    fn spread(&mut self) {
        if !core::mem::take(&mut self.any) {
            return;
        }
        for row in 1..self.held.len() {
            let Held { mesh, block, terrain, .. } = self.held[row];
            let of = |marks: &[bool], row: u32| row != 0 && marks[row as usize];
            if of(&self.meshes, mesh) || of(&self.blocks, block) || of(&self.terrains, terrain) {
                self.mark(row);
            }
        }
        for marks in [&mut self.meshes, &mut self.blocks, &mut self.terrains] {
            marks.fill(false);
        }
    }

    /// Reads row `row` anew. Whether it came, left or is something else now.
    fn read(&mut self, row: usize, t: &Tables<'_>, shifted: bool, into: &mut Into<'_>) -> bool {
        let instances = &mut *into.instances;
        let before = self.held[row];
        let drawable = index_of(before.drawable) as usize;
        if drawable != 0 && self.row_of[drawable] == row as u32 {
            self.row_of[drawable] = 0;
        }
        self.held[row] = Held::default();
        let on = field_instance_flags::LIVE | field_instance_flags::ENABLED;
        let found = match t.flags.get(row) {
            Some(flags) if flags & on == on => {
                self.find(row, t, into.meshes, into.heights, before.written)
            }
            _ => None,
        };
        if before.terrain != 0 && (self.held[row].terrain == 0 || self.held[row].state == State::Out) {
            into.heights.remove(row as u32);
        }
        self.count(before.state, false);
        self.count(self.held[row].state, true);
        let Some((matrix, mut shape)) = found else {
            instances.remove(row);
            return before.state == State::In;
        };
        if !instances.is_live(row) {
            self.shapes[row] = shape;
            instances.add(row, matrix, &shape);
            return true;
        }
        // One that emitted stays an emitter: a light that flickers merges its bricks once, not at every change.
        shape.flags |= self.shapes[row].flags & instance_flags::EMISSIVE;
        let other = self.shapes[row] != shape;
        if other {
            self.shapes[row] = shape;
            instances.reshape(row, &shape);
        }
        if before.renewed {
            into.schedule.soil(instances.bounds(row));
        }
        let old = instances.matrix(row);
        let near = |i: usize| (old[i] - matrix[i]).abs() <= SAME_PLACE;
        if shifted && old[..9] == matrix[..9] && (9..12).all(near) {
            instances.adopt(row, matrix);
        } else {
            instances.place(row, matrix, false);
        }
        other
    }

    fn count(&mut self, state: State, more: bool) {
        let count = match state {
            State::Out | State::In => return,
            State::Voxels => &mut self.counts.without_voxels,
            State::Heights => &mut self.counts.without_heights,
            State::Room => &mut self.counts.without_room,
        };
        *count = if more { *count + 1 } else { *count - 1 };
    }

    /// What enabled row `row` is in the field, keeping what it was made from; nothing when it is left out.
    fn find(
        &mut self,
        row: usize,
        t: &Tables<'_>,
        meshes: &Meshes,
        heights: &mut Heights,
        written: bool,
    ) -> Option<(Matrix, Shape)> {
        let flags = t.flags[row];
        let cutout = flags & field_instance_flags::CUTOUT != 0;
        let shape = |kind: u32, index: u32, bounds: Bounds, flags: u32| Shape {
            source: kind << instance_source::KIND_SHIFT | index,
            bounds,
            coverage: if cutout { t.albedo[row][3] } else { 1.0 },
            flags: flags
                | if cutout { instance_flags::CUTOUT } else { 0 }
                | if t.emission[row].iter().any(|&light| light > 0.0) { instance_flags::EMISSIVE } else { 0 },
            material: row as u32,
        };
        let finite = |m: &[f32; 16]| m.iter().all(|v| v.is_finite());
        let of = |handle: u32, generations: &[u16]| {
            let at = index_of(handle);
            (at != 0 && generations.get(at as usize) == Some(&generation_of(handle))).then_some(at as usize)
        };
        if t.drawable[row] == 0 {
            let at = of(t.terrain[row], t.generations[3])?;
            self.held[row].terrain = at as u32;
            return self.terrain(row, at, t, (heights, written), shape);
        }
        let at = index_of(t.drawable[row]) as usize;
        if at < self.row_of.len() {
            self.held[row].drawable = t.drawable[row];
            self.row_of[at] = row as u32;
        }
        let at = of(t.drawable[row], t.generations[1])?;
        if t.d_flags[at] & drawable_flags::LIVE == 0 {
            return None;
        }
        let (mesh, block) = (t.d_mesh[at], t.d_block[at]);
        if (index_of(mesh) as usize) < self.meshes.len() {
            self.held[row].mesh = index_of(mesh);
        }
        if (block as usize) < self.shown.len() {
            self.held[row].block = block;
        }
        if block != 0 && !self.shown.get(block as usize).is_some_and(|&shown| shown) {
            return None;
        }
        let mesh_row = of(mesh, t.generations[2])?;
        let world = &t.d_world[at];
        if t.m_flags[mesh_row] & mesh_flags::LIVE == 0 || !finite(world) {
            return None;
        }
        if let Some((kind, bounds, flags)) = shape_of(t.m_shape[mesh_row]) {
            self.held[row].state = State::In;
            return Some((matrix_of(world), shape(kind, 0, bounds, flags)));
        }
        if t.m_shape[mesh_row] != field_shape::MESH {
            return None;
        }
        let Some((bounds, unpose)) = meshes.of(mesh) else {
            self.held[row].state = State::Voxels;
            return None;
        };
        self.held[row].state = State::In;
        let matrix = unpose.map_or_else(|| matrix_of(world), |unpose| times(world, unpose));
        Some((matrix, shape(instance_source::MESH, mesh_row as u32, bounds, 0)))
    }

    /// Terrain `at` as row `row` (`babylon/terrain/terrainDrawing.ts`' `syncField`): the kernel has one spacing of
    /// samples, so it gets the smaller of the two axes' and the matrix stretches the other.
    fn terrain(
        &mut self,
        row: usize,
        at: usize,
        t: &Tables<'_>,
        (heights, written): (&mut Heights, bool),
        shape: impl Fn(u32, u32, Bounds, u32) -> Shape,
    ) -> Option<(Matrix, Shape)> {
        let ([x, z, range, side], world) = (t.t_size[at], &t.t_world[at]);
        let sound = [x, z, range].iter().all(|v| v.is_finite() && *v > 0.0)
            && (2.0..=8193.0).contains(&side)
            && world.iter().all(|v| v.is_finite());
        if t.t_flags[at] & terrain_flags::LIVE == 0 || !sound {
            return None;
        }
        let samples = side as u32;
        let cells = f64::from(samples - 1);
        let spacing = [f64::from(x) / cells, f64::from(z) / cells];
        let cell = spacing[0].min(spacing[1]);
        let map = Map {
            texture: t.t_height[at],
            samples,
            range,
            cell: cell as f32,
        };
        // The host says that the texture's texels changed by writing the field's row.
        let Some(slot) = heights.set(row as u32, map, written) else {
            self.held[row].state = State::Room;
            return None;
        };
        if !heights.is_there(slot) {
            self.held[row].state = State::Heights;
            return None;
        }
        self.held[row].state = State::In;
        let [lo, hi] = match t.heights[row] {
            [0.0, 0.0] => [0.0, range],
            own => own,
        };
        let edge = (cells * cell) as f32;
        let bounds = [0.0, (f64::from(lo) - 4.0 * cell) as f32, 0.0, edge, hi, edge];
        let mut matrix = matrix_of(world);
        for i in 0..3 {
            matrix[i] = (f64::from(matrix[i]) * spacing[0] / cell) as f32;
            matrix[6 + i] = (f64::from(matrix[6 + i]) * spacing[1] / cell) as f32;
        }
        Some((matrix, shape(instance_source::HEIGHTMAP, slot as u32, bounds, 0)))
    }
}
