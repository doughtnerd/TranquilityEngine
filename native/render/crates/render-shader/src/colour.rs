//! The colour pass's lit fragment (task F5; `native/render/shaders/colour.wgsl`, [`crate::COLOUR_SOURCE`]): what a pass
//! needs to draw with it without reading the WGSL. Its groups 0 to 2 are the geometry template's
//! ([`crate::geometry::bind`]); this module gives the rest.
//!
//! - [`MODULE`], [`SOURCE`], [`compose`]: the module composed with the template included as a library, for a
//!   [`GeometryVariant`] (every variant the geometry pass draws has its colour twin); [`compose_with`] for a kind's
//!   hooks ([`crate::kind`]).
//! - [`entry`]: the fragment entry (the vertex stages are the template's, [`crate::geometry::entry`]).
//! - [`bind`] and [`GROUP_LIGHTING_ENTRIES`]: group 3, its seven bindings and what a bind group layout entry says of
//!   each, in this crate's own terms ([`BindingKind`]) as `geometry` gives its formats (no GPU dependency here).
//! - [`LIGHTING_BYTES`], [`lighting_offset`], [`LightingInputs`], [`pack_lighting`]: the `Lighting` uniform, written as
//!   the shader reads it.
//! - [`SHADOWS_BYTES`], [`shadows_offset`], [`ShadowsInputs`], [`pack_shadows`]: the shadow receiver's contract (seam
//!   S0a of milestone CM2), the `Shadows` uniform and the cascades' depth array with its two samplers (bindings 3 to
//!   6), which the fragment's `sun_shadow` reads (task D7′: Babylon's cascaded receiver) for the light the `Lighting`
//!   block names ([`LightingInputs::sun_shadow`], [`sun_shadow_of`]).
//! - [`brdf`]: Babylon's environment BRDF table (the data, its texture's shape and format, its sampler),
//!   included from `native/render/data/environment_brdf.bin`, which `tools/environment-brdf/make.mjs` makes.
//!
//! The constants are checked against naga's reflection of the composed module (`tests/colour_constants.rs`); where
//! they and the shader disagree, the shader is right.

use crate::compose::{compose as compose_text, ComposeError, Composed, Includes};
use crate::geometry::{self, GeometryVariant, TargetFormat};
use crate::kind::Hooks;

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

/// The colour module of `variant` for a kind ([`crate::kind`]): as [`compose`], with the defines of the hooks `hooks`
/// fills and their chunks as modules beside the geometry template. [`Hooks::NONE`] gives [`compose`]'s bytes.
pub fn compose_with(variant: GeometryVariant, hooks: &Hooks) -> Result<Composed, ComposeError> {
    let defines = geometry::with_hooks(&variant.defines(), hooks);
    compose_text(MODULE, SOURCE, &defines, &WithGeometry(hooks))
}

/// The geometry template and a kind's chunks.
struct WithGeometry<'h>(&'h Hooks);

impl Includes for WithGeometry<'_> {
    fn source(&self, name: &str) -> Option<&str> {
        if name == geometry::MODULE {
            Some(geometry::SOURCE)
        } else {
            self.0.source(name)
        }
    }
}

