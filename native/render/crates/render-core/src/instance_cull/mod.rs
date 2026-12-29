//! Instances culled on the GPU against the depth pyramid of the frame before (task F25 of CM3; ADR 0740 is the
//! TypeScript renderer's, `render/visibility/gpuCulling.ts`): what the kind (`passes/kinds/instance_cull.rs`) is
//! made of. `docs/design/0827-render-core/layouts.md` section 19 is the contract.
//!
//! - [`layout`]: the GPU records, in words.
//! - [`twin`]: the kernel as pure functions over those words. The WGSL is written from it line for line, and the
//!   null device runs no kernel, so what a GPU must answer for a scene is what the twin answers.
//! - [`kernels`]: the WGSL (`native/render/shaders/kinds/instance_cull.wgsl`).
//! - [`plan`]: a frame's regions, items, records and draws, filled while the views are planned.
//!
//! # What is culled, and by whom
//!
//! A range of a batch flagged `batch_flags::GPU_CULLED`, in a view the GPU culls (a frame with
//! `frame_flags::GPU_CULLING`, a geometry pass without `pass_flags::SEEN_ONLY`). **Both tests apply, the CPU's
//! first** (ruling R147, as Unreal's primitive occlusion precedes its instance culling): the batch stage lists no
//! row the CPU's occlusion hides, in this view as in any other (`batch/lists.rs`), and the kernel tests what is
//! left against the pyramid. The CPU's answer is of this frame; the kernel tests no instance that moved and nothing
//! in a view's first frame, so on its own it would draw every moving thing behind a wall. The planes stay the CPU
//! cull's (`vis_mask`, read when the records are packed). Every other row (a batch without the flag, any row of a
//! `SEEN_ONLY` view) is the CPU's occlusion's alone, and is drawn by the mesh kinds as before.
//!
//! # A frame
//!
//! 1. While the views are planned the kind claims each such range before the mesh kinds, when there is room for the
//!    whole of it ([`plan::Plan::fits`]; a range with no room is drawn whole by the mesh kinds and counted): a
//!    region for each value of the geometry flags, an item and a record for each instance the view sees, and for
//!    each draw the mesh kinds would make an indirect draw of the region's compacted records.
//! 2. [`FRAME_PASS`] makes the buffers and uploads the frame's records.
//! 3. [`SPEC`], one compute pass with two dispatches a view (R112): `cull` tests each instance that did not move and
//!    may be hidden (`ITEM_STILL`) and copies the record of each one kept to its region's next slot of [`CULLED`];
//!    `spread` writes each draw's instance count into [`ARGS`].
//! 4. The scene passes draw the records the kind gave, indirect, each draw with [`CULLED`] bound from its region's
//!    first record as its instance records (an indirect draw's instances count from 0 of what it binds; the group
//!    is found by where the region starts and kept while the buffer lives: `passes/scene.rs` `region_of`).
//!
//! In a frame the kernel does not run in (its pipelines not made yet, its layout new, the pyramid's kind absent),
//! the kind writes the records given into [`CULLED`] and every instance into [`ARGS`]: every instance is drawn.
//!
//! # No pyramid, no cull
//!
//! A view's block carries `VIEW_TESTS` only when the kept pyramid is there, holds the frame before's depth of this
//! view at the place this frame lays out (the kind remembers the frame before's places, as `clusters_early.rs`
//! does) and was drawn with the projection this frame unprojects with; the kernel takes a pyramid whose coarsest
//! texel is 0 as never written. So a view's first frame, the frame after a resize or a change of the views, and a
//! device made again keep every instance.

pub mod kernels;
pub mod layout;
pub mod plan;
pub mod twin;

use render_abi::tables::pass_name;

use crate::graph::spec::{Bind, Binding, Dispatch, PassSpec, Readback, Source, Step};
use crate::graph::BufferRange;
use crate::passes::kinds::{pyramid, BuiltIn, InstanceCull};
use crate::pipeline::keys::Pass;
use layout::*;

