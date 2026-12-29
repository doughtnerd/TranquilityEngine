//! The terrain's frame, from the scene's rows (task D17a): which terrains draw, the cameras' patches in runs a
//! terrain and stitch mask, each shadow row's patches ([`super::select`], ruling R136), and the words the chunks
//! read ([`super::layout`]).
//!
//! # What draws
//!
//! - **A terrain draws** when its row is `LIVE`, its shape has a quadtree ([`Shape::depth`]), its matrix is one
//!   ([`Placing::of`]), it names a height map and its material row is live (below). What does not is counted by
//!   reason ([`LeftOut`]) and reported once by the kind.
//! - **The cameras' patches** are the patch list's rows (`FrameSettings.terrain_patch_count`), which the plugin's
//!   quadtree chose for the main view: every geometry pass draws them, as Babylon's every camera does. They are
//!   sorted by terrain and stitch mask (a counting sort over the list, no allocation), so a terrain draws one
//!   instanced draw a stitch mask it uses. A patch's corner is in its terrain's own space (`TerrainPatch.corner`),
//!   and so is its record's: the terrain's matrix places both.
//! - **A shadow row's patches** are chosen here for that row: a cascade's by its texel, a local map's at the
//!   finest level, over the row's own planes brought into the terrain's space ([`super::placing`]). A row that
//!   draws the still casters, or every caster, draws them (a terrain stands still); the movers' pass draws none.
//!
//! # The maps' material row
//!
//! The height map and the two splat maps are bound in group 1 at a material row's own texture slots
//! ([`TERRAIN_SLOT_HEIGHT`], [`TERRAIN_SLOT_SPLAT`]): the registry binds a row's own textures for both stages in
//! every template, where a draw has two textures of its own (the layer arrays take those). **The terrain's row
//! names that row** (`Terrain.material`, layout revision 13; the review's K35): a handle, read while its generation
//! is the row's ([`material_row`]). A terrain that names no live row is left out and counted with those that name
//! no height map ([`LeftOut::maps`]); what the row's slots hold is the host half's to have written.

use alloc::vec::Vec;

use render_abi::tables::{pass_kind, pass_which, terrain_flags, FrameSettings};
use render_abi::{Capacities, CascadeView, Material, Pass, Terrain, TerrainPatch, View};

use super::layout::*;
use super::placing::Placing;
use super::select::{self, Node, Shape};
use crate::scene::handles::{generation_of, index_of};
use crate::scene::SceneOut;
use crate::FrameContext;

/// The terrain rows a frame draws at most, row 0 (none) among them.
pub const ROWS_MOST: usize = 65;
/// The stitch masks.
pub const MASKS: usize = 16;
/// The shadow rows' runs a frame has at most: a run a terrain a shadow row.
pub const SHADOW_RUNS_MOST: usize = 256;
/// The patches one shadow row draws of one terrain at most; past it the row takes a coarser level
/// ([`select::choose`]).
pub const SHADOW_PATCHES_MOST: u32 = 1024;
/// The patches every shadow row draws together at most.
pub const SHADOW_ROOM: usize = 16_384;
/// The planes a shadow row has (`CascadeView.planes`).
const PLANES: usize = 16;

/// What a frame's terrains did not draw, by reason.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LeftOut {
    /// Live terrains past [`ROWS_MOST`], whose shape has no quadtree (a heightmap that is not 2ⁿ + 1 samples a
    /// side, a size that is not positive), or whose matrix holds a value that is no number.
    pub terrains: u32,
    /// Live terrains with no height map, or whose `material` names no live material row.
    pub maps: u32,
    /// Patches of the list that name no drawn terrain, or a stitch mask past 15.
    pub patches: u32,
    /// Shadow runs past [`SHADOW_RUNS_MOST`] or [`SHADOW_ROOM`]: the terrain casts nothing into that row.
    pub casters: u32,
}

