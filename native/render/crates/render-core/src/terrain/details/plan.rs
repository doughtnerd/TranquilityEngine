//! The details' frame, from the scene's rows (task D17a part 2): which rows of table 30 draw, the words the chunks
//! read ([`super::layout`]), and what a view or a shadow row sees of them.
//!
//! # What draws
//!
//! A row draws when it is `LIVE` with an instance, its terrain's row is live with a matrix
//! (`terrain::placing`: the details stand in their terrain's axes), its mesh's row is live with a vertex layout the
//! passes know and a submesh, and it names a slot for its first instance (`TerrainDetail.first_instance`; slot 0 is
//! no row's). **A frame draws from one buffer**, the first such a row names; a row that names another is left out.
//! What a row's record holds of its kind (the sway, the tier's density, its mesh's height) is its own columns'
//! (layout revision 13), and so is the count of its material run ([`Row::material_of`]).
//!
//! **In two steps**, because the cameras' draws are planned before a frame's host buffers are to be had
//! (`passes/scene.rs`' `plan` runs before any kind's `setup`): [`Plan::build`] chooses the rows from the tables
//! alone, and the cameras' draws are planned of them; [`Plan::resolve`], in the kind's `setup`, is told the
//! device's buffer of the frame's handle and marks each row whose range is not inside it (every row when the
//! buffer was not given). A marked row casts nothing, and what the cameras planned of it draws nothing: the
//! chunks leave out an instance whose slot is past the buffer's end (`terrain_detail_records.wgsl`'s
//! `detail_instance`). So a buffer that is new (a grown one, a device's replacement) draws in its first frame.
//! What is left out is counted by reason ([`LeftOut`]) and reported once by the kind.
//!
//! # What a view sees
//!
//! A row is planned for a camera's view, or a shadow row, when its box is not wholly behind one of the view's planes
//! and not wholly past its kind's distance from the main camera's eye (past it every instance is shrunk to
//! nothing). The eye is the main camera's in every view and in every shadow map: the first geometry pass's view,
//! as the plugin places the chunks about that camera and as the crowds measure their levels of detail, so a shadow
//! is of the grass that is seen.
//!
//! # The frame before
//!
//! The header's `PREV` values are what the frame before was drawn with ([`Shown`]): that frame's eye moved into this
//! frame's render space, its time, its wind and its pulse. After a gap they are this frame's own
//! (`super::layout`'s notes): the previous position of a vertex is then its position, and the details have no
//! motion of their own for a frame. The previous position is a function of an instance's own matrix and of the
//! frame before's values, never of what a slot held then: an instance that is new this frame is placed where the
//! frame before's wind would have put it.
//!
//! # The shadows that are kept
//!
//! A page of the virtual shadow maps is kept while nothing in it changes, and a detail's shadow changes with the wind
//! and with the camera it is thinned from. So it says of which place, and within how many metres of it ([`Still`]), an
//! instance's shadow is drawn anew each frame (`passes/virtual_shadows/details.rs`): past that it stands as without a
//! wind, thinned as from that place. The place follows the main camera in steps of
//! [`STILL_STEP`] of the shortest distance a casting kind has, so the kept shadows are drawn again when it steps and
//! not in between. The distance is the tier's (`VirtualShadows.shadow_moves_distance`), and none where no wind blows.

use alloc::vec::Vec;
use core::ops::Range;

use render_abi::tables::{mesh_flags, mesh_vertex_layout, pass_kind, pass_which, terrain_detail_flags, terrain_flags};
use render_abi::tables::{mesh_index_format, FrameSettings};
use render_abi::{Capacities, CascadeView, Material, Mesh, Pass, Terrain, TerrainDetail, View, VirtualShadows};

use super::layout::*;
use crate::graph::spec::Given;
use crate::scene::handles::index_of;
use crate::scene::SceneOut;
use crate::terrain::placing::Placing;
use crate::terrain::select::outside;
use crate::FrameContext;

/// The planes a shadow row has at most (`CascadeView.planes`).
pub const SHADOW_PLANES: usize = 16;
/// The planes a camera's view has (`View.planes`).
pub const VIEW_PLANES: usize = 6;

/// How far the place the kept shadows are thinned from lags behind the camera: a share of the shortest distance a casting
/// kind has. The fade runs over a fifth of it, so a kept shadow is a tenth of its instance's size off at most.
pub const STILL_STEP: f64 = 0.02;

