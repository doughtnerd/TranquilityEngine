//! The virtual shadow maps' kernels (`src/engine/render/vsm`): generated, never edited by hand.
//!
//! Written by `native/render/testdata/kernels/generate.ts` from the TypeScript, and held to it by
//! `src/engine/render/core/generatedKernels.test.ts` (in `npm test`). To write it again:
//!
//! ```text
//! MYCO_WRITE_VECTORS=1 npx vitest run src/engine/render/core/generatedKernels.test.ts
//! ```
//!
//! What each item is: the parent module's notes.

#![cfg_attr(rustfmt, rustfmt::skip)]
#![allow(clippy::all)]

use super::prelude::*;

/// Every part of the module's texts, once (`vsm.wgsl`); a marker where the file is loaded (`super::texts`).
pub const TEXT: &str = super::texts::VSM;

pub const FRAME_ENTRIES: Kernel = Kernel {
    name: "vsm.frame_entries",
    label: "virtual_shadows/frame_entries/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 27324]],
    module: 1,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.page_table"), Bind::StorageReadWrite),
        Binding::new(3, Source::Graph("vsm.lists"), Bind::StorageReadWrite),
        Binding::new(4, Source::Graph("vsm.pages"), Bind::StorageReadWrite),
        Binding::new(5, Source::Graph("vsm.physical"), Bind::StorageReadWrite),
        Binding::new(6, Source::Graph("vsm.counters"), Bind::StorageReadWrite),
    ],
};

pub const INVALIDATE: Kernel = Kernel {
    name: "vsm.invalidate",
    label: "virtual_shadows/invalidate/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 25129], [27324, 30163]],
    module: 2,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.dirty"), Bind::StorageRead),
        Binding::new(3, Source::Graph("vsm.page_table"), Bind::StorageReadWrite),
        Binding::new(4, Source::Graph("vsm.counters"), Bind::StorageReadWrite),
    ],
};

pub const COARSE: Kernel = Kernel {
    name: "vsm.coarse",
    label: "virtual_shadows/coarse/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 25129], [30163, 30878]],
    module: 3,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.requests"), Bind::StorageReadWrite),
    ],
};

pub const MARK: Kernel = Kernel {
    name: "vsm.mark",
    label: "virtual_shadows/mark/kernel",
    entry: "main",
    workgroup: [8, 8, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 25129], [30878, 31143], [30240, 30315], [31143, 34626]],
    module: 4,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.lights"), Bind::StorageRead),
        Binding::new(3, Source::Graph("vsm.requests"), Bind::StorageReadWrite),
        Binding::new(4, Source::Graph("vsm.tile_masks"), Bind::StorageReadWrite),
        Binding::new(100, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
    ],
};

pub const MARK_FROXELS: Kernel = Kernel {
    name: "vsm.mark_froxels",
    label: "virtual_shadows/mark_froxels/kernel",
    entry: "main",
    workgroup: [8, 8, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 25129], [30163, 30240], [31091, 31143], [30240, 30315], [34626, 37183]],
    module: 5,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.requests"), Bind::StorageReadWrite),
        Binding::new(100, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
    ],
};

pub const RESET: Kernel = Kernel {
    name: "vsm.reset",
    label: "virtual_shadows/reset/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 25067], [37183, 38101]],
    module: 6,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.lists"), Bind::StorageReadWrite),
        Binding::new(2, Source::Graph("vsm.buckets"), Bind::StorageReadWrite),
        Binding::new(3, Source::Graph("vsm.bins"), Bind::StorageReadWrite),
        Binding::new(4, Source::Graph("vsm.map_work"), Bind::StorageReadWrite),
    ],
};

pub const VIEW_ENTRIES: Kernel = Kernel {
    name: "vsm.view_entries",
    label: "virtual_shadows/view_entries/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 25214], [30944, 31021], [38101, 38407], [25516, 25972], [38407, 39459]],
    module: 7,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.page_table"), Bind::StorageReadWrite),
        Binding::new(3, Source::Graph("vsm.requests"), Bind::StorageReadWrite),
        Binding::new(4, Source::Graph("vsm.physical"), Bind::StorageReadWrite),
        Binding::new(5, Source::Graph("vsm.lists"), Bind::StorageReadWrite),
        Binding::new(6, Source::Graph("vsm.items"), Bind::StorageReadWrite),
        Binding::new(7, Source::Graph("vsm.counters"), Bind::StorageReadWrite),
    ],
};

pub const AGE_COUNT: Kernel = Kernel {
    name: "vsm.age_count",
    label: "virtual_shadows/age_count/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 25067], [39459, 39530], [37259, 37339], [39530, 39948]],
    module: 8,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.physical"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.buckets"), Bind::StorageReadWrite),
    ],
};

pub const AGE_PREFIX: Kernel = Kernel {
    name: "vsm.age_prefix",
    label: "virtual_shadows/age_prefix/kernel",
    entry: "main",
    workgroup: [1, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 25067], [39948, 40406]],
    module: 9,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.buckets"), Bind::StorageReadWrite),
        Binding::new(2, Source::Graph("vsm.lists"), Bind::StorageReadWrite),
    ],
};

pub const AGE_SCATTER: Kernel = Kernel {
    name: "vsm.age_scatter",
    label: "virtual_shadows/age_scatter/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 25067], [39459, 39530], [37259, 37339], [40406, 40470], [25290, 25356], [39530, 39723], [40470, 40870]],
    module: 10,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.physical"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.buckets"), Bind::StorageReadWrite),
        Binding::new(3, Source::Graph("vsm.lists"), Bind::StorageRead),
        Binding::new(4, Source::Graph("vsm.pages"), Bind::StorageReadWrite),
    ],
};

pub const ARM: Kernel = Kernel {
    name: "vsm.arm",
    label: "virtual_shadows/arm/kernel",
    entry: "main",
    workgroup: [16, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 25067], [40870, 41908]],
    module: 11,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.lists"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.dispatch"), Bind::StorageReadWrite),
    ],
};

pub const ALLOCATE: Kernel = Kernel {
    name: "vsm.allocate",
    label: "virtual_shadows/allocate/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: Some(("vsm.dispatch", 4)),
    text: TEXT,
    parts: &[[0, 25067], [37183, 37259], [41908, 42038], [38101, 38178], [42038, 42123], [25433, 25516], [42123, 42217], [38407, 38609], [42217, 43428]],
    module: 12,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.lists"), Bind::StorageReadWrite),
        Binding::new(2, Source::Graph("vsm.items"), Bind::StorageReadWrite),
        Binding::new(3, Source::Graph("vsm.pages"), Bind::StorageRead),
        Binding::new(4, Source::Graph("vsm.physical"), Bind::StorageReadWrite),
        Binding::new(5, Source::Graph("vsm.page_table"), Bind::StorageReadWrite),
        Binding::new(6, Source::Graph("vsm.counters"), Bind::StorageReadWrite),
    ],
};