/// A terrain the frame draws.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Slot {
    /// Whether it draws at all.
    pub drawn: bool,
    pub casts: bool,
    pub shape: Shape,
    /// Its matrix: its own space to the world.
    pub placing: Placing,
    /// The material row that binds its maps.
    pub material: u32,
    /// The layer arrays: albedo, normal (0: none).
    pub arrays: [u32; 2],
    /// The word of the frame's buffer its record is at.
    pub record_at: u32,
}

/// A run of patch records one draw reads: its first instance and how many.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Run {
    pub first: u32,
    pub count: u32,
}

/// A shadow row's patches of one terrain.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ShadowRun {
    /// The pass row.
    pub pass: u32,
    /// The terrain row.
    pub terrain: u32,
    /// The level they are of.
    pub level: u32,
    pub run: Run,
}

/// The terrain table's columns.
#[derive(Clone, Copy)]
struct Terrains<'a> {
    flags: &'a [u16],
    size: &'a [[f32; 4]],
    height: &'a [u32],
    splat: &'a [[u32; 2]],
    albedo: &'a [u32],
    normal: &'a [u32],
    layer_count: &'a [u8],
    layers: &'a [[f32; 32]],
    triplanar: &'a [f32],
    world: &'a [[f32; 16]],
    material: &'a [u32],
}

impl<'a> Terrains<'a> {
    fn of(table: &'a Terrain) -> Self {
        // SAFETY: the plan runs between the scene's `run` and the next `frame_begin`, and nothing writes the
        // columns meanwhile (the accessor's contract).
        unsafe {
            Terrains {
                flags: table.column(Terrain::flags),
                size: table.column(Terrain::size),
                height: table.column(Terrain::height),
                splat: table.column(Terrain::splat),
                albedo: table.column(Terrain::albedo),
                normal: table.column(Terrain::normal),
                layer_count: table.column(Terrain::layer_count),
                layers: table.column(Terrain::layers),
                triplanar: table.column(Terrain::triplanar),
                world: table.column(Terrain::world),
                material: table.column(Terrain::material),
            }
        }
    }

    fn live(&self, row: usize) -> bool {
        row != 0 && self.flags.get(row).is_some_and(|&flags| flags & terrain_flags::LIVE != 0)
    }

    /// The row's shape and matrix; `None` for a matrix that is none ([`Placing::of`]).
    fn placed(&self, row: usize) -> Option<(Shape, Placing)> {
        let [sx, sz, height, samples] = self.size[row];
        let samples = if samples.is_finite() && samples >= 0.0 { samples as u32 } else { 0 };
        let placing = Placing::of(&self.world[row])?;
        Some((Shape { size: [sx, sz], height, samples, stretch: placing.stretch() }, placing))
    }
}

/// **The material row a terrain names** (`Terrain.material`; the module's notes): the handle's row while its
/// generation is the row's, as a drawable's mesh is read. 0: none, a row that was freed, or a row past the table.
pub(super) fn material_row(scene: &SceneOut, handle: u32) -> u32 {
    let at = index_of(handle);
    let table = scene.materials();
    // SAFETY: as `Terrains::of`'s.
    let generations: &[u16] = unsafe { table.column(Material::gen) };
    match generations.get(at as usize) {
        Some(&generation) if at != 0 && generation == generation_of(handle) => at,
        _ => 0,
    }
}

/// Hands `take` the row and the world box of every terrain that casts and can be drawn (live, `CASTS`, a shape with
/// a quadtree, a matrix, a height map, a live material row), of the rows a frame draws: what [`super::feed`]
/// follows. A terrain the plan leaves out for its maps is no caster yet, and comes as one in the frame they are
/// bound.
pub(super) fn casting(scene: &SceneOut, take: &mut dyn FnMut(usize, [f32; 6])) {
    let table = scene.terrains();
    let c = Terrains::of(&table);
    for row in 1..c.flags.len().min(ROWS_MOST) {
        if c.live(row) && c.flags[row] & terrain_flags::CASTS != 0 {
            let Some((shape, placing)) = c.placed(row) else {
                continue;
            };
            if shape.depth().is_some() && c.height[row] != 0 && material_row(scene, c.material[row]) != 0 {
                take(row, placing.bounds(&shape.bounds()));
            }
        }
    }
}

