//! The many lights' kernels (`src/engine/render/manyLights`): generated, never edited by hand.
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

/// Every part of the module's texts, once (`lights.wgsl`); a marker where the file is loaded (`super::texts`).
pub const TEXT: &str = super::texts::LIGHTS;

pub const DEPTH_CHAIN: Kernel = Kernel {
    name: "many_lights.depth_chain",
    label: "many_lights/depth_chain/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 2828]],
    module: 1,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.depth_chain_params"), Bind::StorageRead),
        Binding::new(1, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(2, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageReadWrite),
    ],
};

pub const DEPTH_CHAIN_REDUCE1: Kernel = Kernel {
    name: "many_lights.depth_chain_reduce1",
    label: "many_lights/depth_chain_reduce1/kernel",
    entry: "reduce1",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 2828]],
    module: 1,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.depth_chain_params"), Bind::StorageRead),
        Binding::new(1, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(2, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageReadWrite),
    ],
};

pub const DEPTH_CHAIN_REDUCE2: Kernel = Kernel {
    name: "many_lights.depth_chain_reduce2",
    label: "many_lights/depth_chain_reduce2/kernel",
    entry: "reduce2",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 2828]],
    module: 1,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.depth_chain_params"), Bind::StorageRead),
        Binding::new(1, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(2, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageReadWrite),
    ],
};

pub const DEPTH_CHAIN_REDUCE3: Kernel = Kernel {
    name: "many_lights.depth_chain_reduce3",
    label: "many_lights/depth_chain_reduce3/kernel",
    entry: "reduce3",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 2828]],
    module: 1,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.depth_chain_params"), Bind::StorageRead),
        Binding::new(1, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(2, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageReadWrite),
    ],
};

pub const DEPTH_CHAIN_REDUCE4: Kernel = Kernel {
    name: "many_lights.depth_chain_reduce4",
    label: "many_lights/depth_chain_reduce4/kernel",
    entry: "reduce4",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 2828]],
    module: 1,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.depth_chain_params"), Bind::StorageRead),
        Binding::new(1, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(2, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageReadWrite),
    ],
};

pub const DEPTH_CHAIN_REDUCE5: Kernel = Kernel {
    name: "many_lights.depth_chain_reduce5",
    label: "many_lights/depth_chain_reduce5/kernel",
    entry: "reduce5",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 2828]],
    module: 1,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.depth_chain_params"), Bind::StorageRead),
        Binding::new(1, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(2, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageReadWrite),
    ],
};

pub const GRID_COARSE: Kernel = Kernel {
    name: "many_lights.grid_coarse",
    label: "many_lights/grid_coarse/kernel",
    entry: "coarse",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 23598]],
    module: 2,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.coarse_counts"), Bind::StorageReadWrite),
        Binding::new(3, Source::GraphOfView("many_lights.coarse_lists"), Bind::StorageReadWrite),
        Binding::new(4, Source::GraphOfView("many_lights.cells"), Bind::StorageReadWrite),
        Binding::new(5, Source::GraphOfView("many_lights.pool"), Bind::StorageReadWrite),
        Binding::new(6, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(7, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
        Binding::new(8, Source::GraphOfView("many_lights.samples"), Bind::StorageRead),
        Binding::new(9, Source::GraphOfView("many_lights.lists"), Bind::StorageReadWrite),
    ],
};

pub const GRID_GRID0: Kernel = Kernel {
    name: "many_lights.grid_grid0",
    label: "many_lights/grid_grid0/kernel",
    entry: "grid0",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 23598]],
    module: 2,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.coarse_counts"), Bind::StorageReadWrite),
        Binding::new(3, Source::GraphOfView("many_lights.coarse_lists"), Bind::StorageReadWrite),
        Binding::new(4, Source::GraphOfView("many_lights.cells"), Bind::StorageReadWrite),
        Binding::new(5, Source::GraphOfView("many_lights.pool"), Bind::StorageReadWrite),
        Binding::new(6, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(7, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
        Binding::new(8, Source::GraphOfView("many_lights.samples"), Bind::StorageRead),
        Binding::new(9, Source::GraphOfView("many_lights.lists"), Bind::StorageReadWrite),
    ],
};

pub const GRID_GRID1: Kernel = Kernel {
    name: "many_lights.grid_grid1",
    label: "many_lights/grid_grid1/kernel",
    entry: "grid1",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 23598]],
    module: 2,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.coarse_counts"), Bind::StorageReadWrite),
        Binding::new(3, Source::GraphOfView("many_lights.coarse_lists"), Bind::StorageReadWrite),
        Binding::new(4, Source::GraphOfView("many_lights.cells"), Bind::StorageReadWrite),
        Binding::new(5, Source::GraphOfView("many_lights.pool"), Bind::StorageReadWrite),
        Binding::new(6, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(7, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
        Binding::new(8, Source::GraphOfView("many_lights.samples"), Bind::StorageRead),
        Binding::new(9, Source::GraphOfView("many_lights.lists"), Bind::StorageReadWrite),
    ],
};

pub const GRID_GRID2: Kernel = Kernel {
    name: "many_lights.grid_grid2",
    label: "many_lights/grid_grid2/kernel",
    entry: "grid2",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 23598]],
    module: 2,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.coarse_counts"), Bind::StorageReadWrite),
        Binding::new(3, Source::GraphOfView("many_lights.coarse_lists"), Bind::StorageReadWrite),
        Binding::new(4, Source::GraphOfView("many_lights.cells"), Bind::StorageReadWrite),
        Binding::new(5, Source::GraphOfView("many_lights.pool"), Bind::StorageReadWrite),
        Binding::new(6, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(7, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
        Binding::new(8, Source::GraphOfView("many_lights.samples"), Bind::StorageRead),
        Binding::new(9, Source::GraphOfView("many_lights.lists"), Bind::StorageReadWrite),
    ],
};

pub const GRID_GRID3: Kernel = Kernel {
    name: "many_lights.grid_grid3",
    label: "many_lights/grid_grid3/kernel",
    entry: "grid3",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 23598]],
    module: 2,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.coarse_counts"), Bind::StorageReadWrite),
        Binding::new(3, Source::GraphOfView("many_lights.coarse_lists"), Bind::StorageReadWrite),
        Binding::new(4, Source::GraphOfView("many_lights.cells"), Bind::StorageReadWrite),
        Binding::new(5, Source::GraphOfView("many_lights.pool"), Bind::StorageReadWrite),
        Binding::new(6, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(7, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
        Binding::new(8, Source::GraphOfView("many_lights.samples"), Bind::StorageRead),
        Binding::new(9, Source::GraphOfView("many_lights.lists"), Bind::StorageReadWrite),
    ],
};

pub const GRID_LISTS: Kernel = Kernel {
    name: "many_lights.grid_lists",
    label: "many_lights/grid_lists/kernel",
    entry: "lists",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 23598]],
    module: 2,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.coarse_counts"), Bind::StorageReadWrite),
        Binding::new(3, Source::GraphOfView("many_lights.coarse_lists"), Bind::StorageReadWrite),
        Binding::new(4, Source::GraphOfView("many_lights.cells"), Bind::StorageReadWrite),
        Binding::new(5, Source::GraphOfView("many_lights.pool"), Bind::StorageReadWrite),
        Binding::new(6, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(7, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
        Binding::new(8, Source::GraphOfView("many_lights.samples"), Bind::StorageRead),
        Binding::new(9, Source::GraphOfView("many_lights.lists"), Bind::StorageReadWrite),
    ],
};

