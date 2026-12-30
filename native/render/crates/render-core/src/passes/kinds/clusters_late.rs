//! The clusters' late phase (task D8b″; `crate::clusters` says how a view is culled): after the pyramid and before
//! the colour pass, what the early phase found behind the frame before's pyramid is looked at again against this
//! frame's, and what that uncovers is put in the views' late bins, which the geometry pass then draws in its
//! second pass (`kinds::raster::LATE`) and the colour pass with the rest. In frame order:
//!
//! 1. [`WALK`]: the instances and the nodes the early walk kept back (`walk_late_instances`, `walk_late_nodes`).
//! 2. [`CUT`]: the late queue's clusters, which the early cut and the walk above filled (`cut_late`); then the
//!    frame's counters are read back ([`ClustersLate::counters`]: both phases', as both count in one record). What
//!    comes back is the host's too: a `Counters` record of kind `counters_kind::CLUSTERS` on the results ring, whose
//!    first three values are the instances, the clusters and the triangles drawn, over the camera views
//!    (`Graphics.frameStats`; `counterLanes.ts`), and whose frame is the one that drew them. One in each frame that
//!    hears an answer (the newest it hears), none in the others: the host keeps the last. So the first frame that
//!    draws no cluster after such a record says it with a record of its own number and zeros ([`STOPPED_PASS`]),
//!    and an answer of an earlier frame is published no more. A World that never drew one publishes none.
//! 3. [`BIN`], under the name `kinds::LATE_AFTER`: the late bins' starts and arguments, and the clusters into
//!    their slots. The geometry pass's late pass runs after it.
//! 4. [`STATE_PASS`]: whether the three ran, written for the next frame's early kernels (`clusters_early`'s
//!    `LATE_STATE`): an early cull keeps back what is behind the pyramid only when the late kernels ran the frame
//!    before, since they alone draw what it keeps back.
//!
//! The pyramid the next frame's early kernels test is kept by the pyramid's kind (`pyramid::BEFORE`, copied at
//! the pyramid's end; CM3 seam S0i: it was this kind's fifth pass, `clustersPyramidKeep`).
//!
//! Each is **one dispatch a view inside one pass** (R112), with the view's late block. The walk and the cut are
//! sized by their queues' whole room, not by what the queues hold: the early kernels count the queues in a buffer
//! these passes bind for writing, which cannot size a dispatch of the same pass; a thread past a queue's count
//! returns after one read (`ROOM_LATE_*`: 5 376 threads a view for the walk, 65 536 for the cut).
//!
//! **A kind sees its own state only**, so this one finds the frame by name: it declares its passes when the early
//! kind made the frame's records ([`LATE_VIEWS`] was created) and the pyramid's kind its pyramid,
//! for the views `clusters::plan::cluster_views` gives (the plan's, in its order). The plan, the records, both
//! phases' view blocks and both phases' draw records are the early kind's.
//!
//! Not here yet: the marks' readback (the streaming's requests, which must follow this phase).

use render_abi::tables::{counters_kind, pass_name};
use render_abi::Counters;
use render_device::readback::READBACK_KEEP_FRAMES;
use render_device::{ComputePipelineDesc, Device, ShaderId};

use super::clusters_early::{
    read, read_write, uniform, view_block, write, Counted, ARGS, BINS, BIN_MAP, COUNTED,
    CUT_SIZES, GROUPS, INSTANCES, ITEMS, LATE_STATE, LATE_VIEWS, LIST, NODES, PYRAMID, QUEUES,
    RECORDS, SIZES_AT,
};
use super::{key, Kind, Run, Setup, LATE_AFTER};
use crate::clusters::drops;
use crate::clusters::kernels;
use crate::clusters::layout::*;
use crate::clusters::plan::{
    self, cluster_views, ROOM_LATE_CLUSTERS, ROOM_LATE_INSTANCES, ROOM_LATE_NODES,
};
use crate::gpu::Label;
use crate::graph::spec::{Args, Dispatch, PassSpec, Readback, Repeat, Source, SpecRun, Step};
use crate::graph::{BufferRange, GraphState, PassId, PassWork};
use crate::passes::CoreFrame;
use crate::pipeline::keys::Pass;
use crate::results::Results;
use crate::{Capacities, FrameContext, Status};

/// The graph pass that writes [`LATE_STATE`].
pub const STATE_PASS: &str = "clustersLateState";