/// The terrain rows the scene holds.
pub(super) fn terrain_rows(scene: &SceneOut) -> usize {
    scene.rows(Terrain::DESC.id) as usize
}

/// The patches the frame's list holds.
fn patch_rows(scene: &SceneOut, settings: &FrameSettings) -> usize {
    settings.terrain_patch_count.min(scene.rows(TerrainPatch::DESC.id)) as usize
}

/// A shadow row: a cascade, a spot map or a point map's face.
fn shadow_row(kind: u8) -> bool {
    matches!(kind, pass_kind::CASCADE | pass_kind::LOCAL_SPOT | pass_kind::LOCAL_POINT_FACE)
}

/// The width of a texel of an orthographic map of `size` texels a side with the transform `m` (column-major), in
/// metres: the map's clip space is two wide. 0 for a matrix or a size that gives none.
pub fn ortho_texel(m: &[f32; 16], size: u16) -> f32 {
    let along = (m[0] * m[0] + m[4] * m[4] + m[8] * m[8]).sqrt();
    if size == 0 || !along.is_finite() || along <= 0.0 {
        return 0.0;
    }
    2.0 / (along * f32::from(size))
}

/// The frame's terrains.
#[derive(Debug)]
pub struct Plan {
    /// The frame it was built for, plus one.
    built: u32,
    slots: [Slot; ROWS_MOST],
    /// The cameras' runs, by terrain row and stitch mask.
    runs: [[Run; MASKS]; ROWS_MOST],
    shadows: [ShadowRun; SHADOW_RUNS_MOST],
    shadow_count: usize,
    /// The frame's buffer.
    words: Vec<u32>,
    /// The patch records written.
    instances: u32,
    /// The patch records of the cameras among them.
    camera_patches: u32,
    /// The terrains with a camera's patch.
    tiles: u32,
    pub left_out: LeftOut,
}

impl Default for Plan {
    fn default() -> Self {
        Plan {
            built: 0,
            slots: [Slot::default(); ROWS_MOST],
            runs: [[Run::default(); MASKS]; ROWS_MOST],
            shadows: [ShadowRun::default(); SHADOW_RUNS_MOST],
            shadow_count: 0,
            words: Vec::new(),
            instances: 0,
            camera_patches: 0,
            tiles: 0,
            left_out: LeftOut::default(),
        }
    }
}

impl Plan {
    /// The words a frame's buffer holds at most for `capacities`.
    pub fn words_most(capacities: &Capacities) -> usize {
        TERRAIN_FRAME_WORDS
            + (ROWS_MOST - 1) * TERRAIN_RECORD_WORDS
            + (capacities.terrain_patches as usize + SHADOW_ROOM) * TERRAIN_PATCH_WORDS
    }

    /// Room for a frame's words. False when there is no memory for them.
    pub fn reserve(&mut self, capacities: &Capacities) -> bool {
        let room = Self::words_most(capacities);
        self.words.try_reserve_exact(room.saturating_sub(self.words.len())).is_ok()
    }

    /// Whether the frame may hold a terrain: the tables exist and a row could be live.
    pub fn wanted(frame: &FrameContext) -> bool {
        frame.scene.rows(Pass::DESC.id) != 0 && terrain_rows(&frame.scene) > 1
    }

    /// Whether the frame draws a terrain, in a view or in a shadow map.
    pub fn draws(&self) -> bool {
        self.instances != 0
    }

    /// The terrain of row `row`.
    pub fn slot(&self, row: usize) -> &Slot {
        &self.slots[row.min(ROWS_MOST - 1)]
    }

    /// The cameras' run of terrain row `row` and stitch mask `mask`.
    pub fn run(&self, row: usize, mask: usize) -> Run {
        self.runs[row][mask]
    }