/// What a frame's details did not draw, by reason.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LeftOut {
    /// Live rows whose terrain or mesh is not there (a row that is not live, a terrain whose matrix is no number, a
    /// layout the passes do not know, no submesh), that name no slot, or whose range is not inside the buffer.
    pub rows: u32,
    /// Live rows whose buffer is not the one the frame draws from, or was not given to the core.
    pub buffers: u32,
}

/// A row the frame draws.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Row {
    /// Its row of table 30.
    pub row: u32,
    pub mesh_row: u32,
    pub mesh_handle: u32,
    pub layout: u16,
    /// The mesh's streams (`mesh_streams`).
    pub streams: u16,
    pub index_u32: bool,
    /// The mesh's submesh rows.
    pub submesh_first: u32,
    pub submesh_count: u32,
    /// The first material row of its run and the run's rows (a submesh draws with the row its slot is at, see
    /// [`Row::material_of`]); 0: the default material.
    pub material: u32,
    pub material_count: u32,
    /// Its terrain's matrix mirrors, and so does every instance of it: its draws turn the front face round.
    pub mirrored: bool,
    /// Its instances' slots in the buffer.
    pub first: u32,
    pub count: u32,
    /// Its range is inside the frame's buffer ([`Plan::resolve`]; true until then).
    pub inside: bool,
    pub casts: bool,
    /// Its box, origin-relative: min x, y, z, max x, y, z.
    pub bounds: [f32; 6],
    /// Metres from the main camera's eye past which nothing of it draws.
    pub distance: f32,
}

impl Row {
    /// Its mesh's submesh rows.
    pub fn submeshes(&self) -> Range<usize> {
        self.submesh_first as usize..(self.submesh_first + self.submesh_count) as usize
    }

    /// The material row a submesh of material slot `slot` draws with: the row its slot is at in the row's run, and
    /// the default material (0) for a row that names none or a slot past the run, as a batch's submesh
    /// (`Batch.material_count`).
    pub fn material_of(&self, slot: u16) -> u32 {
        if self.material == 0 || u32::from(slot) >= self.material_count {
            0
        } else {
            self.material + u32::from(slot)
        }
    }
}

/// What a frame was drawn with.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Shown {
    held: bool,
    frame: u32,
    eye: [f32; 3],
    time: f64,
    wind: [f32; 4],
    pulse: f32,
    origin: [f64; 3],
}

/// Which instances' shadows are kept over frames, and how those stand.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Still {
    /// The place they are thinned from, in the world.
    eye: [f64; 3],
    within: Within,
}

/// The metres from the kept shadows' place within which an instance casts anew each frame.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Within {
    /// One whose material moves.
    pub moves: f32,
    /// One that sways: as far, and nowhere without a wind.
    pub sways: f32,
}

/// The frame's main camera's eye, origin-relative: the view of the first geometry pass row. `None`: no camera.
pub(super) fn main_eye(scene: &SceneOut, settings: &FrameSettings) -> Option<[f32; 3]> {
    let passes = scene.passes();
    let rows = usize::from(settings.pass_count).min(passes.capacity() as usize);
    let views = usize::from(settings.view_count).min(scene.rows(View::DESC.id) as usize);
    // SAFETY: the plan runs between the scene's `run` and the next `frame_begin`, and nothing writes the columns
    // meanwhile (the accessor's contract).
    let (kind, view) = unsafe { (passes.column(Pass::kind), passes.column(Pass::view)) };
    let main = (0..rows.min(kind.len())).find(|&p| kind[p] == pass_kind::GEOMETRY && usize::from(view[p]) < views)?;
    // SAFETY: as above.
    let m = *unsafe { scene.views().column(View::view_matrix) }.get(usize::from(view[main]))?;
    // the view matrix's translation back through its rotation
    Some([0, 1, 2].map(|k| -(m[k * 4] * m[12] + m[k * 4 + 1] * m[13] + m[k * 4 + 2] * m[14])))
}

/// How far `eye` is from the box `b` (0 inside it).
pub(super) fn reach(b: &[f32; 6], eye: &[f32; 3]) -> f32 {
    let mut sum = 0.0;
    for k in 0..3 {
        let d = (b[k] - eye[k]).max(eye[k] - b[k + 3]).max(0.0);
        sum += d * d;
    }
    sum.sqrt()
}

