//! Group 3, the frame's lighting (task S3 of milestone CM4; ruling R160; `layouts.md` section 27): one layout for
//! every material and kind. What a pass needs to make the group and write its blocks without reading the WGSL
//! (`native/render/shaders/lighting/`, which declares the same bindings).
//!
//! - [`bind`], [`GROUP_LIGHTING_ENTRIES`]: the twenty-two bindings and what a bind group layout's entry says of each, in
//!   this crate's own terms ([`BindingKind`]: no GPU dependency here). Every one is always bound: an input a frame has
//!   not is a fallback, and a flag, a count or a layer in the `Lighting` row keeps the shader from it. No lighting
//!   input is in a pipeline's key.
//! - [`FRAME_TEXTURES`]: the sampled textures the group takes of a stage's, before a material's.
//! - The `Lighting` row, one a view: [`LightingRow`], [`Sun`], [`flag`], [`LIGHTING_BYTES`].
//! - A record of `lights`: [`LightRecord`].
//! - The `Shadows` block: [`SHADOWS_BYTES`], [`shadows_offset`], [`ShadowsInputs`], [`pack_shadows`],
//!   [`sun_shadow_of`].
//! - [`pages`]: what the lookups in the virtual shadow maps' pages read of the frame.
//! - [`table`]: the levels of `lighting_luts`, each a table of its own; [`brdf`]: Babylon's environment BRDF table, the
//!   data of one.
//!
//! The constants are held to naga's reflection of the composed module (`tests/colour_constants.rs`); where they and
//! the shader disagree, the shader is right.

pub mod area_tables;
pub mod brdf;
mod light;
pub mod pages;
mod row;
mod shadows;
pub mod table;

pub use light::{LightRecord, LIGHT_BYTES, LIGHT_WORDS};
pub use row::{flag, EnvironmentLight, LightingRow, Sun, ABSENT_LAYER, LIGHTING_BYTES, SUNS};
pub use shadows::{
    pack_shadows, shadows_offset, sun_shadow_of, ShadowLightInputs, ShadowsInputs, SHADOWS_BYTES,
    SHADOW_CASCADES, SHADOW_LIGHTS, SHADOW_LIGHT_BYTES,
};