/// The views' blocks: [`VIEW_WORDS`] words a view, [`VIEW_STRIDE`] bytes apart.
pub const VIEWS: &str = "instanceCull.views";
/// The items: [`ITEM_WORDS`] words an instance.
pub const ITEMS: &str = "instanceCull.items";
/// The records given, laid out as the compacted ones are.
pub const RECORDS: &str = "instanceCull.records";
/// The regions: [`REGION_WORDS`] words each.
pub const REGIONS: &str = "instanceCull.regions";
/// The records kept: what the draws bind as their instances, each from its region's first record.
pub const CULLED: &str = "instanceCull.culled";
/// The draws' indirect arguments: [`ARGS_BYTES`] bytes a draw.
pub const ARGS: &str = "instanceCull.args";
/// The views' counters, read back.
pub const COUNTERS: &str = "instanceCull.counters";
/// The graph pass that makes the buffers and uploads the frame's records.
pub const FRAME_PASS: &str = "instanceCullFrame";

pub const LABEL: &str = "instanceCull/kernel/instances";

const fn storage(binding: u32, name: &'static str, bind: Bind) -> Binding {
    Binding::new(binding, Source::Graph(name), bind)
}

/// The kernel: a repetition a view, its items in counter 0 and its draws in counter 1.
pub static SPEC: PassSpec<'static> = PassSpec {
    first_key: 0,
    timing: pass_name::INSTANCE_CULL,
    bindings: &[
        Binding::new(0, Source::Graph(VIEWS), Bind::Uniform).each((VIEW_WORDS * 4) as u64, VIEW_STRIDE),
        storage(1, ITEMS, Bind::StorageRead),
        storage(2, RECORDS, Bind::StorageRead),
        storage(3, REGIONS, Bind::StorageReadWrite),
        storage(4, CULLED, Bind::StorageWrite),
        storage(5, ARGS, Bind::StorageReadWrite),
        storage(6, COUNTERS, Bind::StorageReadWrite),
        storage(7, pyramid::BEFORE, Bind::StorageRead),
    ],
    steps: &[
        Step {
            entry: kernels::ENTRIES[0],
            dispatch: Dispatch::Count {
                counter: 0,
                per_group: WORKGROUP,
            },
        },
        Step {
            entry: kernels::ENTRIES[1],
            dispatch: Dispatch::Count {
                counter: 1,
                per_group: WORKGROUP,
            },
        },
    ],
    readbacks: &[Readback {
        name: COUNTERS,
        range: BufferRange::new(0, COUNTERS_BYTES),
        in_flight: 2,
    }],
    module: kernels::CULL,
    ..PassSpec::compute("instanceCull", LABEL, Pass::InstanceCull.id())
};

/// What the kernel counted in a frame, as read back a frame or more later.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Counted {
    /// The frame the counters are of; `None` until the first answer.
    pub frame: Option<u32>,
    /// Instances tested against the pyramid, those it hid and those kept, all views.
    pub tested: u32,
    pub culled: u32,
    pub kept: u32,
    /// The triangles of each view's indirect draws, every instance kept counted, by the view's slot.
    pub triangles: [u32; VIEWS_MOST],
}

impl Counted {
    /// The counters of frame `frame` from the bytes read back ([`COUNTERS_BYTES`] of [`COUNTERS`]); `None` for an
    /// answer of another size.
    pub fn read(frame: u32, bytes: &[u8]) -> Option<Counted> {
        if bytes.len() != COUNTERS_BYTES as usize {
            return None;
        }
        let word = |at: usize| u32::from_le_bytes([bytes[at * 4], bytes[at * 4 + 1], bytes[at * 4 + 2], bytes[at * 4 + 3]]);
        let mut out = Counted {
            frame: Some(frame),
            ..Counted::default()
        };
        for slot in 0..VIEWS_MOST {
            let at = slot * COUNTER_WORDS;
            out.tested = out.tested.saturating_add(word(at + COUNTER_TESTED));
            out.culled = out.culled.saturating_add(word(at + COUNTER_CULLED));
            out.kept = out.kept.saturating_add(word(at + COUNTER_KEPT));
            out.triangles[slot] = word(at + COUNTER_TRIANGLES);
        }
        Some(out)
    }
}

/// The instance cull's kind in the engine's table of kinds.
pub fn kind_of(kinds: &mut BuiltIn) -> &mut InstanceCull {
    // Registry, Skin, ClusterShadowCull, CrowdShadowCull, then the cull: a table in another order does not compile
    &mut kinds.1 .1 .1 .1 .0
}

/// What `core`'s cull last read back (`InstanceCull::counted`: nothing once a frame culled nothing):
/// `Diagnostics.gpu_culled_instances` is its `culled` (`results::diagnostics`).
pub fn counted(core: &mut crate::Core) -> Counted {
    kind_of(core.passes.kinds_mut()).counted()
}
