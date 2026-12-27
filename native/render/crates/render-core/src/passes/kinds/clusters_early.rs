//! The clusters' cull and their draws in the geometry pass (task D8b′; `crate::clusters` says how a view is culled
//! and how a bin is drawn). Before the geometry pass, in frame order:
//!
//! 1. [`FRAME_PASS`]: the frame's records, written from the scene's rows (`crate::clusters::plan`): the views'
//!    blocks, the instances, the models, the bin map, and the cull's queues, counters, sizes, bins and marks, empty.
//! 2. [`WALK`], [`CUT`] and [`BIN`]: three compute passes, each **one dispatch a view inside one pass** (R112): the
//!    hierarchies walked to the groups to cut, the clusters cut and counted by bin, the bins' draw arguments and the
//!    draw list.
//!
//! Then one indirect draw a bin a view in the geometry pass ([`Kind::view_draws`]), and the same in the colour pass,
//! which tests the depth they laid `Equal` (R104), through the same chunks.
//!
//! **What this does not do yet** (the task's report says each): a view tests no occlusion, so everything the
//! frustum, the size and the error keep is drawn in this one phase (the geometry pass draws a kind's records once:
//! a late phase needs it to draw them again after the pyramid); the model's node, group and cluster records and its
//! pages' bytes have no way into [`NODES`], [`GROUPS`], [`RECORDS`] and [`POOL`] (a model is drawn once
//! `ClusterModel.data` says they are in, and nothing sets it); no cluster casts a shadow; the marks are written
//! and not read back (the streaming's requests).
//!
//! A frame with no cluster view or no cluster instance declares nothing. The limits are `crate::clusters::plan`'s
//! (views, instances, bins a frame, a view's queues) and are counted there and in the kernels' counters, which are
//! read back a frame late ([`ClustersEarly::counters`]).

use alloc::vec::Vec;

use render_abi::tables::{
    material_flags, material_surface, mesh_vertex_layout, pass_name, surface_flags,
};
use render_device::{buffer_usage, ComputePipelineDesc, Device, ShaderId};
use render_shader::geometry::GeometryVariant;

use super::{
    key, raster, Buffer, BufferSlot, Call, DataLayout, DrawRecord, Hook, Hooks, Instances, Kind,
    Run, Setup, ViewPlan, BASE_MAP,
};
use crate::clusters::kernels;
use crate::clusters::layout::*;
use crate::clusters::plan::{self, Plan};
use crate::gpu::Label;
use crate::graph::spec::{
    Args, Bind, Binding, Dispatch, PassSpec, Readback, Repeat, Source, SpecRun, Step,
};
use crate::graph::{BufferDecl, BufferRange, GraphState, PassId};
use crate::passes::CoreFrame;
use crate::pipeline::keys::Pass;
use crate::{Capacities, FrameContext, Status};

/// The graph pass that makes the frame's buffers and uploads its records.
pub const FRAME_PASS: &str = "clustersFrame";
/// The views' blocks (`VIEW_*`), [`VIEW_STRIDE`] bytes apart.
pub const VIEWS: &str = "clusters.views";
/// The instances' records (`INSTANCE_*`).
pub const INSTANCES: &str = "clusters.instances";
/// The models' records (`MODEL_*`), by model row.
pub const MODELS: &str = "clusters.models";
/// The bin map (`BIN_MAP_WORDS` words an entry).
pub const BIN_MAP: &str = "clusters.binMap";
/// The scene's node, group and cluster records and its pages' bytes: persistent, and filled by nothing yet.
pub const NODES: &str = "clusters.nodes";
pub const GROUPS: &str = "clusters.groups";
pub const RECORDS: &str = "clusters.records";
pub const POOL: &str = "clusters.pool";
/// The queues' headers and their items.
pub const QUEUES: &str = "clusters.queues";
pub const ITEMS: &str = "clusters.items";
/// The views' counters (`COUNTER_*`): [`plan::VIEWS_MOST`] records, read back.
pub const COUNTERS: &str = "clusters.counters";
/// The cut's and the scatter's dispatch sizes, a record a view.
pub const CUT_SIZES: &str = "clusters.cutSizes";
pub const SCATTER_SIZES: &str = "clusters.scatterSizes";
/// The bins (`BIN_*`), the draw list and the bins' draw arguments.
pub const BINS: &str = "clusters.bins";
pub const LIST: &str = "clusters.list";
pub const ARGS: &str = "clusters.args";
/// The streaming marks (`MARK_*`), two bits a group.
pub const MARKS: &str = "clusters.marks";
/// What the early culls read as last frame's pyramid while no view tests it.
pub const NO_PYRAMID: &str = "clusters.noPyramid";
/// The corners' vertex buffer: zeros, [`DRAW_VERTICES`] vertices a bin (a bin's draw starts at its first).
pub const CORNERS: &str = "clusters.corners";
/// The template's instance record of a cluster draw: one, which the chunks do not read.
pub const INSTANCE: &str = "clusters.instance";