/// Group 3's bindings. Groups 0 to 2 are the geometry template's ([`crate::geometry::bind`]).
pub mod bind {
    /// Group 3 (the last WebGPU guarantees: maxBindGroups 4).
    pub const GROUP_LIGHTING: u32 = 3;
    /// `lighting`: the `Lighting` uniform, a row a view, by a dynamic offset.
    pub const LIGHTING: u32 = 0;
    /// `lighting_luts`: `texture_2d<f32>`, the tables a lighting term looks up, each a level of it
    /// ([`super::table`]).
    pub const LUTS: u32 = 1;
    /// `linear_clamp`: the one filtering sampler, trilinear and clamped, every float texture of the group is read with.
    pub const LINEAR_CLAMP: u32 = 2;
    /// `shadows`: the `Shadows` uniform ([`super::pack_shadows`]): the cascaded suns' receiver values, as Babylon's
    /// cascaded shadow generator binds them a light.
    pub const SHADOWS: u32 = 3;
    /// `shadow_cascades`: `texture_depth_2d_array`, a layer a cascade of every cascaded light (a light's from its
    /// `params.y`). Absent: the far plane.
    pub const SHADOW_CASCADES: u32 = 4;
    /// `shadow_compare`: a comparison sampler (less, linear, clamped), PCF's, for every shadow map.
    pub const SHADOW_COMPARE: u32 = 5;
    /// `shadow_depth_sampler`: a non-filtering sampler (nearest, clamped), PCSS's blocker search: the only plain
    /// sampler a depth texture may be read with.
    pub const SHADOW_DEPTH_SAMPLER: u32 = 6;
    /// `lights`: read-only storage, a [`super::LightRecord`] a light: the local lights in light-row order, then the
    /// ambient lights that do not light every layer. Absent: zeros.
    pub const LIGHTS: u32 = 7;
    /// `clusters`: read-only storage, words: where each cluster's references begin, view after view (a view's first word
    /// is in its row, and one word more than it has clusters says where its last one ends), then the references of all
    /// views, two a word, the first in the low half: a reference is a record's place in `lights`. Absent: zeros.
    pub const CLUSTERS: u32 = 8;
    /// `light_shadows`: read-only storage, a record a local shadow map. Absent: zeros.
    pub const LIGHT_SHADOWS: u32 = 9;
    /// `captures`: read-only storage, the records of probes, planar probes, probe volumes and cookies. Absent: zeros.
    pub const CAPTURES: u32 = 10;
    /// `spot_shadows`: `texture_depth_2d_array`, a layer a spot light's map. Absent: the far plane.
    pub const SPOT_SHADOWS: u32 = 11;
    /// `point_shadows`: `texture_depth_cube_array`, a cube a point light's map (ruling R162: compared by
    /// [`SHADOW_COMPARE`], read raw through [`SHADOW_DEPTH_SAMPLER`]). Absent: the far plane.
    pub const POINT_SHADOWS: u32 = 12;
    /// `sky_cube`: `texture_cube<f32>`, the environment, prefiltered down its levels. Absent: black.
    pub const SKY_CUBE: u32 = 13;
    /// `capture_cubes`: `texture_cube_array<f32>`, a cube a reflection probe. Absent: black.
    pub const CAPTURE_CUBES: u32 = 14;
    /// `light_atlas`: `texture_2d_array<f32>`, the cookies and the lights' profiles. Absent: white.
    pub const LIGHT_ATLAS: u32 = 15;
    /// `screen_light`: `texture_2d_array<f32>`, what a pass worked out a pixel before this one (occlusion, contact
    /// shadows, the virtual maps' masks, many lights, global illumination, planar reflections): the row says which layer
    /// each is in. Absent: white, and every layer's number −1.
    pub const SCREEN_LIGHT: u32 = 16;
    /// `screen_bits`: `texture_2d_array<u32>`, packed texels a pixel (the resolved decals, ADR 0785). Absent: ADR 0785's neutral texel.
    pub const SCREEN_BITS: u32 = 17;
    /// `froxels`: `texture_3d<f32>`, the fog scattered (rgb) and let through (a) up to a depth. Absent: (0, 0, 0, 1).
    pub const FROXELS: u32 = 18;
    /// `irradiance_volume`: `texture_3d<f32>`, the probe volumes' atlas. Absent: (0, 0, 0, 1).
    pub const IRRADIANCE_VOLUME: u32 = 19;
    /// `shadow_pages`: the `ShadowPages` uniform ([`super::pages`]): the lights whose shadows are read of the virtual shadow
    /// maps' pages, and their maps. Absent: zeros. While a pass reads the pages themselves the still pool is bound at
    /// [`SHADOW_CASCADES`] and the composed one at [`SPOT_SHADOWS`], an array of one layer each.
    pub const SHADOW_PAGES: u32 = 20;
    /// `page_table`: read-only storage, two words an entry (`kernels::vsm::layout::page_entry`): where each virtual page
    /// is in the pools. Absent: zeros, no page.
    pub const PAGE_TABLE: u32 = 21;
}

/// What a sampled texture's texel is, as a bind group layout entry says it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Texel {
    /// Read through a filtering sampler.
    Float,
    Depth,
    Uint,
}

/// The view a texture is bound through.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dimension {
    D2,
    D2Array,
    Cube,
    CubeArray,
    D3,
}

/// What a binding holds, as a bind group layout entry says it (WebGPU's terms).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BindingKind {
    /// A uniform buffer of at least `min_size` bytes; `per_view`: at a dynamic offset, a row a view.
    Uniform { min_size: u64, per_view: bool },
    /// A read-only storage buffer. Its least size is not in the layout (0: checked where it is bound), so a chunk's
    /// record can grow with its owner's task and no other file.
    Records,
    /// A sampled texture, not multisampled.
    Texture { texel: Texel, dimension: Dimension },
    /// A filtering sampler (not a comparison one).
    FilteringSampler,
    /// A comparison sampler (`sampler_comparison`).
    ComparisonSampler,
    /// A non-filtering sampler (`sampler`, nearest).
    NonFilteringSampler,
}