/// The rows of a row's material run (`TerrainDetail.material_count`): 0 is read as 1.
fn material_run(count: u16) -> u32 {
    u32::from(count).max(1)
}

/// The frame's details.
#[derive(Debug, Default)]
pub struct Plan {
    /// The frame it was built for, plus one; and the frame it was resolved for.
    built: u32,
    resolved: u32,
    rows: Vec<Row>,
    /// The frame's buffer: the header, then a record a row of table 30 up to the last drawn.
    words: Vec<u32>,
    /// The host buffer the frame draws from: its handle (0: none) and, once resolved, the device's buffer of it.
    handle: u32,
    given: Option<Given>,
    eye: [f32; 3],
    last: Shown,
    /// The kept shadows as the header said them last; none before the first. Whether they were others before.
    still: Option<Still>,
    still_moved: bool,
    /// This frame's place of them and the frame before's, as the header has them: origin-relative.
    still_eyes: [[f32; 3]; 2],
    within: [Within; 2],
    /// The instances the drawn rows hold.
    instances: u32,
    pub left_out: LeftOut,
}

impl Plan {
    /// The words a frame's buffer holds at most for `capacities`.
    pub fn words_most(capacities: &Capacities) -> usize {
        DETAIL_FRAME_WORDS + (capacities.terrain_details as usize + 1) * DETAIL_ROW_WORDS
    }

    /// Room for a frame's rows and words. False when there is no memory for them.
    pub fn reserve(&mut self, capacities: &Capacities) -> bool {
        let rows = capacities.terrain_details as usize + 1;
        let words = Self::words_most(capacities);
        self.rows.try_reserve_exact(rows.saturating_sub(self.rows.len())).is_ok()
            && self.words.try_reserve_exact(words.saturating_sub(self.words.len())).is_ok()
    }

    /// Whether the frame may hold a detail: the tables exist and a row could be live.
    pub fn wanted(frame: &FrameContext) -> bool {
        frame.scene.rows(Pass::DESC.id) != 0 && frame.scene.rows(TerrainDetail::DESC.id) > 1
    }

    /// Whether the frame draws a detail, in a view or in a shadow map.
    pub fn draws(&self) -> bool {
        !self.rows.is_empty()
    }

    /// The rows the frame draws, by their row of table 30.
    pub fn rows(&self) -> &[Row] {
        &self.rows
    }

    /// The drawn row of table 30's row `row`.
    pub fn row_of(&self, row: u32) -> Option<&Row> {
        self.rows.binary_search_by_key(&row, |r| r.row).ok().map(|at| &self.rows[at])
    }

    /// The frame's buffer.
    pub fn words(&self) -> &[u32] {
        &self.words
    }

    /// The handle of the host buffer the frame draws from; 0 when nothing draws.
    pub fn handle(&self) -> u32 {
        self.handle
    }

    /// The device's buffer of [`Plan::handle`], once [`Plan::resolve`] was told it.
    pub fn given(&self) -> Option<Given> {
        self.given
    }

    /// Tells the plan the device's buffer of the frame's handle, as the host gave it this frame (`None`: it did
    /// not): the rows whose range is not inside it are marked and counted. Once a frame, after [`Plan::build`].
    pub fn resolve(&mut self, given: Option<Given>) {
        if self.resolved == self.built {
            return;
        }
        self.resolved = self.built;
        self.given = given;
        for row in &mut self.rows {
            let end = (u64::from(row.first) + u64::from(row.count)) * DETAIL_SLOT_BYTES;
            row.inside = given.is_some_and(|given| end <= given.size);
            if !row.inside {
                match given {
                    Some(_) => self.left_out.rows += 1,
                    None => self.left_out.buffers += 1,
                }
            }
        }
    }

    /// The main camera's eye the frame's fade and thinning are measured from.
    pub fn eye(&self) -> [f32; 3] {
        self.eye
    }

    /// Whether the kept shadows of an instance may be others than the frame before's, though its row is as it was.
    pub fn still_moved(&self) -> bool {
        self.still_moved
    }

    /// How far from the kept shadows' place shadows are drawn anew each frame: this frame, and the frame before.
    pub fn within(&self) -> [Within; 2] {
        self.within
    }