/// A corner's bytes in [`CORNERS`]: the layout of position, normal and UV.
const CORNER_BYTES: u64 = 32;
/// The template's instance record.
const INSTANCE_BYTES: u64 = 144;
/// The counters' bytes: what is read back.
const COUNTERS_BYTES: u64 = (plan::VIEWS_MOST * COUNTERS_WORDS * 4) as u64;
/// The instances a write of [`INSTANCES`] carries.
const CHUNK: usize = 256;

pub const WALK_LABEL: &str = "clustersWalk/kernel/hierarchy";
pub const CUT_LABEL: &str = "clustersCut/kernel/clusters";
pub const BIN_LABEL: &str = "clustersBin/kernel/draws";

const fn view_block(binding: u32) -> Binding {
    Binding::new(binding, Source::Graph(VIEWS), Bind::Uniform).each(VIEW_BYTES, VIEW_STRIDE)
}

const fn read(binding: u32, name: &'static str) -> Binding {
    Binding::new(binding, Source::Graph(name), Bind::StorageRead)
}

const fn read_write(binding: u32, name: &'static str) -> Binding {
    Binding::new(binding, Source::Graph(name), Bind::StorageReadWrite)
}

const fn write(binding: u32, name: &'static str) -> Binding {
    Binding::new(binding, Source::Graph(name), Bind::StorageWrite)
}

/// The hierarchies' walk: a thread an instance.
pub static WALK: PassSpec<'static> = PassSpec {
    first_key: 0,
    timing: pass_name::CLUSTERS_EARLY,
    bindings: &[
        view_block(0),
        read(1, INSTANCES),
        read(2, MODELS),
        read(3, NODES),
        read(4, GROUPS),
        read_write(5, QUEUES),
        write(6, ITEMS),
        read_write(7, COUNTERS),
        read_write(8, CUT_SIZES),
        read(9, NO_PYRAMID),
    ],
    steps: &[Step {
        entry: "walk",
        dispatch: Dispatch::Count {
            counter: 0,
            per_group: WORKGROUP,
        },
    }],
    module: kernels::WALK,
    ..PassSpec::compute("clustersWalk", WALK_LABEL, Pass::ClustersEarly.id())
};

/// The cut: a thread a queued cluster, sized by what the walk queued.
pub static CUT: PassSpec<'static> = PassSpec {
    first_key: 8,
    bindings: &[
        view_block(0),
        read(1, INSTANCES),
        read(2, RECORDS),
        read(3, BIN_MAP),
        read_write(4, QUEUES),
        read_write(5, ITEMS),
        read_write(6, BINS),
        read_write(7, COUNTERS),
        read_write(8, MARKS),
        read_write(9, SCATTER_SIZES),
        read(10, NO_PYRAMID),
    ],
    steps: &[Step {
        entry: "cut",
        dispatch: Dispatch::Indirect {
            source: Source::Graph(CUT_SIZES),
            offset: 0,
            stride: (DISPATCH_WORDS * 4) as u64,
        },
    }],
    readbacks: &[Readback {
        name: COUNTERS,
        range: BufferRange::new(0, COUNTERS_BYTES),
        in_flight: 2,
    }],
    module: kernels::CUT,
    ..PassSpec::compute("clustersCut", CUT_LABEL, Pass::ClustersEarly.id())
};