pub const SAMPLING: Kernel = Kernel {
    name: "many_lights.sampling",
    label: "many_lights/sampling/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 45788], [14474, 14598], [45788, 54569]],
    module: 3,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.cells"), Bind::StorageRead),
        Binding::new(3, Source::GraphOfView("many_lights.pool"), Bind::StorageRead),
        Binding::new(4, Source::GraphOfView("many_lights.lists"), Bind::StorageRead),
        Binding::new(5, Source::Graph("many_lights.blue_noise"), Bind::StorageRead),
        Binding::new(6, Source::GraphOfView("many_lights.samples"), Bind::StorageReadWrite),
        Binding::new(7, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(8, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(9, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(10, Source::GraphOfView("gbuffer.reflectivity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(11, Source::Given(8), sampled(FILTERED, TextureViewDimension::D2)),
        sampler(12, FilterMode::Linear, FilterMode::Linear, AddressMode::ClampToEdge),
    ],
};

pub const TRACE: Kernel = Kernel {
    name: "many_lights.trace",
    label: "many_lights/trace/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 38980], [14474, 14598], [54569, 64582]],
    module: 4,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.samples"), Bind::StorageReadWrite),
        Binding::new(3, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(4, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(5, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(6, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
    ],
};

pub const SHADE: Kernel = Kernel {
    name: "many_lights.shade",
    label: "many_lights/shade/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 45788], [64582, 67483], [14474, 14598], [67483, 67616], [54717, 54824], [67616, 67842], [46496, 49387], [67842, 73582]],
    module: 5,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.samples"), Bind::StorageRead),
        Binding::new(3, Source::GraphOfView("many_lights.raw_lighting"), Bind::StorageReadWrite),
        Binding::new(4, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(5, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(6, Source::GraphOfView("gbuffer.reflectivity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(7, Source::Graph("many_lights.ltc_tables"), Bind::StorageRead),
        Binding::new(8, Source::Given(8), sampled(FILTERED, TextureViewDimension::D2)),
        sampler(9, FilterMode::Linear, FilterMode::Linear, AddressMode::ClampToEdge),
    ],
};

pub const DENOISE_LOW_TEMPORAL: Kernel = Kernel {
    name: "many_lights.denoise_low_temporal",
    label: "many_lights/denoise_low_temporal/kernel",
    entry: "temporal",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 38980], [73582, 80104], [65675, 67483], [14474, 14533], [80104, 80444], [14877, 14952], [80444, 80914], [46496, 48475], [80914, 99025]],
    module: 6,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::GraphOfView("many_lights.raw_lighting"), Bind::StorageRead),
        Binding::new(2, Source::Before("many_lights.history"), Bind::StorageRead),
        Binding::new(3, Source::GraphOfView("many_lights.history"), Bind::StorageWrite),
        Binding::new(4, Source::Before("many_lights.history_geometry"), Bind::StorageRead),
        Binding::new(5, Source::GraphOfView("many_lights.history_geometry"), Bind::StorageWrite),
        Binding::new(6, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(7, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(8, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(9, Source::GraphOfView("gbuffer.reflectivity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(10, Source::GraphOfView("gbuffer.velocity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(11, Source::GraphOfView("many_lights.diffuse"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(12, Source::GraphOfView("many_lights.specular"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(13, Source::Graph("many_lights.changes"), Bind::StorageRead),
    ],
};

pub const DENOISE_LOW_SPATIAL: Kernel = Kernel {
    name: "many_lights.denoise_low_spatial",
    label: "many_lights/denoise_low_spatial/kernel",
    entry: "spatial",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 38980], [73582, 80104], [65675, 67483], [14474, 14533], [80104, 80444], [14877, 14952], [80444, 80914], [46496, 48475], [80914, 99025]],
    module: 6,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::GraphOfView("many_lights.raw_lighting"), Bind::StorageRead),
        Binding::new(2, Source::Before("many_lights.history"), Bind::StorageRead),
        Binding::new(3, Source::GraphOfView("many_lights.history"), Bind::StorageWrite),
        Binding::new(4, Source::Before("many_lights.history_geometry"), Bind::StorageRead),
        Binding::new(5, Source::GraphOfView("many_lights.history_geometry"), Bind::StorageWrite),
        Binding::new(6, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(7, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(8, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(9, Source::GraphOfView("gbuffer.reflectivity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(10, Source::GraphOfView("gbuffer.velocity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(11, Source::GraphOfView("many_lights.diffuse"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(12, Source::GraphOfView("many_lights.specular"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(13, Source::Graph("many_lights.changes"), Bind::StorageRead),
    ],
};

pub const TRACE_FIELD: Kernel = Kernel {
    name: "many_lights.trace_field",
    label: "many_lights/trace_field/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 38980], [14474, 14598], [54569, 59546], [99025, 111443], [59719, 64582]],
    module: 7,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.samples"), Bind::StorageReadWrite),
        Binding::new(3, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(4, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(5, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(6, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
        Binding::new(7, Source::Graph("field.clipmap0"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(8, Source::Graph("field.clipmap1"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(9, Source::Graph("field.clipmap2"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(10, Source::Graph("field.clipmap3"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(11, Source::Graph("field.uniforms"), Bind::Uniform),
        Binding::new(12, Source::Graph("field.counters"), Bind::StorageReadWrite),
    ],
};

pub const VSM_REQUESTS: Kernel = Kernel {
    name: "many_lights.vsm_requests",
    label: "many_lights/vsm_requests/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 38980], [111443, 136949], [14474, 14598], [67483, 67550], [54642, 54824], [136949, 139193]],
    module: 8,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.samples"), Bind::StorageRead),
        Binding::new(3, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(4, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(5, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(6, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(7, Source::Graph("vsm.requests"), Bind::StorageReadWrite),
        Binding::new(8, Source::GraphOfView("many_lights.vsm_params"), Bind::Uniform),
    ],
};

pub const TRACE_MAPS: Kernel = Kernel {
    name: "many_lights.trace_maps",
    label: "many_lights/trace_maps/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 38980], [14474, 14598], [54569, 59439], [111443, 136949], [139193, 139651], [137149, 137375], [139651, 142326], [59546, 64582]],
    module: 9,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.samples"), Bind::StorageReadWrite),
        Binding::new(3, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(4, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(5, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(6, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
        Binding::new(7, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(8, Source::Graph("vsm.page_table"), Bind::StorageRead),
        Binding::new(9, Source::Graph("vsm.lists"), Bind::StorageRead),
        Binding::new(10, Source::Graph("vsm.items"), Bind::StorageRead),
        Binding::new(11, Source::Graph("vsm.static_pool"), sampled(TextureSampleType::Depth, TextureViewDimension::D2)),
        Binding::new(12, Source::Graph("vsm.composite_pool"), sampled(TextureSampleType::Depth, TextureViewDimension::D2)),
        Binding::new(13, Source::GraphOfView("many_lights.vsm_params"), Bind::Uniform),
    ],
};

pub const TRACE_MAPS_FIELD: Kernel = Kernel {
    name: "many_lights.trace_maps_field",
    label: "many_lights/trace_maps_field/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 38980], [14474, 14598], [54569, 59439], [111443, 136949], [139193, 139651], [137149, 137375], [139651, 142326], [99025, 104061], [142326, 142712], [104444, 111443], [59719, 64582]],
    module: 10,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.samples"), Bind::StorageReadWrite),
        Binding::new(3, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(4, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(5, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(6, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
        Binding::new(7, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(8, Source::Graph("vsm.page_table"), Bind::StorageRead),
        Binding::new(9, Source::Graph("vsm.lists"), Bind::StorageRead),
        Binding::new(10, Source::Graph("vsm.items"), Bind::StorageRead),
        Binding::new(11, Source::Graph("vsm.static_pool"), sampled(TextureSampleType::Depth, TextureViewDimension::D2)),
        Binding::new(12, Source::Graph("vsm.composite_pool"), sampled(TextureSampleType::Depth, TextureViewDimension::D2)),
        Binding::new(13, Source::GraphOfView("many_lights.vsm_params"), Bind::Uniform),
        Binding::new(14, Source::Graph("field.clipmap0"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(15, Source::Graph("field.clipmap1"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(16, Source::Graph("field.clipmap2"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(17, Source::Graph("field.clipmap3"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(18, Source::Graph("field.uniforms"), Bind::Uniform),
        Binding::new(19, Source::Graph("field.counters"), Bind::StorageReadWrite),
    ],
};

pub const DENOISE_MEDIUM_TEMPORAL: Kernel = Kernel {
    name: "many_lights.denoise_medium_temporal",
    label: "many_lights/denoise_medium_temporal/kernel",
    entry: "temporal",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 38980], [73582, 80104], [65675, 67483], [14474, 14533], [80104, 80444], [14877, 14952], [80444, 80914], [46496, 48475], [80914, 99025]],
    module: 6,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::GraphOfView("many_lights.raw_lighting"), Bind::StorageRead),
        Binding::new(2, Source::Before("many_lights.history"), Bind::StorageRead),
        Binding::new(3, Source::GraphOfView("many_lights.history"), Bind::StorageWrite),
        Binding::new(4, Source::Before("many_lights.history_geometry"), Bind::StorageRead),
        Binding::new(5, Source::GraphOfView("many_lights.history_geometry"), Bind::StorageWrite),
        Binding::new(6, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(7, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(8, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(9, Source::GraphOfView("gbuffer.reflectivity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(10, Source::GraphOfView("gbuffer.velocity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(11, Source::GraphOfView("many_lights.diffuse"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(12, Source::GraphOfView("many_lights.specular"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(13, Source::Graph("many_lights.changes"), Bind::StorageRead),
    ],
};

pub const DENOISE_MEDIUM_SPATIAL: Kernel = Kernel {
    name: "many_lights.denoise_medium_spatial",
    label: "many_lights/denoise_medium_spatial/kernel",
    entry: "spatial",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 38980], [73582, 80104], [65675, 67483], [14474, 14533], [80104, 80444], [14877, 14952], [80444, 80914], [46496, 48475], [80914, 99025]],
    module: 6,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::GraphOfView("many_lights.raw_lighting"), Bind::StorageRead),
        Binding::new(2, Source::Before("many_lights.history"), Bind::StorageRead),
        Binding::new(3, Source::GraphOfView("many_lights.history"), Bind::StorageWrite),
        Binding::new(4, Source::Before("many_lights.history_geometry"), Bind::StorageRead),
        Binding::new(5, Source::GraphOfView("many_lights.history_geometry"), Bind::StorageWrite),
        Binding::new(6, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(7, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(8, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(9, Source::GraphOfView("gbuffer.reflectivity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(10, Source::GraphOfView("gbuffer.velocity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(11, Source::GraphOfView("many_lights.diffuse"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(12, Source::GraphOfView("many_lights.specular"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(13, Source::Graph("many_lights.changes"), Bind::StorageRead),
    ],
};

pub const VOLUME_GRID: Kernel = Kernel {
    name: "many_lights.volume_grid",
    label: "many_lights/volume_grid/kernel",
    entry: "grid",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 45788], [142712, 147727], [14474, 14598], [147727, 148051], [54824, 54874], [148051, 148119], [54942, 61234], [48475, 49387], [148119, 149255], [15215, 15252], [15420, 15729], [149255, 154824]],
    module: 11,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.volume_params"), Bind::StorageRead),
        Binding::new(3, Source::GraphOfView("many_lights.volume"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(4, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
        Binding::new(64, Source::Given(8), sampled(FILTERED, TextureViewDimension::D2)),
        sampler(65, FilterMode::Linear, FilterMode::Linear, AddressMode::ClampToEdge),
        Binding::new(66, Source::GraphOfView("many_lights.volume_grid"), Bind::StorageReadWrite),
    ],
};

pub const VOLUME: Kernel = Kernel {
    name: "many_lights.volume",
    label: "many_lights/volume/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 45788], [142712, 147727], [14474, 14598], [147727, 148051], [54824, 54874], [148051, 148119], [54942, 61234], [48475, 49387], [148119, 149255], [15215, 15252], [15420, 15729], [149255, 154824]],
    module: 11,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.volume_params"), Bind::StorageRead),
        Binding::new(3, Source::GraphOfView("many_lights.volume"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(4, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
        Binding::new(64, Source::Given(8), sampled(FILTERED, TextureViewDimension::D2)),
        sampler(65, FilterMode::Linear, FilterMode::Linear, AddressMode::ClampToEdge),
        Binding::new(66, Source::GraphOfView("many_lights.volume_grid"), Bind::StorageReadWrite),
    ],
};

pub const VOLUME_GRID_FIELD: Kernel = Kernel {
    name: "many_lights.volume_grid_field",
    label: "many_lights/volume_grid_field/kernel",
    entry: "grid",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 45788], [142712, 147727], [14474, 14598], [147727, 148051], [54824, 54874], [148051, 148119], [54942, 59546], [99025, 104061], [154824, 155205], [104444, 111443], [59719, 61234], [48475, 49387], [148119, 149255], [15215, 15252], [15420, 15729], [149255, 154824]],
    module: 12,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.volume_params"), Bind::StorageRead),
        Binding::new(3, Source::GraphOfView("many_lights.volume"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(4, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
        Binding::new(5, Source::Graph("field.clipmap0"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(6, Source::Graph("field.clipmap1"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(7, Source::Graph("field.clipmap2"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(8, Source::Graph("field.clipmap3"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(9, Source::Graph("field.uniforms"), Bind::Uniform),
        Binding::new(10, Source::Graph("field.counters"), Bind::StorageReadWrite),
        Binding::new(64, Source::Given(8), sampled(FILTERED, TextureViewDimension::D2)),
        sampler(65, FilterMode::Linear, FilterMode::Linear, AddressMode::ClampToEdge),
        Binding::new(66, Source::GraphOfView("many_lights.volume_grid"), Bind::StorageReadWrite),
    ],
};

pub const VOLUME_FIELD: Kernel = Kernel {
    name: "many_lights.volume_field",
    label: "many_lights/volume_field/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 45788], [142712, 147727], [14474, 14598], [147727, 148051], [54824, 54874], [148051, 148119], [54942, 59546], [99025, 104061], [154824, 155205], [104444, 111443], [59719, 61234], [48475, 49387], [148119, 149255], [15215, 15252], [15420, 15729], [149255, 154824]],
    module: 12,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.volume_params"), Bind::StorageRead),
        Binding::new(3, Source::GraphOfView("many_lights.volume"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(4, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
        Binding::new(5, Source::Graph("field.clipmap0"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(6, Source::Graph("field.clipmap1"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(7, Source::Graph("field.clipmap2"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(8, Source::Graph("field.clipmap3"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(9, Source::Graph("field.uniforms"), Bind::Uniform),
        Binding::new(10, Source::Graph("field.counters"), Bind::StorageReadWrite),
        Binding::new(64, Source::Given(8), sampled(FILTERED, TextureViewDimension::D2)),
        sampler(65, FilterMode::Linear, FilterMode::Linear, AddressMode::ClampToEdge),
        Binding::new(66, Source::GraphOfView("many_lights.volume_grid"), Bind::StorageReadWrite),
    ],
};

pub const VOLUME_GRID_MAPS: Kernel = Kernel {
    name: "many_lights.volume_grid_maps",
    label: "many_lights/volume_grid_maps/kernel",
    entry: "grid",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 45788], [142712, 147727], [14474, 14598], [147727, 148051], [54824, 54874], [148051, 148119], [54942, 59439], [111443, 136949], [155205, 155661], [137149, 137375], [139651, 142326], [59546, 61234], [48475, 49387], [148119, 149255], [15215, 15252], [15420, 15729], [149255, 151560], [155661, 158993]],
    module: 13,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.volume_params"), Bind::StorageRead),
        Binding::new(3, Source::GraphOfView("many_lights.volume"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(4, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
        Binding::new(5, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(6, Source::Graph("vsm.page_table"), Bind::StorageRead),
        Binding::new(7, Source::Graph("vsm.lists"), Bind::StorageRead),
        Binding::new(8, Source::Graph("vsm.items"), Bind::StorageRead),
        Binding::new(9, Source::Graph("vsm.static_pool"), sampled(TextureSampleType::Depth, TextureViewDimension::D2)),
        Binding::new(10, Source::Graph("vsm.composite_pool"), sampled(TextureSampleType::Depth, TextureViewDimension::D2)),
        Binding::new(11, Source::GraphOfView("many_lights.vsm_params"), Bind::Uniform),
        Binding::new(64, Source::Given(8), sampled(FILTERED, TextureViewDimension::D2)),
        sampler(65, FilterMode::Linear, FilterMode::Linear, AddressMode::ClampToEdge),
        Binding::new(66, Source::GraphOfView("many_lights.volume_grid"), Bind::StorageReadWrite),
    ],
};

pub const VOLUME_MAPS: Kernel = Kernel {
    name: "many_lights.volume_maps",
    label: "many_lights/volume_maps/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 45788], [142712, 147727], [14474, 14598], [147727, 148051], [54824, 54874], [148051, 148119], [54942, 59439], [111443, 136949], [155205, 155661], [137149, 137375], [139651, 142326], [59546, 61234], [48475, 49387], [148119, 149255], [15215, 15252], [15420, 15729], [149255, 151560], [155661, 158993]],
    module: 13,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.volume_params"), Bind::StorageRead),
        Binding::new(3, Source::GraphOfView("many_lights.volume"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(4, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
        Binding::new(5, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(6, Source::Graph("vsm.page_table"), Bind::StorageRead),
        Binding::new(7, Source::Graph("vsm.lists"), Bind::StorageRead),
        Binding::new(8, Source::Graph("vsm.items"), Bind::StorageRead),
        Binding::new(9, Source::Graph("vsm.static_pool"), sampled(TextureSampleType::Depth, TextureViewDimension::D2)),
        Binding::new(10, Source::Graph("vsm.composite_pool"), sampled(TextureSampleType::Depth, TextureViewDimension::D2)),
        Binding::new(11, Source::GraphOfView("many_lights.vsm_params"), Bind::Uniform),
        Binding::new(64, Source::Given(8), sampled(FILTERED, TextureViewDimension::D2)),
        sampler(65, FilterMode::Linear, FilterMode::Linear, AddressMode::ClampToEdge),
        Binding::new(66, Source::GraphOfView("many_lights.volume_grid"), Bind::StorageReadWrite),
    ],
};

pub const VOLUME_GRID_MAPS_FIELD: Kernel = Kernel {
    name: "many_lights.volume_grid_maps_field",
    label: "many_lights/volume_grid_maps_field/kernel",
    entry: "grid",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 45788], [142712, 147727], [14474, 14598], [147727, 148051], [54824, 54874], [148051, 148119], [54942, 59439], [111443, 136949], [155205, 155661], [137149, 137375], [139651, 142326], [99025, 104061], [158993, 159379], [104444, 111443], [59719, 61234], [48475, 49387], [148119, 149255], [15215, 15252], [15420, 15729], [149255, 151560], [155661, 158993]],
    module: 14,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.volume_params"), Bind::StorageRead),
        Binding::new(3, Source::GraphOfView("many_lights.volume"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(4, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
        Binding::new(5, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(6, Source::Graph("vsm.page_table"), Bind::StorageRead),
        Binding::new(7, Source::Graph("vsm.lists"), Bind::StorageRead),
        Binding::new(8, Source::Graph("vsm.items"), Bind::StorageRead),
        Binding::new(9, Source::Graph("vsm.static_pool"), sampled(TextureSampleType::Depth, TextureViewDimension::D2)),
        Binding::new(10, Source::Graph("vsm.composite_pool"), sampled(TextureSampleType::Depth, TextureViewDimension::D2)),
        Binding::new(11, Source::GraphOfView("many_lights.vsm_params"), Bind::Uniform),
        Binding::new(12, Source::Graph("field.clipmap0"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(13, Source::Graph("field.clipmap1"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(14, Source::Graph("field.clipmap2"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(15, Source::Graph("field.clipmap3"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(16, Source::Graph("field.uniforms"), Bind::Uniform),
        Binding::new(17, Source::Graph("field.counters"), Bind::StorageReadWrite),
        Binding::new(64, Source::Given(8), sampled(FILTERED, TextureViewDimension::D2)),
        sampler(65, FilterMode::Linear, FilterMode::Linear, AddressMode::ClampToEdge),
        Binding::new(66, Source::GraphOfView("many_lights.volume_grid"), Bind::StorageReadWrite),
    ],
};

pub const VOLUME_MAPS_FIELD: Kernel = Kernel {
    name: "many_lights.volume_maps_field",
    label: "many_lights/volume_maps_field/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 45788], [142712, 147727], [14474, 14598], [147727, 148051], [54824, 54874], [148051, 148119], [54942, 59439], [111443, 136949], [155205, 155661], [137149, 137375], [139651, 142326], [99025, 104061], [158993, 159379], [104444, 111443], [59719, 61234], [48475, 49387], [148119, 149255], [15215, 15252], [15420, 15729], [149255, 151560], [155661, 158993]],
    module: 14,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::Graph("many_lights.table"), Bind::StorageRead),
        Binding::new(2, Source::GraphOfView("many_lights.volume_params"), Bind::StorageRead),
        Binding::new(3, Source::GraphOfView("many_lights.volume"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(4, Source::GraphOfView("many_lights.depth_chain"), Bind::StorageRead),
        Binding::new(5, Source::Graph("vsm.maps"), Bind::StorageRead),
        Binding::new(6, Source::Graph("vsm.page_table"), Bind::StorageRead),
        Binding::new(7, Source::Graph("vsm.lists"), Bind::StorageRead),
        Binding::new(8, Source::Graph("vsm.items"), Bind::StorageRead),
        Binding::new(9, Source::Graph("vsm.static_pool"), sampled(TextureSampleType::Depth, TextureViewDimension::D2)),
        Binding::new(10, Source::Graph("vsm.composite_pool"), sampled(TextureSampleType::Depth, TextureViewDimension::D2)),
        Binding::new(11, Source::GraphOfView("many_lights.vsm_params"), Bind::Uniform),
        Binding::new(12, Source::Graph("field.clipmap0"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(13, Source::Graph("field.clipmap1"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(14, Source::Graph("field.clipmap2"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(15, Source::Graph("field.clipmap3"), sampled(LOADED, TextureViewDimension::D3)),
        Binding::new(16, Source::Graph("field.uniforms"), Bind::Uniform),
        Binding::new(17, Source::Graph("field.counters"), Bind::StorageReadWrite),
        Binding::new(64, Source::Given(8), sampled(FILTERED, TextureViewDimension::D2)),
        sampler(65, FilterMode::Linear, FilterMode::Linear, AddressMode::ClampToEdge),
        Binding::new(66, Source::GraphOfView("many_lights.volume_grid"), Bind::StorageReadWrite),
    ],
};

pub const DENOISE_HIGH_TEMPORAL: Kernel = Kernel {
    name: "many_lights.denoise_high_temporal",
    label: "many_lights/denoise_high_temporal/kernel",
    entry: "temporal",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 38980], [73582, 80104], [65675, 67483], [14474, 14533], [80104, 80444], [14877, 14952], [80444, 80894], [159379, 159400], [46496, 48475], [80914, 99025]],
    module: 15,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::GraphOfView("many_lights.raw_lighting"), Bind::StorageRead),
        Binding::new(2, Source::Before("many_lights.history"), Bind::StorageRead),
        Binding::new(3, Source::GraphOfView("many_lights.history"), Bind::StorageWrite),
        Binding::new(4, Source::Before("many_lights.history_geometry"), Bind::StorageRead),
        Binding::new(5, Source::GraphOfView("many_lights.history_geometry"), Bind::StorageWrite),
        Binding::new(6, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(7, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(8, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(9, Source::GraphOfView("gbuffer.reflectivity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(10, Source::GraphOfView("gbuffer.velocity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(11, Source::GraphOfView("many_lights.diffuse"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(12, Source::GraphOfView("many_lights.specular"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(13, Source::Graph("many_lights.changes"), Bind::StorageRead),
    ],
};

pub const DENOISE_HIGH_SPATIAL: Kernel = Kernel {
    name: "many_lights.denoise_high_spatial",
    label: "many_lights/denoise_high_spatial/kernel",
    entry: "spatial",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[2828, 12042], [0, 800], [12042, 14474], [23598, 38980], [73582, 80104], [65675, 67483], [14474, 14533], [80104, 80444], [14877, 14952], [80444, 80894], [159379, 159400], [46496, 48475], [80914, 99025]],
    module: 15,
    bindings: &[
        Binding::new(0, Source::GraphOfView("many_lights.params"), Bind::StorageRead),
        Binding::new(1, Source::GraphOfView("many_lights.raw_lighting"), Bind::StorageRead),
        Binding::new(2, Source::Before("many_lights.history"), Bind::StorageRead),
        Binding::new(3, Source::GraphOfView("many_lights.history"), Bind::StorageWrite),
        Binding::new(4, Source::Before("many_lights.history_geometry"), Bind::StorageRead),
        Binding::new(5, Source::GraphOfView("many_lights.history_geometry"), Bind::StorageWrite),
        Binding::new(6, Source::GraphOfView("many_lights.counters"), Bind::StorageReadWrite),
        Binding::new(7, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(8, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(9, Source::GraphOfView("gbuffer.reflectivity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(10, Source::GraphOfView("gbuffer.velocity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(11, Source::GraphOfView("many_lights.diffuse"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(12, Source::GraphOfView("many_lights.specular"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(13, Source::Graph("many_lights.changes"), Bind::StorageRead),
    ],
};

/// Every kernel above, in the order the recorded frames first ran them.
pub const KERNELS: &[Kernel] = &[DEPTH_CHAIN, DEPTH_CHAIN_REDUCE1, DEPTH_CHAIN_REDUCE2, DEPTH_CHAIN_REDUCE3, DEPTH_CHAIN_REDUCE4, DEPTH_CHAIN_REDUCE5, GRID_COARSE, GRID_GRID0, GRID_GRID1, GRID_GRID2, GRID_GRID3, GRID_LISTS, SAMPLING, TRACE, SHADE, DENOISE_LOW_TEMPORAL, DENOISE_LOW_SPATIAL, TRACE_FIELD, VSM_REQUESTS, TRACE_MAPS, TRACE_MAPS_FIELD, DENOISE_MEDIUM_TEMPORAL, DENOISE_MEDIUM_SPATIAL, VOLUME_GRID, VOLUME, VOLUME_GRID_FIELD, VOLUME_FIELD, VOLUME_GRID_MAPS, VOLUME_MAPS, VOLUME_GRID_MAPS_FIELD, VOLUME_MAPS_FIELD, DENOISE_HIGH_TEMPORAL, DENOISE_HIGH_SPATIAL];

/// The kernels the fullest recorded frame of one camera ran (quality high, with maps and field), by their place in [`KERNELS`], a list a compute pass.
pub const ORDER: &[&[u8]] = &[
    &[0, 1, 2, 3, 4, 5],
    &[6, 7, 8, 9, 10, 11],
    &[12],
    &[18],
    &[20],
    &[14],
    &[31, 32],
    &[29, 30],
];

const DATA_BLUE_NOISE: &[u32] = &[
    2439, 904, 3369, 49, 1298, 3998, 1886, 2326, 3855, 799, 2457, 350, 2239, 1861, 3704, 496,
    1219, 91, 1664, 2873, 837, 1520, 1835, 2642, 1373, 203, 2903, 1523, 3866, 610, 2169, 3764,
    2622, 3629, 131, 1561, 3986, 1866, 3418, 2079, 1110, 3171, 749, 3456, 1516, 628, 3532, 1398,
    3316, 2684, 3716, 275, 1827, 1437, 735, 429, 1294, 2207, 2619, 959, 2027, 2701, 1724, 312,
    3266, 1894, 3916, 2575, 3107, 599, 2739, 1032, 411, 2060, 1589, 4000, 1239, 3200, 801, 2362,
    3084, 2096, 3539, 1153, 2282, 3417, 3717, 935, 3897, 2232, 1930, 1048, 50, 2759, 3269, 290,
    1094, 1737, 3127, 951, 2504, 446, 798, 3713, 271, 2547, 1332, 2829, 4010, 2424, 1138, 2189,
    842, 1906, 573, 3253, 955, 2548, 3038, 3865, 2750, 143, 3610, 1475, 521, 3465, 1356, 2842,
    598, 1497, 272, 1136, 2110, 1719, 3614, 1430, 3154, 3662, 2890, 949, 2618, 186, 2904, 1695,
    4077, 932, 370, 3769, 2724, 8, 2082, 406, 3029, 695, 3643, 3109, 2389, 1226, 1612, 784,
    3899, 2784, 558, 2132, 3671, 3010, 1348, 2754, 1624, 3836, 1985, 121, 912, 1802, 3158, 7,
    2998, 4092, 1292, 2807, 3819, 99, 2262, 1602, 3231, 796, 1851, 3283, 2325, 196, 4034, 2182,
    3638, 3007, 2342, 3786, 476, 3318, 127, 2485, 1850, 662, 86, 3413, 1504, 3832, 2022, 330,
    1337, 2544, 2999, 1828, 678, 1307, 3135, 1647, 2516, 1276, 1727, 479, 3992, 2069, 3549, 2456,
    1950, 1433, 3447, 1217, 282, 1742, 2197, 3272, 960, 544, 3528, 2305, 3338, 466, 3759, 2603,
    1588, 310, 2399, 2061, 1530, 3554, 1083, 519, 2056, 1213, 3763, 2554, 1103, 2954, 787, 1197,
    352, 1847, 928, 3464, 1604, 2881, 892, 4065, 1159, 2753, 2330, 1951, 545, 2442, 1091, 3477,
    3227, 612, 2214, 1464, 3966, 2605, 3474, 1071, 4052, 115, 3424, 2625, 927, 247, 2927, 506,
    3284, 81, 2287, 4068, 2672, 675, 3503, 31, 2462, 2976, 1733, 1187, 2926, 1471, 2023, 646,
    3655, 1059, 3478, 757, 453, 1925, 3302, 2651, 4056, 2940, 339, 652, 1776, 3411, 2036, 2628,
    3238, 1340, 2770, 649, 2511, 1274, 2246, 306, 3482, 1611, 3925, 1210, 3170, 3669, 750, 2740,
    1600, 3821, 221, 3167, 968, 305, 2191, 568, 1956, 2886, 2201, 1485, 3225, 1839, 1345, 3947,
    1058, 3002, 768, 1817, 3173, 1039, 3825, 1263, 2038, 4042, 743, 302, 2646, 3928, 996, 2354,
    2910, 1754, 3103, 2564, 3964, 2915, 818, 1385, 24, 2309, 1638, 3157, 3938, 106, 1531, 3827,
    2404, 16, 4018, 2083, 238, 3735, 3255, 1984, 3056, 407, 825, 2950, 317, 1764, 2138, 103,
    2350, 858, 1923, 3577, 2413, 1732, 3681, 2758, 874, 3773, 1122, 626, 3818, 2768, 813, 2225,
    1586, 2616, 3774, 1393, 173, 2397, 1670, 2727, 444, 1478, 3196, 3707, 1865, 174, 3431, 1375,
    396, 2194, 89, 1185, 1484, 256, 2416, 3526, 1903, 3356, 852, 1240, 2728, 2286, 1004, 561,
    3687, 1714, 3186, 1024, 2997, 1746, 499, 1422, 992, 2649, 2130, 3555, 1462, 2826, 3985, 1315,
    3533, 2953, 1170, 2658, 600, 1334, 3071, 197, 1580, 3301, 289, 2480, 2052, 23, 3633, 3346,
    236, 2064, 489, 3359, 2002, 2990, 585, 3281, 3589, 979, 2444, 2176, 1316, 812, 2507, 3187,
    4009, 944, 3751, 3271, 2114, 3678, 1766, 1073, 565, 2845, 3817, 2048, 438, 3580, 3089, 1987,
    1172, 742, 2584, 1492, 3884, 791, 2799, 3688, 2299, 3880, 1706, 26, 2519, 644, 1001, 3105,
    449, 1684, 4044, 47, 3305, 2104, 3952, 1171, 2384, 1846, 2945, 3485, 1228, 1693, 2518, 645,
    2853, 3677, 1214, 2496, 807, 3946, 1173, 2158, 177, 1738, 2836, 356, 3496, 2989, 1980, 617,
    1567, 2671, 1864, 682, 2811, 507, 3023, 3940, 2562, 1432, 217, 2460, 1682, 790, 1449, 2778,
    385, 2274, 3606, 169, 1959, 2358, 1182, 3364, 212, 671, 3292, 1291, 3805, 2231, 3371, 1879,
    2510, 707, 2224, 1508, 2855, 833, 459, 2612, 3552, 726, 1382, 481, 4082, 948, 3039, 1419,
    1869, 911, 2967, 1652, 3466, 324, 1515, 2597, 3870, 3083, 630, 1132, 3997, 1662, 75, 3640,
    2303, 359, 3513, 1355, 2482, 982, 1577, 124, 2150, 3642, 1029, 3426, 2891, 4085, 134, 3400,
    3838, 1363, 2823, 574, 3454, 2662, 334, 1893, 1535, 2898, 2068, 1019, 3045, 343, 1486, 137,
    3752, 2803, 3390, 1030, 3810, 1717, 3412, 1967, 69, 3736, 2271, 2665, 3195, 2213, 397, 3848,
    2435, 410, 3984, 51, 2193, 2775, 3624, 829, 1940, 1330, 3362, 2075, 2558, 891, 2767, 1260,
    3151, 1067, 2992, 142, 4060, 2044, 3461, 3184, 824, 1729, 3050, 640, 1286, 2179, 2530, 1805,
    3124, 2009, 967, 3168, 1458, 737, 4057, 3014, 918, 2540, 3959, 470, 1826, 2644, 3620, 2099,
    888, 1353, 391, 1995, 260, 2352, 1290, 2790, 1018, 3088, 1659, 880, 205, 1800, 3518, 1101,
    3291, 2107, 1384, 3208, 1063, 1799, 3141, 426, 2388, 36, 3705, 1598, 246, 3228, 3737, 2135,
    717, 3843, 1957, 1529, 2872, 421, 1261, 2655, 473, 2365, 3863, 1982, 373, 3304, 1011, 589,
    2437, 61, 3976, 2233, 1807, 3660, 1277, 2121, 3559, 117, 1371, 2364, 3469, 676, 1144, 2974,
    2345, 3907, 3066, 2594, 3676, 3137, 660, 4032, 1518, 420, 3834, 2088, 3391, 1372, 2765, 140,
    1701, 2679, 752, 3754, 2472, 596, 1374, 4080, 1096, 3026, 2680, 681, 2297, 1465, 443, 1794,
    2657, 309, 2441, 3480, 862, 2356, 3811, 1873, 3544, 1209, 158, 2783, 1467, 3912, 2859, 1573,
    830, 3494, 1212, 445, 2978, 159, 2463, 502, 3188, 1795, 3695, 859, 3166, 1603, 4086, 376,
    1534, 629, 1777, 1208, 828, 1615, 167, 3317, 2159, 2687, 1176, 2982, 668, 3957, 2306, 851,
    3571, 505, 2902, 1935, 213, 3556, 2714, 2005, 3407, 1710, 902, 3955, 2929, 3488, 973, 4003,
    1401, 3265, 1143, 500, 1775, 3054, 55, 1002, 2931, 1618, 2473, 3588, 720, 2093, 254, 3747,
    1895, 2693, 1649, 2406, 3366, 986, 2834, 1623, 816, 2595, 318, 2108, 2763, 78, 1992, 3299,
    2688, 3557, 98, 3279, 2175, 2914, 2514, 1824, 810, 3483, 102, 1881, 2541, 383, 3119, 1236,
    2164, 4033, 1454, 1023, 3104, 1607, 861, 300, 2531, 455, 2153, 1302, 315, 1946, 2733, 2267,
    20, 2883, 3723, 2234, 3965, 1357, 3375, 2131, 597, 4047, 887, 3214, 1731, 2645, 1113, 3082,
    357, 3218, 618, 3767, 1439, 2000, 3909, 3434, 1247, 4011, 3019, 1452, 1074, 3780, 2423, 1259,
    781, 1928, 2470, 3988, 423, 3724, 1064, 526, 3908, 2316, 1466, 3711, 980, 1601, 3628, 1857,
    2604, 68, 3332, 2360, 3854, 2109, 2988, 3626, 1482, 3841, 3152, 2602, 3360, 1152, 532, 3592,
    869, 1555, 1913, 723, 2659, 322, 1690, 2524, 3165, 332, 2219, 1280, 19, 3453, 2301, 1421,
    3622, 2081, 1095, 2797, 297, 713, 2244, 5, 1844, 581, 2310, 3537, 435, 1782, 2918, 287,
    3882, 3024, 1346, 981, 2026, 1443, 3452, 2832, 1279, 3078, 487, 3278, 2117, 2942, 245, 658,
    3172, 961, 1760, 404, 670, 1269, 96, 2307, 1051, 615, 1858, 87, 1627, 3917, 3077, 1709,
    2589, 3396, 366, 3033, 1105, 3584, 811, 3753, 1436, 2742, 1841, 3653, 2995, 559, 3980, 779,
    2481, 85, 4070, 1829, 3545, 3106, 1147, 2505, 3210, 2774, 920, 1975, 3156, 701, 3581, 1003,
    2279, 1679, 553, 2696, 3174, 38, 2403, 1920, 216, 1718, 2661, 763, 4063, 1297, 2410, 3846,
    1479, 2824, 3776, 2552, 3491, 2766, 3994, 1687, 3367, 2699, 3691, 990, 2452, 690, 2076, 175,
    1201, 4087, 2144, 1446, 3236, 2268, 1907, 108, 1087, 3900, 696, 2418, 1027, 1993, 1643, 2928,
    3368, 1594, 2369, 805, 2583, 1506, 3844, 394, 3701, 1381, 211, 3891, 1571, 2601, 2124, 1447,
    3395, 138, 3541, 3813, 772, 1637, 4041, 890, 3307, 3826, 1166, 1943, 15, 2779, 914, 3377,
    1962, 284, 2171, 1092, 1512, 1921, 893, 3060, 351, 1350, 2183, 3006, 3525, 1305, 2756, 3765,
    2378, 619, 2777, 208, 3903, 572, 2919, 3433, 2089, 3011, 255, 1526, 3822, 2776, 231, 1232,
    939, 508, 3197, 1301, 163, 2905, 1942, 821, 1702, 2186, 3374, 2850, 1216, 44, 4019, 490,
    3117, 2419, 1837, 1235, 2116, 3000, 482, 2635, 2167, 329, 2395, 3049, 3535, 1665, 2261, 501,
    1189, 3656, 746, 3025, 147, 3337, 569, 2488, 2010, 3853, 789, 424, 1821, 259, 3212, 849,
    1859, 3312, 1041, 1814, 2508, 1595, 1283, 2567, 841, 1692, 3534, 2598, 469, 3294, 2257, 3779,
    1973, 2632, 3881, 2188, 3449, 587, 2348, 3505, 2708, 1079, 529, 2368, 771, 3319, 1747, 2700,
    1142, 744, 2857, 340, 2569, 3443, 1400, 3574, 1082, 1578, 3708, 580, 1369, 369, 3934, 2909,
    2570, 3207, 1728, 4045, 2715, 2251, 3783, 1255, 6, 3293, 1620, 2716, 3954, 2263, 1503, 3569,
    387, 1391, 2949, 3725, 883, 3561, 185, 4016, 483, 3267, 2196, 1319, 921, 1810, 702, 2877,
    3661, 1481, 333, 1796, 1025, 3973, 1258, 3022, 94, 4064, 1592, 3618, 2042, 2938, 936, 2218,
    3703, 1527, 3996, 3247, 1037, 144, 1891, 664, 2854, 3203, 857, 2706, 2105, 3334, 1842, 834,
    1418, 210, 2357, 1300, 409, 1054, 1744, 3522, 2608, 934, 2341, 3193, 590, 1047, 2985, 2572,
    2040, 3890, 107, 2115, 510, 3048, 1896, 2302, 2792, 1126, 46, 3646, 2698, 4046, 1411, 170,
    1129, 3070, 738, 2749, 3176, 1593, 388, 1883, 783, 2451, 3114, 279, 1414, 3842, 381, 3467,
    215, 2004, 562, 2292, 1685, 3733, 2436, 3936, 2073, 110, 1781, 4007, 1109, 3005, 100, 3771,
    2059, 3597, 625, 3430, 2037, 3185, 731, 2922, 1470, 4071, 242, 1218, 2067, 3700, 73, 736,
    1133, 2703, 1560, 3381, 2428, 1215, 3326, 940, 1551, 3801, 1849, 2957, 349, 2094, 3415, 2465,
    1914, 3463, 2379, 3798, 35, 2281, 2664, 3250, 3682, 1146, 1818, 2744, 634, 2526, 1190, 1629,
    3074, 2631, 1325, 3542, 832, 2969, 1242, 341, 1450, 3507, 2538, 414, 2238, 760, 1568, 2427,
    3115, 974, 2818, 1631, 2617, 3935, 270, 2155, 537, 1860, 3603, 2816, 1524, 3309, 1798, 4020,
    2272, 3504, 579, 1013, 2813, 1653, 355, 3596, 624, 3079, 2461, 766, 1584, 1038, 3018, 627,
    1572, 239, 905, 1390, 1937, 691, 3489, 1351, 2190, 198, 3883, 923, 3548, 1931, 3264, 2333,
    808, 3872, 12, 3123, 2049, 457, 2691, 3315, 2336, 989, 3058, 1314, 3579, 2634, 3423, 1168,
    399, 1812, 3877, 164, 881, 1249, 2469, 3408, 1036, 3072, 2270, 754, 338, 2382, 2746, 1295,
    313, 3102, 1908, 3659, 228, 3845, 2255, 2681, 1990, 165, 1272, 3893, 3201, 2318, 84, 3951,
    2937, 3625, 2136, 3343, 2871, 3943, 1008, 477, 1666, 2966, 2290, 3153, 1540, 113, 4050, 478,
    2913, 1809, 1112, 2479, 1517, 4059, 753, 1811, 3807, 604, 1700, 3860, 166, 1929, 577, 4093,
    2743, 2200, 1394, 3514, 2994, 1955, 1591, 3693, 2702, 189, 1639, 3386, 3861, 995, 543, 3206,
    1650, 844, 2561, 1377, 2078, 2951, 820, 1399, 4078, 3357, 2230, 471, 1822, 3664, 1354, 2581,
    1022, 419, 2517, 1206, 278, 1763, 2431, 2787, 3789, 718, 1265, 437, 2085, 2719, 1065, 1463,
    2119, 3405, 684, 3740, 319, 3222, 1123, 2177, 77, 2900, 2425, 899, 3251, 1392, 2972, 1625,
    27, 3274, 715, 2411, 511, 3296, 63, 764, 1405, 3942, 1111, 2018, 2981, 1423, 3572, 2047,
    3815, 2923, 34, 4008, 622, 1157, 3295, 293, 1698, 1044, 2831, 3530, 926, 2734, 709, 2045,
    3282, 1704, 4095, 623, 3145, 1427, 3551, 114, 1941, 3376, 2599, 3932, 3486, 656, 3093, 3615,
    241, 2656, 1362, 2887, 2276, 1667, 2822, 3657, 1429, 3414, 2011, 467, 2711, 2210, 952, 3492,
    2522, 1106, 3743, 2062, 1202, 4039, 2566, 2092, 3132, 2412, 405, 2641, 58, 1823, 2533, 258,
    1084, 2237, 1510, 3120, 2443, 3484, 1889, 2593, 3055, 697, 2024, 223, 1528, 3147, 303, 3797,
    2338, 775, 2760, 1981, 3760, 2260, 823, 3092, 1045, 1505, 234, 1808, 1167, 2448, 1668, 2298,
    943, 3975, 1966, 104, 3578, 897, 474, 2454, 325, 1178, 4026, 1579, 3634, 222, 3871, 2025,
    494, 1739, 2930, 252, 2764, 1696, 971, 3732, 428, 1740, 3599, 3277, 916, 4053, 728, 3438,
    2780, 560, 3519, 965, 1680, 160, 3911, 548, 2248, 3778, 1327, 2490, 3999, 2198, 1773, 1253,
    42, 1548, 3501, 190, 1005, 2660, 432, 2103, 4049, 2376, 3139, 838, 2893, 48, 3784, 516,
    3242, 1617, 632, 3155, 1225, 2086, 3937, 3276, 1899, 3099, 698, 2851, 1121, 2487, 758, 1341,
    3160, 3981, 786, 1416, 3611, 582, 3213, 1336, 2820, 732, 1273, 2178, 1550, 2870, 2334, 1243,
    1691, 3927, 2006, 345, 2841, 2202, 1238, 1539, 3240, 3, 3457, 2963, 1089, 593, 3583, 2876,
    3879, 3131, 2445, 1326, 3036, 1722, 3635, 1278, 2796, 540, 3727, 2156, 3331, 1299, 1938, 2710,
    1204, 2212, 3679, 2525, 1707, 2689, 679, 1541, 999, 2615, 2147, 348, 3446, 1790, 3310, 2683,
    180, 2145, 2464, 3385, 1815, 2359, 277, 1910, 2280, 3972, 3032, 493, 3738, 295, 1912, 3189,
    97, 2506, 1338, 3244, 3755, 667, 3527, 2798, 991, 1900, 751, 1658, 265, 3259, 2551, 945,
    2072, 1078, 539, 1926, 3979, 699, 3290, 11, 1853, 969, 1424, 320, 2546, 4022, 794, 3511,
    171, 2925, 389, 845, 3397, 218, 2962, 3794, 43, 3619, 1678, 3913, 1438, 2331, 542, 3726,
    1597, 1137, 3091, 56, 941, 3795, 2879, 3543, 1049, 214, 1848, 2591, 1072, 3329, 655, 3788,
    1006, 3003, 602, 2313, 1139, 1872, 2500, 347, 4036, 2300, 2723, 3799, 2393, 1932, 1407, 360,
    3432, 1608, 3777, 2812, 292, 2296, 1543, 2559, 3793, 2959, 3502, 2013, 575, 1613, 3073, 2328,
    1415, 3837, 1996, 1155, 4083, 2235, 1335, 1988, 2381, 586, 3230, 925, 116, 3081, 1055, 1917,
    2869, 611, 3920, 1960, 2677, 1267, 631, 1557, 2529, 3229, 782, 3567, 1640, 2254, 1328, 2637,
    2095, 3531, 1748, 3960, 118, 2987, 871, 1619, 3138, 1352, 497, 1198, 3421, 780, 4043, 2747,
    2252, 128, 2521, 840, 3383, 1156, 3001, 803, 2211, 220, 1725, 2745, 3665, 1119, 274, 1834,
    665, 3256, 2450, 1521, 2837, 456, 3183, 1066, 3473, 2844, 1282, 2434, 2772, 2053, 4062, 273,
    3462, 2229, 1442, 395, 3288, 2162, 4075, 120, 3442, 2106, 1376, 2849, 13, 3888, 2936, 261,
    1500, 433, 931, 2752, 1459, 3349, 3698, 2111, 152, 3601, 2889, 2165, 95, 3020, 1749, 571,
    3059, 1180, 3199, 1762, 2098, 3621, 498, 3939, 1329, 3344, 1080, 762, 2346, 3285, 2808, 3948,
    2600, 997, 22, 3709, 703, 1770, 3631, 761, 1587, 237, 1884, 3720, 463, 3521, 1472, 778,
    2582, 957, 2941, 3652, 1636, 804, 3004, 1784, 978, 400, 3956, 2367, 621, 1974, 873, 3303,
    4088, 2523, 3144, 2012, 408, 2385, 570, 1162, 2556, 1788, 953, 3933, 1490, 2571, 1000, 3648,
    1976, 721, 3696, 1403, 183, 2673, 1633, 2001, 375, 2475, 3064, 3991, 71, 1387, 2080, 441,
    1641, 3562, 1939, 3125, 2180, 2722, 136, 2537, 3889, 2253, 3126, 819, 1654, 1124, 2324, 3248,
    1674, 3831, 130, 1117, 2610, 451, 2285, 3658, 2670, 3043, 1086, 1736, 3194, 3594, 1205, 2347,
    1769, 727, 3582, 1151, 3858, 1765, 2735, 3982, 3191, 647, 3458, 422, 1999, 3313, 276, 1361,
    3967, 2643, 413, 2363, 4066, 947, 3205, 2805, 3479, 1581, 520, 2140, 1671, 3734, 907, 3097,
    1251, 2858, 547, 1311, 964, 3971, 1410, 2035, 3306, 1140, 382, 4001, 2502, 3361, 4, 2819,
    488, 2031, 2414, 3517, 1831, 3867, 1181, 1469, 657, 1997, 3714, 235, 2578, 1542, 392, 2827,
    194, 1342, 2256, 39, 3028, 795, 1388, 233, 2046, 1563, 2353, 2791, 1161, 3746, 2320, 2875,
    28, 1605, 3429, 2907, 616, 2163, 1229, 60, 864, 3874, 1184, 2882, 3445, 555, 2377, 3392,
    204, 2221, 3761, 2640, 3404, 401, 3075, 886, 538, 2856, 1488, 1994, 2944, 638, 1875, 3968,
    1160, 3076, 1496, 692, 3211, 244, 2833, 3401, 79, 2495, 3308, 1358, 724, 2979, 3770, 2028,
    3416, 3833, 2895, 1569, 3427, 2311, 3570, 2861, 1028, 3830, 54, 3128, 1708, 541, 835, 1820,
    1130, 2208, 876, 1310, 1756, 3350, 2520, 3663, 1843, 2240, 2609, 182, 1934, 1296, 2729, 1753,
    3918, 860, 1806, 105, 1533, 1916, 2429, 3565, 1715, 3791, 2626, 188, 1033, 3587, 1440, 2226,
    756, 3420, 327, 2757, 2143, 919, 2401, 1867, 3963, 1621, 884, 2245, 4031, 1779, 1069, 601,
    2585, 950, 458, 2071, 1017, 393, 1854, 686, 3246, 2607, 1404, 889, 4090, 2652, 3524, 3180,
    3721, 2580, 3915, 3087, 149, 3847, 515, 1487, 3053, 636, 3718, 966, 3148, 4013, 776, 364,
    2509, 1207, 3260, 2288, 3875, 725, 2815, 1262, 57, 2289, 3436, 1313, 3142, 2415, 377, 3757,
    2629, 1320, 3712, 1713, 4030, 1402, 3067, 462, 1075, 2955, 374, 2725, 3365, 172, 2433, 3177,
    1610, 1918, 3287, 2713, 4023, 2512, 3739, 1519, 2157, 517, 3591, 1924, 314, 2123, 1460, 442,
    1964, 654, 308, 1905, 2477, 1060, 2029, 2732, 232, 1309, 3336, 1574, 436, 2205, 3575, 1468,
    2916, 3644, 613, 3015, 1098, 3324, 307, 4035, 1887, 956, 576, 2120, 3904, 836, 1688, 3013,
    122, 1911, 2383, 1040, 40, 3481, 677, 3768, 2220, 3566, 1944, 1211, 584, 2077, 3686, 1268,
    90, 3924, 683, 1408, 251, 1248, 3061, 119, 3444, 1102, 2321, 2843, 3320, 1174, 2420, 2932,
    3353, 1544, 2825, 3550, 1428, 3163, 712, 3428, 4048, 2372, 1958, 2896, 2492, 1131, 3052, 1949,
    179, 2127, 1672, 253, 2624, 2063, 1502, 2400, 3169, 3730, 2906, 1564, 243, 2694, 3448, 2101,
    909, 3355, 535, 3118, 2513, 2030, 1642, 2669, 1331, 201, 3143, 3792, 1507, 2943, 839, 2736,
    3451, 2335, 2996, 1759, 3406, 2174, 898, 2795, 1741, 3989, 193, 1525, 705, 3824, 146, 906,
    3953, 1163, 2319, 855, 417, 3800, 2250, 1538, 1099, 480, 817, 3849, 67, 1761, 607, 3398,
    984, 4079, 2810, 1380, 3749, 903, 3510, 650, 1158, 337, 2515, 3341, 1965, 1107, 514, 1347,
    3977, 2835, 1244, 3876, 777, 2952, 301, 3351, 809, 1755, 2499, 946, 2293, 3969, 416, 1991,
    1499, 316, 929, 3719, 2471, 606, 3910, 1379, 2549, 734, 3085, 3668, 1840, 2705, 3159, 1703,
    2555, 83, 3690, 2964, 1721, 2678, 37, 1876, 3133, 2755, 3547, 1378, 3216, 2695, 3806, 2317,
    1322, 2468, 802, 3224, 1833, 379, 2553, 3041, 2134, 1783, 1288, 759, 4084, 2956, 3598, 2398,
    1645, 328, 2222, 1838, 1483, 3745, 1183, 2278, 4081, 2852, 528, 3389, 25, 1726, 3257, 1135,
    3639, 2142, 2840, 1200, 33, 3237, 1961, 353, 3323, 2033, 1250, 2432, 439, 1365, 2185, 564,
    3037, 1978, 614, 2126, 1281, 3470, 922, 3921, 2497, 195, 1797, 2181, 336, 930, 1549, 412,
    3122, 0, 3586, 546, 2277, 3987, 1644, 123, 3892, 2788, 3670, 29, 1426, 2192, 202, 3234,
    729, 2614, 3612, 184, 3333, 509, 2751, 1880, 129, 1474, 3722, 2007, 1287, 2800, 2394, 708,
    2620, 513, 4076, 1897, 1546, 2897, 1085, 2392, 3608, 263, 2933, 976, 3382, 4028, 1043, 3538,
    1522, 1234, 3311, 4074, 288, 3027, 2343, 550, 1395, 3348, 1053, 4005, 2440, 3499, 2917, 2070,
    3859, 1596, 1968, 2741, 1031, 2901, 1317, 3422, 993, 578, 2269, 3209, 1735, 2638, 970, 1901,
    3840, 1177, 3161, 896, 2491, 2090, 958, 3609, 3178, 1097, 2366, 3030, 773, 3516, 280, 3869,
    1694, 3314, 827, 2501, 3520, 680, 3787, 1661, 856, 1495, 3850, 2265, 10, 2588, 1892, 299,
    3896, 2467, 901, 1606, 2611, 1125, 1752, 3673, 2058, 748, 3017, 452, 1271, 1902, 674, 1141,
    2536, 865, 3330, 1285, 323, 3667, 694, 2032, 2630, 1501, 3540, 1056, 2888, 635, 3694, 1397,
    2848, 522, 2043, 1681, 3012, 3930, 1431, 380, 2543, 669, 1804, 311, 4012, 1562, 2041, 1222,
    2958, 161, 1441, 3113, 335, 2102, 2577, 448, 3101, 2718, 1945, 661, 1669, 3262, 797, 2830,
    530, 3116, 156, 2184, 3785, 730, 3198, 230, 2809, 3809, 1699, 2627, 3607, 3226, 125, 3697,
    3047, 248, 3961, 2215, 3175, 1813, 2390, 3298, 257, 3063, 386, 1870, 3802, 285, 3108, 2242,
    133, 2458, 4037, 1303, 9, 710, 3425, 2878, 1657, 3919, 3327, 2712, 1046, 2476, 3130, 894,
    2322, 3689, 2020, 988, 3944, 1246, 3409, 1845, 4055, 148, 1128, 3715, 2991, 1275, 3630, 2249,
    1093, 1878, 3604, 2782, 460, 1979, 3558, 1536, 2323, 1221, 64, 2139, 879, 1599, 2374, 1344,
    2128, 1792, 609, 2592, 1498, 80, 3906, 1179, 1675, 4029, 2160, 769, 2391, 1553, 1081, 3546,
    1774, 3321, 822, 3523, 2802, 2327, 1862, 1020, 2243, 88, 1312, 2161, 531, 3441, 65, 3804,
    1801, 461, 2867, 2430, 1632, 74, 2785, 975, 1389, 2355, 3300, 2527, 495, 2074, 240, 1630,
    3816, 2534, 693, 1165, 3134, 1360, 2459, 868, 536, 3487, 2970, 3905, 492, 2892, 4061, 403,
    2731, 3616, 1194, 3476, 938, 2762, 594, 2885, 877, 2586, 1321, 3273, 2804, 3949, 2051, 563,
    2968, 1241, 321, 2100, 1545, 3748, 286, 3252, 3654, 882, 3009, 3782, 1888, 1480, 2806, 666,
    2653, 1270, 3378, 643, 3636, 2217, 3270, 533, 3585, 2014, 354, 1609, 954, 4004, 2748, 3182,
    111, 1456, 3439, 1771, 3878, 18, 2980, 4051, 2707, 1874, 1035, 1489, 2528, 1927, 1050, 3192,
    815, 1554, 2983, 368, 1977, 3744, 2173, 3402, 1852, 145, 3685, 503, 1203, 207, 2685, 908,
    3699, 1616, 2539, 3235, 551, 1149, 2668, 1396, 567, 2621, 1635, 250, 3553, 847, 2227, 3221,
    1566, 3926, 150, 1904, 2960, 866, 1491, 2535, 2986, 826, 3868, 2862, 3460, 1366, 2351, 848,
    1972, 3016, 2315, 342, 2650, 2149, 1062, 1743, 199, 2228, 3110, 704, 3729, 141, 3509, 1768,
    2295, 41, 3993, 2387, 3275, 1628, 1220, 425, 3828, 2304, 2973, 2015, 3512, 1758, 3179, 2259,
    72, 2817, 3856, 987, 2402, 4006, 2066, 3040, 1819, 3901, 1090, 2408, 2899, 1237, 4040, 219,
    998, 2133, 2557, 1164, 3814, 398, 1856, 3983, 181, 1720, 1199, 2258, 53, 1832, 524, 3384,
    3931, 1009, 620, 3672, 1582, 755, 3164, 3459, 1308, 3812, 367, 3340, 2312, 1254, 2623, 566,
    3750, 2839, 1863, 1116, 740, 132, 2447, 3094, 1413, 716, 1590, 994, 2596, 689, 1455, 4072,
    1186, 1971, 365, 1778, 2961, 225, 800, 3515, 154, 2154, 3373, 651, 1952, 415, 2532, 1673,
    3680, 2912, 792, 3322, 1425, 2373, 3440, 1104, 2129, 3347, 2666, 685, 3090, 3692, 2590, 1224,
    326, 2199, 2789, 3280, 1196, 3929, 434, 2337, 653, 2847, 1558, 1983, 853, 3008, 1547, 3358,
    983, 1386, 468, 2692, 3495, 2863, 4069, 972, 2674, 3286, 3623, 21, 3857, 2084, 3379, 485,
    2466, 3490, 770, 3651, 1367, 3388, 1730, 1192, 2493, 464, 2984, 1494, 3829, 3042, 3345, 2017,
    491, 3468, 267, 1786, 2761, 135, 3062, 722, 2486, 504, 3808, 1409, 2039, 910, 1585, 2921,
    3637, 1324, 1734, 101, 2409, 1919, 2738, 1477, 3647, 962, 2587, 4025, 291, 3650, 2148, 191,
    1953, 3239, 3864, 2168, 1689, 1293, 1986, 269, 1751, 523, 2172, 2814, 1284, 384, 2771, 963,
    3095, 1435, 2864, 2050, 534, 2266, 2717, 3675, 1556, 4024, 870, 2690, 17, 1333, 688, 1115,
    2478, 1476, 2236, 4027, 633, 2057, 3873, 1364, 3627, 1626, 2946, 266, 3232, 4091, 157, 2340,
    1868, 739, 4017, 2977, 872, 3387, 264, 3098, 2008, 93, 3261, 1785, 1127, 2737, 733, 3978,
    2880, 2449, 785, 226, 3674, 549, 3149, 3590, 2380, 3950, 1088, 1712, 3190, 2386, 1552, 3762,
    1836, 109, 2349, 3990, 1010, 3233, 66, 672, 3100, 1076, 2034, 3508, 1745, 2247, 3602, 2821,
    3803, 895, 3181, 1256, 2993, 1034, 1686, 2726, 70, 977, 1933, 2375, 1169, 2676, 642, 3372,
    3112, 2579, 390, 2141, 3731, 1343, 1793, 1052, 3945, 2308, 1359, 588, 3111, 2370, 1323, 1711,
    371, 1145, 1565, 3086, 2563, 937, 2223, 1444, 741, 2911, 229, 3472, 846, 3974, 178, 2187,
    719, 3219, 1223, 298, 2613, 1457, 3851, 2195, 1780, 2828, 209, 2455, 747, 3136, 372, 1583,
    168, 1936, 2647, 361, 3560, 2489, 450, 3419, 2314, 3263, 3941, 402, 3563, 1716, 2137, 1021,
    1514, 3493, 1175, 1646, 595, 2639, 3568, 706, 2560, 465, 3403, 2087, 3895, 76, 3498, 3057,
    2203, 3758, 3399, 2021, 1231, 3898, 126, 2606, 3394, 1264, 2054, 2576, 518, 1885, 2920, 1114,
    3450, 2686, 3772, 1663, 3035, 1954, 867, 3325, 346, 3706, 1434, 3894, 1193, 2654, 4073, 2151,
    3354, 711, 3922, 1648, 2122, 765, 3781, 1816, 1227, 605, 2793, 1448, 793, 3034, 3796, 440,
    2846, 139, 3839, 2361, 3249, 45, 2209, 3046, 1509, 3683, 924, 2648, 1537, 1026, 1948, 552,
    915, 2667, 30, 641, 2947, 1651, 3243, 1882, 363, 3886, 1576, 3710, 3068, 1339, 3632, 2483,
    1575, 475, 2019, 700, 3600, 427, 2426, 1230, 2573, 637, 2166, 3268, 472, 1915, 933, 1306,
    2545, 3044, 1154, 32, 3223, 1451, 2860, 227, 3069, 2152, 1676, 3380, 2574, 1, 1245, 2453,
    2065, 843, 1871, 2924, 1012, 3923, 1252, 1898, 206, 2866, 1825, 283, 3593, 2894, 2422, 3852,
    3204, 1473, 1830, 4054, 2294, 431, 3684, 1108, 3080, 900, 2421, 59, 985, 2291, 639, 262,
    4021, 1015, 2284, 3352, 1100, 2838, 4067, 1634, 3471, 3021, 1007, 1677, 2908, 3435, 82, 3702,
    486, 1787, 2371, 3613, 2704, 1042, 2264, 3958, 917, 3500, 281, 1077, 2216, 4002, 1750, 3645,
    3140, 1349, 3393, 294, 1570, 2721, 525, 3202, 4089, 1150, 2407, 3254, 814, 454, 1656, 1233,
    296, 2332, 3475, 1057, 2794, 774, 1461, 2709, 2125, 608, 2868, 1855, 3455, 1511, 3220, 1989,
    2786, 3146, 2, 2565, 1445, 268, 1909, 788, 52, 1970, 3790, 249, 2503, 1406, 2241, 2781,
    1513, 3862, 854, 1969, 418, 3335, 592, 1922, 1420, 2675, 3835, 1877, 484, 2769, 942, 591,
    224, 4058, 2542, 687, 2003, 3641, 2438, 913, 2146, 603, 3775, 1383, 2170, 4015, 3121, 2568,
    3617, 659, 2971, 200, 1757, 3437, 2446, 92, 3766, 3217, 1304, 4094, 378, 2730, 3820, 875,
    1705, 1257, 3885, 1803, 3728, 2206, 3241, 3666, 2663, 1318, 2329, 831, 3970, 556, 3573, 1068,
    3215, 162, 2939, 1368, 4038, 1655, 2494, 3649, 62, 2339, 663, 2935, 3536, 1417, 3339, 2396,
    1559, 2118, 1118, 3742, 3162, 362, 1453, 3529, 1683, 2682, 14, 1767, 2773, 1061, 153, 2055,
    885, 1890, 1370, 3823, 2204, 1195, 3995, 1963, 1014, 1697, 447, 2550, 2097, 1134, 155, 2474,
    3497, 430, 2884, 850, 527, 3031, 1016, 1532, 554, 2934, 3564, 1188, 3150, 1723, 1998, 767,
    2484, 2091, 3506, 673, 2633, 192, 1148, 2874, 878, 3245, 1622, 1191, 2283, 112, 1947, 2975,
    3605, 512, 2801, 1660, 2275, 863, 2948, 187, 3289, 1266, 3065, 3576, 648, 3370, 1493, 2720,
    3902, 3297, 2498, 557, 3258, 304, 2965, 583, 3363, 2405, 3595, 806, 3328, 1772, 3051, 1412,
    714, 2016, 2344, 3342, 1289, 2697, 151, 2417, 3962, 1789, 331, 2113, 2636, 176, 2865, 3914,
    358, 1614, 1120, 2273, 3129, 3756, 2112, 3410, 1791, 4014, 344, 3096, 3741, 745, 3887, 1070,
];

/// What each quality makes.
pub const TIERS: &[Tier] = &[
    Tier {
        quality: "low",
        buffers: &[
            Buffer { name: "many_lights.table", of_view: false, lifetime: Lifetime::Persistent, base: 48000, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.changes", of_view: false, lifetime: Lifetime::Persistent, base: 49152, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.blue_noise", of_view: false, lifetime: Lifetime::Persistent, base: 16384, each: 0, tile: 0, start: &[], data: DATA_BLUE_NOISE },
            Buffer { name: "many_lights.ltc_tables", of_view: false, lifetime: Lifetime::Persistent, base: 131088, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.params", of_view: true, lifetime: Lifetime::Persistent, base: 336, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.depth_chain", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 10920, tile: 32, start: &[], data: &[] },
            Buffer { name: "many_lights.depth_chain_params", of_view: true, lifetime: Lifetime::Persistent, base: 32, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.coarse_counts", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 16, tile: 256, start: &[], data: &[] },
            Buffer { name: "many_lights.coarse_lists", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 65536, tile: 256, start: &[], data: &[] },
            Buffer { name: "many_lights.cells", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 256, tile: 32, start: &[], data: &[] },
            Buffer { name: "many_lights.pool", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 2048, tile: 32, start: &[], data: &[] },
            Buffer { name: "many_lights.lists", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 68, tile: 8, start: &[], data: &[] },
            Buffer { name: "many_lights.counters", of_view: true, lifetime: Lifetime::Persistent, base: 64, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.samples", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 16, tile: 2, start: &[], data: &[] },
            Buffer { name: "many_lights.raw_lighting", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 16, tile: 1, start: &[], data: &[] },
            Buffer { name: "many_lights.vsm_params", of_view: true, lifetime: Lifetime::Persistent, base: 16, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.history", of_view: true, lifetime: Lifetime::History, base: 0, each: 16, tile: 1, start: &[], data: &[] },
            Buffer { name: "many_lights.history_geometry", of_view: true, lifetime: Lifetime::History, base: 0, each: 8, tile: 1, start: &[], data: &[] },
        ],
        textures: &[
            Texture { name: "many_lights.diffuse", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "many_lights.specular", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
        ],
    },
    Tier {
        quality: "medium",
        buffers: &[
            Buffer { name: "many_lights.table", of_view: false, lifetime: Lifetime::Persistent, base: 96000, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.changes", of_view: false, lifetime: Lifetime::Persistent, base: 49152, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.blue_noise", of_view: false, lifetime: Lifetime::Persistent, base: 16384, each: 0, tile: 0, start: &[], data: DATA_BLUE_NOISE },
            Buffer { name: "many_lights.ltc_tables", of_view: false, lifetime: Lifetime::Persistent, base: 131088, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.params", of_view: true, lifetime: Lifetime::Persistent, base: 336, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.depth_chain", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 10920, tile: 32, start: &[], data: &[] },
            Buffer { name: "many_lights.depth_chain_params", of_view: true, lifetime: Lifetime::Persistent, base: 32, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.coarse_counts", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 16, tile: 256, start: &[], data: &[] },
            Buffer { name: "many_lights.coarse_lists", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 65536, tile: 256, start: &[], data: &[] },
            Buffer { name: "many_lights.cells", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 256, tile: 32, start: &[], data: &[] },
            Buffer { name: "many_lights.pool", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 3072, tile: 32, start: &[], data: &[] },
            Buffer { name: "many_lights.lists", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 68, tile: 8, start: &[], data: &[] },
            Buffer { name: "many_lights.counters", of_view: true, lifetime: Lifetime::Persistent, base: 64, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.samples", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 32, tile: 2, start: &[], data: &[] },
            Buffer { name: "many_lights.raw_lighting", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 16, tile: 1, start: &[], data: &[] },
            Buffer { name: "many_lights.vsm_params", of_view: true, lifetime: Lifetime::Persistent, base: 16, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.history", of_view: true, lifetime: Lifetime::History, base: 0, each: 16, tile: 1, start: &[], data: &[] },
            Buffer { name: "many_lights.history_geometry", of_view: true, lifetime: Lifetime::History, base: 0, each: 8, tile: 1, start: &[], data: &[] },
            Buffer { name: "many_lights.volume_params", of_view: true, lifetime: Lifetime::Persistent, base: 64, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.volume_grid", of_view: true, lifetime: Lifetime::Persistent, base: 491520, each: 0, tile: 0, start: &[], data: &[] },
        ],
        textures: &[
            Texture { name: "many_lights.diffuse", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "many_lights.specular", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "many_lights.volume", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: Some([480, 270]), slices: 0, mips: 1 },
        ],
    },
    Tier {
        quality: "high",
        buffers: &[
            Buffer { name: "many_lights.table", of_view: false, lifetime: Lifetime::Persistent, base: 192000, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.changes", of_view: false, lifetime: Lifetime::Persistent, base: 49152, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.blue_noise", of_view: false, lifetime: Lifetime::Persistent, base: 16384, each: 0, tile: 0, start: &[], data: DATA_BLUE_NOISE },
            Buffer { name: "many_lights.ltc_tables", of_view: false, lifetime: Lifetime::Persistent, base: 131088, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.params", of_view: true, lifetime: Lifetime::Persistent, base: 336, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.depth_chain", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 10920, tile: 32, start: &[], data: &[] },
            Buffer { name: "many_lights.depth_chain_params", of_view: true, lifetime: Lifetime::Persistent, base: 32, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.coarse_counts", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 16, tile: 256, start: &[], data: &[] },
            Buffer { name: "many_lights.coarse_lists", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 65536, tile: 256, start: &[], data: &[] },
            Buffer { name: "many_lights.cells", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 256, tile: 32, start: &[], data: &[] },
            Buffer { name: "many_lights.pool", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 6144, tile: 32, start: &[], data: &[] },
            Buffer { name: "many_lights.lists", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 68, tile: 8, start: &[], data: &[] },
            Buffer { name: "many_lights.counters", of_view: true, lifetime: Lifetime::Persistent, base: 64, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.samples", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 32, tile: 2, start: &[], data: &[] },
            Buffer { name: "many_lights.raw_lighting", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 16, tile: 1, start: &[], data: &[] },
            Buffer { name: "many_lights.vsm_params", of_view: true, lifetime: Lifetime::Persistent, base: 16, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.history", of_view: true, lifetime: Lifetime::History, base: 0, each: 16, tile: 1, start: &[], data: &[] },
            Buffer { name: "many_lights.history_geometry", of_view: true, lifetime: Lifetime::History, base: 0, each: 8, tile: 1, start: &[], data: &[] },
            Buffer { name: "many_lights.volume_params", of_view: true, lifetime: Lifetime::Persistent, base: 64, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "many_lights.volume_grid", of_view: true, lifetime: Lifetime::Persistent, base: 491520, each: 0, tile: 0, start: &[], data: &[] },
        ],
        textures: &[
            Texture { name: "many_lights.diffuse", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "many_lights.specular", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "many_lights.volume", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: Some([480, 270]), slices: 0, mips: 1 },
        ],
    },
];

/// The TypeScript's record tables: words, strides, flags.
pub mod layout {
    pub mod cell {
        pub const WORDS: u32 = 2;
        pub const OFFSET: u32 = 0;
        pub const COUNT: u32 = 1;
    }
    pub const COARSE_CAPACITY: u32 = 4096;
    pub mod coarse_cell {
        pub const WORDS: u32 = 1;
        pub const COUNT: u32 = 0;
    }
    pub mod cookie_packed {
        pub const X_MASK: u32 = 8191;
        pub const Y_SHIFT: u32 = 13;
        pub const SIDE_MASK: u32 = 7;
        pub const WIDTH_SHIFT: u32 = 26;
        pub const HEIGHT_SHIFT: u32 = 29;
        pub const MIN_LOG2: u32 = 2;
    }
    pub mod counters {
        pub const WORDS: u32 = 16;
        pub const GRID_INDICES: u32 = 0;
        pub const CAPPED_CELLS: u32 = 1;
        pub const POOL_OVERFLOW_CELLS: u32 = 2;
        pub const SKIPPED_CELLS: u32 = 3;
        pub const SAMPLES: u32 = 4;
        pub const RAYS_SCREEN_BLOCKED: u32 = 5;
        pub const RAYS_SCREEN_CLEAR: u32 = 6;
        pub const RAYS_VIRTUAL_MAP: u32 = 7;
        pub const RAYS_DISTANCE_FIELD: u32 = 8;
        pub const RAYS_UNKNOWN: u32 = 9;
        pub const RAYS_DUPLICATE: u32 = 10;
        pub const PAGES_REQUESTED: u32 = 11;
        pub const LIST_ENTRIES: u32 = 12;
        pub const LIST_TILES: u32 = 13;
        pub const HISTORY_RESETS: u32 = 14;
        pub const ENERGY: u32 = 15;
    }
    pub const GRID_COARSE: u32 = 8;
    pub const GRID_SLICES: u32 = 32;
    pub const GRID_TILE: u32 = 32;
    pub mod light {
        pub const WORDS: u32 = 24;
        pub const POSITION: u32 = 0;
        pub const RANGE: u32 = 3;
        pub const COLOR: u32 = 4;
        pub const TYPE: u32 = 7;
        pub const DIRECTION: u32 = 8;
        pub const SOURCE_RADIUS: u32 = 11;
        pub const AXIS_X: u32 = 12;
        pub const CONE_SCALE: u32 = 15;
        pub const AXIS_Y: u32 = 16;
        pub const CONE_OFFSET: u32 = 19;
        pub const IES: u32 = 20;
        pub const COOKIE: u32 = 21;
        pub const FLAGS: u32 = 22;
        pub const VIRTUAL_MAP: u32 = 23;
    }
    pub mod light_flags {
        pub const CASTS_SHADOWS: u32 = 1;
        pub const VIRTUAL_MAP: u32 = 2;
        pub const SHAPE_SHIFT: u32 = 8;
        pub const SHAPE_MASK: u32 = 3;
        pub const FOG_SHIFT: u32 = 16;
    }
    pub mod light_type {
        pub const POINT: u32 = 0;
        pub const SPOT: u32 = 1;
        pub const AREA: u32 = 2;
    }
    pub mod list {
        pub const WORDS: u32 = 17;
        pub const COUNT: u32 = 0;
        pub const ENTRIES: u32 = 1;
    }
    pub const LIST_CAPACITY: u32 = 16;
    pub mod list_entry {
        pub const INDEX_MASK: u32 = 0xFFFFF;
        pub const AREA_SHIFT: u32 = 20;
        pub const AREA_MASK: u32 = 15;
    }
    pub const LIST_TILE: u32 = 8;
    pub const MAX_CHANGES: u32 = 256;
    pub const MAX_LIGHTS: u32 = 0xFFFFF;
    pub const NONE: u32 = 0xFFFFFFFF;
    pub mod params {
        pub const WORDS: u32 = 84;
        pub const VIEW: u32 = 0;
        pub const INVERSE_VIEW: u32 = 16;
        pub const PREVIOUS_CLIP: u32 = 32;
        pub const SIZE: u32 = 48;
        pub const INVERSE_SIZE: u32 = 50;
        pub const NEAR: u32 = 52;
        pub const FAR: u32 = 53;
        pub const PROJECT_X: u32 = 54;
        pub const PROJECT_Y: u32 = 55;
        pub const JITTER: u32 = 56;
        pub const EXPOSURE: u32 = 58;
        pub const THRESHOLD: u32 = 59;
        pub const TILES_X: u32 = 60;
        pub const TILES_Y: u32 = 61;
        pub const COARSE_X: u32 = 62;
        pub const COARSE_Y: u32 = 63;
        pub const LIGHT_COUNT: u32 = 64;
        pub const FRAME: u32 = 65;
        pub const POOL_CAPACITY: u32 = 66;
        pub const CELL_LIGHTS: u32 = 67;
        pub const GRID_LIGHTS: u32 = 68;
        pub const LIST_LIGHTS: u32 = 69;
        pub const SAMPLES: u32 = 70;
        pub const SAMPLE_STRIDE: u32 = 71;
        pub const SCREEN_STEPS: u32 = 72;
        pub const DEPTH_LEVELS: u32 = 73;
        pub const FLAGS: u32 = 74;
        pub const LIST_TILES_X: u32 = 75;
        pub const SAMPLE_WIDTH: u32 = 76;
        pub const SAMPLE_HEIGHT: u32 = 77;
        pub const PREVIOUS_SIZE: u32 = 78;
        pub const ORIGIN: u32 = 80;
        pub const GONE: u32 = 82;
        pub const CAME: u32 = 83;
    }
    pub mod sample {
        pub const WORDS: u32 = 2;
        pub const LIGHT: u32 = 0;
        pub const WEIGHT: u32 = 1;
    }
    pub mod sample_packed {
        pub const INDEX_MASK: u32 = 0xFFFFF;
        pub const CELL_SHIFT: u32 = 20;
        pub const CELL_MASK: u32 = 3;
        pub const LISTED: u32 = 0x400000;
        pub const SOURCE_SHIFT: u32 = 24;
        pub const SOURCE_MASK: u32 = 7;
        pub const BLOCKED: u32 = 0x8000000;
    }
    pub mod sample_source {
        pub const UNTRACED: u32 = 0;
        pub const SCREEN: u32 = 1;
        pub const VIRTUAL_MAP: u32 = 2;
        pub const DISTANCE_FIELD: u32 = 3;
        pub const UNKNOWN: u32 = 4;
    }
    pub const UNLIMITED_RANGE: u32 = 16384;
    pub mod view_flags {
        pub const CUT: u32 = 1;
        pub const DEPTH_SKIP: u32 = 2;
    }
    pub mod vsm_trace_params {
        pub const WORDS: u32 = 4;
        pub const STATIC_COLUMNS: u32 = 0;
        pub const COMPOSITE_COLUMNS: u32 = 1;
        pub const LOCAL_BIAS: u32 = 2;
        pub const STEPS: u32 = 3;
    }
    pub const VSM_TRACE_STEPS: u32 = 4;
}
