//! The reflection probes and the probe volumes (CM4, task D13b; ruling R164): from the probe table's rows to the cube
//! array, the volume texture and the records that `lighting/captures.wgsl` chooses among at a pixel.
//!
//! # A frame of it
//!
//! [`prepare`] reads the table: which probes have a picture and which wants one, and gives the frame's records
//! ([`CapturesState::probes`], [`CapturesState::volumes`]) for the lighting. [`declare`] declares the textures, before
//! any pass; [`declare_face`], after every pass, the copy of a probe's face from the target the frame's own passes draw
//! it into. [`fill`], once the graph has its textures and before a pass runs, does the captures' own GPU work, in
//! encoders of its own: so a cube that is whole in a frame is in that frame's picture. [`drawn`] counts the face.
//!
//! # A picture
//!
//! **Live** (`Probe.capture_slot`). The host adds a view of kind `VIEW_KIND_PROBE` with its geometry pass, whose
//! `target_slot` is the probe's row and `target_layer` the face (+X, -X, +Y, -Y, +Z, -Z), after it gave the row a new
//! `version`. The view is drawn as a camera's is, by every pass of the frame, in a target set of its own; its light,
//! before exposure and tone map, is copied into the source cube. **Baked** (`Probe.texture`, a cube of light): its first
//! level is the source cube. From there on they are one: the source's levels, its nine harmonics, and the
//! environment's GGX prefilter over it ([`super::environment::filter`]) over as many frames as it takes, then the
//! install in the probe's slot of the array. **The picture before stays until then.** The prefilter takes 1,024 samples
//! a texel ([`SAMPLES`]).
//!
//! **One picture is made at a time**, the host's to order. `Diagnostics` has the answer ([`CapturesState::answer`]): the
//! version last worked on, the faces of it taken, and whether it is shown or refused. A face counts only in a frame
//! that skipped no draw for a pipeline still being made (review Q41: a capture never holds a World half there), so the
//! host sends the faces the answer lacks until it has six.
//!
//! **What a face costs:** the passes of a camera of its size (geometry, colour, and the kinds' that a view asks for),
//! and a copy. A frame has one face at most, or one share of a prefilter ([`filter::SAMPLES_A_DRAW`] texture reads; four
//! where the probe has no picture yet).
//!
//! # The textures
//!
//! `lighting.capture_cubes`: a cube a probe, up to [`CUBES_MOST`], all with the faces of the largest: a smaller cube
//! stands in the smaller levels. `lighting.irradiance_volume`: slice 0 the cubes' harmonics, then the volumes the frame
//! reads ([`Volume::choose`]). Both are the graph's, persistent; when one is made anew (a probe more than it has room
//! for, a tier's other resolution), what is shown is copied over in the same frame.
//!
//! A World with a probe taken over and over keeps the source and the prefiltered cube from a picture to the next.
//!
//! A replaced device has neither: every picture is made again when the host asks, which it does.

mod kernels;

use alloc::vec::Vec;

use render_abi::tables::{pass_kind, probe_flags, probe_kind, Pass as PassRow};
use render_abi::{Capacities, Probe, Status, View};
use render_device::{
    texture_usage, Device, DeviceError, DeviceResult, TextureRegion, TextureRegionCopy, TextureViewDimension,
    TextureViewId,
};

use super::environment::filter::{self, Filter, Job, Light};
use super::lighting::Records;
use super::scene::OwnTargets;
use crate::gpu::{GpuContext, Label, PooledTexture, TextureSpec, ViewSpec};
use crate::graph::{names, Access, GraphState, PassWork, Subresource, TextureDecl};
use crate::lights::probe::{Place, Shown, Volume, RECORD_WORDS, VOLUMES_MOST};
use crate::lights::volumes::eye;
use crate::results::Results;
use crate::FrameContext;
use kernels::{Kernels, FORMAT};

/// `VIEW_KIND_PROBE` of the generated constants (`View.kind`).
const VIEW_KIND_PROBE: u8 = 4;
/// The faces of the picture being made, and their levels.
const SOURCE: &str = "captures.source";
/// The cubes of the array at most: WebGPU's floor of 256 layers.
const CUBES_MOST: usize = 42;
/// Exponents of a face's side: 16 to 1,024 texels.
const SIDES: core::ops::RangeInclusive<u32> = 4..=10;
/// Exponent of the prefilter's samples a texel.
const SAMPLES: u32 = 10;
/// Texture reads a frame of a prefilter where the probe has no picture yet.
const SAMPLES_A_FIRST_FRAME: u64 = 4 * filter::SAMPLES_A_DRAW;
/// All six faces.
const WHOLE: u32 = 0b11_1111;
/// The harmonics' texels a cube.
const HARMONICS: u32 = 9;
/// The graph passes a frame has of the captures at most: what declares their textures, and a face's copy.
pub(super) const PASSES: usize = 2;
/// The textures of the GPU context's pool at most: the array and the volume, each twice while it is made anew, the source,
/// the cube being filtered and the one before ([`CapturesState::spare`]), and the harmonics.
pub(super) const POOL_TEXTURES: usize = 8;

