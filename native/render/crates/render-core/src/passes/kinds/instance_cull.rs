//! The GPU instance cull (task F25; `crate::instance_cull` holds its records, its kernel and what a frame is): the
//! ranges of the batches the GPU culls (`batch_flags::GPU_CULLED`), claimed before the mesh kinds in the views the
//! GPU culls, tested instance by instance against the depth pyramid of the frame before and drawn indirect from the
//! records kept. Its passes are declared before `keys::Pass::Gbuffer`'s: [`FRAME_PASS`], which makes the buffers and
//! uploads the frame's records, and the kernel's ([`SPEC`]).
//!
//! **The draws** are the mesh kinds' own, record for record (`mesh::view_range_from`: the same material, variant,
//! maps, mirrored split and index range, so the same pipelines), but for their instances and their call: the
//! compacted records of the draw's region ([`Instances::Buffers`], `first` the region's first record, `count` its
//! room) and the arguments the kernel writes ([`Call::Indirect`]). An indirect draw starts at instance 0, so the
//! scene passes bind each such draw [`CULLED`] from its region's first record as its instance records:
//! `first × INSTANCE_STRIDE` bytes in (a multiple of 256: `layout::REGION_ALIGN`), to the buffer's end (tasks F25b
//! and F25c, ruling R148: a group a place a region starts at, kept while the buffer lives; `passes/scene.rs`
//! `region_of`, `layouts.md` section 19).
//!
//! **Counters** (task F25b). What the kernel counted is read back a frame or more late ([`InstanceCull::counted`]);
//! its `culled` is `Diagnostics.gpu_culled_instances`. A frame the kernel is not declared in counts nothing: the
//! last count is dropped, and one still on its way then is not taken when the kernel is back.
//!
//! **Triangles.** A view's indirect draws state the triangles the kernel last counted for the view's slot, on the
//! view's first draw (the others state none); until a count was read back each states its triangles before the
//! cull.

use render_abi::tables::{batch_flags, drawable_flags, frame_flags, pass_flags, pass_name};
use render_abi::{Capacities, Drawable, Pass as PassRow, View};
use render_device::{buffer_usage, BufferId, ComputePipelineDesc, Device, ShaderId};

use super::mesh::{self, Records};
use super::pyramid::{self, Place};
use super::{
    handed, key, mirrors, Buffer, BufferSlot, Call, DrawRecord, Instances, Kind, Range, Run, Setup, ViewPlan,
    KEY_MESH,
};
use crate::clusters::layout::{pyramid_levels, pyramid_start};
use crate::gpu::Label;
use crate::graph::spec::{Args, Repeat, SpecRun};
use crate::graph::{BufferDecl, PassId};
use crate::instance_cull::layout::*;
use crate::instance_cull::plan::Plan;
use crate::instance_cull::{Counted, ARGS, COUNTERS, CULLED, FRAME_PASS, ITEMS, RECORDS, REGIONS, SPEC, VIEWS};
use crate::passes::CoreFrame;
use crate::pipeline::keys::Pass;
use crate::{FrameContext, Status};

/// What the kind remembers of a view the pyramid was laid out for: what its depth was drawn with.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Drawn {
    key: u32,
    eye: [f32; 3],
    near: f32,
    far: f32,
    orthographic: bool,
}

/// The GPU instance cull.
#[derive(Debug)]
pub struct InstanceCull {
    plan: Plan,
    run: SpecRun,
    frame_pass: PassId,
    /// The views' blocks of the frame set up, by the plan's slots.
    blocks: [[u32; VIEW_WORDS]; VIEWS_MOST],
    /// The pyramid's places this frame and those of the last frame it was laid out in ([`Self::laid`]), with what
    /// each place's view was drawn with.
    places: [Place; VIEWS_MOST],
    before: [Place; VIEWS_MOST],
    before_count: usize,
    drawn: [Drawn; VIEWS_MOST],
    laid: Option<u32>,
    /// The device the last frame's records were uploaded to (`Device::epoch`).
    epoch: Option<u32>,
    /// The buffers a frame whose kernel did not run is written into: the frame pass's, kept for the frame.
    culled: Option<BufferId>,
    args: Option<BufferId>,
    counted: Counted,
    /// The first frame of the run of frames the kernel is declared in now (`None`: the last frame declared none).
    /// A count asked for before it is of a frame before one the GPU culled nothing in: it is not taken.
    since: Option<u32>,
    /// Frames drawn with every instance because the kernel did not run, answers of another size than the
    /// counters', and ranges left whole for want of room, since the kind was made.
    kept_all: u32,
    answers_dropped: u32,
    left_whole: u32,
}

