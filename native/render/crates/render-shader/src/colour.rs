//! The colour pass's lit fragment (task F5; `native/render/shaders/colour.wgsl`, [`crate::COLOUR_SOURCE`]): what a pass
//! needs to draw with it without reading the WGSL. Its groups 0 to 2 are the geometry template's
//! ([`crate::geometry::bind`]); this module gives the rest.
//!
//! - [`MODULE`], [`SOURCE`], [`compose`]: the module composed with the template included as a library, for a
//!   [`GeometryVariant`] (every variant the geometry pass draws has its colour twin).
//! - [`entry`]: the fragment entry (the vertex stages are the template's, [`crate::geometry::entry`]).
//! - [`bind`] and [`GROUP_LIGHTING_ENTRIES`]: group 3, its three bindings and what a bind group layout entry says of
//!   each, in this crate's own terms ([`BindingKind`]) as `geometry` gives its formats (no GPU dependency here).
//! - [`LIGHTING_BYTES`], [`lighting_offset`], [`LightingInputs`], [`pack_lighting`]: the `Lighting` uniform, written as
//!   the shader reads it.
//! - [`brdf`]: Babylon's environment BRDF table (the data, its texture's shape and format, its row order, its sampler),
//!   included from `native/render/data/environment_brdf.bin`, which `tools/environment-brdf/make.mjs` makes.
//!
//! The constants are checked against naga's reflection of the composed module (`tests/colour_constants.rs`); where
//! they and the shader disagree, the shader is right.

use crate::compose::{compose as compose_text, ComposeError, Composed};
use crate::geometry::{self, GeometryVariant, TargetFormat};

/// The colour module's name (the composer's root).
pub const MODULE: &str = "colour";

/// The colour module's text as built in.
pub const SOURCE: &str = crate::COLOUR_SOURCE;

/// The colour module of `variant`: [`SOURCE`] with the variant's defines and the geometry template as its include.
/// (`colour.wgsl` defines [`geometry::LIBRARY_DEFINE`] itself.)
pub fn compose(variant: GeometryVariant) -> Result<Composed, ComposeError> {
    let includes: [(&str, &str); 1] = [(geometry::MODULE, geometry::SOURCE)];
    compose_text(MODULE, SOURCE, &variant.defines(), &includes[..])
}

/// The entry points of the colour module's own.
pub mod entry {
    /// The lit fragment: one `vec4f` at location 0, `scene_colour` (rgba16float, linear HDR). Its vertex stages are
    /// the template's ([`crate::geometry::entry::VERTEX_ALL`] and the others), with the geometry pass's cull and front
    /// face for the same variant and entry.
    pub const FRAGMENT: &str = "colour";
    /// `scene_colour`'s location.
    pub const TARGET_LOCATION: u32 = 0;
}

/// Group 3, the colour pass's lighting. Groups 0 to 2 are the template's, bound as the geometry pass binds them.
pub mod bind {
    /// Group 3 (the last WebGPU guarantees: maxBindGroups 4).
    pub const GROUP_LIGHTING: u32 = 3;
    /// The `Lighting` uniform, [`super::LIGHTING_BYTES`] ([`super::pack_lighting`]).
    pub const LIGHTING: u32 = 0;
    /// `environment_brdf`: `texture_2d<f32>`, the table of [`super::brdf`].
    pub const ENVIRONMENT_BRDF: u32 = 1;
    /// `environment_brdf_sampler`: a filtering sampler ([`super::brdf::SAMPLER`]).
    pub const ENVIRONMENT_BRDF_SAMPLER: u32 = 2;
}

/// What a binding holds, as a bind group layout entry says it (WebGPU's terms).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BindingKind {
    /// A uniform buffer of at least `min_size` bytes, no dynamic offset.
    Uniform { min_size: u64 },
    /// A sampled `texture_2d<f32>`, view dimension 2D, not multisampled; `filterable` when a filtering sampler reads it.
    Texture2dFloat { filterable: bool },
    /// A filtering sampler (not a comparison one).
    FilteringSampler,
}

/// Shader stages, as bits (WebGPU's `GPUShaderStage` values, as `render-device`'s `shader_stage`).
pub mod stage {
    pub const VERTEX: u32 = 0x1;
    pub const FRAGMENT: u32 = 0x2;
}