    /// The least distance to the box `bounds` from the places the kept shadows are thinned from, this frame's and the
    /// frame before's, and the most from this frame's.
    pub fn still_reach(&self, bounds: &[f32; 6]) -> [f32; 2] {
        let [now, before] = &self.still_eyes;
        let far = (0..3).map(|k| (now[k] - bounds[k]).abs().max((bounds[k + 3] - now[k]).abs())).map(|d| d * d).sum::<f32>();
        [reach(bounds, now).min(reach(bounds, before)), far.sqrt()]
    }

    /// The drawn rows and the instances they hold, before the fade and the thinning.
    pub fn drawn(&self) -> (u32, u32) {
        (self.rows.len() as u32, self.instances)
    }

    /// Whether a view of `planes` (inward) sees something of `row`: its box is not wholly behind a plane, and not
    /// wholly past its distance from the main camera's eye.
    pub fn seen(&self, row: &Row, planes: &[[f32; 4]]) -> bool {
        reach(&row.bounds, &self.eye) < row.distance && !outside(&row.bounds, planes)
    }

    /// Camera view `view`'s planes.
    pub fn view_planes(frame: &FrameContext, view: usize) -> Option<[[f32; 4]; VIEW_PLANES]> {
        // SAFETY: as `main_eye`'s.
        let floats = *unsafe { frame.scene.views().column(View::planes) }.get(view)?;
        let mut planes = [[0f32; 4]; VIEW_PLANES];
        for (plane, floats) in planes.iter_mut().zip(floats.chunks_exact(4)) {
            plane.copy_from_slice(floats);
        }
        Some(planes)
    }

    /// The planes of pass row `row` when it is a shadow row that draws movers (every caster, or the movers alone):
    /// the details are movers ([`super::feed`]), so a pass of the still casters draws none. The planes and how
    /// many of them.
    pub fn shadow_planes(frame: &FrameContext, row: usize) -> Option<([[f32; 4]; SHADOW_PLANES], usize)> {
        let scene = &frame.scene;
        let passes = scene.passes();
        let rows = usize::from(frame.settings.pass_count).min(passes.capacity() as usize);
        let cascades = scene.rows(CascadeView::DESC.id).min(u32::from(frame.settings.cascade_count)) as usize;
        // SAFETY: as `main_eye`'s.
        let (kind, which, view) =
            unsafe { (passes.column(Pass::kind), passes.column(Pass::which), passes.column(Pass::view)) };
        if row >= rows.min(kind.len()) {
            return None;
        }
        let shadow = matches!(kind[row], pass_kind::CASCADE | pass_kind::LOCAL_SPOT | pass_kind::LOCAL_POINT_FACE);
        let at = usize::from(view[row]);
        if !shadow || which[row] == pass_which::STILL || at >= cascades {
            return None;
        }
        let views = scene.cascade_views();
        // SAFETY: as `main_eye`'s.
        let (floats, count): (&[[f32; 64]], &[u8]) =
            unsafe { (views.column(CascadeView::planes), views.column(CascadeView::plane_count)) };
        let count = usize::from(*count.get(at)?).min(SHADOW_PLANES);
        let mut planes = [[0f32; 4]; SHADOW_PLANES];
        for (plane, floats) in planes.iter_mut().zip(floats.get(at)?.chunks_exact(4)).take(count) {
            plane.copy_from_slice(floats);
        }
        Some((planes, count))
    }