    /// The shadow rows' runs, in pass row order.
    pub fn shadows(&self) -> &[ShadowRun] {
        &self.shadows[..self.shadow_count]
    }

    /// The frame's buffer: the header, the terrains' records, the patch records.
    pub fn words(&self) -> &[u32] {
        &self.words
    }

    /// The cameras' patches drawn, and the terrains with one (`Diagnostics.terrain_patches`, `terrain_tiles`).
    pub fn drawn(&self) -> (u32, u32) {
        (self.camera_patches, self.tiles)
    }

    /// Builds the frame's terrains, runs and words, once a frame.
    pub fn build(&mut self, frame: &FrameContext) {
        let serial = frame.settings.frame.wrapping_add(1).max(1);
        if self.built == serial {
            return;
        }
        self.built = serial;
        self.slots = [Slot::default(); ROWS_MOST];
        self.runs = [[Run::default(); MASKS]; ROWS_MOST];
        (self.shadow_count, self.instances, self.camera_patches, self.tiles) = (0, 0, 0, 0);
        self.left_out = LeftOut::default();
        self.words.clear();
        if !Self::wanted(frame) || self.words.capacity() < Self::words_most(&frame.capacities) {
            return;
        }
        let scene = &frame.scene;
        let table = scene.terrains();
        let c = Terrains::of(&table);
        self.words.extend_from_slice(&[0; TERRAIN_FRAME_WORDS]);
        let mut any = false;
        for row in 1..c.flags.len() {
            if !c.live(row) {
                continue;
            }
            let Some((shape, placing)) = c.placed(row).filter(|(shape, _)| row < ROWS_MOST && shape.depth().is_some())
            else {
                self.left_out.terrains += 1;
                continue;
            };
            let (height, splat) = (c.height[row], c.splat[row]);
            let material = if height == 0 { 0 } else { material_row(scene, c.material[row]) };
            if material == 0 {
                self.left_out.maps += 1;
                continue;
            }
            let flags = c.flags[row];
            let record_at = self.words.len() as u32;
            let mut words = [0u32; TERRAIN_RECORD_WORDS];
            words[TERRAIN_WORLD..TERRAIN_WORLD + TERRAIN_WORLD_WORDS].copy_from_slice(&placing.words());
            let mut bits = u32::from(flags & (terrain_flags::HAS_ALBEDO | terrain_flags::HAS_NORMAL));
            // a flag without its array reads the white fallback: the tint alone, a flat normal
            if c.albedo[row] == 0 {
                bits &= !TERRAIN_HAS_ALBEDO;
            }
            if c.normal[row] == 0 {
                bits &= !TERRAIN_HAS_NORMAL;
            }
            if splat[0] != 0 {
                bits |= TERRAIN_SPLAT_0;
            }
            if splat[1] != 0 {
                bits |= TERRAIN_SPLAT_1;
            }
            words[TERRAIN_FLAGS] = bits;
            words[TERRAIN_SIZE] = shape.size[0].to_bits();
            words[TERRAIN_SIZE + 1] = shape.size[1].to_bits();
            words[TERRAIN_HEIGHT] = shape.height.to_bits();
            words[TERRAIN_SAMPLES] = shape.samples;
            words[TERRAIN_LAYER_COUNT] = u32::from(c.layer_count[row]).min(TERRAIN_LAYERS_MOST as u32);
            words[TERRAIN_TRIPLANAR] = c.triplanar[row].to_bits();
            // SAFETY: as `Terrains::of`'s; `material` is a row `material_row` found in the table.
            words[TERRAIN_GEOMETRY_FLAGS] =
                u32::from(unsafe { scene.materials().column(Material::geometry_flags) }[material as usize]);
            for (word, value) in words[TERRAIN_LAYERS..].iter_mut().zip(c.layers[row]) {
                *word = value.to_bits();
            }
            self.words.extend_from_slice(&words);
            self.slots[row] = Slot {
                drawn: true,
                casts: flags & terrain_flags::CASTS != 0,
                shape,
                placing,
                material,
                arrays: [
                    if bits & TERRAIN_HAS_ALBEDO != 0 { c.albedo[row] } else { 0 },
                    if bits & TERRAIN_HAS_NORMAL != 0 { c.normal[row] } else { 0 },
                ],
                record_at,
            };
            any = true;
        }
        self.words[TERRAIN_FRAME_PATCHES_AT] = self.words.len() as u32;
        if !any {
            return;
        }
        self.camera_runs(frame);
        self.shadow_runs(frame);
    }