/// One entry of group 3's layout.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GroupEntry {
    pub binding: u32,
    /// Bits of [`stage`].
    pub visibility: u32,
    pub kind: BindingKind,
}

/// Group 3's layout, by binding. Only the fragment stage reads it.
pub const GROUP_LIGHTING_ENTRIES: [GroupEntry; 3] = [
    GroupEntry {
        binding: bind::LIGHTING,
        visibility: stage::FRAGMENT,
        kind: BindingKind::Uniform {
            min_size: LIGHTING_BYTES as u64,
        },
    },
    GroupEntry {
        binding: bind::ENVIRONMENT_BRDF,
        visibility: stage::FRAGMENT,
        kind: BindingKind::Texture2dFloat { filterable: true },
    },
    GroupEntry {
        binding: bind::ENVIRONMENT_BRDF_SAMPLER,
        visibility: stage::FRAGMENT,
        kind: BindingKind::FilteringSampler,
    },
];

/// Bytes of the `Lighting` uniform (`struct Lighting`: four `vec4f`).
pub const LIGHTING_BYTES: usize = 64;

/// Byte offsets in the `Lighting` uniform: the four members (`vec4f` each) and the scalars packed in their `w`.
pub mod lighting_offset {
    /// `sun_direction.xyz`: the direction the sun's light travels, world space, as given (not normalised: the shader
    /// normalises it and reads its length as the light's distance, as Babylon does).
    pub const SUN_DIRECTION: usize = 0;
    /// `sun_direction.w`: the sun's radius (Babylon's `Light.radius`).
    pub const SUN_RADIUS: usize = 12;
    /// `sun_radiance.rgb`: the sun's linear colour times its intensity.
    pub const SUN_RADIANCE: usize = 16;
    /// `sun_radiance.w`: 1 when the lights have a specular term (Babylon's SPECULARTERM), 0 otherwise.
    pub const SUN_SPECULAR: usize = 28;
    /// `ambient_direction.xyz`: the ambient light's direction, of length 1. w: 0.
    pub const AMBIENT_DIRECTION: usize = 32;
    /// `ambient_radiance.rgb`: the ambient light's linear colour times its intensity (sky and ground alike). w: 0.
    pub const AMBIENT_RADIANCE: usize = 48;
}

/// The inputs of the `Lighting` uniform: plain values, as the frame's light rows give them.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LightingInputs {
    /// The direction the sun's light travels (minus the direction to the sun), world space; any length but 0.
    pub sun_direction: [f32; 3],
    /// The sun's radius (Babylon's `Light.radius`: [`Self::BABYLON_SUN_RADIUS`] by default).
    pub sun_radius: f32,
    /// The sun's linear colour times its intensity; black when there is no sun.
    pub sun_radiance: [f32; 3],
    /// Whether the sun's specular colour is not black (Babylon's SPECULARTERM: without it no light has a specular
    /// term, the ambient light's included).
    pub sun_specular: bool,
    /// The ambient light's direction, of length 1 (Babylon normalises a hemispheric light's, hemisphericLight.pure.js
    /// 87-88; the engine's is +Y).
    pub ambient_direction: [f32; 3],
    /// The ambient light's linear colour times its intensity; black when there is none.
    pub ambient_radiance: [f32; 3],
}

impl LightingInputs {
    /// Babylon's default `Light.radius` (light.js 252), which the engine never sets.
    pub const BABYLON_SUN_RADIUS: f32 = 0.00001;
}