/// Shader stages, as bits (WebGPU's `GPUShaderStage` values, as `render-device`'s `shader_stage`).
pub mod stage {
    pub const VERTEX: u32 = 0x1;
    pub const FRAGMENT: u32 = 0x2;
    pub const COMPUTE: u32 = 0x4;
}

/// One entry of group 3's layout.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GroupEntry {
    pub binding: u32,
    /// Bits of [`stage`].
    pub visibility: u32,
    pub kind: BindingKind,
}

/// The bindings of group 3.
pub const GROUP_LIGHTING_BINDINGS: usize = 22;

const fn entry(binding: u32, kind: BindingKind) -> GroupEntry {
    GroupEntry {
        binding,
        visibility: stage::FRAGMENT | stage::COMPUTE,
        kind,
    }
}

const fn texture(binding: u32, texel: Texel, dimension: Dimension) -> GroupEntry {
    entry(binding, BindingKind::Texture { texel, dimension })
}

/// Group 3's layout, by binding: the place of an entry is its binding. The fragment stage reads it, and the fog's
/// kernel, which lights the fog by the same functions ([`crate::fog`]). A stage's counts are each its own: of a compute
/// stage's 16 sampled textures the group takes [`FRAME_TEXTURES`], of its 8 storage buffers 5, of its 12 uniform buffers
/// 3 and of its 16 samplers 3, as of a fragment stage's (WebGPU's least limits).
pub const GROUP_LIGHTING_ENTRIES: [GroupEntry; GROUP_LIGHTING_BINDINGS] = [
    entry(
        bind::LIGHTING,
        BindingKind::Uniform {
            min_size: LIGHTING_BYTES as u64,
            per_view: true,
        },
    ),
    texture(bind::LUTS, Texel::Float, Dimension::D2),
    entry(bind::LINEAR_CLAMP, BindingKind::FilteringSampler),
    entry(
        bind::SHADOWS,
        BindingKind::Uniform {
            min_size: SHADOWS_BYTES as u64,
            per_view: false,
        },
    ),
    texture(bind::SHADOW_CASCADES, Texel::Depth, Dimension::D2Array),
    entry(bind::SHADOW_COMPARE, BindingKind::ComparisonSampler),
    entry(bind::SHADOW_DEPTH_SAMPLER, BindingKind::NonFilteringSampler),
    entry(bind::LIGHTS, BindingKind::Records),
    entry(bind::CLUSTERS, BindingKind::Records),
    entry(bind::LIGHT_SHADOWS, BindingKind::Records),
    entry(bind::CAPTURES, BindingKind::Records),
    texture(bind::SPOT_SHADOWS, Texel::Depth, Dimension::D2Array),
    texture(bind::POINT_SHADOWS, Texel::Depth, Dimension::CubeArray),
    texture(bind::SKY_CUBE, Texel::Float, Dimension::Cube),
    texture(bind::CAPTURE_CUBES, Texel::Float, Dimension::CubeArray),
    texture(bind::LIGHT_ATLAS, Texel::Float, Dimension::D2Array),
    texture(bind::SCREEN_LIGHT, Texel::Float, Dimension::D2Array),
    texture(bind::SCREEN_BITS, Texel::Uint, Dimension::D2Array),
    texture(bind::FROXELS, Texel::Float, Dimension::D3),
    texture(bind::IRRADIANCE_VOLUME, Texel::Float, Dimension::D3),
    entry(
        bind::SHADOW_PAGES,
        BindingKind::Uniform {
            min_size: pages::BYTES as u64,
            per_view: false,
        },
    ),
    entry(bind::PAGE_TABLE, BindingKind::Records),
];

/// The sampled textures group 3 states: what the frame takes of a stage's (`max_sampled_textures`) before a
/// material's.
pub const FRAME_TEXTURES: u32 = {
    let mut count = 0;
    let mut at = 0;
    while at < GROUP_LIGHTING_ENTRIES.len() {
        if matches!(
            GROUP_LIGHTING_ENTRIES[at].kind,
            BindingKind::Texture { .. }
        ) {
            count += 1;
        }
        at += 1;
    }
    count
};