const LIVE: u16 = probe_flags::LIVE;
const ON: u16 = probe_flags::LIVE | probe_flags::ENABLED;

/// A probe's place in the array.
#[derive(Clone, Copy, Debug, Default)]
struct Slot {
    /// The probe's row and its generation; row 0: free.
    row: u32,
    generation: u16,
    /// The version of its picture, and of the last one the device refused; 0: none.
    shown: u32,
    refused: u32,
    /// Exponent of its picture's side.
    side: u32,
}

/// Where the picture being made is.
#[derive(Debug)]
enum Stage {
    /// The host sends its faces: those taken, a bit each.
    Faces(u32),
    /// The table's cube of light, by its handle, is to be taken.
    Image(u32),
    /// The source is whole (its texture's generation) and is filtered.
    Filtered(u32, Job),
}

#[derive(Debug)]
struct Work {
    slot: usize,
    version: u32,
    side: u32,
    image: u32,
    stage: Stage,
}

/// The face this frame draws.
#[derive(Clone, Copy, Debug)]
struct Face {
    row: u32,
    face: u32,
    view: u32,
    /// Whether the frame copies it.
    copied: bool,
}

/// What stands in the volume texture for one of the frame's volumes: the atlas (its view, that view's generation and the
/// version of its texels), and its first slice.
type Placed = (TextureViewId, u32, u32, u32);

/// The captures across frames.
#[derive(Debug, Default)]
pub struct CapturesState {
    epoch: u32,
    kernels: Kernels,
    filter: Filter,
    slots: Vec<Slot>,
    work: Option<Work>,
    face: Option<Face>,
    /// The version last worked on that is over, and whether its picture is shown.
    over: (u32, bool),
    /// The cubes the array is to have, and the exponent of their side.
    cubes: (u32, u32),
    /// The array and the volume texture the pictures and the volumes were last put in, with that exponent and the volume
    /// texture's size.
    array: Option<(PooledTexture, u32)>,
    volume: Option<(PooledTexture, [u32; 3])>,
    /// The harmonics of the picture being made.
    coefficients: Option<PooledTexture>,
    /// The exponent of the largest side of a probe that is taken over and over (`everyFrame`): between two of its pictures the
    /// source is kept, and so is the last prefiltered cube, for the next to be made in.
    turning: Option<u32>,
    spare: Option<PooledTexture>,
    /// The volume texture's size: it only grows while there are volumes.
    size: [u32; 3],
    placed: [Option<Placed>; VOLUMES_MOST],
    wanted: [Option<Placed>; VOLUMES_MOST],
    seen: Vec<Shown>,
    boxes: Vec<Volume>,
    records: [Vec<u32>; 2],
    /// The world's probes stand in the volumes' places, a clipmap a volume of as many ([`prepare`]).
    lit: Option<[u32; 3]>,
}

/// Grows the lists to `capacities`: the only place the module allocates.
pub(super) fn reserve(state: &mut CapturesState, capacities: &Capacities) -> Status {
    let probes = capacities.probes as usize + 1;
    let words = probes.min(CUBES_MOST) * RECORD_WORDS;
    let [cubes, volumes] = &mut state.records;
    let mut grown = true;
    grown &= grow(&mut state.slots, CUBES_MOST);
    grown &= grow(&mut state.seen, probes);
    grown &= grow(&mut state.boxes, probes);
    grown &= grow(cubes, words);
    grown &= grow(volumes, VOLUMES_MOST * RECORD_WORDS);
    if grown { Status::Ok } else { Status::MemoryRefused }
}

fn grow<T>(list: &mut Vec<T>, room: usize) -> bool {
    list.try_reserve(room.saturating_sub(list.len())).is_ok()
}