/// The bins: their starts and draw arguments, then the visible clusters scattered into the draw list.
pub static BIN: PassSpec<'static> = PassSpec {
    first_key: 16,
    bindings: &[
        view_block(0),
        read(1, INSTANCES),
        read(2, RECORDS),
        read(3, BIN_MAP),
        read(4, QUEUES),
        read(5, ITEMS),
        read_write(6, BINS),
        write(7, LIST),
        read_write(8, ARGS),
    ],
    steps: &[
        Step {
            entry: "prefix",
            dispatch: Dispatch::Fixed([1, 1, 1]),
        },
        Step {
            entry: "scatter",
            dispatch: Dispatch::Indirect {
                source: Source::Graph(SCATTER_SIZES),
                offset: 0,
                stride: (DISPATCH_WORDS * 4) as u64,
            },
        },
    ],
    module: kernels::BIN,
    ..PassSpec::compute("clustersBin", BIN_LABEL, Pass::ClustersEarly.id())
};

const SPECS: [&PassSpec<'static>; 3] = [&WALK, &CUT, &BIN];

/// What a view's cull counted, a frame or more ago (`COUNTER_*`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Counted {
    /// The frame the counts are of.
    pub frame: u32,
    pub words: [u32; COUNTERS_WORDS],
}

/// The clusters' cull and draws.
#[derive(Debug, Default)]
pub struct ClustersEarly {
    plan: Plan,
    walk: SpecRun,
    cut: SpecRun,
    bin: SpecRun,
    /// This frame's [`FRAME_PASS`].
    frame_pass: PassId,
    /// The instance records a write carries.
    scratch: Vec<u32>,
    /// The counters last read back, by cluster view.
    counted: [Counted; plan::VIEWS_MOST],
    /// Readbacks of the counters the device dropped or answered short.
    pub readbacks_dropped: u32,
}

impl ClustersEarly {
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Gbuffer;

    /// The frame's clusters: its views, instances and bins, and what was left out.
    pub fn plan(&self) -> &Plan {
        &self.plan
    }

    /// What cluster view `slot`'s cull counted, when last read back.
    pub fn counters(&self, slot: usize) -> Counted {
        self.counted.get(slot).copied().unwrap_or_default()
    }

    /// The bins of every cluster view: the frame's.
    fn bins_total(&self) -> u64 {
        (self.plan.view_count * self.plan.bins().len()) as u64
    }

    /// Declares the frame's buffers and their uploads.
    fn declare(&mut self, graph: &mut GraphState) {
        let p = &self.plan;
        let views = p.view_count as u64;
        let bins = self.bins_total().max(1);
        let instances = u64::from(p.instances());
        let words = |count: u64| BufferDecl::array(4, count.max(1));
        let persistent = |count: u64| words(count).persistent();
        let args = BufferDecl::array(4, bins * DRAW_ARGS_WORDS as u64).usage(buffer_usage::INDIRECT);
        let sizes = BufferDecl::array(4, views * DISPATCH_WORDS as u64).usage(buffer_usage::INDIRECT);
        let corners = BufferDecl::new(bins * u64::from(DRAW_VERTICES) * CORNER_BYTES)
            .usage(buffer_usage::VERTEX)
            .persistent();
        let list = u64::from(LIST_HEADER_WORDS)
            + views * u64::from(plan::ROOM_VISIBLE) * VISIBLE_WORDS as u64;
        let mut pass = graph.add_pass(FRAME_PASS);
        pass.create_buffer(VIEWS, BufferDecl::new(views * VIEW_STRIDE))
            .create_buffer(INSTANCES, words(instances * INSTANCE_WORDS as u64))
            .create_buffer(MODELS, words(u64::from(p.model_rows) * MODEL_WORDS as u64))
            .create_buffer(BIN_MAP, words(p.bin_map().len() as u64))
            .create_buffer(NODES, persistent(u64::from(p.nodes) * NODE_SLOT_WORDS as u64))
            .create_buffer(GROUPS, persistent(u64::from(p.groups) * GROUP_WORDS as u64))
            .create_buffer(RECORDS, persistent(u64::from(p.clusters) * CLUSTER_WORDS as u64))
            .create_buffer(POOL, persistent(p.pool_bytes.div_ceil(4)))
            .create_buffer(QUEUES, words(views * u64::from(QUEUES_A_VIEW) * QUEUE_WORDS as u64))
            .create_buffer(
                ITEMS,
                words(views * u64::from(plan::ITEMS_A_VIEW) * WORK_ITEM_WORDS as u64),
            )
            .create_buffer(COUNTERS, BufferDecl::new(COUNTERS_BYTES))
            .create_buffer(CUT_SIZES, sizes)
            .create_buffer(SCATTER_SIZES, sizes)
            .create_buffer(BINS, words(bins * BIN_WORDS as u64))
            .create_buffer(LIST, words(list))
            .create_buffer(ARGS, args)
            .create_buffer(MARKS, words(marks_words(p.groups) as u64))
            .create_buffer(NO_PYRAMID, words(4))
            .create_buffer(CORNERS, corners)
            .create_buffer(INSTANCE, BufferDecl::new(INSTANCE_BYTES).persistent());
        for name in UPLOADS {
            pass.upload(name);
        }
        self.frame_pass = pass.id();
    }