    /// The patch list, sorted by terrain and stitch mask into the cameras' runs.
    fn camera_runs(&mut self, frame: &FrameContext) {
        let scene = &frame.scene;
        let rows = patch_rows(scene, &frame.settings);
        let views = usize::from(frame.settings.view_count).min(scene.rows(View::DESC.id) as usize);
        if rows == 0 || views == 0 {
            return;
        }
        let table = scene.terrain_patches();
        // SAFETY: as `Terrains::of`'s; the list's first `rows` rows are the frame's.
        let (terrain, corner, span, skirt, stitch): (&[u32], &[[f32; 2]], &[f32], &[f32], &[u8]) = unsafe {
            (
                table.column(TerrainPatch::terrain),
                table.column(TerrainPatch::corner),
                table.column(TerrainPatch::span),
                table.column(TerrainPatch::skirt),
                table.column(TerrainPatch::stitch),
            )
        };
        let mut drawn = [false; ROWS_MOST];
        for (drawn, slot) in drawn.iter_mut().zip(&self.slots) {
            *drawn = slot.drawn;
        }
        let key = |i: usize| {
            let (row, mask) = (index_of(terrain[i]) as usize, usize::from(stitch[i]));
            (row < ROWS_MOST && mask < MASKS && drawn[row]).then_some((row, mask))
        };
        // how many a run has, then where each starts
        let mut counts = [[0u32; MASKS]; ROWS_MOST];
        let mut kept = 0u32;
        for i in 0..rows {
            match key(i) {
                Some((row, mask)) => {
                    counts[row][mask] += 1;
                    kept += 1;
                }
                None => self.left_out.patches += 1,
            }
        }
        let mut first = self.instances;
        for (row, counts) in counts.iter().enumerate() {
            let mut tile = false;
            for (mask, &count) in counts.iter().enumerate() {
                self.runs[row][mask] = Run { first, count: 0 };
                first += count;
                tile |= count != 0;
            }
            self.tiles += u32::from(tile);
        }
        let base = self.words.len();
        self.words.resize(base + kept as usize * TERRAIN_PATCH_WORDS, 0);
        for i in 0..rows {
            let Some((row, mask)) = key(i) else {
                continue;
            };
            let slot = self.slots[row];
            let run = &mut self.runs[row][mask];
            let at = base + (run.first - self.instances + run.count) as usize * TERRAIN_PATCH_WORDS;
            run.count += 1;
            // a patch is as many cells along z as along x: its span along z is by the terrain's shape
            let along_z = span[i] * slot.shape.size[1] / slot.shape.size[0];
            let words = &mut self.words[at..at + TERRAIN_PATCH_WORDS];
            // the list's corner is in the terrain's own space, as the record's is
            words[TERRAIN_PATCH_ORIGIN] = corner[i][0].to_bits();
            words[TERRAIN_PATCH_ORIGIN + 1] = corner[i][1].to_bits();
            words[TERRAIN_PATCH_SPAN] = span[i].to_bits();
            words[TERRAIN_PATCH_SPAN + 1] = along_z.to_bits();
            words[TERRAIN_PATCH_SKIRT] = skirt[i].to_bits();
            words[TERRAIN_PATCH_TERRAIN] = slot.record_at;
        }
        self.instances += kept;
        self.camera_patches = kept;
    }