    /// Builds the frame's rows and words from the scene's tables, once a frame.
    pub fn build(&mut self, frame: &FrameContext) {
        let serial = frame.settings.frame.wrapping_add(1).max(1);
        if self.built == serial {
            return;
        }
        self.built = serial;
        self.rows.clear();
        self.words.clear();
        (self.handle, self.given, self.instances) = (0, None, 0);
        self.left_out = LeftOut::default();
        let room = Self::words_most(&frame.capacities);
        if !Self::wanted(frame) || self.words.capacity() < room {
            return;
        }
        let (scene, settings) = (&frame.scene, &frame.settings);
        let Some(eye) = main_eye(scene, settings) else {
            return;
        };
        self.eye = eye;
        self.header(settings);

        let (details, terrains, meshes, materials) =
            (scene.terrain_details(), scene.terrains(), scene.meshes(), scene.materials());
        // SAFETY: as `main_eye`'s.
        let (flags, terrain, bounds, distance, mesh, material, healthy, dry, count, instances) = unsafe {
            (
                details.column(TerrainDetail::flags),
                details.column(TerrainDetail::terrain),
                details.column(TerrainDetail::bounds),
                details.column(TerrainDetail::distance),
                details.column(TerrainDetail::mesh),
                details.column(TerrainDetail::material),
                details.column(TerrainDetail::healthy),
                details.column(TerrainDetail::dry),
                details.column(TerrainDetail::instance_count),
                details.column(TerrainDetail::instances),
            )
        };
        // SAFETY: as `main_eye`'s. The row's own columns of layout revision 13.
        let (first_instance, sway, density, mesh_height, material_count): (&[u32], &[f32], &[f32], &[f32], &[u16]) = unsafe {
            (
                details.column(TerrainDetail::first_instance),
                details.column(TerrainDetail::sway),
                details.column(TerrainDetail::density),
                details.column(TerrainDetail::mesh_height),
                details.column(TerrainDetail::material_count),
            )
        };
        // SAFETY: as `main_eye`'s.
        let (terrain_flags, terrain_world): (&[u16], &[[f32; 16]]) =
            unsafe { (terrains.column(Terrain::flags), terrains.column(Terrain::world)) };
        // SAFETY: as `main_eye`'s.
        let (mesh_bits, layouts, formats, streams, submesh_first, submesh_count) = unsafe {
            (
                meshes.column(Mesh::flags),
                meshes.column(Mesh::vertex_layout),
                meshes.column(Mesh::index_format),
                meshes.column(Mesh::streams),
                meshes.column(Mesh::submesh_first),
                meshes.column(Mesh::submesh_count),
            )
        };
        // SAFETY: as `main_eye`'s.
        let geometry_flags: &[u8] = unsafe { materials.column(Material::geometry_flags) };

        for row in 1..flags.len() {
            if flags[row] & terrain_detail_flags::LIVE == 0 || count[row] == 0 {
                continue;
            }
            let handle = instances[row];
            if handle == 0 || (self.handle != 0 && self.handle != handle) {
                self.left_out.buffers += 1;
                continue;
            }
            let terrain_row = index_of(terrain[row]) as usize;
            let mesh_row = index_of(mesh[row]) as usize;
            let material_row = index_of(material[row]) as usize;
            // slot 0 is no row's
            let first = first_instance[row];
            // its terrain is live and has a matrix (`terrain::placing`): the details stand in its axes
            let placing = (terrain_row != 0
                && terrain_flags.get(terrain_row).is_some_and(|&bits| bits & terrain_flags::LIVE != 0))
            .then(|| Placing::of(&terrain_world[terrain_row]))
            .flatten();
            let meshed = mesh_row != 0
                && mesh_bits.get(mesh_row).is_some_and(|&bits| bits & mesh_flags::LIVE != 0)
                && mesh_vertex_layout::stride(layouts[mesh_row]).is_some()
                && submesh_count[mesh_row] != 0;
            let record = DETAIL_FRAME_WORDS + row * DETAIL_ROW_WORDS;
            let Some(placing) = placing.filter(|_| {
                first != 0
                    && meshed
                    && material_row < geometry_flags.len()
                    && record + DETAIL_ROW_WORDS <= room
                    && self.rows.len() < self.rows.capacity()
            }) else {
                self.left_out.rows += 1;
                continue;
            };
            self.handle = handle;
            if self.words.len() < record + DETAIL_ROW_WORDS {
                self.words.resize(record + DETAIL_ROW_WORDS, 0);
            }
            let words = &mut self.words[record..record + DETAIL_ROW_WORDS];
            words[DETAIL_ROW_WORLD..DETAIL_ROW_WORLD + DETAIL_ROW_WORLD_WORDS].copy_from_slice(&placing.words());
            for k in 0..3 {
                words[DETAIL_ROW_HEALTHY + k] = healthy[row][k].to_bits();
                words[DETAIL_ROW_DRY + k] = dry[row][k].to_bits();
            }
            words[DETAIL_ROW_GEOMETRY_FLAGS] = u32::from(geometry_flags[material_row]);
            words[DETAIL_ROW_DISTANCE] = distance[row].to_bits();
            words[DETAIL_ROW_SWAY] = sway[row].to_bits();
            words[DETAIL_ROW_DENSITY] = density[row].to_bits();
            words[DETAIL_ROW_HEIGHT] = mesh_height[row].to_bits();
            words[DETAIL_ROW_KEEPS_NORMALS] = u32::from(flags[row] & terrain_detail_flags::KEEPS_NORMALS != 0);
            self.instances = self.instances.saturating_add(count[row]);
            self.rows.push(Row {
                row: row as u32,
                mesh_row: mesh_row as u32,
                mesh_handle: mesh[row],
                layout: layouts[mesh_row],
                streams: streams[mesh_row],
                index_u32: formats[mesh_row] == mesh_index_format::U32,
                submesh_first: submesh_first[mesh_row],
                submesh_count: u32::from(submesh_count[mesh_row]),
                material: material_row as u32,
                material_count: material_run(material_count[row]),
                mirrored: placing.mirrors(),
                first,
                count: count[row],
                inside: true,
                casts: flags[row] & terrain_detail_flags::CASTS != 0,
                bounds: bounds[row],
                distance: distance[row],
            });
        }
        self.stand(frame);
    }