    /// Writes the frame's records: [`FRAME_PASS`]'s work.
    fn upload<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> Status {
        let Some(targets) = frame.graph.targets(self.frame_pass) else {
            return Status::Ok;
        };
        let mut ids = [None; UPLOADS.len()];
        for (id, name) in ids.iter_mut().zip(UPLOADS) {
            *id = targets.buffer(name).map(|buffer| buffer.id);
        }
        let device = &mut *frame.device;
        let context = &*frame.frame;
        let mut ok = true;
        let mut put = |which: usize, offset: u64, words: &[u32]| {
            if let Some(id) = ids[which] {
                ok &= words.is_empty() || device.buffer_write(id, offset, bytes(words)).is_ok();
            }
        };
        let zeros = [0u32; 1024];
        let clear = |put: &mut dyn FnMut(usize, u64, &[u32]), which: usize, words: u64| {
            let mut at = 0;
            while at < words {
                let now = (words - at).min(zeros.len() as u64);
                put(which, at * 4, &zeros[..now as usize]);
                at += now;
            }
        };

        let views = self.plan.view_count;
        let mut block = [0u32; VIEW_WORDS];
        let mut queues = [0u32; QUEUE_WORDS * QUEUES_A_VIEW as usize];
        for slot in 0..views {
            self.plan.view(context, slot, &mut block);
            put(upload::VIEWS, slot as u64 * VIEW_STRIDE, &block);
            Plan::queues(slot, &mut queues);
            put(upload::QUEUES, (slot * queues.len() * 4) as u64, &queues);
            // a dispatch of no workgroup until the kernel before it says how many
            let size = [0u32, 1, 1, 0];
            put(upload::CUT_SIZES, (slot * DISPATCH_WORDS * 4) as u64, &size);
            put(upload::SCATTER_SIZES, (slot * DISPATCH_WORDS * 4) as u64, &size);
        }

        let instances = self.plan.instances() as usize;
        let mut record = [0u32; INSTANCE_WORDS];
        let mut first = 0;
        while first < instances {
            let count = (instances - first).min(CHUNK);
            self.scratch.clear();
            for i in first..first + count {
                self.plan.instance(context, i, &mut record);
                self.scratch.extend_from_slice(&record);
            }
            put(upload::INSTANCES, (first * INSTANCE_WORDS * 4) as u64, &self.scratch);
            first += count;
        }

        let mut model = [0u32; MODEL_WORDS];
        for row in 0..self.plan.model_rows as usize {
            Plan::model(context, row, &mut model);
            put(upload::MODELS, (row * MODEL_WORDS * 4) as u64, &model);
        }
        put(upload::BIN_MAP, 0, self.plan.bin_map());

        let bins = self.bins_total();
        clear(&mut put, upload::COUNTERS, COUNTERS_BYTES / 4);
        clear(&mut put, upload::BINS, bins * BIN_WORDS as u64);
        // no bin draws until the bins' kernel has run this frame
        clear(&mut put, upload::ARGS, bins * DRAW_ARGS_WORDS as u64);
        clear(&mut put, upload::MARKS, marks_words(self.plan.groups) as u64);
        clear(&mut put, upload::NO_PYRAMID, 4);
        if ok {
            Status::Ok
        } else {
            Status::Device
        }
    }
}

/// The buffers [`FRAME_PASS`] writes, and their places in [`UPLOADS`].
const UPLOADS: [&str; 12] = [
    VIEWS, INSTANCES, MODELS, BIN_MAP, QUEUES, COUNTERS, CUT_SIZES, SCATTER_SIZES, BINS, ARGS, MARKS,
    NO_PYRAMID,
];
mod upload {
    pub const VIEWS: usize = 0;
    pub const INSTANCES: usize = 1;
    pub const MODELS: usize = 2;
    pub const BIN_MAP: usize = 3;
    pub const QUEUES: usize = 4;
    pub const COUNTERS: usize = 5;
    pub const CUT_SIZES: usize = 6;
    pub const SCATTER_SIZES: usize = 7;
    pub const BINS: usize = 8;
    pub const ARGS: usize = 9;
    pub const MARKS: usize = 10;
    pub const NO_PYRAMID: usize = 11;
}

