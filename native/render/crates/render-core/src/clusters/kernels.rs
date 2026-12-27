//! The clusters' WGSL (task D8b′; `native/render/shaders/kinds/`): each kernel's module and each chunk of the
//! clusters' vertex stages, put together from their parts. A kernel's module is the records, then the tests where it
//! uses them, then its own file; a chunk is the pull, then the stage's own file.

/// The records and constants: [`super::layout`] in WGSL.
pub const RECORDS: &str = include_str!("../../../../shaders/kinds/clusters_records.wgsl");

/// The walk: a thread an instance, its tests and its hierarchy (entry `walk`).
pub const WALK: &str = concat!(
    include_str!("../../../../shaders/kinds/clusters_records.wgsl"),
    include_str!("../../../../shaders/kinds/clusters_tests.wgsl"),
    include_str!("../../../../shaders/kinds/clusters_walk.wgsl"),
);

/// The cut: a thread a cluster the walk pushed (entry `cut`).
pub const CUT: &str = concat!(
    include_str!("../../../../shaders/kinds/clusters_records.wgsl"),
    include_str!("../../../../shaders/kinds/clusters_tests.wgsl"),
    include_str!("../../../../shaders/kinds/clusters_cut.wgsl"),
);

/// The bins: each bin's first slot and arguments (entry `prefix`), then each cluster into its bin (entry
/// `scatter`).
pub const BIN: &str = concat!(
    include_str!("../../../../shaders/kinds/clusters_records.wgsl"),
    include_str!("../../../../shaders/kinds/clusters_bin.wgsl"),
);

/// The depth pyramid: a step a level (entries `level0` to `level11`).
pub const PYRAMID: &str = include_str!("../../../../shaders/kinds/pyramid.wgsl");

/// The clusters' `kind/vertex_inputs` chunk: the vertex's index in the draw, by which the stage finds its bin and
/// its corner.
pub const VERTEX_INPUTS: &str = "    @builtin(vertex_index) kind_vertex_index: u32,\n";

/// The clusters' `kind/vertex` chunk (the scene passes).
pub const VERTEX: &str = concat!(
    include_str!("../../../../shaders/kinds/clusters_pull.wgsl"),
    include_str!("../../../../shaders/kinds/clusters_scene.wgsl"),
);

/// The clusters' `kind/varyings` chunk: no member of its own; it is filled so that the template calls
/// `kind_varyings`, which writes the template's own members from the cluster's instance.
pub const VARYINGS: &str = "    // (the clusters add no varying; `kind_varyings` rewrites the template's)\n";

/// The clusters' `kind/caster_vertex` chunk (the shadow maps).
pub const CASTER_VERTEX: &str = concat!(
    include_str!("../../../../shaders/kinds/clusters_pull.wgsl"),
    include_str!("../../../../shaders/kinds/clusters_caster.wgsl"),
);

/// The pyramid's entry points, level 0 first.
pub const PYRAMID_ENTRIES: [&str; super::layout::PYRAMID_LEVELS_MOST as usize] = [
    "level0", "level1", "level2", "level3", "level4", "level5", "level6", "level7", "level8",
    "level9", "level10", "level11",
];