impl CapturesState {
    /// The frame's reflection probes, in the order a pixel blends them in.
    pub(super) fn probes(&self) -> Records<'_> {
        records(&self.records[0])
    }

    /// The frame's probe volumes, in the same order.
    pub(super) fn volumes(&self) -> Records<'_> {
        records(&self.records[1])
    }

    /// The frame's volumes are the world's probes, `clipmaps` of them, the finest first, in the slices [`prepare`] left.
    pub(super) fn world_probes(&mut self, clipmaps: &[Volume; VOLUMES_MOST]) {
        self.records[1].clear();
        let mut first = 1;
        for clipmap in clipmaps {
            self.records[1].extend_from_slice(&clipmap.record(first, self.size));
            first += clipmap.probes[2];
        }
    }

    /// What the host waits for (`Diagnostics.probe_capture`): bits 8 to 31 the version last worked on (its low 24), bit 7 its
    /// picture is shown, bit 6 the device refused it, bits 0 to 5 the faces of it that were taken.
    pub fn answer(&self) -> u32 {
        let (version, bits) = match &self.work {
            Some(work) => {
                let faces = if let Stage::Faces(taken) = work.stage { taken } else { WHOLE };
                (work.version, faces)
            }
            None => (self.over.0, if self.over.1 { 1 << 7 | WHOLE } else { 1 << 6 }),
        };
        if version == 0 { 0 } else { version << 8 | bits }
    }

    fn drop_work(&mut self, gpu: &mut GpuContext) {
        if let Some(Work { stage: Stage::Filtered(_, job), .. }) = self.work.take() {
            job.drop_into(gpu);
        }
    }

    fn end_work(&mut self, gpu: &mut GpuContext, shown: bool) {
        if let Some(work) = &self.work {
            let slot = &mut self.slots[work.slot];
            if shown {
                (slot.shown, slot.side) = (work.version, work.side);
            } else {
                slot.refused = work.version;
            }
            self.over = (work.version, shown);
        }
        self.drop_work(gpu);
    }

    /// The slot of the probe at `row`: the one it has, a free one, or one more.
    fn slot_for(&mut self, row: u32, generation: u16) -> Option<usize> {
        let found = self.slots.iter().position(|slot| slot.row == row);
        let at = found.or_else(|| self.slots.iter().position(|slot| slot.row == 0)).or_else(|| {
            (self.slots.len() < CUBES_MOST).then(|| {
                self.slots.push(Slot::default());
                self.slots.len() - 1
            })
        })?;
        if found.is_none() {
            self.slots[at] = Slot { row, generation, ..Slot::default() };
        }
        Some(at)
    }
}

fn records(words: &[u32]) -> Records<'_> {
    Records { count: (words.len() / RECORD_WORDS) as u32, words }
}

/// The probe table's columns the captures read.
struct Rows<'a> {
    flags: &'a [u16],
    generation: &'a [u16],
    kind: &'a [u8],
    position: &'a [[f32; 4]],
    extent: &'a [[f32; 4]],
    rotation: &'a [[f32; 4]],
    priority: &'a [i32],
    blend: &'a [f32],
    intensity: &'a [f32],
    texture: &'a [u32],
    version: &'a [u32],
    live: &'a [u16],
    resolution: &'a [u16],
    count: usize,
}

impl Rows<'_> {
    fn place(&self, row: usize) -> Place {
        let three = |[x, y, z, _]: [f32; 4]| [x, y, z];
        Place {
            centre: three(self.position[row]),
            extent: three(self.extent[row]).map(f32::abs),
            rotation: self.rotation[row],
        }
    }

    /// The probes of `kind` whose flags hold `flags`.
    fn of(&self, kind: u8, flags: u16) -> impl Iterator<Item = usize> + '_ {
        (1..self.count).filter(move |&row| self.flags[row] & flags == flags && self.kind[row] == kind)
    }
}