    /// The header's words of the kept shadows ([the module's notes](self)).
    fn stand(&mut self, frame: &FrameContext) {
        let (eye, origin) = (self.eye, frame.settings.render_origin);
        let world = [0, 1, 2].map(|k| f64::from(eye[k]) + origin[k]);
        let casting = self.rows.iter().filter(|row| row.casts);
        let shortest = casting.map(|row| row.distance).fold(f32::INFINITY, f32::min);
        let step = f64::from(shortest) * STILL_STEP;
        let away = |still: &Still| (0..3).map(|k| still.eye[k] - world[k]).map(|d| d * d).sum::<f64>();
        let at = self.still.filter(|still| away(still) <= step * step).map_or(world, |still| still.eye);
        let distance = frame.records.one::<VirtualShadows>().map_or(0.0, |record| record.shadow_moves_distance);
        let moves = if distance > 0.0 { distance } else { f32::MAX };
        let sways = if frame.settings.detail_wind[2] == 0.0 { 0.0 } else { moves };
        let now = Still { eye: at, within: Within { moves, sways } };
        let before = self.still.replace(now).unwrap_or(now);
        self.still_moved = before != now;
        self.within = [now.within, before.within];
        let words = &mut self.words;
        let places = [(DETAIL_FRAME_STILL_EYE, now), (DETAIL_FRAME_PREV_STILL_EYE, before)];
        for ((first, still), eyes) in places.into_iter().zip(&mut self.still_eyes) {
            *eyes = [0, 1, 2].map(|k| (still.eye[k] - origin[k]) as f32);
            for k in 0..3 {
                words[first + k] = eyes[k].to_bits();
            }
        }
    }

    /// The header: this frame's eye, time and wind, and the frame before's.
    fn header(&mut self, settings: &FrameSettings) {
        let now = Shown {
            held: true,
            frame: settings.frame,
            eye: self.eye,
            time: settings.time,
            wind: settings.detail_wind,
            pulse: settings.detail_pulse,
            origin: settings.render_origin,
        };
        let last = self.last;
        let step = now.time - last.time;
        let follows =
            last.held && now.frame == last.frame.wrapping_add(1) && (0.0..=DETAIL_GAP_SECONDS).contains(&step);
        let before = if follows {
            // the frame before's eye, in this frame's render space
            Shown { eye: [0, 1, 2].map(|k| last.eye[k] + (last.origin[k] - now.origin[k]) as f32), ..last }
        } else {
            now
        };
        self.last = now;
        self.words.resize(DETAIL_FRAME_WORDS, 0);
        let words = &mut self.words;
        for k in 0..3 {
            words[DETAIL_FRAME_EYE + k] = now.eye[k].to_bits();
            words[DETAIL_FRAME_PREV_EYE + k] = before.eye[k].to_bits();
        }
        words[DETAIL_FRAME_TIME] = (now.time as f32).to_bits();
        words[DETAIL_FRAME_PREV_TIME] = (before.time as f32).to_bits();
        for k in 0..4 {
            words[DETAIL_FRAME_WIND + k] = now.wind[k].to_bits();
            words[DETAIL_FRAME_PREV_WIND + k] = before.wind[k].to_bits();
        }
        words[DETAIL_FRAME_PULSE] = now.pulse.to_bits();
        words[DETAIL_FRAME_PREV_PULSE] = before.pulse.to_bits();
        words[DETAIL_FRAME_ORIGIN] = (now.origin[0] as f32).to_bits();
        words[DETAIL_FRAME_ORIGIN + 1] = (now.origin[2] as f32).to_bits();
    }
}