impl Default for InstanceCull {
    fn default() -> Self {
        InstanceCull {
            plan: Plan::default(),
            run: SpecRun::default(),
            frame_pass: PassId::NONE,
            blocks: [[0; VIEW_WORDS]; VIEWS_MOST],
            places: [Place::default(); VIEWS_MOST],
            before: [Place::default(); VIEWS_MOST],
            before_count: 0,
            drawn: [Drawn::default(); VIEWS_MOST],
            laid: None,
            epoch: None,
            culled: None,
            args: None,
            counted: Counted::default(),
            since: None,
            kept_all: 0,
            answers_dropped: 0,
            left_whole: 0,
        }
    }
}

/// Whether the GPU culls the view of pass row `pass`: the frame asks for the cull and the pass is not `SEEN_ONLY`
/// (`pyramid::views`' rule for this reader, which lays the pyramid out by it). The pass's lists hold what the CPU's
/// occlusion left (ruling R147): the cull tests those.
fn culls(frame: &FrameContext, pass: usize) -> bool {
    if frame.settings.flags & frame_flags::GPU_CULLING == 0 || frame.scene.rows(PassRow::DESC.id) == 0 {
        return false;
    }
    let passes = frame.scene.passes();
    // SAFETY: read between the plan that published the tables and the frame's last pass; nothing writes them.
    let flags = unsafe { passes.column(PassRow::flags) };
    flags.get(pass).is_some_and(|flags| flags & pass_flags::SEEN_ONLY == 0)
}

/// A range's records and draws as the cull's: [`mesh::Records`] over the frame's plan.
struct Culled<'a> {
    plan: &'a mut Plan,
    buffers: [BufferSlot; 2],
    /// Whether the kernel's count of the view was read back, and the triangles the view's first draw then states
    /// (taken by it: the draws after state none).
    counted: bool,
    answered: Option<u32>,
}

impl Records for Culled<'_> {
    fn pack(&mut self, view: &mut ViewPlan<'_>, range: &Range, flags: u32, batch_bits: u16) -> (u32, u32, u8) {
        let c = view.tables;
        let fades = batch_bits & batch_flags::FADE != 0;
        let lightmapped = batch_bits & batch_flags::LIGHTMAP != 0;
        let drawables = view.frame.scene.drawables();
        // SAFETY: read between the plan that published the tables and the frame's last pass; nothing writes them.
        let (bounds, rows) = unsafe { (drawables.column(Drawable::world_bounds), drawables.column(Drawable::flags)) };
        let region = self.plan.region(seen(view, range));
        let first = range.first as usize;
        let end = (first + range.count as usize).min(c.inst_world.len());
        let mut kinds = 0u8;
        for entry in first.min(end)..end {
            let row = c.inst_row[entry] as usize;
            if view.bit != 0 && c.vis_mask.get(row).is_none_or(|mask| mask & view.bit == 0) {
                continue;
            }
            let world = &c.inst_world[entry];
            let previous = &c.inst_prev[entry];
            kinds |= if mirrors(world) {
                handed::MIRRORED
            } else {
                handed::PLAIN
            };
            // an instance with no box (a row the tables do not hold) is never tested
            let (lo, hi, has_box) = match bounds.get(row) {
                Some(b) => ([b[0], b[1], b[2]], [b[4], b[5], b[6]], true),
                None => ([0.0; 3], [0.0; 3], false),
            };
            let fade = if fades {
                c.inst_fade.get(entry).copied().unwrap_or(0.0)
            } else {
                0.0
            };
            let st = if lightmapped {
                c.inst_st.get(entry).copied().unwrap_or([0.0; 4])
            } else {
                [0.0; 4]
            };
            // tested: a drawable that may be hidden (a renderer whose occlusion is "none" is always drawn), where it
            // was the frame before (a moving one could be behind the depth it drew itself)
            let occludable = rows.get(row).is_some_and(|flags| flags & drawable_flags::OCCLUDABLE != 0);
            let record = self.plan.push(region, lo, hi, has_box && occludable && world == previous);
            render_shader::geometry::write_instance(world, previous, flags, fade, &st, record);
        }
        (region, self.plan.region_of(region).1, kinds)
    }

    fn draw(&mut self, record: DrawRecord, region: u32, count: u32) -> DrawRecord {
        let offset = self.plan.draw(region, record.index_count, record.index_start, record.base_vertex);
        let triangles = if self.counted {
            self.answered.take().unwrap_or(0)
        } else {
            (record.index_count / 3).saturating_mul(count)
        };
        record
            .with_instances(Instances::Buffers {
                buffers: [self.buffers[0], BufferSlot::NONE],
                first: self.plan.region_of(region).0,
                count,
            })
            .with_call(Call::Indirect {
                buffer: self.buffers[1],
                offset,
                triangles,
            })
    }
}