fn with_rows<R>(frame: &FrameContext, read: impl FnOnce(&Rows<'_>) -> R) -> R {
    let table = frame.scene.probes();
    let count = frame.scene.rows(Probe::DESC.id) as usize;
    if count == 0 {
        let none = Rows {
            flags: &[],
            generation: &[],
            kind: &[],
            position: &[],
            extent: &[],
            rotation: &[],
            priority: &[],
            blend: &[],
            intensity: &[],
            texture: &[],
            version: &[],
            live: &[],
            resolution: &[],
            count,
        };
        return read(&none);
    }
    // SAFETY: inside `execute_frame`, after the plan that published the tables and before the next `frame_begin`: nothing
    // writes them meanwhile.
    let rows = unsafe {
        Rows {
            flags: table.column(Probe::flags),
            generation: table.column(Probe::gen),
            kind: table.column(Probe::kind),
            position: table.column(Probe::position),
            extent: table.column(Probe::extent),
            rotation: table.column(Probe::rotation),
            priority: table.column(Probe::priority),
            blend: table.column(Probe::blend_distance),
            intensity: table.column(Probe::intensity),
            texture: table.column(Probe::texture),
            version: table.column(Probe::version),
            live: table.column(Probe::capture_slot),
            resolution: table.column(Probe::resolution),
            count,
        }
    };
    read(&rows)
}

/// The face the frame's passes draw, and calls `each` with the planes and the eye of every view that is a camera's.
fn views(frame: &FrameContext, mut each: impl FnMut(&[f32; 24], [f32; 3])) -> Option<Face> {
    if frame.scene.rows(PassRow::DESC.id) == 0 || frame.scene.rows(View::DESC.id) == 0 {
        return None;
    }
    let (passes, views) = (frame.scene.passes(), frame.scene.views());
    // SAFETY: as in `with_rows`.
    let (kinds, of, rows, faces) = unsafe {
        (
            passes.column(PassRow::kind),
            passes.column(PassRow::view),
            passes.column(PassRow::target_slot),
            passes.column(PassRow::target_layer),
        )
    };
    // SAFETY: as in `with_rows`.
    let (view_kinds, planes, matrices) =
        unsafe { (views.column(View::kind), views.column(View::planes), views.column(View::view_matrix)) };
    let mut face = None;
    for pass in 0..usize::from(frame.settings.pass_count).min(kinds.len()) {
        let view = usize::from(of[pass]);
        if kinds[pass] != pass_kind::GEOMETRY || view >= usize::from(frame.settings.view_count).min(planes.len()) {
            continue;
        }
        if view_kinds[view] == VIEW_KIND_PROBE {
            let of = Face {
                row: u32::from(rows[pass]),
                face: u32::from(faces[pass]),
                view: view as u32,
                copied: false,
            };
            face = face.or((of.face < 6).then_some(of));
        } else {
            each(&planes[view], eye(&matrices[view]).map(|metres| metres as f32));
        }
    }
    face
}

/// The exponent of a face of `texels` a side; none for a side no probe has.
fn exponent(texels: u32) -> Option<u32> {
    let side = texels.checked_ilog2()?.min(*SIDES.end());
    SIDES.contains(&side).then_some(side)
}

/// Reads the frame's probes: what is shown, what is to be made, and the frame's records. Once a frame, after the texture
/// table's answers and before a pass declares.
///
/// `lit`: the frame has global illumination (`passes/global_illumination`), with clipmaps of as many world probes. They
/// take the volumes' places, and a baked volume is not read: what was baked is the same light a second time. The texture
/// has their slices from here on; what they are is said once the frame's are known ([`CapturesState::world_probes`]).
pub(super) fn prepare<D: Device>(
    state: &mut CapturesState,
    lit: Option<[u32; 3]>,
    frame: &mut FrameContext,
    gpu: &mut GpuContext,
    device: &mut D,
) {
    if state.epoch != device.epoch() {
        // (the pool forgot its textures with their device)
        state.epoch = device.epoch();
        state.slots.clear();
        (state.work, state.over) = (None, (0, false));
        (state.array, state.volume, state.coefficients, state.spare) = (None, None, None, None);
        state.placed = [None; VOLUMES_MOST];
        state.size = [0; 3];
    }
    state.face = None;
    state.records.iter_mut().for_each(Vec::clear);
    state.wanted = [None; VOLUMES_MOST];
    state.lit = lit;
    if frame.scene.rows(Probe::DESC.id) <= 1 && state.slots.is_empty() && state.work.is_none() && state.spare.is_none() {
        state.size = [0; 3];
        size_for_world_probes(state);
        return;
    }
    let mut eyes = [[0.0; 3]; 8];
    let mut cameras = [[0.0; 24]; 8];
    let mut count = 0;
    state.face = views(frame, |planes, eye| {
        if count < eyes.len() {
            (cameras[count], eyes[count]) = (*planes, eye);
            count += 1;
        }
    });
    let full = with_rows(frame, |rows| {
        let full = choose_work(state, rows, gpu, device);
        let over_and_over = rows.of(probe_kind::REFLECTION, ON | probe_flags::REALTIME);
        state.turning = over_and_over.filter_map(|row| exponent(u32::from(rows.resolution[row]))).max();
        // (the pool gives a cube out from the frame after it had it back: two faces before the next picture's filter)
        let soon = |work: &Work| !matches!(work.stage, Stage::Faces(taken) if taken.count_ones() < 4);
        if state.turning.is_none() || state.work.as_ref().is_some_and(soon) {
            state.spare.take().map(|cube| gpu.texture_release(cube));
        }
        array_for(state, rows);
        let capturing = state.face.map_or(0, |face| face.view + 1);
        write_probes(state, rows, &cameras[..count], capturing);
        if state.lit.is_none() {
            write_volumes(state, rows, &eyes[..count], gpu, device);
        }
        full
    });
    size_for_world_probes(state);
    if let Some(row) = full {
        let words = format_args!("a World shows {CUBES_MOST} reflection probes at most: the others are not");
        frame.results.push_refused("captures/cubes", row, words);
    }
}

/// Lets go of what is of no probe any more, and takes up the picture a probe asks for when none is being made. The row that
/// found no slot.
fn choose_work<D: Device>(state: &mut CapturesState, rows: &Rows<'_>, gpu: &mut GpuContext, device: &D) -> Option<u32> {
    let held = |slot: &Slot| {
        let row = slot.row as usize;
        row < rows.count
            && rows.flags[row] & LIVE != 0
            && rows.generation[row] == slot.generation
            && rows.kind[row] == probe_kind::REFLECTION
    };
    let live = |row: usize| rows.live[row] != 0 && rows.texture[row] == 0;
    if let Some(work) = &state.work {
        let slot = &state.slots[work.slot];
        let row = slot.row as usize;
        let same = held(slot)
            && rows.flags[row] & ON == ON
            && rows.version[row] == work.version
            && rows.texture[row] == work.image
            && (work.image != 0 || rows.live[row] != 0);
        // a face of another probe: the host has given this picture up
        let other = state.face.is_some_and(|face| face.row != slot.row) && matches!(work.stage, Stage::Faces(_));
        if !same || other {
            state.drop_work(gpu);
        }
    }
    for slot in &mut state.slots {
        if slot.row != 0 && !held(slot) {
            *slot = Slot::default();
        }
    }
    while state.slots.last().is_some_and(|slot| slot.row == 0) {
        state.slots.pop();
    }
    if state.work.is_some() {
        return None;
    }
    let wants = |state: &CapturesState, row: usize| {
        let version = rows.version[row];
        let slot = state.slots.iter().find(|slot| slot.row == row as u32);
        version != 0 && slot.is_none_or(|slot| slot.shown != version && slot.refused != version)
    };
    let drawn = state.face.map(|face| face.row as usize).filter(|&row| {
        row < rows.count && rows.flags[row] & ON == ON && rows.kind[row] == probe_kind::REFLECTION && live(row)
    });
    let found = match drawn {
        Some(row) => wants(state, row)
            .then(|| exponent(u32::from(rows.resolution[row])))
            .flatten()
            .map(|side| (row, side, Stage::Faces(0))),
        None => rows
            .of(probe_kind::REFLECTION, ON)
            .filter(|&row| rows.texture[row] != 0 && wants(state, row))
            .find_map(|row| {
                // (one whose texels are on their way waits)
                let image = gpu.radiance(device, rows.texture[row]).filter(|image| image.cube)?;
                Some((row, exponent(image.width)?, Stage::Image(rows.texture[row])))
            }),
    };
    let (row, side, stage) = found?;
    let Some(slot) = state.slot_for(row as u32, rows.generation[row]) else {
        return Some(row as u32);
    };
    let (version, image) = (rows.version[row], rows.texture[row]);
    state.work = Some(Work { slot, version, side, image, stage });
    None
}

/// The array's room: every reflection probe of the World at once, so that a load makes it once; and the side of the largest
/// picture shown or being made.
fn array_for(state: &mut CapturesState, rows: &Rows<'_>) {
    let shown = state.slots.iter().filter(|slot| slot.shown != 0).map(|slot| slot.side);
    let side = shown.chain(state.work.as_ref().map(|work| work.side)).max();
    state.cubes = side.map_or((0, 0), |side| {
        let probes = rows.of(probe_kind::REFLECTION, LIVE).filter(|&row| rows.version[row] != 0).count();
        let cubes = probes.max(state.slots.len()).next_power_of_two().min(CUBES_MOST);
        (cubes as u32, side)
    });
}

fn write_probes(state: &mut CapturesState, rows: &Rows<'_>, cameras: &[[f32; 24]], capturing: u32) {
    state.seen.clear();
    for (at, slot) in state.slots.iter().enumerate().filter(|(_, slot)| slot.shown != 0) {
        let row = slot.row as usize;
        let place = rows.place(row);
        if rows.flags[row] & ON != ON || !cameras.iter().any(|planes| place.seen(planes)) {
            continue;
        }
        state.seen.push(Shown {
            row: slot.row,
            slot: at as u32,
            side: 1 << slot.side,
            first_level: state.cubes.1 - slot.side,
            place,
            blend: rows.blend[row],
            intensity: rows.intensity[row],
            priority: rows.priority[row],
            projected: rows.flags[row] & probe_flags::BOX_PROJECTION != 0,
        });
    }
    Shown::sort(&mut state.seen);
    for probe in &state.seen {
        state.records[0].extend_from_slice(&probe.record(capturing));
    }
}

/// The probes of a volume whose atlas is `width` by `height` texels and has `up` probes along y: `[c0, cx, cy, cz]` of the
/// red, the green and the blue side by side, its slices one under another.
fn grid(width: u32, height: u32, up: u32) -> Option<[u32; 3]> {
    let probes = [width / 3, up, height.checked_div(up)?];
    (probes.iter().all(|&count| count >= 2) && width % 3 == 0 && height % up == 0).then_some(probes)
}

fn write_volumes<D: Device>(
    state: &mut CapturesState,
    rows: &Rows<'_>,
    eyes: &[[f32; 3]],
    gpu: &mut GpuContext,
    device: &mut D,
) {
    state.boxes.clear();
    for row in rows.of(probe_kind::VOLUME, ON) {
        let atlas = gpu.radiance(device, rows.texture[row]).filter(|atlas| !atlas.cube);
        let probes = atlas.and_then(|atlas| grid(atlas.width, atlas.height, u32::from(rows.resolution[row])));
        let Some(probes) = probes else {
            continue;
        };
        state.boxes.push(Volume {
            row: row as u32,
            place: rows.place(row),
            blend: rows.blend[row],
            intensity: rows.intensity[row],
            bias: rows.position[row][3],
            probes,
        });
    }
    // the harmonics' slice, as large as the cubes ask for
    let harmonics = if state.cubes.0 != 0 { [HARMONICS, state.cubes.0, 1] } else { [0; 3] };
    if state.boxes.is_empty() {
        state.size = harmonics;
        return;
    }
    // (a refusal is said by `fill`)
    if !matches!(state.kernels.ready(gpu, device), Ok(true)) {
        state.size = core::array::from_fn(|axis| state.size[axis].max(harmonics[axis]));
        return;
    }
    let most = device.caps().max_texture_size_3d;
    let count = Volume::choose(&mut state.boxes, eyes);
    let mut first = 1;
    let mut size: [u32; 3] = core::array::from_fn(|axis| state.size[axis].max(harmonics[axis]).max(1));
    let mut kept = 0;
    for at in 0..count {
        let volume = state.boxes[at];
        let row = volume.row as usize;
        let [x, y, z] = volume.probes;
        let with = [size[0].max(3 * x), size[1].max(y), size[2].max(first + z)];
        let Some(atlas) = gpu.radiance(device, rows.texture[row]) else {
            continue;
        };
        if with.iter().any(|&side| side > most) {
            continue;
        }
        state.boxes[kept] = volume;
        state.wanted[kept] = Some((atlas.view, atlas.generation, rows.version[row], first));
        kept += 1;
        (size, first) = (with, first + z);
    }
    state.size = size;
    for (volume, wanted) in state.boxes[..kept].iter().zip(&state.wanted) {
        let first = wanted.map_or(1, |(.., first)| first);
        state.records[1].extend_from_slice(&volume.record(first, size));
    }
}

/// Makes the volumes' texture as large as the world's probes ask for, where the frame has them: the cubes' harmonics,
/// then a clipmap's slices under another's.
fn size_for_world_probes(state: &mut CapturesState) {
    let Some([x, y, z]) = state.lit else { return };
    state.boxes.clear();
    state.placed = [None; VOLUMES_MOST];
    state.size = [HARMONICS.max(3 * x), y.max(state.cubes.0), 1 + VOLUMES_MOST as u32 * z];
}

/// Declares the captures' textures, before any pass declares: they are the frame's for as long as a picture is shown or made,
/// or a volume read.
pub(super) fn declare(state: &CapturesState, graph: &mut GraphState) {
    if (state.cubes.0 == 0 && state.records[1].is_empty() && state.lit.is_none()) || graph.surface_size().contains(&0) {
        return;
    }
    let kept = texture_usage::STORAGE_BINDING | texture_usage::TEXTURE_BINDING;
    let moved = kept | texture_usage::COPY_SRC | texture_usage::COPY_DST;
    let cube = |side: u32, cubes| {
        TextureDecl::fixed(FORMAT, 1 << side, 1 << side).cubes(cubes).mips(side + 1).persistent()
    };
    // a pass that draws nothing: the graph gives the textures, and `fill` writes them
    let mut pass = graph.add_pass("captures");
    if state.cubes.0 != 0 {
        pass.create(names::CAPTURE_CUBES, cube(state.cubes.1, state.cubes.0).usage(moved));
    }
    let [width, height, depth] = state.size;
    let volume = TextureDecl::fixed(FORMAT, width, height).volume(depth).persistent();
    pass.create(names::IRRADIANCE_VOLUME, volume.usage(moved));
    if let Some(side) = state.work.as_ref().map(|work| work.side).or(state.turning) {
        pass.create(SOURCE, cube(side, 1).usage(kept));
        // what samples it is outside the graph: a texture is made for what a running pass names
        pass.sample_at(SOURCE, Subresource::cubes(0, 0));
    }
}

/// Declares the copy of the face the frame draws, after every pass declared: from the light of its view's own target.
pub(super) fn declare_face(state: &mut CapturesState, targets: &OwnTargets, graph: &mut GraphState) {
    let (Some(face), Some(work)) = (&mut state.face, &state.work) else {
        return;
    };
    let set = targets.of(face.view);
    let waits = matches!(work.stage, Stage::Faces(_)) && state.slots[work.slot].row == face.row;
    if !waits || set == 0 || targets.size(set) != [1 << work.side; 2] {
        return;
    }
    let view = OwnTargets::view(set);
    if graph.created_in(names::SCENE_COLOUR, view) && graph.created_in(SOURCE, 0) {
        graph
            .add_pass("captureFace")
            .work(PassWork::Copy)
            .access_view(names::SCENE_COLOUR, view, Access::CopySource, Subresource::WHOLE)
            .access_at(SOURCE, Access::CopyDestination, Subresource::layer(face.face));
        face.copied = true;
    }
}

/// The captures' own GPU work, once the graph has its textures and before a pass runs: what is shown into textures made
/// anew, the volumes into theirs, and a frame's share of the picture being made.
pub(super) fn fill<D: Device>(
    state: &mut CapturesState,
    graph: &GraphState,
    gpu: &mut GpuContext,
    device: &mut D,
    results: &mut Results,
) {
    if let Err(error) = keep(state, graph, device) {
        say(results, gpu, "captures/textures", 0, "the reflection probes are not shown", error);
        state.slots.iter_mut().for_each(|slot| slot.shown = 0);
    }
    if let Err(error) = place(state, gpu, device) {
        say(results, gpu, "captures/volumes", 0, "a probe volume is not shown", error);
        state.placed = state.wanted;
    }
    let Some(row) = state.work.as_ref().map(|work| state.slots[work.slot].row) else {
        return;
    };
    match make(state, graph, gpu, device) {
        Ok(false) => {}
        Ok(true) => state.end_work(gpu, true),
        // (every picture is asked for again on the next device)
        Err(DeviceError::Lost) => state.drop_work(gpu),
        Err(error) => {
            say(results, gpu, "captures/probe", row, "a reflection probe has no picture", error);
            state.end_work(gpu, false);
        }
    }
}

/// Says that `what` is so for what the device refused of `label`, once.
fn say(results: &mut Results, gpu: &mut GpuContext, label: &str, row: u32, what: &str, error: DeviceError) {
    match gpu.take_refused() {
        _ if error == DeviceError::Lost => {}
        Some(refused) => results.push_refused(label, row, format_args!("{what}: {refused}")),
        None => results.push_refused(label, row, format_args!("{what}: the device said {error:?}")),
    }
}

/// What `texture` is: another one, or the same slot of the pool made again, is another.
fn same(a: &PooledTexture, b: &PooledTexture) -> bool {
    (a.texture.0, a.generation) == (b.texture.0, b.generation)
}

/// Copies what is shown out of the textures of the frame before, which the pool keeps a few frames, into this frame's where they
/// are others.
fn keep<D: Device>(
    state: &mut CapturesState,
    graph: &GraphState,
    device: &mut D,
) -> DeviceResult<()> {
    if let Some(now) = graph.texture(names::CAPTURE_CUBES) {
        let side = state.cubes.1;
        let before = state.array.replace((now, side));
        if let Some((before, before_side)) = before.filter(|(before, _)| !same(before, &now)) {
            let encoder = device.encoder_begin("captures/keep/cubes")?;
            let mut copied = Ok(());
            for (at, slot) in state.slots.iter().enumerate().filter(|(_, slot)| slot.shown != 0) {
                for level in 0..=slot.side {
                    let part = |texture: &PooledTexture, array: u32| TextureRegion {
                        texture: texture.texture,
                        mip: level + array - slot.side,
                        origin: [0, 0, 6 * at as u32],
                    };
                    let texels = 1 << (slot.side - level);
                    copied = copied.and_then(|()| {
                        device.texture_copy_region(
                            encoder,
                            &TextureRegionCopy {
                                source: part(&before, before_side),
                                destination: part(&now, side),
                                size: [texels, texels, 6],
                            },
                        )
                    });
                }
            }
            copied.and(device.submit(encoder))?;
        }
    }
    if let Some(now) = graph.texture(names::IRRADIANCE_VOLUME) {
        let before = state.volume.replace((now, state.size));
        if let Some((before, size)) = before.filter(|(before, _)| !same(before, &now)) {
            state.placed = [None; VOLUMES_MOST];
            let rows = state.slots.iter().rposition(|slot| slot.shown != 0).map_or(0, |last| last as u32 + 1);
            if rows != 0 && size[0] >= HARMONICS && size[1] >= rows {
                let encoder = device.encoder_begin("captures/keep/harmonics")?;
                let part = |texture: &PooledTexture| TextureRegion { texture: texture.texture, mip: 0, origin: [0; 3] };
                let copied = device.texture_copy_region(
                    encoder,
                    &TextureRegionCopy {
                        source: part(&before),
                        destination: part(&now),
                        size: [HARMONICS, rows, 1],
                    },
                );
                copied.and(device.submit(encoder))?;
            }
        }
    }
    Ok(())
}

/// Puts the frame's volumes in their slices, those that are not there yet.
fn place<D: Device>(state: &mut CapturesState, gpu: &mut GpuContext, device: &mut D) -> DeviceResult<()> {
    if state.boxes.is_empty() {
        return Ok(());
    }
    // (a kernel the device refuses is said here; until they are compiled no volume is wanted)
    let ready = state.kernels.ready(gpu, device)?;
    let Some((texture, _)) = state.volume.filter(|_| ready && state.placed != state.wanted) else {
        return Ok(());
    };
    let encoder = device.encoder_begin("captures/place/volumes")?;
    let mut placed = Ok(());
    for at in 0..VOLUMES_MOST {
        let (Some(wanted), true) = (state.wanted[at], state.wanted[at] != state.placed[at]) else {
            continue;
        };
        let (view, generation, _, first) = wanted;
        let probes = state.boxes[at].probes;
        placed = placed.and_then(|()| {
            state.kernels.volume(gpu, device, encoder, at, (view, generation), probes, &texture, first)
        });
    }
    placed.and(device.submit(encoder))?;
    state.placed = state.wanted;
    Ok(())
}

/// A frame's share of the picture being made; `true` once it is in the array, with its harmonics.
fn make<D: Device>(
    state: &mut CapturesState,
    graph: &GraphState,
    gpu: &mut GpuContext,
    device: &mut D,
) -> DeviceResult<bool> {
    // (each is there from the first frame that has the work, and a lit pass)
    let (Some((cubes, array)), Some((volume, _)), Some(source)) = (state.array, state.volume, graph.texture(SOURCE))
    else {
        return Ok(false);
    };
    if !(state.kernels.ready(gpu, device)? & state.filter.ready(gpu, device)?) {
        return Ok(false);
    }
    let CapturesState { work, kernels, filter, coefficients, slots, turning, spare, .. } = state;
    let Some(work) = work else {
        return Ok(false);
    };
    let side = work.side;
    if let Stage::Filtered(generation, _) = work.stage {
        if generation != source.generation {
            // the graph gave the source back (a frame it could not draw): from the beginning
            let again = if work.image == 0 { Stage::Faces(0) } else { Stage::Image(work.image) };
            if let Stage::Filtered(_, job) = core::mem::replace(&mut work.stage, again) {
                job.drop_into(gpu);
            }
        }
    }
    let image = match work.stage {
        Stage::Faces(WHOLE) => None,
        Stage::Image(handle) => match gpu.radiance(device, handle) {
            Some(image) => Some((image.view, image.generation)),
            None => return Ok(false),
        },
        Stage::Faces(_) => return Ok(false),
        Stage::Filtered(..) => None,
    };
    if !matches!(work.stage, Stage::Filtered(..)) {
        let nine = match *coefficients {
            Some(nine) => nine,
            None => *coefficients.insert(gpu.texture(
                device,
                Label::new("captures", "build", "harmonics"),
                &TextureSpec {
                    width: HARMONICS,
                    height: 1,
                    format: FORMAT,
                    usage: texture_usage::STORAGE_BINDING | texture_usage::COPY_SRC,
                    ..TextureSpec::default()
                },
            )?),
        };
        let encoder = device.encoder_begin("captures/build/source")?;
        let made = match image {
            Some(image) => kernels.take(gpu, device, encoder, image, &source, side),
            None => Ok(()),
        }
        .and_then(|()| kernels.reduce(gpu, device, encoder, &source, side))
        .and_then(|()| kernels.harmonics(gpu, device, encoder, &source, side, &nine));
        made.and(device.submit(encoder))?;
        let whole = ViewSpec {
            dimension: TextureViewDimension::Cube,
            base_layer: 0,
            layer_count: 6,
            base_mip: 0,
            mip_count: side + 1,
        };
        let cube = gpu.texture_view(device, &source, Label::new("captures", "build", "source"), &whole)?;
        let job = Job::new(gpu, device, Light::Cube(cube.view, cube.generation), side, SAMPLES)?;
        work.stage = Stage::Filtered(source.generation, job);
    }
    let most = if slots[work.slot].shown == 0 { SAMPLES_A_FIRST_FRAME } else { filter::SAMPLES_A_DRAW };
    let Stage::Filtered(_, job) = &mut work.stage else {
        return Ok(false);
    };
    if !job.advance(most, filter, gpu, device)? {
        return Ok(false);
    }
    let Stage::Filtered(_, job) = core::mem::replace(&mut work.stage, Stage::Faces(WHOLE)) else {
        return Ok(false);
    };
    let made = job.finish(gpu, device)?;
    let encoder = device.encoder_begin("captures/install/cube")?;
    let slot = work.slot as u32;
    let mut installed = kernels.install(gpu, device, encoder, &made, side, (&cubes, array), slot);
    if let Some(nine) = coefficients {
        installed = installed.and_then(|()| {
            device.texture_copy_region(
                encoder,
                &TextureRegionCopy {
                    source: TextureRegion { texture: nine.texture, mip: 0, origin: [0; 3] },
                    destination: TextureRegion { texture: volume.texture, mip: 0, origin: [0, slot, 0] },
                    size: [HARMONICS, 1, 1],
                },
            )
        });
    }
    let sent = installed.and(device.submit(encoder));
    if turning.is_some() && spare.is_none() {
        *spare = Some(made);
    } else {
        gpu.texture_release(made);
    }
    sent?;
    if work.image != 0 {
        // its texels are in the array: the table's texture is not read again
        gpu.radiance_release(device, work.image);
    }
    Ok(true)
}

/// The frame is over: `whole`, when every pass ran and no draw waited for a pipeline. The face it drew counts then.
pub(super) fn drawn(state: &mut CapturesState, whole: bool) {
    if let (Some(Face { face, copied: true, .. }), Some(work), true) = (state.face, &mut state.work, whole) {
        if let Stage::Faces(taken) = &mut work.stage {
            *taken |= 1 << face;
        }
    }
}
