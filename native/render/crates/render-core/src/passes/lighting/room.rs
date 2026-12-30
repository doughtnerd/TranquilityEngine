//! The graph's room for the lighting modules of milestone CM4 that are not built yet (task S3): the passes each will
//! declare at most in a frame that asks for it, counted from now on ([`wanted`], in `super::super::passes_after`), so
//! the shadow passes leave them their room and a module's task meets no frame that has none.
//!
//! **A module that lands** counts its own passes (`Kind::passes_wanted`, or its line of `passes_after`) and takes its
//! row out of [`TO_COME`]. One that finds it needs more than its row says raises the row first: the sum is checked when
//! this compiles.

use render_abi::tables::{fog_flags, tier_flags};
use render_abi::{
    AmbientOcclusion, CloudValues, GlobalIllumination, Probe, SkyValues, VirtualShadows,
};

use crate::passes::scene::MAX_OWN;
use crate::{graph, FrameContext};

/// A lighting module to come.
struct Module {
    /// The passes it declares at most, over every view.
    passes: usize,
    /// Whether the frame asks for it. A frame that does not keeps the room for its shadow maps.
    asked: fn(&FrameContext) -> bool,
}

const fn module(passes: usize, asked: fn(&FrameContext) -> bool) -> Module {
    Module { passes, asked }
}

const TO_COME: [Module; 10] = [
    // D11c, ambient occlusion: the trace, two blurs, the upsample
    module(4, |frame| frame.records.has::<AmbientOcclusion>()),
    // D11c, contact shadows: one trace
    module(1, |frame| frame.settings.tier_flags & tier_flags::CONTACT_SHADOWS != 0),
    // D9b, the light atlas: the cookies and profiles that changed
    module(1, |frame| frame.settings.cookie_atlas_size != 0),
    // D12a, the froxels: what scatters, the light in it, the walk
    module(3, |frame| frame.settings.fog_flags & fog_flags::VOLUMETRIC != 0),
    // D12b, the sky and the clouds: the tables, a face baked, the march, its blend, the clouds' shadow, the sky
    module(6, |frame| frame.records.has::<SkyValues>() || frame.records.has::<CloudValues>()),
    // D12b, the fog over the opaque surfaces, with the reflections before it (R165)
    module(2, |frame| frame.settings.fog_mode != 0),
    // D13b and D13c, the captures: a face or a mirror a frame (its geometry, its light, its filter), the atlas's copy
    module(4, |frame| frame.scene.rows(Probe::DESC.id) != 0),
    // D8b2 and D8b3, the virtual shadow maps: mark, sort, clear, cull, the two pools, the pages' table, the two masks
    module(9, |frame| frame.records.has::<VirtualShadows>()),
    // D8c, many lights: the choice, its reuse in time and in space, the shading, the filter
    module(5, |frame| frame.settings.many_lights != 0),
    // D8c, global illumination: the field, the voxels, the probes, the gather, the reflections, their filters
    module(8, |frame| frame.records.has::<GlobalIllumination>()),
];

/// The passes of a frame that asks for every module to come.
const MOST: usize = {
    let mut total = 0;
    let mut i = 0;
    while i < TO_COME.len() {
        total += TO_COME[i].passes;
        i += 1;
    }
    total
};
/// The core frame's own passes at most: the geometry, colour and tone map passes of the shared targets and of each own
/// target set, and the present pass.
const FRAME: usize = 3 * (1 + MAX_OWN) + 1;
/// The shadow rows that must fit beside them: a draw for each of the 64 layers of Ultra's first frame. A layer's
/// restore and save beside it are what the deferral is for (`passes/shadows.rs`, "the room").
const SHADOWS: usize = 64;
const _: () = assert!(
    FRAME + MOST + SHADOWS <= graph::MAX_PASSES,
    "the lighting modules to come leave the shadow maps no room in the graph: raise graph::MAX_PASSES"
);

/// The passes to leave for the modules to come this frame.
pub(in crate::passes) fn wanted(frame: &FrameContext) -> usize {
    TO_COME
        .iter()
        .filter(|module| (module.asked)(frame))
        .map(|module| module.passes)
        .sum()
}