pub const RENDER_COUNT: Kernel = Kernel {
    name: "vsm.render_count",
    label: "virtual_shadows/render_count/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: Some(("vsm.dispatch", 36)),
    text: TEXT,
    parts: &[[0, 25067], [40870, 40934], [43428, 44154]],
    module: 13,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.lists"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.items"), Bind::StorageRead),
        Binding::new(3, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(4, Source::Graph("vsm.buckets"), Bind::StorageReadWrite),
    ],
};

pub const RENDER_PREFIX: Kernel = Kernel {
    name: "vsm.render_prefix",
    label: "virtual_shadows/render_prefix/kernel",
    entry: "main",
    workgroup: [1, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 25067], [39948, 40104], [44154, 44237], [42123, 42217], [44237, 44720]],
    module: 14,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.buckets"), Bind::StorageReadWrite),
        Binding::new(2, Source::Graph("vsm.lists"), Bind::StorageReadWrite),
        Binding::new(3, Source::Graph("vsm.counters"), Bind::StorageReadWrite),
    ],
};

pub const RENDER_SCATTER: Kernel = Kernel {
    name: "vsm.render_scatter",
    label: "virtual_shadows/render_scatter/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: Some(("vsm.dispatch", 36)),
    text: TEXT,
    parts: &[[0, 25067], [40870, 40934], [41908, 41978], [43492, 43634], [42038, 42123], [44720, 44796], [38324, 38407], [43634, 43876], [44796, 45394]],
    module: 15,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.lists"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.items"), Bind::StorageReadWrite),
        Binding::new(3, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(4, Source::Graph("vsm.buckets"), Bind::StorageReadWrite),
        Binding::new(5, Source::Graph("vsm.page_table"), Bind::StorageReadWrite),
        Binding::new(6, Source::Graph("vsm.map_work"), Bind::StorageReadWrite),
        Binding::new(7, Source::Graph("vsm.counters"), Bind::StorageReadWrite),
    ],
};

pub const COMPOSE: Kernel = Kernel {
    name: "vsm.compose",
    label: "virtual_shadows/compose/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: Some(("vsm.dispatch", 68)),
    text: TEXT,
    parts: &[[0, 25067], [37183, 37259], [41908, 41978], [27389, 27557], [42123, 42217], [38407, 38609], [45394, 45936]],
    module: 16,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.lists"), Bind::StorageReadWrite),
        Binding::new(2, Source::Graph("vsm.items"), Bind::StorageReadWrite),
        Binding::new(3, Source::Graph("vsm.page_table"), Bind::StorageReadWrite),
        Binding::new(4, Source::Graph("vsm.counters"), Bind::StorageReadWrite),
    ],
};

pub const CULL: Kernel = Kernel {
    name: "vsm.cull",
    label: "virtual_shadows/cull/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: Some(("vsm.dispatch", 260)),
    text: TEXT,
    parts: &[[0, 25067], [37183, 37259], [43428, 43554], [45936, 46237], [42123, 42217], [38407, 38609], [27557, 28599], [46237, 47373]],
    module: 17,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.lists"), Bind::StorageReadWrite),
        Binding::new(2, Source::Graph("vsm.items"), Bind::StorageRead),
        Binding::new(3, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(4, Source::Graph("vsm.casters"), Bind::StorageRead),
        Binding::new(5, Source::Graph("vsm.flat_pairs"), Bind::StorageReadWrite),
        Binding::new(6, Source::Graph("vsm.bins"), Bind::StorageReadWrite),
        Binding::new(7, Source::Graph("vsm.page_table"), Bind::StorageReadWrite),
    ],
};

pub const CULL_MOVERS: Kernel = Kernel {
    name: "vsm.cull_movers",
    label: "virtual_shadows/cull_movers/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: Some(("vsm.dispatch", 292)),
    text: TEXT,
    parts: &[[0, 25067], [37183, 37259], [43428, 43554], [45936, 46152], [47373, 47436], [42123, 42217], [38407, 38609], [27557, 28599], [47436, 47464], [46332, 47020], [47464, 47816]],
    module: 18,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.lists"), Bind::StorageReadWrite),
        Binding::new(2, Source::Graph("vsm.items"), Bind::StorageRead),
        Binding::new(3, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(4, Source::Graph("vsm.casters"), Bind::StorageRead),
        Binding::new(5, Source::Graph("vsm.flat_pairs"), Bind::StorageReadWrite),
        Binding::new(6, Source::Graph("vsm.bins"), Bind::StorageReadWrite),
        Binding::new(7, Source::Graph("vsm.mover_ids"), Bind::StorageRead),
    ],
};

pub const BIN_PREFIX: Kernel = Kernel {
    name: "vsm.bin_prefix",
    label: "virtual_shadows/bin_prefix/kernel",
    entry: "main",
    workgroup: [256, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 25067], [47816, 48778]],
    module: 19,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.bins"), Bind::StorageReadWrite),
        Binding::new(2, Source::Graph("vsm.draw_args"), Bind::StorageReadWrite),
    ],
};

pub const BIN_SCATTER: Kernel = Kernel {
    name: "vsm.bin_scatter",
    label: "virtual_shadows/bin_scatter/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: Some(("vsm.dispatch", 164)),
    text: TEXT,
    parts: &[[0, 25067], [40870, 40934], [48778, 49453]],
    module: 20,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.lists"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.flat_pairs"), Bind::StorageRead),
        Binding::new(3, Source::Graph("vsm.casters"), Bind::StorageRead),
        Binding::new(4, Source::Graph("vsm.bins"), Bind::StorageReadWrite),
        Binding::new(5, Source::Graph("vsm.pairs"), Bind::StorageReadWrite),
    ],
};

pub const FINISH: Kernel = Kernel {
    name: "vsm.finish",
    label: "virtual_shadows/finish/kernel",
    entry: "main",
    workgroup: [1, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 25067], [37183, 37259], [49453, 49530], [44154, 44237], [42123, 42217], [49530, 50058]],
    module: 21,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.params"), Bind::Uniform).each(512, 512),
        Binding::new(1, Source::Graph("vsm.lists"), Bind::StorageReadWrite),
        Binding::new(2, Source::Graph("vsm.quad_args"), Bind::StorageReadWrite),
        Binding::new(3, Source::Graph("vsm.counters"), Bind::StorageReadWrite),
    ],
};