/// Words as the bytes a buffer holds (the targets are little-endian: wasm, and the hosts the tests run on).
fn bytes(words: &[u32]) -> &[u8] {
    // SAFETY: a `u32` is four bytes with no padding, and `u8` has no alignment to meet.
    unsafe { core::slice::from_raw_parts(words.as_ptr().cast(), core::mem::size_of_val(words)) }
}

impl Kind for ClustersEarly {
    const NAME: &'static str = Pass::ClustersEarly.name();
    const KEY: u8 = key::CLUSTERS_EARLY;
    const PASS_NAME: u32 = pass_name::CLUSTERS_EARLY;
    const KEYS: Option<u8> = Some(Pass::ClustersEarly.id());

    fn reserve(&mut self, capacities: &Capacities) -> bool {
        // a World with no cluster model has no cluster instance: nothing is kept for one
        if capacities.cluster_models == 0 {
            return true;
        }
        let room = CHUNK * INSTANCE_WORDS;
        self.plan.reserve(capacities)
            && self
                .scratch
                .try_reserve_exact(room.saturating_sub(self.scratch.len()))
                .is_ok()
            && self.walk.reserve(&WALK, plan::VIEWS_MOST, 0)
            && self.cut.reserve(&CUT, plan::VIEWS_MOST, COUNTERS_BYTES as usize)
            && self.bin.reserve(&BIN, plan::VIEWS_MOST, 0)
    }

    fn passes_wanted(&self, before: Pass, _graph: &GraphState, frame: &FrameContext) -> usize {
        if before == Self::BEFORE && Plan::wanted(frame) {
            1 + SPECS.iter().map(|spec| spec.passes()).sum::<usize>()
        } else {
            0
        }
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Self::BEFORE {
            return;
        }
        self.frame_pass = PassId::NONE;
        self.plan.build(setup.frame);
        if !self.plan.draws() {
            self.walk.idle();
            self.cut.idle();
            self.bin.idle();
            return;
        }
        self.declare(setup.graph);
        let mut repeats = [Repeat::ONCE; plan::VIEWS_MOST];
        for repeat in &mut repeats[..self.plan.view_count] {
            repeat.counts[0] = self.plan.instances();
        }
        let args = Args {
            repeats: &repeats[..self.plan.view_count],
            rows: [0; 4],
            given: &[],
        };
        self.walk.setup(&WALK, setup, &args);
        self.cut.setup(&CUT, setup, &args);
        self.bin.setup(&BIN, setup, &args);
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        if run.first {
            let ClustersEarly {
                cut,
                counted,
                readbacks_dropped,
                ..
            } = self;
            cut.answers(&CUT, frame.device, |_, asked, answer| {
                if answer.len() != COUNTERS_BYTES as usize {
                    *readbacks_dropped += 1;
                    return;
                }
                for (slot, view) in counted.iter_mut().enumerate() {
                    view.frame = asked;
                    for (k, word) in view.words.iter_mut().enumerate() {
                        let at = (slot * COUNTERS_WORDS + k) * 4;
                        *word = u32::from_le_bytes([
                            answer[at],
                            answer[at + 1],
                            answer[at + 2],
                            answer[at + 3],
                        ]);
                    }
                }
            });
        }
        if run.has(self.frame_pass) {
            let status = self.upload(frame);
            if status != Status::Ok {
                return status;
            }
        }
        let mut status = Status::Ok;
        for (spec, spec_run) in [
            (&WALK, &mut self.walk),
            (&CUT, &mut self.cut),
            (&BIN, &mut self.bin),
        ] {
            let this = spec_run.execute(spec, run, frame);
            if status == Status::Ok {
                status = this;
            }
        }
        status
    }