/// The entry points of the colour module's own.
pub mod entry {
    /// The lit fragment: one `vec4f` at location 0, `scene_colour` (rgba16float, linear HDR). Its vertex stages are
    /// the template's ([`crate::geometry::entry::VERTEX_ALL`] and the others), with the geometry pass's cull and front
    /// face for the same variant and entry.
    pub const FRAGMENT: &str = "colour";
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
    /// `shadows`: the `Shadows` uniform, [`super::SHADOWS_BYTES`] ([`super::pack_shadows`]): the cascaded lights'
    /// receiver values, as Babylon's cascaded shadow generator binds them a light.
    pub const SHADOWS: u32 = 3;
    /// `shadow_cascades`: `texture_depth_2d_array`, the frame graph's `shadow.cascades` (a layer a cascade of every
    /// cascaded light, a light's from its `params.y`), every layer through one `D2Array` view; a 1×1 depth array
    /// holding the far plane in a frame without it.
    pub const SHADOW_CASCADES: u32 = 4;
    /// `shadow_compare`: a comparison sampler (less, linear, clamped), PCF's: Babylon's map with its comparison
    /// function on (`ShadowGenerator`'s `useHardwarePCF` read with `textureSampleCompareLevel`).
    pub const SHADOW_COMPARE: u32 = 5;
    /// `shadow_depth_sampler`: a non-filtering sampler (nearest, clamped), PCSS's blocker search: Babylon binds the
    /// same map a second time as a plain depth texture for it (`shadowTexture` beside `depthTexture`); here the one
    /// `texture_depth_2d_array` is read through it with `textureSampleLevel`, which a depth texture allows only with a
    /// non-filtering sampler.
    pub const SHADOW_DEPTH_SAMPLER: u32 = 6;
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
    /// A `texture_depth_2d_array`: sample type depth, view dimension 2D array, not multisampled.
    DepthTexture2dArray,
    /// A comparison sampler (`sampler_comparison`).
    ComparisonSampler,
    /// A non-filtering sampler (`sampler`, nearest), the only plain sampler a depth texture may be read with.
    NonFilteringSampler,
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
pub const GROUP_LIGHTING_ENTRIES: [GroupEntry; 7] = [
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
    GroupEntry {
        binding: bind::SHADOWS,
        visibility: stage::FRAGMENT,
        kind: BindingKind::Uniform {
            min_size: SHADOWS_BYTES as u64,
        },
    },
    GroupEntry {
        binding: bind::SHADOW_CASCADES,
        visibility: stage::FRAGMENT,
        kind: BindingKind::DepthTexture2dArray,
    },
    GroupEntry {
        binding: bind::SHADOW_COMPARE,
        visibility: stage::FRAGMENT,
        kind: BindingKind::ComparisonSampler,
    },
    GroupEntry {
        binding: bind::SHADOW_DEPTH_SAMPLER,
        visibility: stage::FRAGMENT,
        kind: BindingKind::NonFilteringSampler,
    },
];

/// The sampled textures group 3 states: what the frame takes of a stage's (`max_sampled_textures`) before a
/// material's.
pub const FRAME_TEXTURES: u32 = {
    let mut count = 0;
    let mut at = 0;
    while at < GROUP_LIGHTING_ENTRIES.len() {
        if matches!(
            GROUP_LIGHTING_ENTRIES[at].kind,
            BindingKind::Texture2dFloat { .. } | BindingKind::DepthTexture2dArray
        ) {
            count += 1;
        }
        at += 1;
    }
    count
};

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
    /// `ambient_direction.xyz`: the ambient light's direction, of length 1.
    pub const AMBIENT_DIRECTION: usize = 32;
    /// `ambient_direction.w`: the sun's slot in the `Shadows` block plus one, 0 when the sun has no cascades
    /// ([`super::LightingInputs::sun_shadow`]), as an `f32` (exact: at most [`super::SHADOW_LIGHTS`]).
    pub const SUN_SHADOW: usize = 44;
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
    /// The sun's slot in the `Shadows` block plus one (its cascades' light: [`sun_shadow_of`]), 0 when the sun has no
    /// cascades: the light whose shadow multiplies the sun's terms.
    pub sun_shadow: u32,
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
/// unused `w` word 0; the sun's shadow slot at most [`SHADOW_LIGHTS`]). No allocation. Both directions are written as given: the sun's may have any length (the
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
    put(
        out,
        lighting_offset::SUN_SHADOW,
        inputs.sun_shadow.min(SHADOW_LIGHTS as u32) as f32,
    );
    put3(
        out,
        lighting_offset::AMBIENT_RADIANCE,
        inputs.ambient_radiance,
    );
    put(out, lighting_offset::AMBIENT_RADIANCE + 12, 0.0);
}

/// The cascaded lights the `Shadows` uniform holds (`FrameSettings.cascaded_lights` at most, `CASCADED_LIGHTS_MOST`).
pub const SHADOW_LIGHTS: usize = 4;
/// The cascades a light of the `Shadows` uniform holds (`CASCADES_MOST`).
pub const SHADOW_CASCADES: usize = 4;
/// Bytes of one light in the `Shadows` uniform (`struct ShadowLight`).
pub const SHADOW_LIGHT_BYTES: usize = 400;
/// Bytes of the `Shadows` uniform (`struct Shadows`: a `vec4u` of counts, then [`SHADOW_LIGHTS`] lights).
pub const SHADOWS_BYTES: usize = 16 + SHADOW_LIGHTS * SHADOW_LIGHT_BYTES;

