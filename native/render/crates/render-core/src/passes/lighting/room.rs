//! The graph's room for the lighting modules of milestone CM4 that are not built yet (task S3): the passes each will
//! declare at most in a frame that asks for it, counted from now on ([`wanted`], in `super::super::passes_after`), so
//! the shadow passes leave them their room and a module's task meets no frame that has none.
//!
//! **A module that lands** counts its own passes (`Kind::passes_wanted`, or its line of `passes_after`) and takes its
//! row out of [`TO_COME`]. One that finds it needs more than its row says raises the row first: the sum is checked when
//! this compiles.
//!
//! **A module that runs a camera at a time** says its passes a frame and its passes a view ([`views`]), for up to
//! [`VIEWS`] views. The kernel modules' ([`crate::kernels`]) resources have their room here too: the pools' slots, the
//! graph's resources and [`POOL_TEXTURES`] are held to what the generated tables say the four make.

use render_abi::tables::fog_flags;
use render_abi::{CloudValues, GlobalIllumination, Probe, SkyValues, VirtualShadows};

use crate::passes::{captures, distance_field};
use crate::passes::scene::MAX_OWN;
use crate::{gpu, graph, kernels, FrameContext};

/// A lighting module to come.
struct Module {
    /// The passes it declares at most a frame, whatever the views.
    passes: usize,
    /// And a view beside them, for up to [`VIEWS`] views.
    each: usize,
    /// Whether the frame asks for it. A frame that does not keeps the room for its shadow maps.
    asked: fn(&FrameContext) -> bool,
}

const fn module(passes: usize, asked: fn(&FrameContext) -> bool) -> Module {
    views(passes, 0, asked)
}

const fn views(passes: usize, each: usize, asked: fn(&FrameContext) -> bool) -> Module {
    Module { passes, each, asked }
}

/// The views a module that runs a camera at a time has its room for: a split screen of four. A frame of more runs
/// them, and its shadow maps meet a graph with less room than the deferral left them.
const VIEWS: usize = 4;

const TO_COME: [Module; 8] = [
    // D9b, the light atlas: the cookies and profiles that changed
    module(1, |frame| frame.settings.cookie_atlas_size != 0),
    // D12a, the froxels: what scatters, the light in it, the walk
    module(3, |frame| frame.settings.fog_flags & fog_flags::VOLUMETRIC != 0),
    // D12b, the sky and the clouds: the tables, a face baked, the march, its blend, the clouds' shadow, the sky
    module(6, |frame| frame.records.has::<SkyValues>() || frame.records.has::<CloudValues>()),
    // D12b, the fog over the opaque surfaces, with the reflections before it (R165)
    module(2, |frame| frame.settings.fog_mode != 0),
    // D13c, the planar mirrors: one a frame, its geometry and its light in a target set of its own, its copy
    module(4, |frame| frame.scene.rows(Probe::DESC.id) != 0),
    // D8b2 and D8b3, the virtual shadow maps. A frame: the casters' rows and what moved, the pools' first clear. A view:
    // the marks, their sort to the cull, the clusters' pairs, the two pools, the masks
    views(2, 6, |frame| frame.records.has::<VirtualShadows>()),
    // D8c2, many lights, a view: a pass for each list of the kernels' order at most (the lists and the choice are
    // before the virtual maps' pages, the tracing after)
    views(0, kernels::lights::ORDER.len(), |frame| frame.settings.many_lights != 0),
    // D8c3, global illumination. A frame: the voxels, their light, the world's probes. A view: the screen's probes and
    // the gather, the reflections, their filters, the colour kept for the next frame. (The distance field counts its
    // own: `distance_field::PASSES`)
    views(3, 4, |frame| frame.records.has::<GlobalIllumination>()),
];

/// The passes of a frame that asks for every module to come.
const MOST: usize = {
    let mut total = 0;
    let mut i = 0;
    while i < TO_COME.len() {
        total += TO_COME[i].passes + VIEWS * TO_COME[i].each;
        i += 1;
    }
    total
};
/// The core frame's own passes at most: the geometry, colour and tone map passes of the shared targets and of each own
/// target set, the present pass, the captures' own (a probe's face is drawn in a target set), and the distance field's.
const FRAME: usize = 3 * (1 + MAX_OWN) + 1 + captures::PASSES + distance_field::PASSES;
/// The shadow rows that must fit beside them: a draw for each of the 64 layers of Ultra's first frame. A layer's
/// restore and save beside it are what the deferral is for (`passes/shadows.rs`, "the room").
const SHADOWS: usize = 64;
const _: () = assert!(
    FRAME + MOST + SHADOWS <= graph::MAX_PASSES,
    "the lighting modules to come leave the shadow maps no room in the graph: raise graph::MAX_PASSES"
);

/// What the four kernel modules make at their largest quality, for [`VIEWS`] views.
const MADE: kernels::Room = kernels::room(VIEWS);
/// The pages of the distance field's atlas at most (the bindings `field.merge` has for them).
const FIELD_PAGES: usize = 8;
/// The textures the kernel modules and the captures take of the GPU context's pool (`gpu::TEXTURE_SLOTS`) at most, beside
/// the frame's own and its views' target sets (`MAX_OWN`).
pub(in crate::passes) const POOL_TEXTURES: usize = MADE.textures + FIELD_PAGES + captures::POOL_TEXTURES;
/// The slots, and the graph's resources and accesses, the core frame has beside the kernel modules: seven
/// target sets' textures with everything a view can ask for (`passes/scene.rs`), the shadow maps', and its buffers.
const OWN_BUFFERS: usize = 64;
const OWN_RESOURCES: usize = 216;
const _: () = assert!(
    OWN_BUFFERS + MADE.buffers <= gpu::BUFFER_SLOTS,
    "the kernel modules' buffers leave the frame's own too few slots: raise gpu::BUFFER_SLOTS"
);
const _: () = assert!(
    OWN_RESOURCES + MADE.resources + FIELD_PAGES <= graph::MAX_RESOURCES,
    "the kernel modules' resources leave the frame's own too little room: raise graph::MAX_RESOURCES"
);

/// The passes to leave for the modules to come this frame.
pub(in crate::passes) fn wanted(frame: &FrameContext) -> usize {
    let views = usize::from(frame.settings.view_count).clamp(1, VIEWS);
    let captured = if frame.scene.rows(Probe::DESC.id) != 0 { captures::PASSES } else { 0 };
    let to_come: usize = TO_COME
        .iter()
        .filter(|module| (module.asked)(frame))
        .map(|module| module.passes + views * module.each)
        .sum();
    captured + to_come
}
