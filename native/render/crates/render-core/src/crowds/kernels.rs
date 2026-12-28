//! The crowds' WGSL (task D8c′; `native/render/shaders/kinds/crowd_*.wgsl`): the two kernels' modules and each
//! crowd kind's vertex chunks, put together from their parts.

use render_shader::kind::SlotFrame;

/// The palettes: a thread a joint (entry `palette`).
pub const PALETTE: &str = concat!(
    include_str!("../../../../shaders/kinds/crowd_records.wgsl"),
    include_str!("../../../../shaders/kinds/crowd_palette.wgsl"),
);

/// The cull: a thread an agent, a dispatch a view (entry `cull`).
pub const CULL: &str = concat!(
    include_str!("../../../../shaders/kinds/crowd_records.wgsl"),
    include_str!("../../../../shaders/kinds/crowd_cull.wgsl"),
);

/// The `kind/vertex_inputs` chunk: the vertex's index in the draw, by which the stage finds its bin and corner.
pub const VERTEX_INPUTS: &str = "    @builtin(vertex_index) kind_vertex_index: u32,\n";

/// The `kind/varyings` chunk: no member of its own; it is filled so that the template calls `kind_varyings`.
pub const VARYINGS: &str = "    // (the crowds add no varying; `kind_varyings` rewrites the template's)\n";

/// What every tier puts around a material's vertex code (`crowd_slots.wgsl`): the agent's matrix, now and before, and
/// the crowd's own place last.
pub const SLOT_FRAME: SlotFrame = SlotFrame {
    position: "crowd_slots_position(vertex);",
    world: "crowd_slots_world(vertex);",
    previous: "crowd_slots_previous(vertex);",
    end: "crowd_slots_end(vertex);",
};

macro_rules! chunks {
    ($scene:ident, $caster:ident, $local:literal, $what:literal) => {
        #[doc = concat!("The ", $what, "' `kind/vertex` chunk (the scene passes).")]
        pub const $scene: &str = concat!(
            include_str!("../../../../shaders/kinds/crowd_records.wgsl"),
            include_str!("../../../../shaders/kinds/crowd_pull.wgsl"),
            include_str!($local),
            include_str!("../../../../shaders/kinds/crowd_slots.wgsl"),
            include_str!("../../../../shaders/kinds/crowd_scene.wgsl"),
        );
        #[doc = concat!("The ", $what, "' `kind/caster_vertex` chunk (the shadow maps).")]
        pub const $caster: &str = concat!(
            include_str!("../../../../shaders/kinds/crowd_records.wgsl"),
            include_str!("../../../../shaders/kinds/crowd_pull.wgsl"),
            include_str!($local),
            include_str!("../../../../shaders/kinds/crowd_slots.wgsl"),
            include_str!("../../../../shaders/kinds/crowd_caster.wgsl"),
        );
    };
}
chunks!(SKINNED_VERTEX, SKINNED_CASTER, "../../../../shaders/kinds/crowd_skinned.wgsl", "skinned tiers");
chunks!(ANIMATED_VERTEX, ANIMATED_CASTER, "../../../../shaders/kinds/crowd_animated.wgsl", "vertex-animated tier");
chunks!(CARD_VERTEX, CARD_CASTER, "../../../../shaders/kinds/crowd_cards.wgsl", "impostor cards");