/// Byte offsets in the `Shadows` uniform. A light's members are at [`LIGHTS`](shadows_offset::LIGHTS) plus its slot
/// times [`super::SHADOW_LIGHT_BYTES`] plus the member's offset below.
pub mod shadows_offset {
    /// `counts.x`: the cascaded lights the block holds this frame, 0 to [`super::SHADOW_LIGHTS`]; y, z, w 0.
    pub const COUNT: usize = 0;
    /// `lights`: the first light's slot. Slot 0 is the frame's main light (`light_flags::MAIN`) when it has cascades,
    /// the others follow in light row order, as the cascade view rows do.
    pub const LIGHTS: usize = 16;
    /// `matrices`: a cascade's light matrix a cascade (column-major `mat4x4f`), Babylon's `lightMatrix{X}[i]`
    /// (`CascadedShadowGenerator.getCSMTransformMatrix`): the cascade view row's `view_projection`.
    pub const MATRICES: usize = 0;
    /// `view_frustum_z`: a cascade's far split a lane, view space (Babylon's `viewFrustumZ{X}`): `CascadeView.split` y.
    pub const VIEW_FRUSTUM_Z: usize = 256;
    /// `frustum_lengths`: a cascade's far less near split a lane (Babylon's `frustumLengths{X}`).
    pub const FRUSTUM_LENGTHS: usize = 272;
    /// `light_size_uv_correction`: two `vec4f`, a cascade's `vec2` (x, y) each half (cascades 0 and 1 in the first,
    /// 2 and 3 in the second): Babylon's `lightSizeUVCorrection{X}`, PCSS's.
    pub const LIGHT_SIZE_UV_CORRECTION: usize = 288;
    /// `depth_correction`: a cascade's depth correction a lane (Babylon's `depthCorrection{X}`), PCSS's.
    pub const DEPTH_CORRECTION: usize = 320;
    /// `info`: Babylon's `shadowsInfo{X}`: PCF (darkness, map size, 1 / map size, frustum edge falloff); PCSS
    /// (darkness, 1 / map size, contact hardening light size UV ratio times the map size, frustum edge falloff).
    pub const INFO: usize = 336;
    /// `depth_values`: x Babylon's `depthValues{X}.x` (the light's near, `minZ`), y its `.y` (`minZ + maxZ`), z the
    /// cascade blend factor (`cascadeBlendFactor{X}`: 1 / the blend share, 10,000 with no blend), w the penumbra
    /// darkness (`penumbraDarkness{X}`, PCSS's).
    pub const DEPTH_VALUES: usize = 352;
    /// `params`, four `u32`: x the light's cascades (1 to [`super::SHADOW_CASCADES`]), y its first layer in
    /// `shadow_cascades`, z its filter (`shadow_filter`: 0 PCF, 1 PCSS), w PCF's kernel (0 one tap, 1 three by three, 2
    /// five by five: Babylon's `PCF1`, `PCF3`, `PCF5`, the light's softness through `lighting.ts`' `shadowKernel`).
    pub const PARAMS: usize = 368;
    /// `light`, four `u32`: x the light's row in the light table (14); y 1 for a plain directional map (task C18: one
    /// layer, `first_layer`, read as Babylon's `ShadowGenerator` receiver reads it, matrix 0 its transform), 0 for
    /// cascades; z, w 0.
    pub const LIGHT: usize = 384;
}

/// One cascaded light of the `Shadows` uniform: plain values, as the shadow pass (task C17) gives them from the cascade
/// view rows task F8 wrote. Every field is written as given.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ShadowLightInputs {
    /// A cascade's light matrix, column-major, a cascade ([`shadows_offset::MATRICES`]).
    pub matrices: [[f32; 16]; SHADOW_CASCADES],
    /// A cascade's far split in view space ([`shadows_offset::VIEW_FRUSTUM_Z`]).
    pub view_frustum_z: [f32; SHADOW_CASCADES],
    /// A cascade's far less near split ([`shadows_offset::FRUSTUM_LENGTHS`]).
    pub frustum_lengths: [f32; SHADOW_CASCADES],
    /// A cascade's PCSS light size correction ([`shadows_offset::LIGHT_SIZE_UV_CORRECTION`]).
    pub light_size_uv_correction: [[f32; 2]; SHADOW_CASCADES],
    /// A cascade's PCSS depth correction ([`shadows_offset::DEPTH_CORRECTION`]).
    pub depth_correction: [f32; SHADOW_CASCADES],
    /// Babylon's `shadowsInfo` ([`shadows_offset::INFO`]).
    pub info: [f32; 4],
    /// The light's near and near plus far ([`shadows_offset::DEPTH_VALUES`] x and y).
    pub depth_values: [f32; 2],
    /// The cascade blend factor ([`shadows_offset::DEPTH_VALUES`] z).
    pub cascade_blend_factor: f32,
    /// PCSS's penumbra darkness ([`shadows_offset::DEPTH_VALUES`] w).
    pub penumbra_darkness: f32,
    /// The light's cascades, first layer, filter and PCF kernel ([`shadows_offset::PARAMS`]).
    pub cascade_count: u32,
    pub first_layer: u32,
    pub filter: u32,
    pub kernel: u32,
    /// The light's row in the light table ([`shadows_offset::LIGHT`] x).
    pub light: u32,
    /// 1: a plain directional map, not cascades ([`shadows_offset::LIGHT`] y).
    pub plain: u32,
}