    fn view_draws(&mut self, plan: &mut ViewPlan<'_>) {
        self.plan.build(plan.frame);
        if !self.plan.draws() {
            return;
        }
        let Some(slot) = self.plan.slot_of(plan.view as u32) else {
            return;
        };
        let first_bin = self.plan.views[slot].first_bin;
        let corners = plan.buffer(Buffer::Graph(CORNERS));
        let instance = plan.buffer(Buffer::Graph(INSTANCE));
        let args = plan.buffer(Buffer::Graph(ARGS));
        let data = [
            plan.buffer(Buffer::Graph(LIST)),
            plan.buffer(Buffer::Graph(INSTANCES)),
            plan.buffer(Buffer::Graph(RECORDS)),
            plan.buffer(Buffer::Graph(POOL)),
        ];
        let c = plan.tables;
        for (b, bin) in self.plan.bins().iter().enumerate() {
            let material = bin.material;
            let at = material as usize;
            let mut variant = GeometryVariant::NORMAL | GeometryVariant::UV;
            let mut maps = 0u8;
            let mut needs_base = false;
            if material != 0 {
                if c.material_surface[at] == material_surface::CUTOUT {
                    variant |= GeometryVariant::CUTOUT;
                }
                if c.material_flags[at] & material_flags::DOUBLE_SIDED != 0 {
                    variant |= GeometryVariant::TWO_SIDED;
                }
                if c.material_surface_flags[at] & surface_flags::NORMAL_MAP_GREEN_DOWN != 0 {
                    variant |= GeometryVariant::NORMAL_MAP_GREEN_DOWN;
                }
                maps = plan.maps(material);
                for (texture, handles) in c.material_textures.iter().enumerate() {
                    if handles.get(at).is_none_or(|&handle| handle == 0) {
                        maps &= !(1 << texture);
                    }
                }
                needs_base = c.material_surface[at] == material_surface::CUTOUT
                    && c.material_textures[0]
                        .get(at)
                        .is_some_and(|&handle| handle != 0);
                if needs_base {
                    maps |= BASE_MAP;
                }
            }
            let global = first_bin + b as u32;
            plan.push(
                DrawRecord::own(Self::KEY, corners, BufferSlot::NONE)
                    .with_vertices(mesh_vertex_layout::POSITION_NORMAL_UV, 0, false)
                    .with_instances(Instances::Buffers {
                        buffers: [instance, BufferSlot::NONE],
                        first: 0,
                        count: 1,
                    })
                    // the bin's clusters are counted on the GPU: the triangles drawn are the counters', read back
                    .with_call(Call::Indirect {
                        buffer: args,
                        offset: global * (DRAW_ARGS_WORDS * 4) as u32,
                        triangles: 0,
                    })
                    .with_surface(
                        material,
                        variant,
                        if bin.mirrored { raster::MIRRORED } else { 0 },
                    )
                    .with_shader(c.material_shader.words(at))
                    .with_maps(maps, if needs_base { BASE_MAP } else { 0 })
                    .with_data(&data),
            );
        }
    }

    fn hooks(&self) -> Hooks {
        Hooks::NONE
            .with(Hook::VertexInputs, kernels::VERTEX_INPUTS)
            .with(Hook::Vertex, kernels::VERTEX)
            .with(Hook::Varyings, kernels::VARYINGS)
            .with(Hook::CasterVertex, kernels::CASTER_VERTEX)
    }

    fn data_layout(&self) -> DataLayout {
        DataLayout::buffers(4)
    }

    fn pipeline_module_key(&self, key: u32) -> u64 {
        SPECS
            .iter()
            .find_map(|spec| spec.module_key(key))
            .unwrap_or(0)
    }

    fn pipeline_module_text(&self, key: u32, text: &mut alloc::string::String) -> bool {
        SPECS.iter().any(|spec| spec.module_text(key, text))
    }

    fn pipeline_label(&self, key: u32) -> Label<'_> {
        SPECS
            .iter()
            .find_map(|spec| spec.label(key))
            .unwrap_or(Label::new(Self::NAME, "none", "none"))
    }

    fn pipeline_is_compute(&self, key: u32) -> bool {
        SPECS.iter().any(|spec| spec.is_compute(key))
    }

    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        if WALK.step_of(key).is_some() {
            self.walk.describe_compute(&WALK, key, shader, make)
        } else if CUT.step_of(key).is_some() {
            self.cut.describe_compute(&CUT, key, shader, make)
        } else {
            self.bin.describe_compute(&BIN, key, shader, make)
        }
    }
}
