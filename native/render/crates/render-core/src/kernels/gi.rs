//! Global illumination's kernels (`src/engine/render/gi`): generated, never edited by hand.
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

/// Every part of the module's texts, once (`gi.wgsl`); a marker where the file is loaded (`super::texts`).
pub const TEXT: &str = super::texts::GI;

pub const LIGHT_GRID: Kernel = Kernel {
    name: "gi.light_grid",
    label: "global_illumination/light_grid/kernel",
    entry: "lightGrid",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 65828]],
    module: 1,
    bindings: &[
        Binding::new(0, Source::Graph("gi.params"), Bind::Uniform),
        Binding::new(2, Source::Graph("gi.lights"), Bind::StorageRead),
        Binding::new(3, Source::Graph("gi.cells"), Bind::StorageReadWrite),
    ],
};

pub const VOXEL_SURFACE: Kernel = Kernel {
    name: "gi.voxel_surface",
    label: "global_illumination/voxel_surface/kernel",
    entry: "voxelSurface",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 65828]],
    module: 1,
    bindings: &[
        Binding::new(0, Source::Graph("gi.params"), Bind::Uniform),
        Binding::new(4, Source::Graph("gi.voxel_surface"), Bind::StorageReadWrite),
        Binding::new(11, Source::Graph("field.bricks"), Bind::StorageRead),
        Binding::new(12, Source::Graph("field.pairs"), Bind::StorageRead),
        Binding::new(18, Source::Graph("field.instances"), Bind::StorageRead),
        Binding::new(19, Source::Graph("field.entries"), Bind::StorageRead),
        Binding::new(20, Source::Graph("field.heightmaps"), Bind::StorageRead),
        Binding::new(21, Source::Graph("field.heights"), Bind::StorageRead),
        sampler(22, FilterMode::Linear, FilterMode::Nearest, AddressMode::Repeat),
        Binding::new(23, Source::Given(0), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(24, Source::Given(1), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(25, Source::Given(2), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(26, Source::Given(3), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(27, Source::Given(4), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(28, Source::Given(5), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(29, Source::Given(6), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(30, Source::Given(7), sampled(FILTERED, TextureViewDimension::D3)),
    ],
};

pub const VOXEL_LIGHT: Kernel = Kernel {
    name: "gi.voxel_light",
    label: "global_illumination/voxel_light/kernel",
    entry: "voxelLight",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 65828]],
    module: 1,
    bindings: &[
        Binding::new(0, Source::Graph("gi.params"), Bind::Uniform),
        Binding::new(1, Source::Graph("gi.materials"), Bind::StorageRead),
        Binding::new(2, Source::Graph("gi.lights"), Bind::StorageRead),
        Binding::new(3, Source::Graph("gi.cells"), Bind::StorageReadWrite),
        Binding::new(4, Source::Graph("gi.voxel_surface"), Bind::StorageReadWrite),
        Binding::new(5, Source::Graph("gi.voxel_radiance"), Bind::StorageReadWrite),
        Binding::new(6, Source::Graph("gi.probes"), Bind::StorageReadWrite),
        Binding::new(8, Source::Graph("gi.counters"), Bind::StorageReadWrite),
        Binding::new(31, Source::Given(8), sampled(FILTERED, TextureViewDimension::D2)),
        sampler(32, FilterMode::Linear, FilterMode::Linear, AddressMode::ClampToEdge),
        Binding::new(33, Source::Graph("gi.stamps"), Bind::StorageReadWrite),
        Binding::new(100, Source::Graph("field.clipmap0"), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(101, Source::Graph("field.clipmap1"), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(102, Source::Graph("field.clipmap2"), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(103, Source::Graph("field.clipmap3"), sampled(FILTERED, TextureViewDimension::D3)),
        sampler(104, FilterMode::Linear, FilterMode::Nearest, AddressMode::Repeat),
        Binding::new(105, Source::Graph("field.uniforms"), Bind::Uniform),
        Binding::new(106, Source::Graph("field.counters"), Bind::StorageReadWrite),
    ],
};

pub const PROBE_TRACE: Kernel = Kernel {
    name: "gi.probe_trace",
    label: "global_illumination/probe_trace/kernel",
    entry: "probeTrace",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 65828]],
    module: 1,
    bindings: &[
        Binding::new(0, Source::Graph("gi.params"), Bind::Uniform),
        Binding::new(1, Source::Graph("gi.materials"), Bind::StorageRead),
        Binding::new(4, Source::Graph("gi.voxel_surface"), Bind::StorageReadWrite),
        Binding::new(5, Source::Graph("gi.voxel_radiance"), Bind::StorageReadWrite),
        Binding::new(6, Source::Graph("gi.probes"), Bind::StorageReadWrite),
        Binding::new(7, Source::Graph("gi.schedule"), Bind::StorageRead),
        Binding::new(8, Source::Graph("gi.counters"), Bind::StorageReadWrite),
        Binding::new(9, Source::Given(9), sampled(FILTERED, TextureViewDimension::Cube)),
        sampler(10, FilterMode::Linear, FilterMode::Linear, AddressMode::ClampToEdge),
        Binding::new(13, Source::Graph("gi.solid_angles"), Bind::StorageRead),
        Binding::new(33, Source::Graph("gi.stamps"), Bind::StorageReadWrite),
        Binding::new(100, Source::Graph("field.clipmap0"), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(101, Source::Graph("field.clipmap1"), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(102, Source::Graph("field.clipmap2"), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(103, Source::Graph("field.clipmap3"), sampled(FILTERED, TextureViewDimension::D3)),
        sampler(104, FilterMode::Linear, FilterMode::Nearest, AddressMode::Repeat),
        Binding::new(105, Source::Graph("field.uniforms"), Bind::Uniform),
        Binding::new(106, Source::Graph("field.counters"), Bind::StorageReadWrite),
    ],
};

pub const PROBE_PUBLISH: Kernel = Kernel {
    name: "gi.probe_publish",
    label: "global_illumination/probe_publish/kernel",
    entry: "probePublish",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 65828]],
    module: 1,
    bindings: &[
        Binding::new(0, Source::Graph("gi.params"), Bind::Uniform),
        Binding::new(6, Source::Graph("gi.probes"), Bind::StorageReadWrite),
        Binding::new(14, Source::Graph("gi.volume0"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D3)),
        Binding::new(15, Source::Graph("gi.volume1"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D3)),
        Binding::new(16, Source::Graph("gi.volume2"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D3)),
        Binding::new(17, Source::Graph("gi.volume3"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D3)),
    ],
};

pub const COLOR_COPY: Kernel = Kernel {
    name: "gi.color_copy",
    label: "global_illumination/color_copy/kernel",
    entry: "colorCopy",
    workgroup: [8, 8, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[65828, 67023]],
    module: 2,
    bindings: &[
        Binding::new(0, Source::GraphOfView("scene_colour"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(1, Source::GraphOfView("gi.color_history"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)).part(Subresource::WHOLE.at_mip(0)),
        Binding::new(2, Source::GraphOfView("gi.color_history_levels"), Bind::Uniform).each(24, 256),
    ],
};

pub const COLOR_DOWN_0: Kernel = Kernel {
    name: "gi.color_down_0",
    label: "global_illumination/color_down_0/kernel",
    entry: "colorDown",
    workgroup: [8, 8, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[65828, 67023]],
    module: 2,
    bindings: &[
        Binding::new(0, Source::GraphOfView("gi.color_history"), sampled(LOADED, TextureViewDimension::D2)).part(Subresource::WHOLE.at_mip(0)),
        Binding::new(1, Source::GraphOfView("gi.color_history"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)).part(Subresource::WHOLE.at_mip(1)),
        Binding::new(2, Source::GraphOfView("gi.color_history_levels"), Bind::Uniform).each(24, 256),
    ],
};

pub const COLOR_DOWN_1: Kernel = Kernel {
    name: "gi.color_down_1",
    label: "global_illumination/color_down_1/kernel",
    entry: "colorDown",
    workgroup: [8, 8, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[65828, 67023]],
    module: 2,
    bindings: &[
        Binding::new(0, Source::GraphOfView("gi.color_history"), sampled(LOADED, TextureViewDimension::D2)).part(Subresource::WHOLE.at_mip(1)),
        Binding::new(1, Source::GraphOfView("gi.color_history"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)).part(Subresource::WHOLE.at_mip(2)),
        Binding::new(2, Source::GraphOfView("gi.color_history_levels"), Bind::Uniform).each(24, 256),
    ],
};

pub const COLOR_DOWN_2: Kernel = Kernel {
    name: "gi.color_down_2",
    label: "global_illumination/color_down_2/kernel",
    entry: "colorDown",
    workgroup: [8, 8, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[65828, 67023]],
    module: 2,
    bindings: &[
        Binding::new(0, Source::GraphOfView("gi.color_history"), sampled(LOADED, TextureViewDimension::D2)).part(Subresource::WHOLE.at_mip(2)),
        Binding::new(1, Source::GraphOfView("gi.color_history"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)).part(Subresource::WHOLE.at_mip(3)),
        Binding::new(2, Source::GraphOfView("gi.color_history_levels"), Bind::Uniform).each(24, 256),
    ],
};

pub const COLOR_DOWN_3: Kernel = Kernel {
    name: "gi.color_down_3",
    label: "global_illumination/color_down_3/kernel",
    entry: "colorDown",
    workgroup: [8, 8, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[65828, 67023]],
    module: 2,
    bindings: &[
        Binding::new(0, Source::GraphOfView("gi.color_history"), sampled(LOADED, TextureViewDimension::D2)).part(Subresource::WHOLE.at_mip(3)),
        Binding::new(1, Source::GraphOfView("gi.color_history"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)).part(Subresource::WHOLE.at_mip(4)),
        Binding::new(2, Source::GraphOfView("gi.color_history_levels"), Bind::Uniform).each(24, 256),
    ],
};

pub const COLOR_DOWN_4: Kernel = Kernel {
    name: "gi.color_down_4",
    label: "global_illumination/color_down_4/kernel",
    entry: "colorDown",
    workgroup: [8, 8, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[65828, 67023]],
    module: 2,
    bindings: &[
        Binding::new(0, Source::GraphOfView("gi.color_history"), sampled(LOADED, TextureViewDimension::D2)).part(Subresource::WHOLE.at_mip(4)),
        Binding::new(1, Source::GraphOfView("gi.color_history"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)).part(Subresource::WHOLE.at_mip(5)),
        Binding::new(2, Source::GraphOfView("gi.color_history_levels"), Bind::Uniform).each(24, 256),
    ],
};

pub const SCREEN_PROBE_PLACE: Kernel = Kernel {
    name: "gi.screen_probe_place",
    label: "global_illumination/screen_probe_place/kernel",
    entry: "screenProbePlace",
    workgroup: [8, 8, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 65828], [67023, 132768]],
    module: 3,
    bindings: &[
        Binding::new(200, Source::GraphOfView("gi.view"), Bind::Uniform),
        Binding::new(201, Source::GraphOfView("gi.records"), Bind::StorageReadWrite),
        Binding::new(203, Source::GraphOfView("gi.adaptive"), Bind::StorageReadWrite),
        Binding::new(205, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(206, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
    ],
};

pub const SCREEN_PROBE_TRACE: Kernel = Kernel {
    name: "gi.screen_probe_trace",
    label: "global_illumination/screen_probe_trace/kernel",
    entry: "screenProbeTrace",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 65828], [67023, 132768]],
    module: 3,
    bindings: &[
        Binding::new(0, Source::Graph("gi.params"), Bind::Uniform),
        Binding::new(1, Source::Graph("gi.materials"), Bind::StorageRead),
        Binding::new(4, Source::Graph("gi.voxel_surface"), Bind::StorageReadWrite),
        Binding::new(5, Source::Graph("gi.voxel_radiance"), Bind::StorageReadWrite),
        Binding::new(6, Source::Graph("gi.probes"), Bind::StorageReadWrite),
        Binding::new(8, Source::Graph("gi.counters"), Bind::StorageReadWrite),
        Binding::new(9, Source::Given(9), sampled(FILTERED, TextureViewDimension::Cube)),
        sampler(10, FilterMode::Linear, FilterMode::Linear, AddressMode::ClampToEdge),
        Binding::new(33, Source::Graph("gi.stamps"), Bind::StorageReadWrite),
        Binding::new(100, Source::Graph("field.clipmap0"), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(101, Source::Graph("field.clipmap1"), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(102, Source::Graph("field.clipmap2"), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(103, Source::Graph("field.clipmap3"), sampled(FILTERED, TextureViewDimension::D3)),
        sampler(104, FilterMode::Linear, FilterMode::Nearest, AddressMode::Repeat),
        Binding::new(105, Source::Graph("field.uniforms"), Bind::Uniform),
        Binding::new(106, Source::Graph("field.counters"), Bind::StorageReadWrite),
        Binding::new(200, Source::GraphOfView("gi.view"), Bind::Uniform),
        Binding::new(201, Source::GraphOfView("gi.records"), Bind::StorageReadWrite),
        Binding::new(202, Source::GraphOfView("gi.maps"), Bind::StorageReadWrite),
        Binding::new(205, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(209, Source::GraphOfView("gi.color_history"), sampled(FILTERED, TextureViewDimension::D2)),
    ],
};

pub const SCREEN_PROBE_FILTER_FIRST: Kernel = Kernel {
    name: "gi.screen_probe_filter_first",
    label: "global_illumination/screen_probe_filter_first/kernel",
    entry: "screenProbeFilterFirst",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 65828], [67023, 132768]],
    module: 3,
    bindings: &[
        Binding::new(200, Source::GraphOfView("gi.view"), Bind::Uniform),
        Binding::new(201, Source::GraphOfView("gi.records"), Bind::StorageReadWrite),
        Binding::new(202, Source::GraphOfView("gi.maps"), Bind::StorageReadWrite),
    ],
};

pub const SCREEN_PROBE_FILTER_AGAIN: Kernel = Kernel {
    name: "gi.screen_probe_filter_again",
    label: "global_illumination/screen_probe_filter_again/kernel",
    entry: "screenProbeFilterAgain",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 65828], [67023, 132768]],
    module: 3,
    bindings: &[
        Binding::new(200, Source::GraphOfView("gi.view"), Bind::Uniform),
        Binding::new(201, Source::GraphOfView("gi.records"), Bind::StorageReadWrite),
        Binding::new(202, Source::GraphOfView("gi.maps"), Bind::StorageReadWrite),
    ],
};

pub const SCREEN_PROBE_FILTER: Kernel = Kernel {
    name: "gi.screen_probe_filter",
    label: "global_illumination/screen_probe_filter/kernel",
    entry: "screenProbeFilter",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 65828], [67023, 132768]],
    module: 3,
    bindings: &[
        Binding::new(13, Source::Graph("gi.solid_angles"), Bind::StorageRead),
        Binding::new(200, Source::GraphOfView("gi.view"), Bind::Uniform),
        Binding::new(201, Source::GraphOfView("gi.records"), Bind::StorageReadWrite),
        Binding::new(202, Source::GraphOfView("gi.maps"), Bind::StorageReadWrite),
    ],
};

pub const GATHER_INTEGRATE: Kernel = Kernel {
    name: "gi.gather_integrate",
    label: "global_illumination/gather_integrate/kernel",
    entry: "gatherIntegrate",
    workgroup: [8, 8, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 65828], [67023, 132768]],
    module: 3,
    bindings: &[
        Binding::new(0, Source::Graph("gi.params"), Bind::Uniform),
        Binding::new(6, Source::Graph("gi.probes"), Bind::StorageReadWrite),
        Binding::new(33, Source::Graph("gi.stamps"), Bind::StorageReadWrite),
        Binding::new(200, Source::GraphOfView("gi.view"), Bind::Uniform),
        Binding::new(201, Source::GraphOfView("gi.records"), Bind::StorageReadWrite),
        Binding::new(202, Source::GraphOfView("gi.maps"), Bind::StorageReadWrite),
        Binding::new(204, Source::GraphOfView("gi.adaptive"), Bind::StorageRead),
        Binding::new(205, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(206, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(208, Source::GraphOfView("gbuffer.reflectivity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(210, Source::GraphOfView("gi.gather_diffuse"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(211, Source::GraphOfView("gi.gather_specular"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
    ],
};

pub const REFLECTION_TRACE: Kernel = Kernel {
    name: "gi.reflection_trace",
    label: "global_illumination/reflection_trace/kernel",
    entry: "reflectionTrace",
    workgroup: [8, 8, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 65828], [67023, 132768]],
    module: 3,
    bindings: &[
        Binding::new(0, Source::Graph("gi.params"), Bind::Uniform),
        Binding::new(1, Source::Graph("gi.materials"), Bind::StorageRead),
        Binding::new(4, Source::Graph("gi.voxel_surface"), Bind::StorageReadWrite),
        Binding::new(5, Source::Graph("gi.voxel_radiance"), Bind::StorageReadWrite),
        Binding::new(6, Source::Graph("gi.probes"), Bind::StorageReadWrite),
        Binding::new(8, Source::Graph("gi.counters"), Bind::StorageReadWrite),
        Binding::new(9, Source::Given(9), sampled(FILTERED, TextureViewDimension::Cube)),
        sampler(10, FilterMode::Linear, FilterMode::Linear, AddressMode::ClampToEdge),
        Binding::new(33, Source::Graph("gi.stamps"), Bind::StorageReadWrite),
        Binding::new(100, Source::Graph("field.clipmap0"), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(101, Source::Graph("field.clipmap1"), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(102, Source::Graph("field.clipmap2"), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(103, Source::Graph("field.clipmap3"), sampled(FILTERED, TextureViewDimension::D3)),
        sampler(104, FilterMode::Linear, FilterMode::Nearest, AddressMode::Repeat),
        Binding::new(105, Source::Graph("field.uniforms"), Bind::Uniform),
        Binding::new(106, Source::Graph("field.counters"), Bind::StorageReadWrite),
        Binding::new(200, Source::GraphOfView("gi.view"), Bind::Uniform),
        Binding::new(205, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(206, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(208, Source::GraphOfView("gbuffer.reflectivity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(209, Source::GraphOfView("gi.color_history"), sampled(FILTERED, TextureViewDimension::D2)),
        Binding::new(218, Source::GraphOfView("gi.reflection"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(223, Source::GraphOfView("gi.reflection_ray"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
    ],
};

pub const REFLECTION_RESOLVE: Kernel = Kernel {
    name: "gi.reflection_resolve",
    label: "global_illumination/reflection_resolve/kernel",
    entry: "reflectionResolve",
    workgroup: [8, 8, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 65828], [67023, 132768]],
    module: 3,
    bindings: &[
        Binding::new(200, Source::GraphOfView("gi.view"), Bind::Uniform),
        Binding::new(205, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(206, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(208, Source::GraphOfView("gbuffer.reflectivity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(213, Source::GraphOfView("gi.gather_specular"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(219, Source::GraphOfView("gi.reflection"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(220, Source::GraphOfView("gi.resolved"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(224, Source::GraphOfView("gi.reflection_ray"), sampled(LOADED, TextureViewDimension::D2)),
    ],
};

pub const GATHER_HISTORY: Kernel = Kernel {
    name: "gi.gather_history",
    label: "global_illumination/gather_history/kernel",
    entry: "gatherHistory",
    workgroup: [8, 8, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 65828], [67023, 132768]],
    module: 3,
    bindings: &[
        Binding::new(8, Source::Graph("gi.counters"), Bind::StorageReadWrite),
        Binding::new(200, Source::GraphOfView("gi.view"), Bind::Uniform),
        Binding::new(205, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(206, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(207, Source::GraphOfView("gbuffer.velocity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(212, Source::GraphOfView("gi.gather_diffuse"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(213, Source::GraphOfView("gi.gather_specular"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(214, Source::Before("gi.diffuse"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(215, Source::Before("gi.specular"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(216, Source::GraphOfView("gi.diffuse"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(217, Source::GraphOfView("gi.specular"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(221, Source::GraphOfView("gi.resolved"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(229, Source::Before("gi.state"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(230, Source::GraphOfView("gi.state"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
    ],
};

pub const DIFFUSE_BILATERAL: Kernel = Kernel {
    name: "gi.diffuse_bilateral",
    label: "global_illumination/diffuse_bilateral/kernel",
    entry: "diffuseBilateral",
    workgroup: [8, 8, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 65828], [67023, 132768]],
    module: 3,
    bindings: &[
        Binding::new(200, Source::GraphOfView("gi.view"), Bind::Uniform),
        Binding::new(205, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(206, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(227, Source::GraphOfView("gi.diffuse"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(228, Source::GraphOfView("gi.diffuse_out"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
        Binding::new(231, Source::GraphOfView("gi.state"), sampled(LOADED, TextureViewDimension::D2)),
    ],
};

pub const REFLECTION_BILATERAL: Kernel = Kernel {
    name: "gi.reflection_bilateral",
    label: "global_illumination/reflection_bilateral/kernel",
    entry: "reflectionBilateral",
    workgroup: [8, 8, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 65828], [67023, 132768]],
    module: 3,
    bindings: &[
        Binding::new(200, Source::GraphOfView("gi.view"), Bind::Uniform),
        Binding::new(205, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(206, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(208, Source::GraphOfView("gbuffer.reflectivity"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(225, Source::GraphOfView("gi.specular"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(226, Source::GraphOfView("gi.filtered"), stored(TextureFormat::Rgba16Float, TextureViewDimension::D2)),
    ],
};

pub const SCREEN_PROBE_ADAPTIVE: Kernel = Kernel {
    name: "gi.screen_probe_adaptive",
    label: "global_illumination/screen_probe_adaptive/kernel",
    entry: "screenProbeAdaptive",
    workgroup: [8, 8, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 65828], [67023, 132768]],
    module: 3,
    bindings: &[
        Binding::new(200, Source::GraphOfView("gi.view"), Bind::Uniform),
        Binding::new(201, Source::GraphOfView("gi.records"), Bind::StorageReadWrite),
        Binding::new(203, Source::GraphOfView("gi.adaptive"), Bind::StorageReadWrite),
        Binding::new(205, Source::GraphOfView("gbuffer.view_depth"), sampled(LOADED, TextureViewDimension::D2)),
        Binding::new(206, Source::GraphOfView("gbuffer.normal"), sampled(LOADED, TextureViewDimension::D2)),
    ],
};

/// Every kernel above, in the order the recorded frames first ran them.
pub const KERNELS: &[Kernel] = &[LIGHT_GRID, VOXEL_SURFACE, VOXEL_LIGHT, PROBE_TRACE, PROBE_PUBLISH, COLOR_COPY, COLOR_DOWN_0, COLOR_DOWN_1, COLOR_DOWN_2, COLOR_DOWN_3, COLOR_DOWN_4, SCREEN_PROBE_PLACE, SCREEN_PROBE_TRACE, SCREEN_PROBE_FILTER_FIRST, SCREEN_PROBE_FILTER_AGAIN, SCREEN_PROBE_FILTER, GATHER_INTEGRATE, REFLECTION_TRACE, REFLECTION_RESOLVE, GATHER_HISTORY, DIFFUSE_BILATERAL, REFLECTION_BILATERAL, SCREEN_PROBE_ADAPTIVE];

/// The kernels the fullest recorded frame of one camera ran (quality high), by their place in [`KERNELS`], a list a compute pass.
pub const ORDER: &[&[u8]] = &[
    &[0, 1, 2, 3, 4],
    &[11, 22, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21],
    &[5, 6, 7, 8, 9, 10],
];

const START_SOLID_ANGLES: &[Words] = &[run(1, 0x3E1011CD, 0), run(1, 0x3E6D27BF, 0), run(1, 0x3E401C93, 0), run(2, 0x3DD7ADB9, 0), run(1, 0x3E401C93, 0), run(1, 0x3E6D27BF, 0), run(1, 0x3E1011CD, 0), run(1, 0x3E6D27BF, 0), run(1, 0x3E931090, 0), run(1, 0x3E4BEC68, 0), run(2, 0x3E401C93, 0), run(1, 0x3E4BEC68, 0), run(1, 0x3E931090, 0), run(1, 0x3E6D27BF, 0), run(1, 0x3E401C93, 0), run(1, 0x3E4BEC68, 0), run(1, 0x3E931090, 0), run(2, 0x3E6D27BF, 0), run(1, 0x3E931090, 0), run(1, 0x3E4BEC68, 0), run(1, 0x3E401C93, 0), run(1, 0x3DD7ADB9, 0), run(1, 0x3E401C93, 0), run(1, 0x3E6D27BF, 0), run(2, 0x3E1011CD, 0), run(1, 0x3E6D27BF, 0), run(1, 0x3E401C93, 0), run(2, 0x3DD7ADB9, 0), run(1, 0x3E401C93, 0), run(1, 0x3E6D27BF, 0), run(2, 0x3E1011CD, 0), run(1, 0x3E6D27BF, 0), run(1, 0x3E401C93, 0), run(1, 0x3DD7ADB9, 0), run(1, 0x3E401C93, 0), run(1, 0x3E4BEC68, 0), run(1, 0x3E931090, 0), run(2, 0x3E6D27BF, 0), run(1, 0x3E931090, 0), run(1, 0x3E4BEC68, 0), run(1, 0x3E401C93, 0), run(1, 0x3E6D27BF, 0), run(1, 0x3E931090, 0), run(1, 0x3E4BEC68, 0), run(2, 0x3E401C93, 0), run(1, 0x3E4BEC68, 0), run(1, 0x3E931090, 0), run(1, 0x3E6D27BF, 0), run(1, 0x3E1011CD, 0), run(1, 0x3E6D27BF, 0), run(1, 0x3E401C93, 0), run(2, 0x3DD7ADB9, 0), run(1, 0x3E401C93, 0), run(1, 0x3E6D27BF, 0), run(1, 0x3E1011CD, 0)];
const START_VOXEL_SURFACE: &[Words] = &[run(2654208, 0xFFFFFFFF, 0)];
const START_VOXEL_SURFACE_HIGH: &[Words] = &[run(6291456, 0xFFFFFFFF, 0)];

/// What each quality makes.
pub const TIERS: &[Tier] = &[
    Tier {
        quality: "low",
        buffers: &[
            Buffer { name: "gi.params", of_view: false, lifetime: Lifetime::Persistent, base: 1120, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.materials", of_view: false, lifetime: Lifetime::Persistent, base: 8192, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.lights", of_view: false, lifetime: Lifetime::Persistent, base: 9216, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.cells", of_view: false, lifetime: Lifetime::Persistent, base: 2162688, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.voxel_surface", of_view: false, lifetime: Lifetime::Persistent, base: 15925248, each: 0, tile: 0, start: START_VOXEL_SURFACE, data: &[] },
            Buffer { name: "gi.voxel_radiance", of_view: false, lifetime: Lifetime::Persistent, base: 10616832, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.probes", of_view: false, lifetime: Lifetime::Persistent, base: 12828672, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.schedule", of_view: false, lifetime: Lifetime::Persistent, base: 4096, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.counters", of_view: false, lifetime: Lifetime::Persistent, base: 56, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.stamps", of_view: false, lifetime: Lifetime::Persistent, base: 1880064, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.solid_angles", of_view: false, lifetime: Lifetime::Persistent, base: 256, each: 0, tile: 0, start: START_SOLID_ANGLES, data: &[] },
            Buffer { name: "gi.color_history_levels", of_view: true, lifetime: Lifetime::Persistent, base: 1536, each: 0, tile: 0, start: &[], data: &[] },
        ],
        textures: &[
            Texture { name: "gi.volume0", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: Some([72, 12]), slices: 24, mips: 1 },
            Texture { name: "gi.volume1", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: Some([72, 12]), slices: 24, mips: 1 },
            Texture { name: "gi.volume2", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: Some([72, 12]), slices: 24, mips: 1 },
            Texture { name: "gi.volume3", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: Some([72, 12]), slices: 24, mips: 1 },
            Texture { name: "gi.color_history", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 6 },
        ],
    },
    Tier {
        quality: "medium",
        buffers: &[
            Buffer { name: "gi.params", of_view: false, lifetime: Lifetime::Persistent, base: 1120, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.materials", of_view: false, lifetime: Lifetime::Persistent, base: 8192, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.lights", of_view: false, lifetime: Lifetime::Persistent, base: 9216, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.cells", of_view: false, lifetime: Lifetime::Persistent, base: 2162688, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.voxel_surface", of_view: false, lifetime: Lifetime::Persistent, base: 12189696, each: 0, tile: 0, start: START_VOXEL_SURFACE, data: &[] },
            Buffer { name: "gi.voxel_radiance", of_view: false, lifetime: Lifetime::Persistent, base: 10616832, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.probes", of_view: false, lifetime: Lifetime::Persistent, base: 30408704, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.schedule", of_view: false, lifetime: Lifetime::Persistent, base: 8192, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.counters", of_view: false, lifetime: Lifetime::Persistent, base: 56, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.stamps", of_view: false, lifetime: Lifetime::Persistent, base: 2031616, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.solid_angles", of_view: false, lifetime: Lifetime::Persistent, base: 256, each: 0, tile: 0, start: START_SOLID_ANGLES, data: &[] },
            Buffer { name: "gi.view", of_view: true, lifetime: Lifetime::Persistent, base: 448, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.records", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 32, tile: 16, start: &[], data: &[] },
            Buffer { name: "gi.maps", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 1712, tile: 16, start: &[], data: &[] },
            Buffer { name: "gi.adaptive", of_view: true, lifetime: Lifetime::Persistent, base: 4, each: 16, tile: 16, start: &[], data: &[] },
            Buffer { name: "gi.color_history_levels", of_view: true, lifetime: Lifetime::Persistent, base: 1536, each: 0, tile: 0, start: &[], data: &[] },
        ],
        textures: &[
            Texture { name: "gi.volume0", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: Some([96, 16]), slices: 32, mips: 1 },
            Texture { name: "gi.volume1", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: Some([96, 16]), slices: 32, mips: 1 },
            Texture { name: "gi.volume2", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: Some([96, 16]), slices: 32, mips: 1 },
            Texture { name: "gi.volume3", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: Some([96, 16]), slices: 32, mips: 1 },
            Texture { name: "gi.gather_diffuse", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.gather_specular", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.diffuse", of_view: true, lifetime: Lifetime::History, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.specular", of_view: true, lifetime: Lifetime::History, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.state", of_view: true, lifetime: Lifetime::History, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.reflection", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.reflection_ray", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.resolved", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.filtered", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.diffuse_out", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.color_history", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 6 },
        ],
    },
    Tier {
        quality: "high",
        buffers: &[
            Buffer { name: "gi.params", of_view: false, lifetime: Lifetime::Persistent, base: 1120, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.materials", of_view: false, lifetime: Lifetime::Persistent, base: 8192, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.lights", of_view: false, lifetime: Lifetime::Persistent, base: 9216, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.cells", of_view: false, lifetime: Lifetime::Persistent, base: 2162688, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.voxel_surface", of_view: false, lifetime: Lifetime::Persistent, base: 28311552, each: 0, tile: 0, start: START_VOXEL_SURFACE_HIGH, data: &[] },
            Buffer { name: "gi.voxel_radiance", of_view: false, lifetime: Lifetime::Persistent, base: 25165824, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.probes", of_view: false, lifetime: Lifetime::Persistent, base: 30408704, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.schedule", of_view: false, lifetime: Lifetime::Persistent, base: 16384, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.counters", of_view: false, lifetime: Lifetime::Persistent, base: 56, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.stamps", of_view: false, lifetime: Lifetime::Persistent, base: 4456448, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.solid_angles", of_view: false, lifetime: Lifetime::Persistent, base: 256, each: 0, tile: 0, start: START_SOLID_ANGLES, data: &[] },
            Buffer { name: "gi.view", of_view: true, lifetime: Lifetime::Persistent, base: 448, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "gi.records", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 48, tile: 16, start: &[], data: &[] },
            Buffer { name: "gi.maps", of_view: true, lifetime: Lifetime::Persistent, base: 0, each: 2568, tile: 16, start: &[], data: &[] },
            Buffer { name: "gi.adaptive", of_view: true, lifetime: Lifetime::Persistent, base: 4, each: 16, tile: 16, start: &[], data: &[] },
            Buffer { name: "gi.color_history_levels", of_view: true, lifetime: Lifetime::Persistent, base: 1536, each: 0, tile: 0, start: &[], data: &[] },
        ],
        textures: &[
            Texture { name: "gi.volume0", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: Some([96, 16]), slices: 32, mips: 1 },
            Texture { name: "gi.volume1", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: Some([96, 16]), slices: 32, mips: 1 },
            Texture { name: "gi.volume2", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: Some([96, 16]), slices: 32, mips: 1 },
            Texture { name: "gi.volume3", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: Some([96, 16]), slices: 32, mips: 1 },
            Texture { name: "gi.gather_diffuse", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.gather_specular", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.diffuse", of_view: true, lifetime: Lifetime::History, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.specular", of_view: true, lifetime: Lifetime::History, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.state", of_view: true, lifetime: Lifetime::History, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.reflection", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.reflection_ray", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.resolved", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.filtered", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.diffuse_out", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 1 },
            Texture { name: "gi.color_history", of_view: true, lifetime: Lifetime::Persistent, format: TextureFormat::Rgba16Float, size: None, slices: 0, mips: 6 },
        ],
    },
];

/// The TypeScript's record tables: words, strides, flags.
pub mod layout {
    pub const GI_ALL_READERS: u32 = 0xFFFFFFFF;
    pub mod gi_clipmap_flags {
        pub const VALID: u32 = 1;
        pub const SCROLLED: u32 = 2;
    }
    pub mod gi_counters {
        pub const WORDS: u32 = 14;
        pub const FACES_LIT: u32 = 0;
        pub const PROBES_TRACED: u32 = 1;
        pub const PROBES_MOVED: u32 = 2;
        pub const PROBES_INVALID: u32 = 3;
        pub const RAYS_SCREEN: u32 = 4;
        pub const RAYS_FIELD: u32 = 5;
        pub const RAYS_WORLD_PROBE: u32 = 6;
        pub const RAYS_SKY: u32 = 7;
        pub const REFLECTION_RAYS: u32 = 8;
        pub const HISTORY_RESETS: u32 = 9;
        pub const SCREEN_PROBES: u32 = 10;
        pub const ADAPTIVE_PROBES: u32 = 11;
        pub const FACES_SKIPPED: u32 = 12;
        pub const PROBES_SKIPPED: u32 = 13;
    }
    pub mod gi_material {
        pub const WORDS: u32 = 8;
        pub const ALBEDO: u32 = 0;
        pub const OPACITY: u32 = 3;
        pub const EMISSIVE: u32 = 4;
        pub const FLAGS: u32 = 7;
    }
    pub mod gi_material_flags {
        pub const EMISSIVE: u32 = 1;
        pub const CHANGED: u32 = 2;
    }
    pub const GI_NONE: u32 = 0xFFFFFFFF;
    pub const GI_READER_VIEWS: u32 = 8;
    pub mod probe_clipmap {
        pub const WORDS: u32 = 12;
        pub const ORIGIN: u32 = 0;
        pub const SPACING: u32 = 3;
        pub const ORIGIN_PROBE: u32 = 4;
        pub const PROBES: u32 = 7;
        pub const GRID: u32 = 8;
        pub const FLAGS: u32 = 11;
    }
    pub const PROBE_OCT_BORDERED: u32 = 10;
    pub const PROBE_OCT_SIZE: u32 = 8;
    pub const PROBE_SPACING_VOXELS: u32 = 8;
    pub mod screen_probe {
        pub const WORDS: u32 = 4;
        pub const PIXEL: u32 = 0;
        pub const DEPTH: u32 = 1;
        pub const NORMAL: u32 = 2;
        pub const FLAGS: u32 = 3;
    }
    pub mod screen_probe_flags {
        pub const EMPTY: u32 = 1;
        pub const ADAPTIVE: u32 = 2;
    }
    pub const SCREEN_PROBE_PIXELS: u32 = 16;
    pub mod voxel_clipmap {
        pub const WORDS: u32 = 12;
        pub const ORIGIN: u32 = 0;
        pub const VOXEL: u32 = 3;
        pub const ORIGIN_VOXEL: u32 = 4;
        pub const SIZE: u32 = 7;
        pub const PERIOD: u32 = 8;
        pub const PHASE: u32 = 9;
        pub const FLAGS: u32 = 10;
        pub const PAD: u32 = 11;
    }
    pub const VOXEL_FACES: u32 = 6;
    pub mod voxel_surface {
        pub const INSTANCE_MASK: u32 = 0xFFFFF;
        pub const DEPTH_SHIFT: u32 = 20;
        pub const DEPTH_MASK: u32 = 63;
        pub const SHARE_SHIFT: u32 = 26;
        pub const SHARE_MASK: u32 = 63;
        pub const EMPTY: u32 = 0xFFFFFFFF;
    }
    pub mod world_probe {
        pub const WORDS: u32 = 8;
        pub const OFFSET: u32 = 0;
        pub const FLAGS: u32 = 3;
        pub const LAST_FRAME: u32 = 4;
        pub const PRIORITY: u32 = 5;
        pub const HYSTERESIS: u32 = 6;
        pub const PAD: u32 = 7;
    }
    pub mod world_probe_flags {
        pub const VALID: u32 = 1;
        pub const MOVED: u32 = 2;
        pub const INVALID: u32 = 4;
        pub const FAR: u32 = 8;
        pub const NEW: u32 = 16;
    }
    pub const ADAPTIVE_PIXELS: u32 = 8;
    pub mod gi_source {
        pub const NONE: u32 = 0;
        pub const SCREEN: u32 = 1;
        pub const FIELD: u32 = 2;
        pub const WORLD_PROBE: u32 = 3;
        pub const SKY: u32 = 4;
    }
    pub mod gi_view {
        pub const WORDS: u32 = 112;
        pub const CLIP: u32 = 0;
        pub const PREVIOUS_CLIP: u32 = 16;
        pub const INVERSE_VIEW: u32 = 32;
        pub const VIEW: u32 = 48;
        pub const SIZE: u32 = 64;
        pub const JITTER: u32 = 66;
        pub const PROJECT_X: u32 = 68;
        pub const PROJECT_Y: u32 = 69;
        pub const NEAR: u32 = 70;
        pub const FAR: u32 = 71;
        pub const EYE: u32 = 72;
        pub const FRAME: u32 = 75;
        pub const GRID: u32 = 76;
        pub const ADAPTIVE_CAPACITY: u32 = 78;
        pub const FLAGS: u32 = 79;
        pub const PROBE_RAYS: u32 = 80;
        pub const SCREEN_STEPS: u32 = 81;
        pub const PROBE_TRACE_DISTANCE: u32 = 82;
        pub const MAX_ROUGHNESS: u32 = 83;
        pub const REFLECTION_DISTANCE: u32 = 84;
        pub const DEBUG_MODE: u32 = 85;
        pub const PARITY: u32 = 86;
        pub const EXPOSURE_RATIO: u32 = 88;
        pub const HISTORY_FRAMES: u32 = 89;
        pub const COLOR_MIPS: u32 = 90;
        pub const PAD: u32 = 91;
        pub const ORIGIN: u32 = 92;
    }
    pub mod gi_view_bindings {
        pub const VIEW: u32 = 0;
        pub const RECORDS: u32 = 1;
        pub const PROBE_MAPS: u32 = 2;
        pub const ADAPTIVE: u32 = 3;
        pub const ADAPTIVE_READ: u32 = 4;
        pub const DEPTH: u32 = 5;
        pub const NORMALS: u32 = 6;
        pub const VELOCITY: u32 = 7;
        pub const REFLECTIVITY: u32 = 8;
        pub const SCENE_COLOR: u32 = 9;
        pub const GATHER_DIFFUSE_OUT: u32 = 10;
        pub const GATHER_SPECULAR_OUT: u32 = 11;
        pub const GATHER_DIFFUSE: u32 = 12;
        pub const GATHER_SPECULAR: u32 = 13;
        pub const HISTORY_DIFFUSE: u32 = 14;
        pub const HISTORY_SPECULAR: u32 = 15;
        pub const DIFFUSE_OUT: u32 = 16;
        pub const SPECULAR_OUT: u32 = 17;
        pub const REFLECTION_OUT: u32 = 18;
        pub const REFLECTION: u32 = 19;
        pub const RESOLVED_OUT: u32 = 20;
        pub const RESOLVED: u32 = 21;
        pub const DEBUG_OUT: u32 = 22;
        pub const REFLECTION_RAY_OUT: u32 = 23;
        pub const REFLECTION_RAY: u32 = 24;
        pub const SPECULAR_CURRENT: u32 = 25;
        pub const FILTERED_OUT: u32 = 26;
        pub const DIFFUSE_CURRENT: u32 = 27;
        pub const DIFFUSE_FILTERED_OUT: u32 = 28;
        pub const HISTORY_STATE: u32 = 29;
        pub const STATE_OUT: u32 = 30;
        pub const STATE_CURRENT: u32 = 31;
    }
    pub mod gi_view_flags {
        pub const RESET: u32 = 1;
        pub const ADAPTIVE: u32 = 2;
        pub const REFLECTIONS: u32 = 4;
        pub const REFLECTIONS_FULL: u32 = 8;
        pub const REFERENCE: u32 = 16;
    }
    pub const GI_VIEW_GROUP: u32 = 2;
    pub mod probe_state {
        pub const WORDS: u32 = 4;
        pub const POSITION: u32 = 0;
        pub const DEPTH: u32 = 3;
    }
    pub const RAW_WORDS: u32 = 128;
    pub const SCREEN_PROBE_IRRADIANCE_SIZE: u32 = 8;
    pub const SCREEN_PROBE_IRRADIANCE_WORDS: u32 = 100;
    pub const SCREEN_PROBE_TEXELS: u32 = 64;
    pub mod gi_bindings {
        pub const PARAMS: u32 = 0;
        pub const MATERIALS: u32 = 1;
        pub const LIGHTS: u32 = 2;
        pub const CELLS: u32 = 3;
        pub const SURFACE: u32 = 4;
        pub const RADIANCE: u32 = 5;
        pub const PROBES: u32 = 6;
        pub const SCHEDULE: u32 = 7;
        pub const COUNTERS: u32 = 8;
        pub const SKY: u32 = 9;
        pub const SKY_SAMPLER: u32 = 10;
        pub const BRICKS: u32 = 11;
        pub const PAIRS: u32 = 12;
        pub const SOLID_ANGLES: u32 = 13;
        pub const VOLUMES: u32 = 14;
        pub const INSTANCE: u32 = 18;
        pub const COOKIE_ATLAS: u32 = 31;
        pub const COOKIE_SAMPLER: u32 = 32;
        pub const STAMPS: u32 = 33;
    }
    pub const GI_BLOCK_LIGHTS: u32 = 256;
    pub const GI_DISPATCH_X: u32 = 65535;
    pub mod gi_params {
        pub const WORDS: u32 = 280;
        pub const VOXEL_CLIPMAPS: u32 = 0;
        pub const PROBE_CLIPMAPS: u32 = 48;
        pub const SUN_DIRECTION: u32 = 96;
        pub const SUN_CONE_TAN: u32 = 99;
        pub const SUN_COLOR: u32 = 100;
        pub const PRE_EXPOSURE: u32 = 103;
        pub const GRID_ORIGIN: u32 = 104;
        pub const GRID_CELL: u32 = 107;
        pub const GRID_SIZE: u32 = 108;
        pub const CELL_LIGHTS: u32 = 111;
        pub const LIGHT_COUNT: u32 = 112;
        pub const VOXEL_LIGHTS: u32 = 113;
        pub const FRAME: u32 = 114;
        pub const FACE_TOTAL: u32 = 115;
        pub const FACE_FIRST: u32 = 116;
        pub const SCHEDULED: u32 = 120;
        pub const PROBES_PER_CLIPMAP: u32 = 121;
        pub const SKY_INTENSITY: u32 = 122;
        pub const HYSTERESIS: u32 = 123;
        pub const BRICKS: u32 = 124;
        pub const VOXELS_PER_BRICK: u32 = 125;
        pub const SKY_MIPS: u32 = 126;
        pub const SKY_RGBD: u32 = 127;
        pub const SUN_COOKIE: u32 = 128;
        pub const READER_VIEWS: u32 = 148;
        pub const SKY_TURN: u32 = 150;
        pub const READER_PLANES: u32 = 152;
    }
    pub const GI_RELIGHT_BLOCK: u32 = 4096;
    pub const GI_SCHEDULE_ENTERED: u32 = 0x80000000;
    pub const GI_TRACE_GROUP: u32 = 1;
    pub const GI_UNUSED_EVERY: u32 = 8;
    pub const GI_UNUSED_FRAMES: u32 = 128;
    pub const GI_USED_FRAMES: u32 = 64;
    pub const GI_WORKGROUP: u32 = 64;
    pub const PROBE_DISTANCE_WORD: u32 = 84;
    pub const PROBE_RADIANCE_WORDS: u32 = 64;
    pub const PROBE_SH_WORD: u32 = 64;
    pub const PROBE_STATE_WORD: u32 = 76;
    pub const PROBE_WORDS: u32 = 116;
    pub mod gi_light {
        pub const WORDS: u32 = 36;
        pub const POSITION: u32 = 0;
        pub const RANGE: u32 = 3;
        pub const DIRECTION: u32 = 4;
        pub const KIND: u32 = 7;
        pub const COLOR: u32 = 8;
        pub const COS_OUTER: u32 = 11;
        pub const COS_INNER: u32 = 12;
        pub const FLAGS: u32 = 13;
        pub const SOURCE: u32 = 14;
        pub const PAD0: u32 = 15;
        pub const COOKIE: u32 = 16;
    }
    pub mod gi_light_flags {
        pub const SHADOWS: u32 = 1;
    }
    pub mod gi_light_kind {
        pub const POINT: u32 = 0;
        pub const SPOT: u32 = 1;
    }
    pub const CELL_LIGHTS: u32 = 32;
    pub const PROBE_HYSTERESIS: f32 = 0.9;
    pub const GI_BILATERAL_DEVIATION: f32 = 0.5;
    pub const GI_BILATERAL_FRAMES: u32 = 4;
    pub const GI_HISTORY_DEPTH_TOLERANCE: f32 = 0.05;
    pub const GI_HISTORY_FRAMES: u32 = 10;
    pub const GI_REFERENCE_FRAMES: u32 = 256;
    pub const GI_REFLECTION_FRAMES: u32 = 32;
    pub const GI_WORLD_PROBE_SAMPLE: f32 = 0.1;
    pub const GI_ADAPTIVE_THRESHOLD: f32 = 0.3;
    pub const GI_PLANE_TOLERANCE: f32 = 0.05;
    pub const GI_RAY_TEXELS: u32 = 64;
    pub const GI_DISPATCH_FOLD: u32 = 32768;
}
