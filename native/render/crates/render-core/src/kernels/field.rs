//! The distance field's kernels (`src/engine/render/distanceField`): generated, never edited by hand.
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

/// Every part of the module's texts, once (`field.wgsl`); a marker where the file is loaded (`super::texts`).
pub const TEXT: &str = super::texts::FIELD;

pub const MERGE_0: Kernel = Kernel {
    name: "field.merge_0",
    label: "distance_field/merge_0/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 21668]],
    module: 1,
    bindings: &[
        Binding::new(0, Source::Graph("field.merge_params"), Bind::Uniform).each(48, 256),
        Binding::new(1, Source::Graph("field.instances"), Bind::StorageRead),
        Binding::new(2, Source::Graph("field.entries"), Bind::StorageRead),
        Binding::new(3, Source::Graph("field.bricks"), Bind::StorageRead),
        Binding::new(4, Source::Graph("field.pairs"), Bind::StorageRead),
        Binding::new(5, Source::Graph("field.stash"), Bind::StorageReadWrite),
        Binding::new(6, Source::Graph("field.counters"), Bind::StorageReadWrite),
        Binding::new(7, Source::Graph("field.heightmaps"), Bind::StorageRead),
        Binding::new(8, Source::Graph("field.heights"), Bind::StorageRead),
        sampler(9, FilterMode::Linear, FilterMode::Nearest, AddressMode::Repeat),
        Binding::new(10, Source::Given(0), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(11, Source::Given(1), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(12, Source::Given(2), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(13, Source::Given(3), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(14, Source::Given(4), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(15, Source::Given(5), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(16, Source::Given(6), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(17, Source::Given(7), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(18, Source::Graph("field.clipmap0"), stored(TextureFormat::R8Unorm, TextureViewDimension::D3)).part(Subresource::WHOLE.at_mip(0)),
        Binding::new(19, Source::Graph("field.clipmap0"), stored(TextureFormat::R8Unorm, TextureViewDimension::D3)).part(Subresource::WHOLE.at_mip(1)),
        Binding::new(20, Source::Graph("field.clipmap0"), stored(TextureFormat::R8Unorm, TextureViewDimension::D3)).part(Subresource::WHOLE.at_mip(2)),
    ],
};

pub const MERGE_1: Kernel = Kernel {
    name: "field.merge_1",
    label: "distance_field/merge_1/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 21668]],
    module: 1,
    bindings: &[
        Binding::new(0, Source::Graph("field.merge_params"), Bind::Uniform).each(48, 256),
        Binding::new(1, Source::Graph("field.instances"), Bind::StorageRead),
        Binding::new(2, Source::Graph("field.entries"), Bind::StorageRead),
        Binding::new(3, Source::Graph("field.bricks"), Bind::StorageRead),
        Binding::new(4, Source::Graph("field.pairs"), Bind::StorageRead),
        Binding::new(5, Source::Graph("field.stash"), Bind::StorageReadWrite),
        Binding::new(6, Source::Graph("field.counters"), Bind::StorageReadWrite),
        Binding::new(7, Source::Graph("field.heightmaps"), Bind::StorageRead),
        Binding::new(8, Source::Graph("field.heights"), Bind::StorageRead),
        sampler(9, FilterMode::Linear, FilterMode::Nearest, AddressMode::Repeat),
        Binding::new(10, Source::Given(0), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(11, Source::Given(1), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(12, Source::Given(2), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(13, Source::Given(3), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(14, Source::Given(4), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(15, Source::Given(5), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(16, Source::Given(6), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(17, Source::Given(7), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(18, Source::Graph("field.clipmap1"), stored(TextureFormat::R8Unorm, TextureViewDimension::D3)).part(Subresource::WHOLE.at_mip(0)),
        Binding::new(19, Source::Graph("field.clipmap1"), stored(TextureFormat::R8Unorm, TextureViewDimension::D3)).part(Subresource::WHOLE.at_mip(1)),
        Binding::new(20, Source::Graph("field.clipmap1"), stored(TextureFormat::R8Unorm, TextureViewDimension::D3)).part(Subresource::WHOLE.at_mip(2)),
    ],
};

pub const MERGE_2: Kernel = Kernel {
    name: "field.merge_2",
    label: "distance_field/merge_2/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 21668]],
    module: 1,
    bindings: &[
        Binding::new(0, Source::Graph("field.merge_params"), Bind::Uniform).each(48, 256),
        Binding::new(1, Source::Graph("field.instances"), Bind::StorageRead),
        Binding::new(2, Source::Graph("field.entries"), Bind::StorageRead),
        Binding::new(3, Source::Graph("field.bricks"), Bind::StorageRead),
        Binding::new(4, Source::Graph("field.pairs"), Bind::StorageRead),
        Binding::new(5, Source::Graph("field.stash"), Bind::StorageReadWrite),
        Binding::new(6, Source::Graph("field.counters"), Bind::StorageReadWrite),
        Binding::new(7, Source::Graph("field.heightmaps"), Bind::StorageRead),
        Binding::new(8, Source::Graph("field.heights"), Bind::StorageRead),
        sampler(9, FilterMode::Linear, FilterMode::Nearest, AddressMode::Repeat),
        Binding::new(10, Source::Given(0), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(11, Source::Given(1), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(12, Source::Given(2), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(13, Source::Given(3), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(14, Source::Given(4), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(15, Source::Given(5), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(16, Source::Given(6), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(17, Source::Given(7), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(18, Source::Graph("field.clipmap2"), stored(TextureFormat::R8Unorm, TextureViewDimension::D3)).part(Subresource::WHOLE.at_mip(0)),
        Binding::new(19, Source::Graph("field.clipmap2"), stored(TextureFormat::R8Unorm, TextureViewDimension::D3)).part(Subresource::WHOLE.at_mip(1)),
        Binding::new(20, Source::Graph("field.clipmap2"), stored(TextureFormat::R8Unorm, TextureViewDimension::D3)).part(Subresource::WHOLE.at_mip(2)),
    ],
};

pub const MERGE_3: Kernel = Kernel {
    name: "field.merge_3",
    label: "distance_field/merge_3/kernel",
    entry: "main",
    workgroup: [64, 1, 1],
    sized_by: None,
    text: TEXT,
    parts: &[[0, 21668]],
    module: 1,
    bindings: &[
        Binding::new(0, Source::Graph("field.merge_params"), Bind::Uniform).each(48, 256),
        Binding::new(1, Source::Graph("field.instances"), Bind::StorageRead),
        Binding::new(2, Source::Graph("field.entries"), Bind::StorageRead),
        Binding::new(3, Source::Graph("field.bricks"), Bind::StorageRead),
        Binding::new(4, Source::Graph("field.pairs"), Bind::StorageRead),
        Binding::new(5, Source::Graph("field.stash"), Bind::StorageReadWrite),
        Binding::new(6, Source::Graph("field.counters"), Bind::StorageReadWrite),
        Binding::new(7, Source::Graph("field.heightmaps"), Bind::StorageRead),
        Binding::new(8, Source::Graph("field.heights"), Bind::StorageRead),
        sampler(9, FilterMode::Linear, FilterMode::Nearest, AddressMode::Repeat),
        Binding::new(10, Source::Given(0), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(11, Source::Given(1), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(12, Source::Given(2), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(13, Source::Given(3), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(14, Source::Given(4), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(15, Source::Given(5), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(16, Source::Given(6), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(17, Source::Given(7), sampled(FILTERED, TextureViewDimension::D3)),
        Binding::new(18, Source::Graph("field.clipmap3"), stored(TextureFormat::R8Unorm, TextureViewDimension::D3)).part(Subresource::WHOLE.at_mip(0)),
        Binding::new(19, Source::Graph("field.clipmap3"), stored(TextureFormat::R8Unorm, TextureViewDimension::D3)).part(Subresource::WHOLE.at_mip(1)),
        Binding::new(20, Source::Graph("field.clipmap3"), stored(TextureFormat::R8Unorm, TextureViewDimension::D3)).part(Subresource::WHOLE.at_mip(2)),
    ],
};

/// Every kernel above, in the order the recorded frames first ran them.
pub const KERNELS: &[Kernel] = &[MERGE_0, MERGE_1, MERGE_2, MERGE_3];

/// The kernels the fullest recorded frame of one camera ran (quality high), by their place in [`KERNELS`], a list a compute pass.
pub const ORDER: &[&[u8]] = &[
    &[0, 1],
];

const START_UNIFORMS: &[Words] = &[run(3, 0, 0), run(1, 0x3ECCCCCD, 0), run(3, 0, 0), run(1, 128, 0), run(3, 0, 0), run(1, 0x40200000, 0), run(7, 0, 0), run(1, 0x3F4CCCCD, 0), run(3, 0, 0), run(1, 128, 0), run(3, 0, 0), run(1, 0x3FA00000, 0), run(7, 0, 0), run(1, 0x3FCCCCCD, 0), run(3, 0, 0), run(1, 128, 0), run(3, 0, 0), run(1, 0x3F200000, 0), run(7, 0, 0), run(1, 0x404CCCCD, 0), run(3, 0, 0), run(1, 128, 0), run(3, 0, 0), run(1, 0x3EA00000, 0), run(4, 0, 0), run(1, 4, 0), run(1, 32, 0), run(1, 0x7149F2CA, 0)];
const START_UNIFORMS_MEDIUM: &[Words] = &[run(3, 0, 0), run(1, 0x3E888889, 0), run(3, 0, 0), run(1, 192, 0), run(3, 0, 0), run(1, 0x40700000, 0), run(7, 0, 0), run(1, 0x3F088889, 0), run(3, 0, 0), run(1, 192, 0), run(3, 0, 0), run(1, 0x3FF00000, 0), run(7, 0, 0), run(1, 0x3F888889, 0), run(3, 0, 0), run(1, 192, 0), run(3, 0, 0), run(1, 0x3F700000, 0), run(7, 0, 0), run(1, 0x40088889, 0), run(3, 0, 0), run(1, 192, 0), run(3, 0, 0), run(1, 0x3EF00000, 0), run(4, 0, 0), run(1, 4, 0), run(1, 64, 0), run(1, 0x7149F2CA, 0)];
const START_UNIFORMS_HIGH: &[Words] = &[run(3, 0, 0), run(1, 0x3E4CCCCD, 0), run(3, 0, 0), run(1, 256, 0), run(3, 0, 0), run(1, 0x40A00000, 0), run(7, 0, 0), run(1, 0x3ECCCCCD, 0), run(3, 0, 0), run(1, 256, 0), run(3, 0, 0), run(1, 0x40200000, 0), run(7, 0, 0), run(1, 0x3F4CCCCD, 0), run(3, 0, 0), run(1, 256, 0), run(3, 0, 0), run(1, 0x3FA00000, 0), run(7, 0, 0), run(1, 0x3FCCCCCD, 0), run(3, 0, 0), run(1, 256, 0), run(3, 0, 0), run(1, 0x3F200000, 0), run(4, 0, 0), run(1, 4, 0), run(1, 64, 0), run(1, 0x7149F2CA, 0)];

/// What each quality makes.
pub const TIERS: &[Tier] = &[
    Tier {
        quality: "low",
        buffers: &[
            Buffer { name: "field.uniforms", of_view: false, lifetime: Lifetime::Persistent, base: 288, each: 0, tile: 0, start: START_UNIFORMS, data: &[] },
            Buffer { name: "field.merge_params", of_view: false, lifetime: Lifetime::Persistent, base: 1024, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.instances", of_view: false, lifetime: Lifetime::Persistent, base: 6144, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.entries", of_view: false, lifetime: Lifetime::Persistent, base: 262144, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.pairs", of_view: false, lifetime: Lifetime::Persistent, base: 16384, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.stash", of_view: false, lifetime: Lifetime::Persistent, base: 4784128, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.counters", of_view: false, lifetime: Lifetime::Persistent, base: 48, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.heightmaps", of_view: false, lifetime: Lifetime::Persistent, base: 1024, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.heights", of_view: false, lifetime: Lifetime::Persistent, base: 16, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.bricks", of_view: false, lifetime: Lifetime::Persistent, base: 131072, each: 0, tile: 0, start: &[], data: &[] },
        ],
        textures: &[
            Texture { name: "field.clipmap0", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::R8Unorm, size: Some([128, 128]), slices: 128, mips: 3 },
            Texture { name: "field.clipmap1", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::R8Unorm, size: Some([128, 128]), slices: 128, mips: 3 },
            Texture { name: "field.clipmap2", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::R8Unorm, size: Some([128, 128]), slices: 128, mips: 3 },
            Texture { name: "field.clipmap3", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::R8Unorm, size: Some([128, 128]), slices: 128, mips: 3 },
        ],
    },
    Tier {
        quality: "medium",
        buffers: &[
            Buffer { name: "field.uniforms", of_view: false, lifetime: Lifetime::Persistent, base: 288, each: 0, tile: 0, start: START_UNIFORMS_MEDIUM, data: &[] },
            Buffer { name: "field.merge_params", of_view: false, lifetime: Lifetime::Persistent, base: 1024, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.instances", of_view: false, lifetime: Lifetime::Persistent, base: 6144, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.entries", of_view: false, lifetime: Lifetime::Persistent, base: 262144, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.pairs", of_view: false, lifetime: Lifetime::Persistent, base: 16384, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.stash", of_view: false, lifetime: Lifetime::Persistent, base: 4784128, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.counters", of_view: false, lifetime: Lifetime::Persistent, base: 48, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.heightmaps", of_view: false, lifetime: Lifetime::Persistent, base: 1024, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.heights", of_view: false, lifetime: Lifetime::Persistent, base: 16, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.bricks", of_view: false, lifetime: Lifetime::Persistent, base: 442368, each: 0, tile: 0, start: &[], data: &[] },
        ],
        textures: &[
            Texture { name: "field.clipmap0", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::R8Unorm, size: Some([192, 192]), slices: 192, mips: 3 },
            Texture { name: "field.clipmap1", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::R8Unorm, size: Some([192, 192]), slices: 192, mips: 3 },
            Texture { name: "field.clipmap2", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::R8Unorm, size: Some([192, 192]), slices: 192, mips: 3 },
            Texture { name: "field.clipmap3", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::R8Unorm, size: Some([192, 192]), slices: 192, mips: 3 },
        ],
    },
    Tier {
        quality: "high",
        buffers: &[
            Buffer { name: "field.uniforms", of_view: false, lifetime: Lifetime::Persistent, base: 288, each: 0, tile: 0, start: START_UNIFORMS_HIGH, data: &[] },
            Buffer { name: "field.merge_params", of_view: false, lifetime: Lifetime::Persistent, base: 1024, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.instances", of_view: false, lifetime: Lifetime::Persistent, base: 6144, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.entries", of_view: false, lifetime: Lifetime::Persistent, base: 262144, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.pairs", of_view: false, lifetime: Lifetime::Persistent, base: 16384, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.stash", of_view: false, lifetime: Lifetime::Persistent, base: 9568256, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.counters", of_view: false, lifetime: Lifetime::Persistent, base: 48, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.heightmaps", of_view: false, lifetime: Lifetime::Persistent, base: 1024, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.heights", of_view: false, lifetime: Lifetime::Persistent, base: 16, each: 0, tile: 0, start: &[], data: &[] },
            Buffer { name: "field.bricks", of_view: false, lifetime: Lifetime::Persistent, base: 1048576, each: 0, tile: 0, start: &[], data: &[] },
        ],
        textures: &[
            Texture { name: "field.clipmap0", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::R8Unorm, size: Some([256, 256]), slices: 256, mips: 3 },
            Texture { name: "field.clipmap1", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::R8Unorm, size: Some([256, 256]), slices: 256, mips: 3 },
            Texture { name: "field.clipmap2", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::R8Unorm, size: Some([256, 256]), slices: 256, mips: 3 },
            Texture { name: "field.clipmap3", of_view: false, lifetime: Lifetime::Persistent, format: TextureFormat::R8Unorm, size: Some([256, 256]), slices: 256, mips: 3 },
        ],
    },
];

/// The TypeScript's record tables: words, strides, flags.
pub mod layout {
    pub const ATLAS_PAGE_SIZE: u32 = 256;
    pub mod brick {
        pub const WORDS: u32 = 4;
        pub const COORD: u32 = 0;
        pub const FIRST_PAIR: u32 = 1;
        pub const PAIRS: u32 = 2;
        pub const STASH: u32 = 3;
    }
    pub mod brick_coord {
        pub const AXIS_BITS: u32 = 8;
        pub const AXIS_MASK: u32 = 255;
        pub const CLIPMAP_SHIFT: u32 = 24;
        pub const CLIPMAP_MASK: u32 = 3;
        pub const STASH_STILL: u32 = 0x4000000;
        pub const FROM_STASH: u32 = 0x8000000;
        pub const RESTORE: u32 = 0x10000000;
    }
    pub const BRICK_VOXELS: u32 = 8;
    pub mod clipmap {
        pub const WORDS: u32 = 16;
        pub const ORIGIN: u32 = 0;
        pub const VOXEL: u32 = 3;
        pub const ORIGIN_VOXEL: u32 = 4;
        pub const SIZE: u32 = 7;
        pub const VALID_MIN: u32 = 8;
        pub const INV_VOXEL: u32 = 11;
        pub const VALID_MAX: u32 = 12;
        pub const FLAGS: u32 = 15;
    }
    pub const CLIPMAP0_EXTENT: f32 = 51.2;
    pub mod clipmap_flags {
        pub const VALID: u32 = 1;
    }
    pub const FIELD_BAND_VOXELS: u32 = 4;
    pub const FIELD_CLIPMAPS: u32 = 4;
    pub mod field_counters {
        pub const WORDS: u32 = 12;
        pub const BRICKS_MERGED: u32 = 0;
        pub const BRICKS_STASHED: u32 = 1;
        pub const BRICKS_RESTORED: u32 = 2;
        pub const BRICKS_PENDING: u32 = 3;
        pub const PAIRS_TESTED: u32 = 4;
        pub const PAIRS_KEPT: u32 = 5;
        pub const VOXELS_WRITTEN: u32 = 6;
        pub const RAYS_SHADOW: u32 = 7;
        pub const RAYS_RADIANCE: u32 = 8;
        pub const RAY_STEPS: u32 = 9;
        pub const RAYS_UNKNOWN: u32 = 10;
        pub const RAYS_MISSED: u32 = 11;
    }
    pub mod field_entry {
        pub const WORDS: u32 = 16;
        pub const LOCAL_MIN: u32 = 0;
        pub const VOXEL: u32 = 3;
        pub const TEXEL: u32 = 4;
        pub const PAGE: u32 = 7;
        pub const DIMS: u32 = 8;
        pub const FLAGS: u32 = 11;
        pub const MIP_TEXEL: u32 = 12;
        pub const MIP_PAGE: u32 = 15;
    }
    pub mod field_entry_flags {
        pub const RESIDENT: u32 = 1;
        pub const MIP_ONLY: u32 = 2;
    }
    pub mod field_globals {
        pub const WORDS: u32 = 8;
        pub const CLIPMAP_COUNT: u32 = 0;
        pub const STEPS: u32 = 1;
        pub const COARSE_DISTANCE: u32 = 2;
        pub const FRAME: u32 = 3;
        pub const COUNT_RAYS: u32 = 4;
        pub const SPARE: u32 = 5;
    }
    pub const FIELD_MIPS: u32 = 3;
    pub mod field_uniforms {
        pub const WORDS: u32 = 72;
        pub const CLIPMAPS: u32 = 0;
        pub const GLOBALS: u32 = 64;
    }
    pub mod heightmap {
        pub const WORDS: u32 = 4;
        pub const FIRST: u32 = 0;
        pub const COLUMNS: u32 = 1;
        pub const ROWS: u32 = 2;
        pub const CELL: u32 = 3;
    }
    pub mod instance {
        pub const WORDS: u32 = 24;
        pub const WORLD_TO_LOCAL: u32 = 0;
        pub const BOX_MIN: u32 = 12;
        pub const SCALE_MIN: u32 = 15;
        pub const BOX_MAX: u32 = 16;
        pub const SCALE_MAX: u32 = 19;
        pub const SOURCE: u32 = 20;
        pub const COVERAGE: u32 = 21;
        pub const FLAGS: u32 = 22;
        pub const MATERIAL: u32 = 23;
    }
    pub mod instance_flags {
        pub const MOVING: u32 = 1;
        pub const TWO_SIDED: u32 = 2;
        pub const CUTOUT: u32 = 4;
        pub const SAMPLED_EMITTER: u32 = 8;
        pub const EMISSIVE: u32 = 16;
    }
    pub mod instance_source {
        pub const KIND_SHIFT: u32 = 28;
        pub const INDEX_MASK: u32 = 0xFFFFFFF;
        pub const NONE: u32 = 0;
        pub const MESH: u32 = 1;
        pub const BOX: u32 = 2;
        pub const SPHERE: u32 = 3;
        pub const CAPSULE: u32 = 4;
        pub const CYLINDER: u32 = 5;
        pub const PLANE: u32 = 6;
        pub const QUAD: u32 = 7;
        pub const HEIGHTMAP: u32 = 8;
    }
    pub const MAX_ATLAS_PAGES: u32 = 8;
    pub const NONE: u32 = 0xFFFFFFFF;
    pub mod stash {
        pub const WORDS: u32 = 4;
        pub const COORD: u32 = 0;
        pub const SLOT: u32 = 1;
        pub const MOVERS: u32 = 2;
        pub const IDLE_FRAMES: u32 = 3;
    }
    pub mod stash_brick {
        pub const WORDS: u32 = 146;
        pub const MIP0: u32 = 0;
        pub const MIP1: u32 = 128;
        pub const MIP2: u32 = 144;
    }
    pub const STILL_FRAMES: u32 = 30;
}