/// The instances of `range` the view sees: what a region of it holds.
fn seen(view: &ViewPlan<'_>, range: &Range) -> u32 {
    let c = view.tables;
    let first = range.first as usize;
    let end = (first + range.count as usize).min(c.inst_row.len()).min(c.inst_world.len());
    if view.bit == 0 {
        return (end - first.min(end)) as u32;
    }
    c.inst_row[first.min(end)..end]
        .iter()
        .filter(|&&row| c.vis_mask.get(row as usize).is_some_and(|mask| mask & view.bit != 0))
        .count() as u32
}

fn bytes(words: &[u32]) -> &[u8] {
    // SAFETY: a `u32` is four bytes with no padding, and `u8` has no alignment to meet (the targets are
    // little-endian: wasm, and the hosts the tests run on).
    unsafe { core::slice::from_raw_parts(words.as_ptr().cast(), core::mem::size_of_val(words)) }
}

impl InstanceCull {
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Gbuffer;

    /// What the kernel last counted, read back a frame or more late: nothing (the default) until the first answer,
    /// and again from a frame the GPU culls nothing in (its draws then state their triangles before the cull until
    /// the kernel answers anew, which is what a view's first frame back draws: no pyramid, no cull).
    pub fn counted(&self) -> Counted {
        self.counted
    }

    /// The frame's plan: its regions, items, records and draws.
    pub fn plan(&self) -> &Plan {
        &self.plan
    }

    /// The block of the plan's view slot `slot`, as the frame set up uploads it.
    pub fn block(&self, slot: usize) -> &[u32; VIEW_WORDS] {
        &self.blocks[slot]
    }

    /// Frames drawn with every instance because the kernel did not run, since the kind was made.
    pub fn kept_all(&self) -> u32 {
        self.kept_all
    }

    /// Ranges left whole to the mesh kinds for want of room, since the kind was made.
    pub fn left_whole(&self) -> u32 {
        self.left_whole
    }

    /// A frame the kernel is not declared in (the frame does not ask for the cull, none of its ranges was claimed,
    /// no kept pyramid): nothing of it is the kernel's to count. What the kernel last counted is no longer what is
    /// left out (`Diagnostics.gpu_culled_instances` reads 0, and the draws of the next frame it is declared in state
    /// their triangles before the cull), and a count still on its way is not taken when the kernel is back.
    fn uncounted(&mut self) {
        self.run.idle();
        self.counted = Counted::default();
        self.since = None;
    }