/// The `Shadows` uniform's inputs. [`Default`]: no cascaded light, every value 0, what the colour pass writes until
/// the shadow pass gives it lights.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ShadowsInputs {
    /// The lights in use, 0 to [`SHADOW_LIGHTS`]; the slots after them are written as given (zero by default) and
    /// never read.
    pub count: u32,
    pub lights: [ShadowLightInputs; SHADOW_LIGHTS],
}

fn put_at(out: &mut [u8], offset: usize, value: [u8; 4]) {
    out[offset..offset + 4].copy_from_slice(&value);
}

/// Writes the `Shadows` uniform's bytes (little-endian, WebGPU's) for `inputs` into `out`, every byte of it (the
/// unused lanes 0). No allocation.
pub fn pack_shadows(inputs: &ShadowsInputs, out: &mut [u8; SHADOWS_BYTES]) {
    out[..shadows_offset::LIGHTS].fill(0);
    put_at(out, shadows_offset::COUNT, inputs.count.to_le_bytes());
    for (slot, light) in inputs.lights.iter().enumerate() {
        let base = shadows_offset::LIGHTS + slot * SHADOW_LIGHT_BYTES;
        let at = |member: usize, lane: usize| base + member + 4 * lane;
        for (cascade, matrix) in light.matrices.iter().enumerate() {
            for (k, v) in matrix.iter().enumerate() {
                put_at(
                    out,
                    at(shadows_offset::MATRICES, 16 * cascade + k),
                    v.to_le_bytes(),
                );
            }
        }
        for cascade in 0..SHADOW_CASCADES {
            put_at(
                out,
                at(shadows_offset::VIEW_FRUSTUM_Z, cascade),
                light.view_frustum_z[cascade].to_le_bytes(),
            );
            put_at(
                out,
                at(shadows_offset::FRUSTUM_LENGTHS, cascade),
                light.frustum_lengths[cascade].to_le_bytes(),
            );
            put_at(
                out,
                at(shadows_offset::DEPTH_CORRECTION, cascade),
                light.depth_correction[cascade].to_le_bytes(),
            );
            for (k, v) in light.light_size_uv_correction[cascade].iter().enumerate() {
                put_at(
                    out,
                    at(shadows_offset::LIGHT_SIZE_UV_CORRECTION, 2 * cascade + k),
                    v.to_le_bytes(),
                );
            }
        }
        for (k, v) in light.info.iter().enumerate() {
            put_at(out, at(shadows_offset::INFO, k), v.to_le_bytes());
        }
        let depth_values = [
            light.depth_values[0],
            light.depth_values[1],
            light.cascade_blend_factor,
            light.penumbra_darkness,
        ];
        for (k, v) in depth_values.iter().enumerate() {
            put_at(out, at(shadows_offset::DEPTH_VALUES, k), v.to_le_bytes());
        }
        let params = [
            light.cascade_count,
            light.first_layer,
            light.filter,
            light.kernel,
        ];
        for (k, v) in params.iter().enumerate() {
            put_at(out, at(shadows_offset::PARAMS, k), v.to_le_bytes());
        }
        let ids = [light.light, light.plain, 0, 0];
        for (k, v) in ids.iter().enumerate() {
            put_at(out, at(shadows_offset::LIGHT, k), v.to_le_bytes());
        }
    }
}

/// The `Lighting` block's [`LightingInputs::sun_shadow`] for the sun of the light table's row `sun_row`: the slot of
/// `inputs` (the shadowed suns in use: cascades, or a plain map, which has one) whose light is that row, plus one; 0
/// when the sun has no map (or there is no sun row: the default rig's).
pub fn sun_shadow_of(inputs: &ShadowsInputs, sun_row: Option<u32>) -> u32 {
    let Some(row) = sun_row else {
        return 0;
    };
    let count = (inputs.count as usize).min(SHADOW_LIGHTS);
    inputs.lights[..count]
        .iter()
        .position(|light| light.cascade_count > 0 && light.light == row)
        .map_or(0, |slot| slot as u32 + 1)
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

    /// The table's texels, rows from v = 0 (perceptual roughness 0; Babylon's, made with no Y flip), each from u = 0
    /// (NdotV 0), half floats little-endian, no header: upload as they are, no flip.
    pub const DATA: &[u8] = include_bytes!("../../../data/environment_brdf.bin");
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