/// The graph pass of the first frame that draws no cluster after counts were published: it uses no resource and
/// records nothing on the device, and is there for the kind's `execute` to publish the zeros in.
pub const STOPPED_PASS: &str = "clustersStopped";
/// The graph pass of a frame that asks for the kernels ahead on a device they have no layouts on yet, as the early
/// kind's (`clusters_early::KERNELS_PASS`).
pub const KERNELS_PASS: &str = "clustersLateKernels";

pub const WALK_LABEL: &str = "clustersLateWalk/kernel/hierarchy";
pub const CUT_LABEL: &str = "clustersLateCut/kernel/clusters";
pub const BIN_LABEL: &str = "lateFill/kernel/draws";

/// The counters' bytes: what is read back.
const COUNTERS_BYTES: u64 = (plan::VIEWS_MOST * COUNTERS_WORDS * 4) as u64;

/// A thread an item of a queue's whole room.
const fn room(items: u32) -> Dispatch {
    Dispatch::Fixed([items.div_ceil(WORKGROUP), 1, 1])
}

/// The late walk: what the early walk kept back, an instance or a node a thread.
pub static WALK: PassSpec<'static> = PassSpec {
    first_key: 0,
    timing: pass_name::CLUSTERS_LATE,
    bindings: &[
        view_block(0, LATE_VIEWS),
        read(1, INSTANCES),
        read(2, NODES),
        read(3, GROUPS),
        read_write(4, QUEUES),
        read_write(5, ITEMS),
        read_write(6, COUNTED),
        read_write(7, CUT_SIZES),
        read(8, PYRAMID),
        uniform(9, LATE_STATE),
    ],
    steps: &[
        Step {
            entry: "walk_late_instances",
            dispatch: room(ROOM_LATE_INSTANCES),
        },
        Step {
            entry: "walk_late_nodes",
            dispatch: room(ROOM_LATE_NODES),
        },
    ],
    module: kernels::WALK_LATE,
    ..PassSpec::compute("clustersLateWalk", WALK_LABEL, Pass::ClustersLate.id())
};

/// The late cut: a thread a cluster of the late queue; the frame's counters read back after it.
pub static CUT: PassSpec<'static> = PassSpec {
    first_key: 8,
    bindings: &[
        view_block(0, LATE_VIEWS),
        read(1, INSTANCES),
        read(2, RECORDS),
        read(3, BIN_MAP),
        read_write(4, QUEUES),
        read_write(5, ITEMS),
        read_write(6, BINS),
        read_write(7, COUNTED),
        read(8, PYRAMID),
        uniform(9, LATE_STATE),
    ],
    steps: &[Step {
        entry: "cut_late",
        dispatch: room(ROOM_LATE_CLUSTERS),
    }],
    readbacks: &[Readback {
        name: COUNTED,
        range: BufferRange::new(0, COUNTERS_BYTES),
        in_flight: 2,
    }],
    module: kernels::CUT_LATE,
    ..PassSpec::compute("clustersLateCut", CUT_LABEL, Pass::ClustersLate.id())
};

/// The late bins: their starts and draw arguments, then the clusters the late cut kept scattered into the draw
/// list after the early phase's. The pass the geometry pass's late pass runs after.
pub static BIN: PassSpec<'static> = PassSpec {
    first_key: 16,
    bindings: &[
        view_block(0, LATE_VIEWS),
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
            // the sizes both cuts raised, in a buffer this pass does not bind
            dispatch: Dispatch::Indirect {
                source: Source::Graph(COUNTED),
                offset: SIZES_AT,
                stride: (DISPATCH_WORDS * 4) as u64,
            },
        },
    ],
    module: kernels::BIN,
    ..PassSpec::compute(LATE_AFTER, BIN_LABEL, Pass::ClustersLate.id())
};

