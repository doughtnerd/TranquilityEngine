//! The skin kind's WGSL (task D14 part 1; `native/render/shaders/kinds/skin*.wgsl`): the kernel's module and the
//! kind's vertex chunks.

/// The kernel's module: [`super::layout`]'s records and [`super::twin`]'s steps.
pub const SKIN: &str = include_str!("../../../../shaders/kinds/skin.wgsl");

/// The kernel's entry point.
pub const ENTRY: &str = "skin";

/// The `kind/vertex_inputs` chunk: the vertex's index in the mesh, by which the stage finds its deformed vertex.
pub const VERTEX_INPUTS: &str = "    @builtin(vertex_index) kind_vertex_index: u32,\n";

/// The `kind/vertex` chunk (the scene passes).
pub const SCENE_VERTEX: &str = include_str!("../../../../shaders/kinds/skin_scene.wgsl");

/// The `kind/caster_vertex` chunk (the shadow maps).
pub const CASTER_VERTEX: &str = include_str!("../../../../shaders/kinds/skin_caster.wgsl");