fn put(out: &mut [u8; LIGHTING_BYTES], offset: usize, value: f32) {
    out[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
}

fn put3(out: &mut [u8; LIGHTING_BYTES], offset: usize, value: [f32; 3]) {
    for (i, v) in value.iter().enumerate() {
        put(out, offset + 4 * i, *v);
    }
}

/// Writes the `Lighting` uniform's bytes (little-endian f32, WebGPU's) for `inputs` into `out`, every byte of it (the
/// two unused `w` words 0). No allocation. Both directions are written as given: the sun's may have any length (the
/// shader normalises it), the ambient light's must have length 1 (the shader's wrapped NdotL reads it as it is).
pub fn pack_lighting(inputs: &LightingInputs, out: &mut [u8; LIGHTING_BYTES]) {
    put3(out, lighting_offset::SUN_DIRECTION, inputs.sun_direction);
    put(out, lighting_offset::SUN_RADIUS, inputs.sun_radius);
    put3(out, lighting_offset::SUN_RADIANCE, inputs.sun_radiance);
    put(
        out,
        lighting_offset::SUN_SPECULAR,
        if inputs.sun_specular { 1.0 } else { 0.0 },
    );
    put3(
        out,
        lighting_offset::AMBIENT_DIRECTION,
        inputs.ambient_direction,
    );
    put(out, lighting_offset::AMBIENT_DIRECTION + 12, 0.0);
    put3(
        out,
        lighting_offset::AMBIENT_RADIANCE,
        inputs.ambient_radiance,
    );
    put(out, lighting_offset::AMBIENT_RADIANCE + 12, 0.0);
}

/// Babylon's environment BRDF table, as the lit fragment samples it: Babylon 9.32.0's `environmentBRDFTexture`
/// (`@babylonjs/core/Misc/brdfTextureTools.js`), decoded from its RGBD PNG exactly as Babylon expands it
/// (`tools/environment-brdf/make.mjs` gives each step with its file and line; `native/render/data/
/// environment_brdf.json` records the source, version, licence and SHA-256). Apache-2.0, copyright The Babylon.js
/// contributors (`THIRD_PARTY_NOTICES.md`, "Render core").
///
/// One level of `WIDTH` × `HEIGHT` `FORMAT` texels. Channels: r the weight of F90 − F0 and g of F0 in the
/// split-sum reflectance (Babylon's height-correlated form, `(F90 − F0) · r + F0 · g`; g is the directional albedo
/// the multiple-scattering energy conservation divides by), b the sheen term, a 1. Read at (u, v) = (NdotV,
/// perceptual roughness).
pub mod brdf {
    use super::TargetFormat;

    /// The table's texels, rows from v = 0, half floats little-endian, no header: upload as they are, no flip.
    pub const DATA: &[u8] = include_bytes!("../../../data/environment_brdf.bin");
    /// [`crate::fnv1a64`] of [`DATA`]. The render module's source hash (`render-wasm`'s `source_hash.rs`) covers `.rs`
    /// and `.wgsl` files, not the data file: this constant puts the table's identity in a hashed file, so a new table
    /// changes the source hash (and `tests/colour_constants.rs` fails until it is updated here).
    pub const DATA_FNV1A64: u64 = 0x84da_0e67_976c_160e;
    /// Texels a row (along u, NdotV from 0 to 1).
    pub const WIDTH: u32 = 256;
    /// Rows (along v, perceptual roughness from 0 to 1).
    pub const HEIGHT: u32 = 256;
    /// Mip levels: one (Babylon's has no mips).
    pub const MIP_LEVELS: u32 = 1;
    /// The texture's format (Babylon expands the table to half floats).
    pub const FORMAT: TargetFormat = TargetFormat::Rgba16Float;
    /// Channels a texel.
    pub const CHANNELS: u32 = 4;
    /// Bytes a texel.
    pub const BYTES_PER_TEXEL: u32 = CHANNELS * 2;
    /// Bytes a row of [`DATA`] (a multiple of 256, as WebGPU's `bytesPerRow` must be).
    pub const BYTES_PER_ROW: u32 = WIDTH * BYTES_PER_TEXEL;
    /// The row order: [`DATA`]'s first row is v = 0, perceptual roughness 0 (and its first texel u = 0, NdotV 0).
    pub const ROW_ORDER: RowOrder = RowOrder::RoughnessZeroFirst;

    /// Which roughness [`DATA`]'s first row holds.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum RowOrder {
        /// Row 0 at roughness 0 (v = 0): Babylon's, made with no Y flip.
        RoughnessZeroFirst,
    }

    /// The sampler's filter.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum Filter {
        Nearest,
        Linear,
    }

    /// The sampler's address mode.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum Address {
        ClampToEdge,
        Repeat,
    }

    /// The table's sampler: Babylon's (`brdfTextureTools.js` 32 bilinear, 41-42 clamped).
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub struct Sampler {
        /// u, v and w.
        pub address: [Address; 3],
        pub mag: Filter,
        pub min: Filter,
        /// One level: the mip filter reads nothing.
        pub mip: Filter,
    }

    /// Bilinear, clamped to the edges.
    pub const SAMPLER: Sampler = Sampler {
        address: [Address::ClampToEdge; 3],
        mag: Filter::Linear,
        min: Filter::Linear,
        mip: Filter::Nearest,
    };
}