pub const CLUSTER_PREP: Kernel = Kernel {
    name: "vsm.cluster_prep",
    label: "virtual_shadows/cluster_prep/kernel",
    entry: "main",
    workgroup: [1, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 12108], [50058, 57921], [12108, 24897], [57921, 59515]],
    module: 22,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.cluster_pair_params"), Bind::Uniform).each(16, 256),
        Binding::new(1, Source::Given(0), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.lists"), Bind::StorageRead),
        Binding::new(3, Source::Graph("vsm.cluster_pair_header"), Bind::StorageReadWrite),
        Binding::new(4, Source::Graph("vsm.cluster_pair_dispatch"), Bind::StorageReadWrite),
    ],
};

pub const CLUSTER_PAIRS: Kernel = Kernel {
    name: "vsm.cluster_pairs",
    label: "virtual_shadows/cluster_pairs/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: Some(("vsm.cluster_pair_dispatch", 0)),
    text: TEXT,
    parts: &[[0, 12108], [50058, 57921], [12108, 24897], [57921, 57986], [59515, 59593], [58052, 58116], [59593, 60005], [27557, 28599], [60005, 61568]],
    module: 23,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.cluster_pair_params"), Bind::Uniform).each(16, 256),
        Binding::new(1, Source::Graph("vsm.cluster_pair_header"), Bind::StorageReadWrite),
        Binding::new(2, Source::Graph("vsm.lists"), Bind::StorageRead),
        Binding::new(3, Source::Graph("vsm.items"), Bind::StorageRead),
        Binding::new(4, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(5, Source::Given(1), Bind::StorageRead),
        Binding::new(6, Source::Given(2), Bind::StorageRead),
        Binding::new(7, Source::Given(3), Bind::StorageRead),
        Binding::new(8, Source::Graph("vsm.cluster_pairs"), Bind::StorageReadWrite),
    ],
};

pub const CLUSTER_FINISH: Kernel = Kernel {
    name: "vsm.cluster_finish",
    label: "virtual_shadows/cluster_finish/kernel",
    entry: "main",
    workgroup: [1, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 12108], [50058, 57921], [12108, 24897], [57921, 57986], [61568, 62026]],
    module: 24,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.cluster_pair_params"), Bind::Uniform).each(16, 256),
        Binding::new(1, Source::Graph("vsm.cluster_pair_header"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.cluster_pair_draws"), Bind::StorageReadWrite),
    ],
};

