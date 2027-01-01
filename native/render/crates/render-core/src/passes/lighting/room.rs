//! The graph's room for the lighting modules of milestone CM4 that declare after the shadow passes and are none of the
//! frame's kinds (task S3): what each declares at most is counted from here ([`wanted`], in `super::super::passes_after`)
//! or from its own line there, so the shadow passes leave them their room. The sums are checked when this compiles.
//!
//! The kernel modules' ([`crate::kernels`]) resources have their room here too: the pools' slots, the graph's resources
//! and [`POOL_TEXTURES`] are held to what the generated tables say the four make, for [`VIEWS`] views.

use render_abi::Probe;

use crate::passes::{captures, distance_field, global_illumination, many_lights, planar};
use crate::passes::scene::MAX_OWN;
use crate::{gpu, graph, kernels, FrameContext};

/// The views a module that runs a camera at a time has its room for: a split screen of four. A frame of more runs
/// them, and its shadow maps meet a graph with less room than the deferral left them.
const VIEWS: usize = 4;

/// The core frame's own passes at most: the geometry, colour and tone map passes of the shared targets and of each own
/// target set, the present pass, and the captures' and the mirrors' own (what they show is drawn in a target set); and the
/// air's, each a frame and a target set: the volumetric fog (1 and 3), the sky with its clouds (1 and 3), the fog over
/// them (1 and 1); the many lights' and global illumination's (their own and 1 each); and the lights': their lists and their atlas; and the distance
/// field's.
const FRAME: usize = (3 + 7 + 2) * (1 + MAX_OWN) + 1 + 3 + super::PASSES + captures::PASSES + planar::PASSES
    + distance_field::PASSES + many_lights::PASSES + global_illumination::PASSES;
/// The shadow rows that must fit beside them: a draw for each of the 64 layers of Ultra's first frame. A layer's
/// restore and save beside it are what the deferral is for (`passes/shadows.rs`, "the room").
const SHADOWS: usize = 64;
const _: () = assert!(
    FRAME + SHADOWS <= graph::MAX_PASSES,
    "the lighting modules leave the shadow maps no room in the graph: raise graph::MAX_PASSES"
);

/// What the four kernel modules make at their largest quality, for [`VIEWS`] views.
const MADE: kernels::Room = kernels::room(VIEWS);
/// The pages of the distance field's atlas at most (the bindings `field.merge` has for them).
const FIELD_PAGES: usize = 8;
/// The textures the kernel modules, the captures and the mirrors take of the GPU context's pool (`gpu::TEXTURE_SLOTS`) at
/// most, beside the frame's own and its views' target sets (`MAX_OWN`).
pub(in crate::passes) const POOL_TEXTURES: usize = MADE.textures + FIELD_PAGES + captures::POOL_TEXTURES
    + planar::PICTURES_MOST;
/// The slots, and the graph's resources and accesses, the core frame has beside the kernel modules: seven
/// target sets' textures with everything a view can ask for (`passes/scene.rs`), the shadow maps', and its buffers (76,
/// and the mirrors' two).
const OWN_BUFFERS: usize = 78;
const OWN_RESOURCES: usize = 272;
const _: () = assert!(
    OWN_BUFFERS + MADE.buffers <= gpu::BUFFER_SLOTS,
    "the kernel modules' buffers leave the frame's own too few slots: raise gpu::BUFFER_SLOTS"
);
const _: () = assert!(
    OWN_RESOURCES + MADE.resources + FIELD_PAGES <= graph::MAX_RESOURCES,
    "the kernel modules' resources leave the frame's own too little room: raise graph::MAX_RESOURCES"
);

/// The passes of the captures and of the mirrors this frame.
pub(in crate::passes) fn wanted(frame: &FrameContext) -> usize {
    let any = frame.scene.rows(Probe::DESC.id) != 0 || global_illumination::on(frame);
    let captured = if any { captures::PASSES } else { 0 };
    let mirrored = if planar::asked(frame) { planar::PASSES } else { 0 };
    captured + mirrored
}