const SPECS: [&PassSpec<'static>; 3] = [&WALK, &CUT, &BIN];

/// The clusters' late phase.
#[derive(Debug, Default)]
pub struct ClustersLate {
    walk: SpecRun,
    cut: SpecRun,
    bin: SpecRun,
    /// This frame's [`STATE_PASS`].
    state_pass: PassId,
    /// This frame's [`STOPPED_PASS`].
    stopped_pass: PassId,
    /// This frame's [`KERNELS_PASS`].
    kernels_pass: PassId,
    /// Whether the record published last says that a cluster was drawn: the host still shows it.
    shown: bool,
    /// The frame whose zeros were published last, until an answer of a later one is heard.
    stopped: Option<u32>,
    /// The frames whose three kernels all ran.
    frames_ran: u32,
    /// The frame's counters last read back, by cluster view: both phases'.
    counted: [Counted; plan::VIEWS_MOST],
    /// Readbacks of the counters the device dropped or answered short.
    pub readbacks_dropped: u32,
    /// What the late phase had no room for, as last said on the error ring.
    said: drops::Said,
}

impl ClustersLate {
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Colour;

    /// What cluster view `slot`'s culls counted over both phases, when last read back.
    pub fn counters(&self, slot: usize) -> Counted {
        self.counted.get(slot).copied().unwrap_or_default()
    }

    /// The frames whose late kernels all ran: what [`LATE_STATE`] told the frame after each.
    pub fn frames_ran(&self) -> u32 {
        self.frames_ran
    }

    /// Whether the frame's three kernels were recorded.
    fn ran(&self) -> bool {
        self.walk.ran() && self.cut.ran() && self.bin.ran()
    }

    fn idle(&mut self) {
        self.walk.idle();
        self.cut.idle();
        self.bin.idle();
    }

    /// Asks for the kernels in a frame that declares none of them but has a model row and a view that draws clusters
    /// (`clusters_early.rs`, "The kernels are asked for ahead").
    fn ask_ahead(&mut self, setup: &mut Setup<'_>) {
        let mut ready = self.walk.ask_ahead(&WALK, setup);
        ready &= self.cut.ask_ahead(&CUT, setup);
        ready &= self.bin.ask_ahead(&BIN, setup);
        if !ready {
            let mut pass = setup.graph.add_pass(KERNELS_PASS);
            pass.work(PassWork::Copy);
            self.kernels_pass = pass.id();
        }
    }

    /// Publishes what the frame's views drew of the clusters, when last read back (register K-c): the host's frame
    /// statistics. Not for an answer of a frame before the one that said they stopped (as old as a readback is kept
    /// at most: an older number is another count of frames).
    fn publish(&mut self, results: &mut Results) {
        let frame = self.counted[0].frame;
        if let Some(stopped) = self.stopped {
            if (1..=READBACK_KEEP_FRAMES).contains(&stopped.wrapping_sub(frame)) {
                return;
            }
            self.stopped = None;
        }
        let sum = |word: usize| {
            self.counted
                .iter()
                .fold(0u32, |sum, view| sum.saturating_add(view.words[word]))
        };
        let drawn = [
            sum(COUNTER_VISIBLE_INSTANCES),
            sum(COUNTER_VISIBLE_CLUSTERS),
            sum(COUNTER_TRIANGLES),
        ];
        self.shown = drawn != [0; 3];
        push(results, frame, drawn);
    }

    /// Publishes that frame `frame` draws no cluster: known without the GPU, so nothing is waited for.
    fn publish_stopped(&mut self, results: &mut Results, frame: u32) {
        self.shown = false;
        self.stopped = Some(frame);
        push(results, frame, [0; 3]);
    }
}

/// The clusters' record of `frame`: the instances, the clusters and the triangles drawn (`counterLanes.ts`).
fn push(results: &mut Results, frame: u32, [instances, clusters, triangles]: [u32; 3]) {
    results.push(&Counters {
        frame,
        kind: counters_kind::CLUSTERS,
        values: [instances, clusters, triangles, 0, 0, 0, 0, 0],
    });
}

impl Kind for ClustersLate {
    const NAME: &'static str = Pass::ClustersLate.name();
    const KEY: u8 = key::CLUSTERS_LATE;
    const PASS_NAME: u32 = pass_name::CLUSTERS_LATE;
    const KEYS: Option<u8> = Some(Pass::ClustersLate.id());

    fn reserve(&mut self, capacities: &Capacities) -> bool {
        // a World with no cluster model has no cluster instance: nothing is kept for one
        if capacities.cluster_models == 0 {
            return true;
        }
        self.walk.reserve(&WALK, plan::VIEWS_MOST, 0)
            && self.cut.reserve(&CUT, plan::VIEWS_MOST, COUNTERS_BYTES as usize)
            && self.bin.reserve(&BIN, plan::VIEWS_MOST, 0)
    }

    fn passes_wanted(&self, before: Pass, _graph: &GraphState, frame: &FrameContext) -> usize {
        if before != Self::BEFORE {
            0
        } else if plan::Plan::wanted(frame) {
            // the state's pass; or, in place of all of them, the stopped one and the one that makes the layouts
            1 + SPECS.iter().map(|spec| spec.passes()).sum::<usize>()
        } else {
            usize::from(self.shown)
        }
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Self::BEFORE {
            return;
        }
        self.state_pass = PassId::NONE;
        self.stopped_pass = PassId::NONE;
        self.kernels_pass = PassId::NONE;
        let mut rows = [0u32; plan::VIEWS_MOST];
        let views = cluster_views(setup.frame, &mut rows);
        // the early kind made this frame's records, and the pyramid's kind its pyramid: both are bound below
        let made = setup.graph.created(LATE_VIEWS) && setup.graph.created(PYRAMID);
        if !made || views == 0 {
            self.idle();
            if self.shown {
                let mut pass = setup.graph.add_pass(STOPPED_PASS);
                pass.work(PassWork::Copy);
                self.stopped_pass = pass.id();
            }
            if views != 0 {
                self.ask_ahead(setup);
            }
            return;
        }
        let repeats = [Repeat::ONCE; plan::VIEWS_MOST];
        let args = Args {
            repeats: &repeats[..views],
            rows: [0; 4],
            given: &[],
            first: 0,
        };
        self.walk.setup(&WALK, setup, &args);
        self.cut.setup(&CUT, setup, &args);
        self.bin.setup(&BIN, setup, &args);
        let mut pass = setup.graph.add_pass(STATE_PASS);
        pass.upload(LATE_STATE);
        self.state_pass = pass.id();
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        if run.first {
            let ClustersLate {
                cut,
                counted,
                readbacks_dropped,
                ..
            } = self;
            let mut heard = false;
            cut.answers(&CUT, frame.device, |_, asked, answer| {
                if answer.len() != COUNTERS_BYTES as usize {
                    *readbacks_dropped += 1;
                    return;
                }
                heard = true;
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
            if run.has(self.stopped_pass) {
                let now = frame.frame.settings.frame;
                self.publish_stopped(&mut frame.frame.results, now);
            } else if heard {
                self.publish(&mut frame.frame.results);
            }
        }
        if run.first {
            // what the late phase had no room for, by name with its count (`clusters::drops`)
            let now = frame.frame.settings.frame;
            let views = self.counted.iter().map(|view| (view.frame, &view.words));
            self.said.report(&mut frame.frame.results, now, views, drops::LATE);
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
        if run.has(self.kernels_pass) {
            for (spec, spec_run) in [
                (&WALK, &mut self.walk),
                (&CUT, &mut self.cut),
                (&BIN, &mut self.bin),
            ] {
                let this = spec_run.attach(spec, frame.device);
                if status == Status::Ok {
                    status = this;
                }
            }
        }
        // the state's pass follows the three: they have run, or have not
        if run.has(self.state_pass) {
            let ran = self.ran();
            self.frames_ran += u32::from(ran);
            let mut words = [0u32; LATE_STATE_WORDS];
            words[LATE_STATE_RAN] = u32::from(ran);
            let mut bytes = [0u8; LATE_STATE_WORDS * 4];
            for (four, word) in bytes.chunks_exact_mut(4).zip(words) {
                four.copy_from_slice(&word.to_le_bytes());
            }
            let buffer = frame
                .graph
                .targets(self.state_pass)
                .and_then(|targets| targets.buffer(LATE_STATE));
            if let Some(buffer) = buffer {
                if frame.device.buffer_write(buffer.id, 0, &bytes).is_err() && status == Status::Ok {
                    status = Status::Device;
                }
            }
        }
        status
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

#[cfg(test)]
mod tests {
    use super::{BIN, CUT, WALK};
    use crate::graph::spec::STAGE_STORAGE_MOST;

    /// Every late kernel is inside what every device binds a stage (the review's K1: the walk bound 9 storage
    /// buffers and the cut 10, which a device at WebGPU's floor refuses whole).
    #[test]
    fn the_late_kernels_bind_eight_storage_buffers_at_most() {
        for spec in [&WALK, &CUT, &BIN] {
            assert_eq!(spec.check(), Ok(()), "{}", spec.name);
        }
        assert_eq!(
            [&WALK, &CUT, &BIN].map(|spec| spec.storage_bindings()),
            [STAGE_STORAGE_MOST; 3]
        );
    }
}