    /// Each shadow row's patches of each casting terrain (ruling R136; [`select`]).
    fn shadow_runs(&mut self, frame: &FrameContext) {
        if !self.slots.iter().any(|slot| slot.drawn && slot.casts) {
            return;
        }
        let scene = &frame.scene;
        let passes = scene.passes();
        let rows = usize::from(frame.settings.pass_count).min(passes.capacity() as usize);
        let cascades = scene.rows(CascadeView::DESC.id).min(u32::from(frame.settings.cascade_count));
        let views = scene.cascade_views();
        // SAFETY: as `Terrains::of`'s.
        let (kind, which, view) =
            unsafe { (passes.column(Pass::kind), passes.column(Pass::which), passes.column(Pass::view)) };
        let (planes, plane_count, matrix, size): (&[[f32; 64]], &[u8], &[[f32; 16]], &[u16]) = unsafe {
            (
                views.column(CascadeView::planes),
                views.column(CascadeView::plane_count),
                views.column(CascadeView::view_projection),
                views.column(CascadeView::map_size),
            )
        };
        let mut room = SHADOW_ROOM;
        for p in 0..rows {
            let at = usize::from(view[p]);
            if !shadow_row(kind[p]) || which[p] == pass_which::MOVING || at as u32 >= cascades {
                continue;
            }
            let mut row_planes = [[0f32; 4]; PLANES];
            let count = usize::from(plane_count[at]).min(PLANES);
            for (plane, floats) in row_planes.iter_mut().zip(planes[at].chunks_exact(4)).take(count) {
                plane.copy_from_slice(floats);
            }
            let world_planes = row_planes;
            // a cascade's texel is one width everywhere; a local map's narrows towards its light: the finest level
            let texel = if kind[p] == pass_kind::CASCADE { ortho_texel(&matrix[at], size[at]) } else { 0.0 };
            for terrain in 1..ROWS_MOST {
                let slot = self.slots[terrain];
                if !slot.drawn || !slot.casts {
                    continue;
                }
                // the row's planes in the terrain's own space, where its nodes are boxes on the axes
                let mut row_planes = [[0f32; 4]; PLANES];
                for (own, &plane) in row_planes.iter_mut().zip(&world_planes[..count]) {
                    *own = slot.placing.plane(plane);
                }
                let row_planes = &row_planes[..count];
                if select::outside(&slot.shape.bounds(), row_planes) {
                    continue;
                }
                let Some(level) = select::choose(&slot.shape, texel, row_planes, SHADOW_PATCHES_MOST) else {
                    continue;
                };
                let first = self.instances;
                let (words, shape) = (&mut self.words, &slot.shape);
                let mut full = self.shadow_count == SHADOW_RUNS_MOST;
                let mut taken = 0u32;
                if !full {
                    select::walk(shape, level, row_planes, &mut |node: Node| {
                        if room == 0 {
                            full = true;
                            return;
                        }
                        room -= 1;
                        taken += 1;
                        let (local, span) = node.place(shape);
                        let mut patch = [0u32; TERRAIN_PATCH_WORDS];
                        patch[TERRAIN_PATCH_ORIGIN] = local[0].to_bits();
                        patch[TERRAIN_PATCH_ORIGIN + 1] = local[1].to_bits();
                        patch[TERRAIN_PATCH_SPAN] = span[0].to_bits();
                        patch[TERRAIN_PATCH_SPAN + 1] = span[1].to_bits();
                        patch[TERRAIN_PATCH_TERRAIN] = slot.record_at;
                        words.extend_from_slice(&patch);
                    });
                }
                if full {
                    // a part of a terrain's patches is no shadow of it: the run's records are taken back
                    self.words.truncate(self.words.len() - taken as usize * TERRAIN_PATCH_WORDS);
                    room += taken as usize;
                    self.left_out.casters += 1;
                    continue;
                }
                if taken == 0 {
                    continue;
                }
                self.instances += taken;
                self.shadows[self.shadow_count] =
                    ShadowRun { pass: p as u32, terrain: terrain as u32, level, run: Run { first, count: taken } };
                self.shadow_count += 1;
            }
        }
    }
}