    /// The views' blocks of the frame, and what is remembered of the frame for the next: the pyramid's places and
    /// what each view drew with. `kept` says the kept pyramid is in the graph.
    fn lay_out(&mut self, setup: &Setup<'_>, kept: bool) {
        let frame = setup.frame;
        let number = frame.settings.frame;
        let (count, _) = pyramid::lay_out(setup.graph, frame, &mut self.places);
        // the kept pyramid holds the frame before's depth where this frame's places say: it was laid out so in the
        // frame before, and this frame lays out the same
        let same = kept
            && self.laid == Some(number.wrapping_sub(1))
            && self.before_count == count
            && self.before[..count] == self.places[..count];
        let views = frame.scene.views();
        // SAFETY: read between the plan that published the views and the frame's last pass; nothing writes them.
        let (keys, matrices, projections, clips, shifts, nears, fars) = unsafe {
            (
                views.column(View::key_hash),
                views.column(View::view_matrix),
                views.column(View::projection),
                views.column(View::prev_view_projection),
                views.column(View::origin_shift),
                views.column(View::near),
                views.column(View::far),
            )
        };
        let mut now = [Drawn::default(); VIEWS_MOST];
        for (at, place) in self.places[..count].iter().enumerate() {
            let v = place.view as usize;
            let matrix = &matrices[v];
            let mut eye = [0.0f32; 3];
            for (axis, out) in eye.iter_mut().enumerate() {
                // the view matrix's translation back through its rotation
                *out = -(matrix[axis * 4] * matrix[12] + matrix[axis * 4 + 1] * matrix[13] + matrix[axis * 4 + 2] * matrix[14]);
            }
            now[at] = Drawn {
                key: keys[v],
                eye,
                near: nears[v],
                far: fars[v],
                orthographic: projections[v][15] == 1.0,
            };
        }
        for (slot, planned) in self.plan.views().iter().enumerate() {
            let block = &mut self.blocks[slot];
            *block = [0; VIEW_WORDS];
            block[VIEW_FIRST_ITEM] = planned.first_item;
            block[VIEW_ITEMS] = planned.items;
            block[VIEW_FIRST_DRAW] = planned.first_draw;
            block[VIEW_DRAWS] = planned.draws;
            block[VIEW_SLOT] = slot as u32;
            let Some(at) = self.places[..count].iter().position(|place| place.view == planned.view) else {
                continue;
            };
            let (place, drawn, was) = (self.places[at], now[at], self.drawn[at]);
            let v = place.view as usize;
            if drawn.orthographic {
                block[VIEW_FLAGS] |= VIEW_ORTHOGRAPHIC;
            }
            // the same view, drawn with the projection this frame unprojects with
            let tests = same
                && was.key == drawn.key
                && was.near == drawn.near
                && was.far == drawn.far
                && was.orthographic == drawn.orthographic;
            if !tests {
                continue;
            }
            block[VIEW_FLAGS] |= VIEW_TESTS;
            let shift = shifts[v];
            let mut moved = 0.0f32;
            for (k, value) in clips[v].iter().enumerate() {
                block[VIEW_CLIP + k] = value.to_bits();
            }
            for axis in 0..3 {
                block[VIEW_SHIFT + axis] = shift[axis].to_bits();
                // the eye before, in this frame's origin-relative space
                let delta = drawn.eye[axis] - (was.eye[axis] - shift[axis]);
                moved += delta * delta;
            }
            block[VIEW_GROW] = libm::sqrtf(moved).to_bits();
            let [width, height] = [place.rect[2], place.rect[3]];
            block[VIEW_PYRAMID_WIDTH] = width;
            block[VIEW_PYRAMID_HEIGHT] = height;
            block[VIEW_PYRAMID_FIRST] = place.first;
            block[VIEW_PYRAMID_TOP] = place.first + pyramid_start(width, height, pyramid_levels(width, height) - 1);
            block[VIEW_NEAR] = drawn.near.to_bits();
            let far_inverse = if drawn.far.is_finite() && drawn.far > 0.0 { 1.0 / drawn.far } else { 0.0 };
            let (a, b) = if drawn.orthographic {
                (drawn.far - drawn.near, drawn.near)
            } else {
                (far_inverse - 1.0 / drawn.near, 1.0 / drawn.near)
            };
            block[VIEW_UNPROJECT_A] = a.to_bits();
            block[VIEW_UNPROJECT_B] = b.to_bits();
        }
        self.before = self.places;
        self.before_count = count;
        self.drawn = now;
        self.laid = (count != 0).then_some(number);
    }

    /// Declares the frame's buffers and their uploads.
    fn declare(&mut self, setup: &mut Setup<'_>) {
        let words = |count: u64| BufferDecl::array(4, count.max(1));
        let records = u64::from(self.plan.record_count().max(REGION_ALIGN).next_power_of_two()) * INSTANCE_WORDS as u64;
        let items = (self.plan.items().len() / ITEM_WORDS).max(1).next_power_of_two() as u64;
        let regions = (self.plan.regions().len() / REGION_WORDS).max(1).next_power_of_two() as u64;
        let draws = u64::from(self.plan.draw_count().max(1).next_power_of_two());
        let mut pass = setup.graph.add_pass(FRAME_PASS);
        pass.create_buffer(VIEWS, BufferDecl::new(VIEWS_MOST as u64 * VIEW_STRIDE))
            .create_buffer(ITEMS, words(items * ITEM_WORDS as u64))
            .create_buffer(RECORDS, words(records))
            .create_buffer(REGIONS, words(regions * REGION_WORDS as u64))
            .create_buffer(CULLED, words(records))
            .create_buffer(ARGS, words(draws * ARGS_WORDS as u64).usage(buffer_usage::INDIRECT))
            .create_buffer(COUNTERS, BufferDecl::new(COUNTERS_BYTES));
        for name in [VIEWS, ITEMS, RECORDS, REGIONS, CULLED, ARGS, COUNTERS] {
            pass.upload(name);
        }
        self.frame_pass = pass.id();
    }

