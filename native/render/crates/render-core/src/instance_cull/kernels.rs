//! The instance cull's WGSL (task F25; `native/render/shaders/kinds/instance_cull.wgsl`): one module, two entry
//! points.

/// The module: [`super::layout`]'s records and [`super::twin`]'s steps.
pub const CULL: &str = include_str!("../../../../shaders/kinds/instance_cull.wgsl");

/// The steps' entry points, in the order a view runs them: the test and the compaction, then the draws' counts.
pub const ENTRIES: [&str; 2] = ["cull", "spread"];