pub const MIN_MAX: Kernel = Kernel {
    name: "vsm.min_max",
    label: "virtual_shadows/min_max/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 12108], [73946, 74540], [40870, 40934], [43428, 43492], [62369, 62442], [74540, 76086]],
    module: 31,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.project"), Bind::Uniform).each(224, 256),
        Binding::new(1, Source::Graph("vsm.lists"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.items"), Bind::StorageRead),
        Binding::new(3, Source::Graph("vsm.page_table"), Bind::StorageRead),
        Binding::new(4, Source::Graph("vsm.static_min_max"), Bind::StorageReadWrite),
        Binding::new(5, Source::Graph("vsm.composite_min_max"), Bind::StorageReadWrite),
        Binding::new(6, Source::Graph("vsm.static_pool"), sampled(TextureSampleType::Depth, TextureViewDimension::D2)),
        Binding::new(7, Source::Graph("vsm.composite_pool"), sampled(TextureSampleType::Depth, TextureViewDimension::D2)),
    ],
};

pub const PROJECT: Kernel = Kernel {
    name: "vsm.project",
    label: "virtual_shadows/project/kernel",
    entry: "main",
    workgroup: [8, 8, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 24897], [73946, 74540], [40870, 40934], [43428, 43492], [62369, 62442], [59657, 59719], [76086, 76473], [31091, 31143], [76473, 76622], [74808, 75009], [76622, 88768]],
    module: 32,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.project"), Bind::Uniform).each(224, 256),
        Binding::new(1, Source::Graph("vsm.lists"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.items"), Bind::StorageRead),
        Binding::new(3, Source::Graph("vsm.page_table"), Bind::StorageRead),
        Binding::new(4, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(5, Source::Graph("vsm.static_min_max"), Bind::StorageRead),
        Binding::new(6, Source::Graph("vsm.composite_min_max"), Bind::StorageRead),
        Binding::new(7, Source::Graph("vsm.static_pool"), sampled(TextureSampleType::Depth, TextureViewDimension::D2)),
        Binding::new(8, Source::Graph("vsm.composite_pool"), sampled(TextureSampleType::Depth, TextureViewDimension::D2)),
        Binding::new(9, Source::Graph("vsm.lights"), Bind::StorageRead),
        Binding::new(10, Source::Graph("vsm.tile_masks"), Bind::StorageRead),
        Binding::new(100, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(101, Source::GraphOfView("vsm.mask"), stored(TextureFormat::Rgba8Unorm, TextureViewDimension::D2)),
        Binding::new(102, Source::GraphOfView("vsm.local_mask"), stored(TextureFormat::Rg32Uint, TextureViewDimension::D2)),
    ],
};

/// Every kernel above, in the order the recorded frames first ran them.
pub const KERNELS: &[Kernel] = &[FRAME_ENTRIES, INVALIDATE, COARSE, MARK, MARK_FROXELS, RESET, VIEW_ENTRIES, AGE_COUNT, AGE_PREFIX, AGE_SCATTER, ARM, ALLOCATE, RENDER_COUNT, RENDER_PREFIX, RENDER_SCATTER, COMPOSE, CULL, CULL_MOVERS, BIN_PREFIX, BIN_SCATTER, FINISH, CLUSTER_PREP, CLUSTER_PAIRS, CLUSTER_FINISH, MIN_MAX, PROJECT];

pub const DRAW_RASTER_CLEAR: Program = Program {
    name: "vsm.raster_clear",
    label: "virtual_shadows/raster_clear/kernel",
    entry: "vs",
    fragment: None,
    text: TEXT,
    parts: &[[0, 12108], [62026, 62369], [40870, 40934], [43428, 43492], [62369, 63306]],
    module: 25,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.raster"), Bind::Uniform),
        Binding::new(1, Source::Graph("vsm.lists"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.items"), Bind::StorageRead),
        Binding::new(3, Source::Graph("vsm.page_table"), Bind::StorageRead),
    ],
};

pub const DRAW_RASTER_CLUSTERS: Program = Program {
    name: "vsm.raster_clusters",
    label: "virtual_shadows/raster_clusters/kernel",
    entry: "vs",
    fragment: Some("fs"),
    text: TEXT,
    parts: &[[0, 24897], [62026, 62369], [63306, 63443], [43492, 43554], [63443, 63501], [50058, 57921], [63501, 68328], [27557, 28599], [62866, 62987], [68328, 70486]],
    module: 26,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.raster"), Bind::Uniform),
        Binding::new(1, Source::Graph("vsm.cluster_pairs"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.page_table"), Bind::StorageRead),
        Binding::new(3, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(100, Source::Graph("vsm.raster_draws"), Bind::Uniform).each(112, 256),
        Binding::new(200, Source::Given(4), Bind::StorageRead),
        Binding::new(201, Source::Given(2), Bind::StorageRead),
        Binding::new(202, Source::Given(1), Bind::StorageRead),
        Binding::new(203, Source::Given(3), Bind::StorageRead),
    ],
};

pub const DRAW_RASTER_COMPOSE: Program = Program {
    name: "vsm.raster_compose",
    label: "virtual_shadows/raster_compose/kernel",
    entry: "vs",
    fragment: Some("fs"),
    text: TEXT,
    parts: &[[0, 12108], [62026, 62369], [40870, 40934], [43428, 43492], [62369, 62442], [70486, 70542], [62442, 62987], [70542, 71245]],
    module: 27,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.raster"), Bind::Uniform),
        Binding::new(1, Source::Graph("vsm.lists"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.items"), Bind::StorageRead),
        Binding::new(3, Source::Graph("vsm.page_table"), Bind::StorageRead),
        Binding::new(4, Source::Graph("vsm.static_pool"), sampled(TextureSampleType::Depth, TextureViewDimension::D2)),
    ],
};

pub const DRAW_RASTER_OPAQUE: Program = Program {
    name: "vsm.raster_opaque",
    label: "virtual_shadows/raster_opaque/kernel",
    entry: "vs",
    fragment: Some("fs"),
    text: TEXT,
    parts: &[[0, 24897], [62026, 62369], [63306, 63370], [71245, 71313], [62369, 62442], [59657, 59719], [71313, 71375], [63443, 63501], [27557, 28599], [62866, 62987], [68328, 69990], [71375, 71768], [70399, 70486]],
    module: 28,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.raster"), Bind::Uniform),
        Binding::new(1, Source::Graph("vsm.pairs"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.casters"), Bind::StorageRead),
        Binding::new(3, Source::Graph("vsm.page_table"), Bind::StorageRead),
        Binding::new(4, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(5, Source::Graph("vsm.bins"), Bind::StorageRead),
        Binding::new(100, Source::Graph("vsm.raster_draws"), Bind::Uniform).each(112, 256),
    ],
};

pub const DRAW_RASTER_CUTOUT: Program = Program {
    name: "vsm.raster_cutout",
    label: "virtual_shadows/raster_cutout/kernel",
    entry: "vs",
    fragment: Some("fs"),
    text: TEXT,
    parts: &[[0, 24897], [62026, 62369], [63306, 63370], [71245, 71313], [62369, 62442], [59657, 59719], [71313, 71375], [63443, 63501], [71768, 71878], [27557, 28599], [62866, 62987], [68328, 69773], [71878, 72825]],
    module: 29,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.raster"), Bind::Uniform),
        Binding::new(1, Source::Graph("vsm.pairs"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.casters"), Bind::StorageRead),
        Binding::new(3, Source::Graph("vsm.page_table"), Bind::StorageRead),
        Binding::new(4, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(5, Source::Graph("vsm.bins"), Bind::StorageRead),
        Binding::new(100, Source::Graph("vsm.raster_draws"), Bind::Uniform).each(112, 256),
        Binding::new(200, Source::Given(0), sampled(FILTERED, TextureViewDimension::D2)),
        sampler(201, FilterMode::Linear, FilterMode::Nearest, AddressMode::ClampToEdge),
    ],
};

pub const DRAW_RASTER_HEIGHTFIELD: Program = Program {
    name: "vsm.raster_heightfield",
    label: "virtual_shadows/raster_heightfield/kernel",
    entry: "vs",
    fragment: Some("fs"),
    text: TEXT,
    parts: &[[0, 24897], [62026, 62369], [63306, 63370], [71245, 71313], [62369, 62442], [59657, 59719], [71313, 71375], [63443, 63501], [72825, 73544], [27557, 28599], [62866, 62987], [68328, 69990], [73544, 73946], [70399, 70486]],
    module: 30,
    bindings: &[
        Binding::new(0, Source::Graph("vsm.raster"), Bind::Uniform),
        Binding::new(1, Source::Graph("vsm.pairs"), Bind::StorageRead),
        Binding::new(2, Source::Graph("vsm.casters"), Bind::StorageRead),
        Binding::new(3, Source::Graph("vsm.page_table"), Bind::StorageRead),
        Binding::new(4, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(5, Source::Graph("vsm.bins"), Bind::StorageRead),
        Binding::new(100, Source::Graph("vsm.raster_draws"), Bind::Uniform).each(112, 256),
        Binding::new(200, Source::Given(0), sampled(FILTERED, TextureViewDimension::D2)),
    ],
};

/// Every program above.
pub const PROGRAMS: &[Program] = &[DRAW_RASTER_CLEAR, DRAW_RASTER_CLUSTERS, DRAW_RASTER_COMPOSE, DRAW_RASTER_OPAQUE, DRAW_RASTER_CUTOUT, DRAW_RASTER_HEIGHTFIELD];

/// The kernels the fullest recorded frame of one camera ran (quality ultra), by their place in [`KERNELS`], a list a compute pass.
pub const ORDER: &[&[u8]] = &[
    &[0, 1, 2],
    &[3, 4],
    &[5, 6, 7, 8, 9, 10, 11, 10, 12, 13, 14, 10, 15, 10, 16, 10, 17, 18, 10, 19, 20],
    &[21, 22, 23],
    &[24, 25],
];

const START_RASTER: &[Words] = &[run(2, 0x45000000, 0), run(1, 0x44800000, 0), run(1, 0x45000000, 0), run(1, 16, 0), run(1, 8, 0)];
const START_PAGES: &[Words] = &[run(255, 255, 0xFFFFFFFF)];
const START_LISTS: &[Words] = &[run(2, 0, 0), run(2, 1, 0), run(1, 256, 0), run(5, 0, 0), run(2, 1, 0), run(1, 256, 0), run(1, 0, 0), run(1, 256, 0), run(3, 0, 0), run(2, 1, 0), run(1, 256, 0), run(1, 0, 0), run(1, 512, 0), run(3, 0, 0), run(2, 1, 0), run(1, 64, 0), run(1, 0, 0), run(1, 768, 0), run(3, 0, 0), run(2, 1, 0), run(1, 128, 0), run(1, 0, 0), run(1, 832, 0), run(3, 0, 0), run(2, 1, 0), run(1, 0x10000, 0), run(5, 0, 0), run(2, 1, 0), run(1, 256, 0), run(1, 0, 0), run(1, 256, 0), run(1, 0, 0), run(1, 256, 0), run(1, 0, 0), run(2, 1, 0), run(1, 256, 0), run(5, 0, 0), run(2, 1, 0), run(6, 0, 0), run(2, 1, 0)];
const START_PHYSICAL: &[Words] = &[spread(256, 0xFFFFFFFF, 0, 2)];
const START_PAGE_TABLE: &[Words] = &[run(4652992, 65535, 0)];
const START_RASTER_HIGH: &[Words] = &[run(2, 0x45800000, 0), run(2, 0x45000000, 0), run(1, 32, 0), run(1, 16, 0)];
const START_PAGES_HIGH: &[Words] = &[run(1023, 1023, 0xFFFFFFFF)];
const START_LISTS_HIGH: &[Words] = &[run(2, 0, 0), run(2, 1, 0), run(1, 1024, 0), run(5, 0, 0), run(2, 1, 0), run(1, 1024, 0), run(1, 0, 0), run(1, 1024, 0), run(3, 0, 0), run(2, 1, 0), run(1, 1024, 0), run(1, 0, 0), run(1, 2048, 0), run(3, 0, 0), run(2, 1, 0), run(1, 256, 0), run(1, 0, 0), run(1, 3072, 0), run(3, 0, 0), run(2, 1, 0), run(1, 256, 0), run(1, 0, 0), run(1, 3328, 0), run(3, 0, 0), run(2, 1, 0), run(1, 0x10000, 0), run(5, 0, 0), run(2, 1, 0), run(1, 1024, 0), run(1, 0, 0), run(1, 1024, 0), run(1, 0, 0), run(1, 1024, 0), run(1, 0, 0), run(2, 1, 0), run(1, 1024, 0), run(5, 0, 0), run(2, 1, 0), run(6, 0, 0), run(2, 1, 0)];
const START_PHYSICAL_HIGH: &[Words] = &[spread(1024, 0xFFFFFFFF, 0, 2)];
const START_RASTER_ULTRA: &[Words] = &[run(1, 0x45800000, 0), run(1, 0x46000000, 0), run(1, 0x45000000, 0), run(1, 0x45800000, 0), run(1, 32, 0), run(1, 16, 0)];
const START_PAGES_ULTRA: &[Words] = &[run(2047, 2047, 0xFFFFFFFF)];
const START_LISTS_ULTRA: &[Words] = &[run(2, 0, 0), run(2, 1, 0), run(1, 2048, 0), run(5, 0, 0), run(2, 1, 0), run(1, 2048, 0), run(1, 0, 0), run(1, 2048, 0), run(3, 0, 0), run(2, 1, 0), run(1, 2048, 0), run(1, 0, 0), run(1, 4096, 0), run(3, 0, 0), run(2, 1, 0), run(1, 512, 0), run(1, 0, 0), run(1, 6144, 0), run(3, 0, 0), run(2, 1, 0), run(1, 512, 0), run(1, 0, 0), run(1, 6656, 0), run(3, 0, 0), run(2, 1, 0), run(1, 0x20000, 0), run(5, 0, 0), run(2, 1, 0), run(1, 2048, 0), run(1, 0, 0), run(1, 2048, 0), run(1, 0, 0), run(1, 2048, 0), run(1, 0, 0), run(2, 1, 0), run(1, 2048, 0), run(5, 0, 0), run(2, 1, 0), run(6, 0, 0), run(2, 1, 0)];
const START_PHYSICAL_ULTRA: &[Words] = &[spread(2048, 0xFFFFFFFF, 0, 2)];

/// What each quality makes.
pub const TIERS: &[Tier] = &[
    Tier {
        quality: "medium",
        buffers: &[
            Buffer { name: "vsm.params", of_view: false, lifetime: Lifetime::Persistent, base: 2560, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.page_table", of_view: false, lifetime: Lifetime::Persistent, base: 18611968, each: 0, tile: 0, start: START_PAGE_TABLE, data: &[] },
            Buffer { name: "vsm.maps", of_view: false, lifetime: Lifetime::Persistent, base: 14080, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.lights", of_view: false, lifetime: Lifetime::Persistent, base: 5120, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.requests", of_view: false, lifetime: Lifetime::Persistent, base: 290812, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.physical", of_view: false, lifetime: Lifetime::Persistent, base: 2048, each: 0, tile: 0, start: START_PHYSICAL, data: &[] },
            Buffer { name: "vsm.lists", of_view: false, lifetime: Lifetime::Persistent, base: 320, each: 0, tile: 0, start: START_LISTS, data: &[] },
            Buffer { name: "vsm.dispatch", of_view: false, lifetime: Lifetime::Persistent, base: 320, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.items", of_view: false, lifetime: Lifetime::Persistent, base: 7680, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.pages", of_view: false, lifetime: Lifetime::Persistent, base: 2048, each: 0, tile: 0, start: START_PAGES, data: &[] },
            Buffer { name: "vsm.buckets", of_view: false, lifetime: Lifetime::Persistent, base: 640, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.casters", of_view: false, lifetime: Lifetime::Persistent, base: 7340032, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.dirty", of_view: false, lifetime: Lifetime::Persistent, base: 131072, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.bins", of_view: false, lifetime: Lifetime::Persistent, base: 32768, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.flat_pairs", of_view: false, lifetime: Lifetime::Persistent, base: 1048576, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.pairs", of_view: false, lifetime: Lifetime::Persistent, base: 1048576, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.draw_args", of_view: false, lifetime: Lifetime::Persistent, base: 20480, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.quad_args", of_view: false, lifetime: Lifetime::Persistent, base: 32, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.counters", of_view: false, lifetime: Lifetime::Persistent, base: 48, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.tile_masks", of_view: false, lifetime: Lifetime::Persistent, base: 262144, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.map_work", of_view: false, lifetime: Lifetime::Persistent, base: 440, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.mover_ids", of_view: false, lifetime: Lifetime::Persistent, base: 262144, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.raster", of_view: false, lifetime: Lifetime::Persistent, base: 32, each: 0, tile: 0, start: START_RASTER, data: &[] },
            Buffer { name: "vsm.raster_draws", of_view: false, lifetime: Lifetime::Persistent, base: 262656, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.project", of_view: false, lifetime: Lifetime::Persistent, base: 1024, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.static_min_max", of_view: false, lifetime: Lifetime::Persistent, base: 2097152, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.composite_min_max", of_view: false, lifetime: Lifetime::Persistent, base: 1048576, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.cluster_pairs", of_view: false, lifetime: Lifetime::Persistent, base: 1048576, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.cluster_pair_draws", of_view: false, lifetime: Lifetime::Persistent, base: 32, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.cluster_pair_header", of_view: false, lifetime: Lifetime::Persistent, base: 48, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.cluster_pair_dispatch", of_view: false, lifetime: Lifetime::Persistent, base: 16, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.cluster_pair_params", of_view: false, lifetime: Lifetime::Persistent, base: 1024, each: 0, tile: 0, start: &[], data: &[] },
        ],
        textures: &[
            Texture { name: "vsm.static_pool", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Depth32Float, size: Some([2048, 2048]), slices: 0, mips: 1 },
            Texture { name: "vsm.composite_pool", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Depth32Float, size: Some([1024, 2048]), slices: 0, mips: 1 },
            Texture { name: "vsm.mask", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba8Unorm, size: None, slices: 0, mips: 1 },
            Texture { name: "vsm.local_mask", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rg32Uint, size: None, slices: 0, mips: 1 },
        ],
    },
    Tier {
        quality: "high",
        buffers: &[
            Buffer { name: "vsm.params", of_view: false, lifetime: Lifetime::Persistent, base: 2560, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.page_table", of_view: false, lifetime: Lifetime::Persistent, base: 18611968, each: 0, tile: 0, start: START_PAGE_TABLE, data: &[] },
            Buffer { name: "vsm.maps", of_view: false, lifetime: Lifetime::Persistent, base: 14080, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.lights", of_view: false, lifetime: Lifetime::Persistent, base: 5120, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.requests", of_view: false, lifetime: Lifetime::Persistent, base: 290812, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.physical", of_view: false, lifetime: Lifetime::Persistent, base: 8192, each: 0, tile: 0, start: START_PHYSICAL_HIGH, data: &[] },
            Buffer { name: "vsm.lists", of_view: false, lifetime: Lifetime::Persistent, base: 320, each: 0, tile: 0, start: START_LISTS_HIGH, data: &[] },
            Buffer { name: "vsm.dispatch", of_view: false, lifetime: Lifetime::Persistent, base: 320, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.items", of_view: false, lifetime: Lifetime::Persistent, base: 28672, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.pages", of_view: false, lifetime: Lifetime::Persistent, base: 8192, each: 0, tile: 0, start: START_PAGES_HIGH, data: &[] },
            Buffer { name: "vsm.buckets", of_view: false, lifetime: Lifetime::Persistent, base: 640, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.casters", of_view: false, lifetime: Lifetime::Persistent, base: 7340032, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.dirty", of_view: false, lifetime: Lifetime::Persistent, base: 131072, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.bins", of_view: false, lifetime: Lifetime::Persistent, base: 32768, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.flat_pairs", of_view: false, lifetime: Lifetime::Persistent, base: 1048576, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.pairs", of_view: false, lifetime: Lifetime::Persistent, base: 1048576, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.draw_args", of_view: false, lifetime: Lifetime::Persistent, base: 20480, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.quad_args", of_view: false, lifetime: Lifetime::Persistent, base: 32, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.counters", of_view: false, lifetime: Lifetime::Persistent, base: 48, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.tile_masks", of_view: false, lifetime: Lifetime::Persistent, base: 262144, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.map_work", of_view: false, lifetime: Lifetime::Persistent, base: 440, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.mover_ids", of_view: false, lifetime: Lifetime::Persistent, base: 262144, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.raster", of_view: false, lifetime: Lifetime::Persistent, base: 32, each: 0, tile: 0, start: START_RASTER_HIGH, data: &[] },
            Buffer { name: "vsm.raster_draws", of_view: false, lifetime: Lifetime::Persistent, base: 262656, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.project", of_view: false, lifetime: Lifetime::Persistent, base: 1024, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.static_min_max", of_view: false, lifetime: Lifetime::Persistent, base: 8388608, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.composite_min_max", of_view: false, lifetime: Lifetime::Persistent, base: 2097152, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.cluster_pairs", of_view: false, lifetime: Lifetime::Persistent, base: 1048576, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.cluster_pair_draws", of_view: false, lifetime: Lifetime::Persistent, base: 32, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.cluster_pair_header", of_view: false, lifetime: Lifetime::Persistent, base: 48, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.cluster_pair_dispatch", of_view: false, lifetime: Lifetime::Persistent, base: 16, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.cluster_pair_params", of_view: false, lifetime: Lifetime::Persistent, base: 1024, each: 0, tile: 0, start: &[], data: &[] },
        ],
        textures: &[
            Texture { name: "vsm.static_pool", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Depth32Float, size: Some([4096, 4096]), slices: 0, mips: 1 },
            Texture { name: "vsm.composite_pool", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Depth32Float, size: Some([2048, 2048]), slices: 0, mips: 1 },
            Texture { name: "vsm.mask", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba8Unorm, size: None, slices: 0, mips: 1 },
            Texture { name: "vsm.local_mask", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rg32Uint, size: None, slices: 0, mips: 1 },
        ],
    },
    Tier {
        quality: "ultra",
        buffers: &[
            Buffer { name: "vsm.params", of_view: false, lifetime: Lifetime::Persistent, base: 2560, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.page_table", of_view: false, lifetime: Lifetime::Persistent, base: 18611968, each: 0, tile: 0, start: START_PAGE_TABLE, data: &[] },
            Buffer { name: "vsm.maps", of_view: false, lifetime: Lifetime::Persistent, base: 14080, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.lights", of_view: false, lifetime: Lifetime::Persistent, base: 5120, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.requests", of_view: false, lifetime: Lifetime::Persistent, base: 290812, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.physical", of_view: false, lifetime: Lifetime::Persistent, base: 16384, each: 0, tile: 0, start: START_PHYSICAL_ULTRA, data: &[] },
            Buffer { name: "vsm.lists", of_view: false, lifetime: Lifetime::Persistent, base: 320, each: 0, tile: 0, start: START_LISTS_ULTRA, data: &[] },
            Buffer { name: "vsm.dispatch", of_view: false, lifetime: Lifetime::Persistent, base: 320, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.items", of_view: false, lifetime: Lifetime::Persistent, base: 57344, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.pages", of_view: false, lifetime: Lifetime::Persistent, base: 16384, each: 0, tile: 0, start: START_PAGES_ULTRA, data: &[] },
            Buffer { name: "vsm.buckets", of_view: false, lifetime: Lifetime::Persistent, base: 640, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.casters", of_view: false, lifetime: Lifetime::Persistent, base: 7340032, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.dirty", of_view: false, lifetime: Lifetime::Persistent, base: 131072, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.bins", of_view: false, lifetime: Lifetime::Persistent, base: 32768, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.flat_pairs", of_view: false, lifetime: Lifetime::Persistent, base: 2097152, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.pairs", of_view: false, lifetime: Lifetime::Persistent, base: 2097152, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.draw_args", of_view: false, lifetime: Lifetime::Persistent, base: 20480, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.quad_args", of_view: false, lifetime: Lifetime::Persistent, base: 32, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.counters", of_view: false, lifetime: Lifetime::Persistent, base: 48, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.tile_masks", of_view: false, lifetime: Lifetime::Persistent, base: 262144, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.map_work", of_view: false, lifetime: Lifetime::Persistent, base: 440, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.mover_ids", of_view: false, lifetime: Lifetime::Persistent, base: 262144, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.raster", of_view: false, lifetime: Lifetime::Persistent, base: 32, each: 0, tile: 0, start: START_RASTER_ULTRA, data: &[] },
            Buffer { name: "vsm.raster_draws", of_view: false, lifetime: Lifetime::Persistent, base: 262656, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.project", of_view: false, lifetime: Lifetime::Persistent, base: 1024, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.static_min_max", of_view: false, lifetime: Lifetime::Persistent, base: 16777216, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.composite_min_max", of_view: false, lifetime: Lifetime::Persistent, base: 4194304, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.cluster_pairs", of_view: false, lifetime: Lifetime::Persistent, base: 2097152, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.cluster_pair_draws", of_view: false, lifetime: Lifetime::Persistent, base: 32, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.cluster_pair_header", of_view: false, lifetime: Lifetime::Persistent, base: 48, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.cluster_pair_dispatch", of_view: false, lifetime: Lifetime::Persistent, base: 16, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "vsm.cluster_pair_params", of_view: false, lifetime: Lifetime::Persistent, base: 1024, each: 0, tile: 0, start: &[], data: &[] },
        ],
        textures: &[
            Texture { name: "vsm.static_pool", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Depth32Float, size: Some([4096, 8192]), slices: 0, mips: 1 },
            Texture { name: "vsm.composite_pool", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Depth32Float, size: Some([2048, 4096]), slices: 0, mips: 1 },
            Texture { name: "vsm.mask", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba8Unorm, size: None, slices: 0, mips: 1 },
            Texture { name: "vsm.local_mask", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rg32Uint, size: None, slices: 0, mips: 1 },
        ],
    },
];

/// The TypeScript's record tables: words, strides, flags.
pub mod layout {
    pub const AGE_BUCKETS: u32 = 8;
    pub mod bin {
        pub const WORDS: u32 = 8;
        pub const COUNT: u32 = 0;
        pub const START: u32 = 1;
        pub const CURSOR: u32 = 2;
        pub const INDEX_COUNT: u32 = 3;
        pub const FIRST_INDEX: u32 = 4;
        pub const BASE_VERTEX: u32 = 5;
        pub const PAD0: u32 = 6;
        pub const PAD1: u32 = 7;
    }
    pub mod bucket {
        pub const WORDS: u32 = 4;
        pub const COUNT: u32 = 0;
        pub const START: u32 = 1;
        pub const CURSOR: u32 = 2;
        pub const PAD: u32 = 3;
    }
    pub mod caster {
        pub const WORDS: u32 = 28;
        pub const WORLD: u32 = 0;
        pub const BOX_MIN: u32 = 16;
        pub const BIN: u32 = 19;
        pub const BOX_MAX: u32 = 20;
        pub const FLAGS: u32 = 23;
        pub const GEOMETRY: u32 = 24;
        pub const MATERIAL: u32 = 25;
        pub const VERSION: u32 = 26;
        pub const MIN_LEVEL: u32 = 27;
    }
    pub mod caster_flags {
        pub const LIVE: u32 = 1;
        pub const CASTS: u32 = 2;
        pub const CUTOUT: u32 = 4;
        pub const MOVER: u32 = 8;
        pub const MIRRORED: u32 = 16;
        pub const HIDDEN: u32 = 32;
        pub const CLUSTERS: u32 = 64;
    }
    pub mod caster_levels {
        pub const MASK: u32 = 255;
        pub const PAST_SHIFT: u32 = 8;
        pub const SUN_ALONE: u32 = 0x10000;
    }
    pub mod cluster_pairs {
        pub const WORDS: u32 = 12;
        pub const STILL_FIRST: u32 = 0;
        pub const STILL_COUNT: u32 = 1;
        pub const MOVING_FIRST: u32 = 2;
        pub const MOVING_COUNT: u32 = 3;
        pub const RENDERED: u32 = 4;
        pub const COMPOSED: u32 = 5;
        pub const STATIC: u32 = 6;
        pub const COMPOSITE: u32 = 7;
        pub const DROPPED: u32 = 8;
        pub const CAPACITY: u32 = 9;
        pub const PAD0: u32 = 10;
        pub const PAD1: u32 = 11;
    }
    pub mod cluster_pair_params {
        pub const WORDS: u32 = 4;
        pub const STILL_ARGS: u32 = 0;
        pub const MOVING_ARGS: u32 = 1;
        pub const CAPACITY: u32 = 2;
        pub const PAD: u32 = 3;
    }
    pub mod counters {
        pub const WORDS: u32 = 12;
        pub const REQUESTED: u32 = 0;
        pub const RESIDENT: u32 = 1;
        pub const ALLOCATED: u32 = 2;
        pub const DRAWN: u32 = 3;
        pub const COMPOSED: u32 = 4;
        pub const INVALIDATED: u32 = 5;
        pub const EVICTED: u32 = 6;
        pub const FAILURES: u32 = 7;
        pub const PAIRS: u32 = 8;
        pub const PAIRS_DROPPED: u32 = 9;
        pub const PENDING: u32 = 10;
        pub const LOD_BIAS: u32 = 11;
    }
    pub mod dirty {
        pub const WORDS: u32 = 8;
        pub const BOX_MIN: u32 = 0;
        pub const KIND: u32 = 3;
        pub const BOX_MAX: u32 = 4;
        pub const PAD: u32 = 7;
    }
    pub mod dirty_kind {
        pub const STILL: u32 = 0;
        pub const MOVER: u32 = 1;
    }
    pub mod draw_args {
        pub const WORDS: u32 = 5;
        pub const INDEX_COUNT: u32 = 0;
        pub const INSTANCE_COUNT: u32 = 1;
        pub const FIRST_INDEX: u32 = 2;
        pub const BASE_VERTEX: u32 = 3;
        pub const FIRST_INSTANCE: u32 = 4;
    }
    pub mod entry_flags {
        pub const ALLOCATED: u32 = 0x10000;
        pub const VALID: u32 = 0x20000;
        pub const RENDERED: u32 = 0x40000;
        pub const MINMAX: u32 = 0x80000;
        pub const MOVER: u32 = 0x100000;
        pub const MOVER_LAST: u32 = 0x200000;
        pub const COARSE: u32 = 0x400000;
    }
    pub mod item {
        pub const WORDS: u32 = 2;
        pub const ENTRY: u32 = 0;
        pub const MAP: u32 = 1;
    }
    pub mod light {
        pub const WORDS: u32 = 16;
        pub const POSITION: u32 = 0;
        pub const RANGE: u32 = 3;
        pub const RECT: u32 = 4;
        pub const DEPTH_MIN: u32 = 8;
        pub const DEPTH_MAX: u32 = 9;
        pub const FIRST_MAP: u32 = 10;
        pub const KIND: u32 = 11;
        pub const SOFTNESS: u32 = 12;
        pub const NORMAL_BIAS: u32 = 13;
        pub const PAD0: u32 = 14;
        pub const PAD1: u32 = 15;
    }
    pub mod list {
        pub const WORDS: u32 = 8;
        pub const COUNT: u32 = 0;
        pub const DISPATCH_X: u32 = 1;
        pub const DISPATCH_Y: u32 = 2;
        pub const DISPATCH_Z: u32 = 3;
        pub const CAPACITY: u32 = 4;
        pub const DROPPED: u32 = 5;
        pub const FIRST: u32 = 6;
        pub const PAD: u32 = 7;
    }
    pub mod lists {
        pub const NEED: u32 = 0;
        pub const DRAW: u32 = 1;
        pub const MOVERS: u32 = 2;
        pub const RENDER: u32 = 3;
        pub const COMPOSE: u32 = 4;
        pub const PAIRS: u32 = 5;
        pub const RECLAIM: u32 = 6;
        pub const FREE: u32 = 7;
        pub const CULL: u32 = 8;
        pub const CULL_MOVERS: u32 = 9;
        pub const COUNT: u32 = 10;
    }
    pub mod map {
        pub const WORDS: u32 = 32;
        pub const TO_LIGHT: u32 = 0;
        pub const KIND: u32 = 16;
        pub const LEVEL: u32 = 17;
        pub const TABLE: u32 = 18;
        pub const FLAGS: u32 = 19;
        pub const ORIGIN_X: u32 = 20;
        pub const ORIGIN_Y: u32 = 21;
        pub const PREVIOUS_X: u32 = 22;
        pub const PREVIOUS_Y: u32 = 23;
        pub const TEXEL: u32 = 24;
        pub const LIGHT: u32 = 25;
        pub const MIPS: u32 = 26;
        pub const RANK_BASE: u32 = 27;
        pub const DEPTH_NEAR: u32 = 28;
        pub const DEPTH_FAR: u32 = 29;
        pub const CASTERS_NEAR: u32 = 30;
        pub const PAD1: u32 = 31;
    }
    pub mod map_flags {
        pub const LIVE: u32 = 1;
        pub const INVALIDATE: u32 = 2;
        pub const SCROLLED: u32 = 4;
        pub const RELEASE: u32 = 8;
    }
    pub mod map_kind {
        pub const SUN: u32 = 0;
        pub const SPOT: u32 = 1;
        pub const POINT: u32 = 2;
    }
    pub const MAX_POOL_PAGES: u32 = 65535;
    pub const MAX_SLOTS: u32 = 16;
    pub const NONE: u32 = 0xFFFFFFFF;
    pub const NO_PAGE: u32 = 65535;
    pub mod page_entry {
        pub const WORDS: u32 = 2;
        pub const STATIC: u32 = 0;
        pub const COMPOSITE: u32 = 1;
    }
    pub const PAGE_MASK: u32 = 65535;
    pub mod pair {
        pub const WORDS: u32 = 4;
        pub const CASTER: u32 = 0;
        pub const ENTRY: u32 = 1;
        pub const MAP: u32 = 2;
        pub const POOL: u32 = 3;
    }
    pub mod pair_pool {
        pub const STATIC: u32 = 0;
        pub const COMPOSITE: u32 = 1;
    }
    pub mod params {
        pub const WORDS: u32 = 128;
        pub const SLOT_BYTES: u32 = 512;
        pub const TO_WORLD: u32 = 0;
        pub const RAY_X: u32 = 16;
        pub const RAY_Y: u32 = 20;
        pub const EYE: u32 = 24;
        pub const VIEWPORT: u32 = 28;
        pub const DEPTH_WIDTH: u32 = 32;
        pub const DEPTH_HEIGHT: u32 = 33;
        pub const FOOTPRINT: u32 = 34;
        pub const FOOTPRINT_BASE: u32 = 35;
        pub const FAR: u32 = 36;
        pub const SUN_BIAS: u32 = 37;
        pub const LOCAL_BIAS: u32 = 38;
        pub const FRAME: u32 = 39;
        pub const STRIDE: u32 = 40;
        pub const VIEW: u32 = 41;
        pub const SUN_MAP: u32 = 42;
        pub const SUN_LEVELS: u32 = 43;
        pub const COARSE_LEVEL: u32 = 44;
        pub const MAPS: u32 = 45;
        pub const ENTRIES: u32 = 46;
        pub const LIGHTS: u32 = 47;
        pub const FIRST_LIGHT: u32 = 48;
        pub const TILES_X: u32 = 49;
        pub const TILES_Y: u32 = 50;
        pub const PAGES_PER_FRAME: u32 = 51;
        pub const STATIC_PAGES: u32 = 52;
        pub const COMPOSITE_PAGES: u32 = 53;
        pub const EVICT_FRAMES: u32 = 54;
        pub const CASTERS: u32 = 55;
        pub const DIRTY: u32 = 56;
        pub const BINS: u32 = 57;
        pub const PAIR_CAPACITY: u32 = 58;
        pub const MIN_SIZE: u32 = 59;
        pub const ROW_ENTRIES: u32 = 60;
        pub const PRESSURE_BIAS: u32 = 61;
        pub const MOVERS: u32 = 62;
        pub const PAD2: u32 = 63;
        pub const FROXEL_COLUMNS: u32 = 64;
        pub const FROXEL_ROWS: u32 = 65;
        pub const FROXEL_SLICES: u32 = 66;
        pub const FROXEL_START: u32 = 67;
        pub const FROXEL_END: u32 = 68;
        pub const FROXEL_DISTRIBUTION: u32 = 69;
        pub const PAD3: u32 = 70;
        pub const PAD4: u32 = 71;
        pub const PAD_REST: u32 = 72;
    }
    pub mod physical {
        pub const WORDS: u32 = 2;
        pub const OWNER: u32 = 0;
        pub const USED: u32 = 1;
    }
    pub mod quads {
        pub const CLEAR: u32 = 0;
        pub const COMPOSE: u32 = 1;
        pub const COUNT: u32 = 2;
    }
    pub mod quad_args {
        pub const WORDS: u32 = 4;
        pub const VERTEX_COUNT: u32 = 0;
        pub const INSTANCE_COUNT: u32 = 1;
        pub const FIRST_VERTEX: u32 = 2;
        pub const FIRST_INSTANCE: u32 = 3;
    }
    pub const QUAD_VERTICES: u32 = 6;
    pub const RANKS: u32 = 32;
    pub const TILE: u32 = 8;
}