    /// Writes the frame's records: [`FRAME_PASS`]'s work. With no kernel declared, the records and the arguments a
    /// frame with every instance kept draws.
    fn upload<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> Status {
        let Some(targets) = frame.graph.targets(self.frame_pass) else {
            return Status::Ok;
        };
        let id = |name: &str| targets.buffer(name).map(|buffer| buffer.id);
        let (views, items, records, regions, counters) = (id(VIEWS), id(ITEMS), id(RECORDS), id(REGIONS), id(COUNTERS));
        self.culled = id(CULLED);
        self.args = id(ARGS);
        // a device made again holds no pyramid of the frame before (its buffers are new): no view tests in the
        // first frame it draws
        let epoch = frame.device.epoch();
        if self.epoch != Some(epoch) {
            self.epoch = Some(epoch);
            for block in &mut self.blocks {
                block[VIEW_FLAGS] &= !VIEW_TESTS;
            }
        }
        if self.run.pass() == PassId::NONE {
            return self.keep_all(frame);
        }
        let device = &mut *frame.device;
        let mut ok = true;
        let mut put = |buffer: Option<BufferId>, offset: u64, words: &[u32]| {
            if let Some(buffer) = buffer {
                ok &= words.is_empty() || device.buffer_write(buffer, offset, bytes(words)).is_ok();
            }
        };
        for slot in 0..self.plan.views().len() {
            put(views, slot as u64 * VIEW_STRIDE, &self.blocks[slot]);
        }
        put(items, 0, self.plan.items());
        put(records, 0, self.plan.records());
        put(regions, 0, self.plan.regions());
        put(self.args, 0, self.plan.args());
        put(counters, 0, &[0; VIEWS_MOST * COUNTER_WORDS]);
        if ok {
            Status::Ok
        } else {
            Status::Device
        }
    }

    /// Writes what a frame whose kernel did not run draws: the records given as the compacted ones, and every
    /// instance of its region in each draw's arguments.
    fn keep_all<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> Status {
        let device = &mut *frame.device;
        let mut ok = true;
        if let Some(culled) = self.culled {
            let records = self.plan.records();
            ok &= records.is_empty() || device.buffer_write(culled, 0, bytes(records)).is_ok();
        }
        if let Some(args) = self.args {
            let kept = self.plan.args_kept();
            ok &= kept.is_empty() || device.buffer_write(args, 0, bytes(kept)).is_ok();
        }
        self.kept_all = self.kept_all.saturating_add(1);
        if ok {
            Status::Ok
        } else {
            Status::Device
        }
    }
}

impl Kind for InstanceCull {
    const NAME: &'static str = Pass::InstanceCull.name();
    const KEY: u8 = key::INSTANCE_CULL;
    const PASS_NAME: u32 = pass_name::INSTANCE_CULL;
    const KEYS: Option<u8> = Some(Pass::InstanceCull.id());

    fn reserve(&mut self, capacities: &Capacities) -> bool {
        self.plan.reserve(capacities) && self.run.reserve(&SPEC, VIEWS_MOST, COUNTERS_BYTES as usize)
    }

    fn passes_wanted(&self, before: Pass, _graph: &crate::graph::GraphState, frame: &FrameContext) -> usize {
        if before == Self::BEFORE && frame.settings.flags & frame_flags::GPU_CULLING != 0 {
            1 + SPEC.passes()
        } else {
            0
        }
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Self::BEFORE {
            return;
        }
        self.frame_pass = PassId::NONE;
        self.culled = None;
        self.args = None;
        let frame = setup.frame;
        // a frame none of whose ranges was claimed planned nothing: what an earlier frame planned is not this one's
        self.plan.begin(frame.settings.frame);
        if frame.settings.flags & frame_flags::GPU_CULLING == 0 || frame.scene.rows(View::DESC.id) == 0 {
            self.uncounted();
            self.laid = None;
            return;
        }
        let kept = setup.graph.created(pyramid::BEFORE);
        self.lay_out(setup, kept);
        if self.plan.draw_count() == 0 {
            self.uncounted();
            return;
        }
        self.declare(setup);
        // the kernel binds the kept pyramid: a table without the pyramid's kind made none, and every instance is
        // drawn by the records given
        if !kept {
            self.uncounted();
            return;
        }
        self.since.get_or_insert(frame.settings.frame);
        let mut repeats = [Repeat::ONCE; VIEWS_MOST];
        let views = self.plan.views();
        for (repeat, view) in repeats.iter_mut().zip(views) {
            repeat.counts[0] = view.items;
            repeat.counts[1] = view.draws;
        }
        self.run.setup(
            &SPEC,
            setup,
            &Args {
                repeats: &repeats[..views.len()],
                rows: [0; 4],
                given: &[],
            },
        );
        // the picture is whole without the kernels (a frame they do not run in draws every instance: `keep_all`), so
        // they are made once no pipeline a draw waits for is left to start (ruling R149)
        for step in 0..SPEC.steps.len() {
            if let Some(key) = SPEC.key(step) {
                setup.pipelines.defer(key, true);
            }
        }
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        if run.first {
            let InstanceCull {
                run: spec,
                counted,
                since,
                answers_dropped,
                ..
            } = self;
            let since = *since;
            spec.answers(&SPEC, frame.device, |_, asked, answer| {
                // a count asked for before this run of frames began is of frames before one the kernel was not
                // declared in: not what these frames leave out (frame numbers wrap)
                if !since.is_some_and(|since| asked.wrapping_sub(since) < 1 << 31) {
                    return;
                }
                match Counted::read(asked, answer) {
                    Some(read) => *counted = read,
                    None => *answers_dropped += 1,
                }
            });
        }
        if run.has(self.frame_pass) {
            let status = self.upload(frame);
            if status != Status::Ok {
                return status;
            }
        }
        let work = self.run.pass();
        let was = self.run.stats().ran;
        let status = self.run.execute(&SPEC, run, frame);
        if work != PassId::NONE && run.has(work) && self.run.stats().ran == was {
            // the kernel did not run (a pipeline not made yet, a layout just made): nothing wrote the compacted
            // records or the draws' counts, so every instance is drawn
            let kept = self.keep_all(frame);
            if status == Status::Ok {
                return kept;
            }
        }
        status
    }

    fn range_draws(&mut self, range: &Range, plan: &mut ViewPlan<'_>) -> bool {
        if range.flags & batch_flags::GPU_CULLED == 0 || !culls(plan.frame, plan.pass) {
            return false;
        }
        self.plan.begin(plan.frame.settings.frame);
        // a range that draws nothing, or that the view sees nothing of, is the mesh kinds' (nothing, or the
        // record a fading range warms its pipelines with)
        let Some(needs) = mesh::view_range_needs(range, plan) else {
            return false;
        };
        let instances = seen(plan, range);
        if instances == 0 {
            return false;
        }
        let view = plan.view as u32;
        // a draw a side of each submesh at most
        if !self.plan.fits(view, needs.packings, instances, 2 * needs.submeshes) {
            self.plan.leave_whole();
            self.left_whole = self.left_whole.saturating_add(1);
            return false;
        }
        let buffers = [plan.buffer(Buffer::Graph(CULLED)), plan.buffer(Buffer::Graph(ARGS))];
        if buffers[0].is_none() || buffers[1].is_none() {
            self.plan.leave_whole();
            self.left_whole = self.left_whole.saturating_add(1);
            return false;
        }
        let slot = self.plan.slot(view, plan.pass as u32);
        // the view's first draw states what the kernel last counted for the slot
        let first_draw = self.plan.views()[slot].draws == 0;
        let counted = self.counted.frame.is_some();
        let answered = (first_draw && counted).then(|| self.counted.triangles[slot]);
        let mut records = Culled {
            plan: &mut self.plan,
            buffers,
            counted,
            answered,
        };
        mesh::view_range_from(KEY_MESH, range, plan, &mut records);
        true
    }

    fn pipeline_module_key(&self, key: u32) -> u64 {
        SPEC.module_key(key).unwrap_or(0)
    }

    fn pipeline_module_text(&self, key: u32, text: &mut alloc::string::String) -> bool {
        SPEC.module_text(key, text)
    }

    fn pipeline_label(&self, key: u32) -> Label<'_> {
        SPEC.label(key).unwrap_or(Label::new(Self::NAME, "none", "none"))
    }

    fn pipeline_is_compute(&self, key: u32) -> bool {
        SPEC.is_compute(key)
    }

    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        self.run.describe_compute(&SPEC, key, shader, make)
    }
}
