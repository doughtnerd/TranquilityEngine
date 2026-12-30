//! The PBR surface template's geometry outputs (task C15; `core-frame.md` section 3, f1): the template text
//! (`native/render/shaders/geometry.wgsl`), its variants, and the contract the geometry pass (C7b) and the material
//! rows' host half (`frame/materialRows.ts`, wave 2) draw it by: entry points, bindings, the byte layout of its three
//! records, and its targets.
//!
//! - [`GeometryVariant`]: the variant bits, their defines ([`GeometryVariant::defines`]) and the composed module
//!   ([`GeometryVariant::compose`], and [`GeometryVariant::compose_with`] for a kind's hooks, [`crate::kind`]). Every
//!   variant validates (`tests/geometry_variants.rs`, naga as `tests/naga.rs`).
//! - [`entry`]: the stages' entry points. [`bind`]: the groups and bindings. [`MaterialTexture`] and
//!   [`MATERIAL_TEXTURES`]: the textures a material binds and the formats they are expected in.
//! - [`ViewValues`], [`MaterialValues`], [`write_instance`]: the three records, written as the shader reads them
//!   (their offsets are checked against naga's layout of the shader's structs).
//! - [`TARGETS`]: the geometry outputs, by location, with their formats (Babylon's).
//! - [`LIBRARY_DEFINE`]: what the colour pass (F5) defines to include the template without its geometry fragment stage
//!   and use its vertex stage and `evaluate_surface`.
//!
//! The encodings are Babylon's, each cited in the template; the template's pure functions are evaluated against
//! oracles in `tests/geometry_outputs.rs` (naga's constant evaluator runs the shader's own expressions).
//!
//! Not a per-frame path: composing happens when a pipeline is first asked for. The record writers allocate nothing.

use alloc::vec::Vec;

use crate::compose::{compose, ComposeError, Composed, Define, NoIncludes};
use crate::kind::Hooks;

/// The template's module name (the pack's and `#include`'s: `#include <geometry>`).
pub const MODULE: &str = "geometry";

/// The template's text as built in.
pub const SOURCE: &str = include_str!("../../../shaders/geometry.wgsl");

/// Defined by a module that includes the template as a library: the bindings, the vertex stage and
/// `evaluate_surface(in: VertexOut, front: bool) -> Surface`, without the geometry fragment stage and its outputs.
pub const LIBRARY_DEFINE: &str = "GEOMETRY_LIBRARY";

/// The stages' entry points.
pub mod entry {
    /// Every instance of the draw's range.
    pub const VERTEX_ALL: &str = "vertex_all";
    /// Of a range with mirrored and plain instances, the plain ones (the others land on a point and draw nothing).
    pub const VERTEX_PLAIN: &str = "vertex_plain";
    /// Of a range with mirrored and plain instances, the mirrored ones: drawn with the pipeline whose front face is
    /// turned round, as Babylon turns a mirrored mesh's side orientation round.
    pub const VERTEX_MIRRORED: &str = "vertex_mirrored";
    /// The geometry outputs (not in the library).
    pub const FRAGMENT: &str = "fragment";
}

/// The groups and bindings. A variant that does not read a binding does not declare it, so one pipeline layout
/// (every binding below) serves every variant.
pub mod bind {
    /// Group 0: the view.
    pub const GROUP_VIEW: u32 = 0;
    /// The view's values, a uniform of [`super::VIEW_BYTES`] ([`super::ViewValues`]).
    pub const VIEW: u32 = 0;
    /// Group 1: the material.
    pub const GROUP_MATERIAL: u32 = 1;
    /// The material's values, a uniform of [`super::MATERIAL_BYTES`] ([`super::MaterialValues`]). Read by the vertex
    /// stage (the UV transform) and the fragment stage: its layout entry is visible to both.
    pub const MATERIAL: u32 = 0;
    /// The base colour texture, `texture_2d<f32>`.
    pub const BASE_COLOUR_TEXTURE: u32 = 1;
    /// The base colour texture's sampler: the material's `sampler` bits of `MATERIAL_TEXTURE_BASE_COLOR`.
    pub const BASE_COLOUR_SAMPLER: u32 = 2;
    /// The normal map, `texture_2d<f32>`.
    pub const NORMAL_TEXTURE: u32 = 3;
    /// The normal map's sampler (`MATERIAL_TEXTURE_NORMAL`'s bits).
    pub const NORMAL_SAMPLER: u32 = 4;
    /// The metal-roughness texture, `texture_2d<f32>`.
    pub const METAL_ROUGHNESS_TEXTURE: u32 = 5;
    /// The metal-roughness texture's sampler (`MATERIAL_TEXTURE_METAL_ROUGH`'s bits).
    pub const METAL_ROUGHNESS_SAMPLER: u32 = 6;
    /// The emissive texture, `texture_2d<f32>`.
    pub const EMISSIVE_TEXTURE: u32 = 7;
    /// The emissive texture's sampler (`MATERIAL_TEXTURE_EMISSIVE`'s bits).
    pub const EMISSIVE_SAMPLER: u32 = 8;
    /// **A material's own block** (seam S0h; layout revision 12's `Material.values`): a uniform a registered
    /// shader's or a plugin's module-scope code declares (`@group(1) @binding(9) var<uniform> …`), at most
    /// [`OWN_VALUES_BYTES_MOST`] bytes. The same number in all four templates' group 1 (the casters' too), visible
    /// to both stages; a material that names no block binds zeroes.
    pub const MATERIAL_VALUES: u32 = 9;
    /// The most bytes a material's own block holds: what is bound for a row that names none.
    pub const OWN_VALUES_BYTES_MOST: u32 = 1024;
    /// The material's first texture slot of its own (`Material.textures`: slots 4 to 11), and how many there are.
    pub const OWN_TEXTURE_FIRST: u32 = 4;
    pub const OWN_TEXTURES: usize = 8;
    /// The binding of own texture slot `slot` (4 to 11), a `texture_2d<f32>` (filterable), visible to both stages:
    /// 10, 12, … 24. The same in all four templates.
    pub const fn own_texture(slot: u32) -> u32 {
        10 + 2 * (slot - OWN_TEXTURE_FIRST)
    }
    /// The binding of that slot's sampler (the row's `texture_samplers` bits of the slot): 11, 13, … 25.
    pub const fn own_sampler(slot: u32) -> u32 {
        own_texture(slot) + 1
    }
    /// **A draw's own textures** ([`DRAW_TEXTURES`] at most; `DrawRecord::with_textures` in the core): texture `i`
    /// is bound at the material's own slot `DRAW_TEXTURE_SLOTS[i]`, in the place of the row's, with that slot's
    /// sampler.
    pub const DRAW_TEXTURES: usize = 2;
    pub const DRAW_TEXTURE_SLOTS: [u32; DRAW_TEXTURES] = [10, 11];
    /// Group 2: the draw's instances.
    pub const GROUP_INSTANCES: u32 = 2;
    /// The instances, a read-only storage array of [`super::INSTANCE_STRIDE`]-byte records ([`super::write_instance`]),
    /// indexed by `instance_index` (the draw's first instance and on).
    pub const INSTANCES: u32 = 0;
}

/// The vertex buffer's locations: 32-bit floats, interleaved in this order (`render_abi`'s `mesh_vertex_layout`).
pub mod location {
    /// Position, `vec3f`.
    pub const POSITION: u32 = 0;
    /// Normal, `vec3f` (variant [`super::GeometryVariant::NORMAL`]).
    pub const NORMAL: u32 = 1;
    /// UV, `vec2f` (variant [`super::GeometryVariant::UV`]).
    pub const UV: u32 = 2;
    /// The vertex colour, linear rgba, `vec4f` (variant [`super::GeometryVariant::VERTEX_COLOR`]): the last four
    /// floats of `render_abi`'s `mesh_vertex_layout` 4 to 7.
    pub const COLOUR: u32 = 3;
    /// The tangent, `vec4f`: xyz the tangent, w its handedness (variant [`super::GeometryVariant::TANGENT`]; the
    /// `TANGENT` stream's buffer, R108).
    pub const TANGENT: u32 = 4;
    /// The second UV set, `vec2f` (variant [`super::GeometryVariant::UV2`]; the `UV2` stream's buffer, R108).
    pub const UV2: u32 = 5;
}

/// The varyings' locations past the built-in ones (ruling R119): the vertex stage's outputs the fragment stage reads,
/// in all four templates. 0 to 8 are the geometry template's own (8 the crossfade's, `FADE`); a kind's
/// (`KIND_VARYINGS`) are from [`varying::KIND_FIRST`] on, to the device's last inter-stage location (15 at WebGPU's
/// default of 16).
pub mod varying {
    /// The second UV set (variant `UV2`), `vec2f`.
    pub const UV2: u32 = 9;
    /// The tangent in world space and its handedness (variant `TANGENT`), `vec4f`.
    pub const TANGENT: u32 = 10;
    /// A shader's or plugin's own two `vec4f` (`VertexCtx.own0`, `own1`), declared under
    /// [`crate::context::OWN_VARYINGS`].
    pub const OWN0: u32 = 11;
    pub const OWN1: u32 = 12;
    /// A kind's first.
    pub const KIND_FIRST: u32 = 13;
    /// The first two columns of the instance's normal matrix (variant `NORMAL_MAP_OBJECT_SPACE`), two flat `vec4f`,
    /// the first's w the draw's geometry flags and the second's the instance's crossfade: in the kinds' band, so a
    /// kind with varyings of its own has no object-space normal map.
    pub const OBJECT_X: u32 = 13;
    pub const OBJECT_Y: u32 = 14;
    /// The third column, `vec3f`, in the place of the flags' own varying.
    pub const OBJECT_Z: u32 = 4;
    /// The object-space position a hashed cutout's threshold is made from (variant `ALPHA_HASHED`; the casters'
    /// `HASHED`), `vec3f`: a hashed variant leaves a kind 13 and 14.
    pub const HASHED: u32 = 15;
    /// The most varyings a variant may have: WebGPU's default of 16, less one for the fragment stage's
    /// `front_facing`.
    pub const MOST: usize = 15;
}

/// One variant of the template: a set of the bits below, made canonical by [`GeometryVariant::new`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct GeometryVariant(u16);

/// The defines of the variant bits, bit `i`'s at index `i`: the bits a variant has ([`GeometryVariant::ALL_BITS`]),
/// then the reserved ones ([`GeometryVariant::RESERVED`]), whose names are fixed here and which no variant has until
/// their task fills them.
const DEFINE_NAMES: [&str; GeometryVariant::BITS as usize] = [
    "NORMAL",
    "UV",
    "CUTOUT",
    "TWO_SIDED",
    "BASE_COLOUR_MAP",
    "NORMAL_MAP",
    "METAL_ROUGHNESS_MAP",
    "EMISSIVE_MAP",
    "VERTEX_COLOR",
    "NORMAL_MAP_GREEN_DOWN",
    "FADE",
    "NORMAL_MAP_OBJECT_SPACE",
    "UV2",
    "TANGENT",
    "ALPHA_HASHED",
    "LIGHTMAP",
];

impl GeometryVariant {
    /// The mesh has normals (vertex location 1).
    pub const NORMAL: u16 = 1 << 0;
    /// The mesh has a UV set (vertex location 2).
    pub const UV: u16 = 1 << 1;
    /// The material tests alpha at its cutoff (Babylon's ALPHATEST; a cutout surface).
    pub const CUTOUT: u16 = 1 << 2;
    /// Drawn from both sides: a back face's normal turns round. The pipeline culls nothing.
    pub const TWO_SIDED: u16 = 1 << 3;
    /// A base colour texture (sRGB format). Needs [`Self::UV`].
    pub const BASE_COLOUR_MAP: u16 = 1 << 4;
    /// A normal map (linear format), tangent-space unless [`Self::NORMAL_MAP_OBJECT_SPACE`]. Needs [`Self::UV`].
    pub const NORMAL_MAP: u16 = 1 << 5;
    /// A metal-roughness texture: roughness in green, metal in blue (linear format). Needs [`Self::UV`].
    pub const METAL_ROUGHNESS_MAP: u16 = 1 << 6;
    /// An emissive texture (sRGB format): the surface evaluation reads it; no geometry output does. Needs
    /// [`Self::UV`].
    pub const EMISSIVE_MAP: u16 = 1 << 7;
    /// The mesh's vertex colours (vertex location 3) multiply the base colour's rgb (the material's
    /// `surface_flags::VERTEX_COLOR`).
    pub const VERTEX_COLOR: u16 = 1 << 8;
    /// The normal map's green points down (DirectX's; the material's `surface_flags::NORMAL_MAP_GREEN_DOWN`): it is
    /// turned round when read. Needs [`Self::NORMAL_MAP`].
    pub const NORMAL_MAP_GREEN_DOWN: u16 = 1 << 9;
    /// **The LOD crossfade** (CM3's seam S0e; the batch's `batch_flags::FADE`): the draw's instances fade in or out
    /// through a dither, as the casters' `FADE` does in the shadow maps. A feature of the template, so a draw of any
    /// kind has it (one pipeline takes one kind's chunks, and a fading draw is of any kind). Each instance's fade is
    /// its record's second tag word ([`write_instance`]: `inst_fade`, |f| the progress in sixteenths, negative for
    /// the level coming in); the pattern is Babylon's 4×4 Bayer rank (`render/babylon/lodFade.ts`) moved by the
    /// view's dither index ([`ViewValues::dither`], [`dither_index`]). The fragment stage discards before anything
    /// else, in the geometry pass and in the colour pass alike (`evaluate_surface`).
    pub const FADE: u16 = 1 << 10;

    /// The normal map is in object space (an HLOD proxy's atlas; the material's
    /// `surface_flags::NORMAL_MAP_OBJECT_SPACE`), read with no tangent frame: the texel's normal turned to the world
    /// by the instance's normal matrix (varyings 13, 14 and 4). The strength and the green's convention are not read.
    /// Needs [`Self::NORMAL_MAP`].
    pub const NORMAL_MAP_OBJECT_SPACE: u16 = 1 << 11;
    /// The mesh has a second UV set (the `UV2` stream, vertex location 5; R108): a lightmap's (D5a), a detail map's.
    /// The template carries it to the fragment stage at varying location 9 (R119) and gives it to the slots as
    /// `VertexCtx.uv2` and `SurfaceCtx.uv2` (task D3′, part A).
    pub const UV2: u16 = 1 << 12;
    /// The mesh has tangents (the `TANGENT` stream, vertex location 4; R108): xyz the tangent, w its handedness. The
    /// template carries it, turned to world space, at varying location 10 (R119) and gives it to the slots as
    /// `VertexCtx.tangent` (object space) and `SurfaceCtx.tangent` (world space): a hair's direction (D18′). With
    /// [`Self::NORMAL`] a tangent-space normal map is read in the mesh's own frame (MikkTSpace's rule); without, or
    /// without this bit, in the frame of the screen derivatives.
    pub const TANGENT: u16 = 1 << 13;
    /// The alpha is tested against a hashed threshold centred on the cutoff, not the cutoff itself (the material's
    /// `surface_flags::HASHED_ALPHA`: foliage and hair cards), the same in the geometry and the colour pass: a hash of
    /// the object-space position (varying 15) salted by the view's dither index. Needs [`Self::CUTOUT`].
    pub const ALPHA_HASHED: u16 = 1 << 14;
    /// The draw binds a lightmap (its batch's, at [`bind::DRAW_TEXTURE_SLOTS`]: bindings 22 to 25), read by the
    /// colour pass alone. Needs [`Self::UV2`]. The one lighting input that is a variant (ruling R160).
    pub const LIGHTMAP: u16 = 1 << 15;

    /// The bits a pipeline key keeps for a variant: the ones a variant has and the reserved ones. The scene passes'
    /// own bits start above them (`passes/scene.rs`' `VARIANT_BITS`), so filling a reserved bit moves no key.
    pub const BITS: u32 = 16;
    /// Every bit a variant has: the ones the template reads. A reserved bit is filled by adding it here and writing
    /// its `#ifdef` (its define's name is in the names already), in this file and the templates alone.
    pub const ALL_BITS: u16 = u16::MAX;
    /// The bits reserved and not yet a variant's: none is left.
    pub const RESERVED: u16 = !Self::ALL_BITS;
    /// The maps, every one of which needs [`Self::UV`].
    pub const MAPS: u16 =
        Self::BASE_COLOUR_MAP | Self::NORMAL_MAP | Self::METAL_ROUGHNESS_MAP | Self::EMISSIVE_MAP;

    /// The variant of `bits`, canonical: a bit that is no variant's is dropped, so is a map without [`Self::UV`]
    /// (nothing to read it at), so are [`Self::NORMAL_MAP_GREEN_DOWN`] and [`Self::NORMAL_MAP_OBJECT_SPACE`] without
    /// [`Self::NORMAL_MAP`], the green's convention with an object-space map (it is a tangent space's), 
    /// [`Self::ALPHA_HASHED`] without [`Self::CUTOUT`], and [`Self::LIGHTMAP`] without [`Self::UV2`]. Two inputs that give the same variant draw the same.
    pub const fn new(bits: u16) -> Self {
        let mut bits = bits & Self::ALL_BITS;
        if bits & Self::UV == 0 {
            bits &= !Self::MAPS;
        }
        if bits & Self::NORMAL_MAP == 0 {
            bits &= !(Self::NORMAL_MAP_GREEN_DOWN | Self::NORMAL_MAP_OBJECT_SPACE);
        }
        if bits & Self::NORMAL_MAP_OBJECT_SPACE != 0 {
            bits &= !Self::NORMAL_MAP_GREEN_DOWN;
        }
        if bits & Self::CUTOUT == 0 {
            bits &= !Self::ALPHA_HASHED;
        }
        if bits & Self::UV2 == 0 {
            bits &= !Self::LIGHTMAP;
        }
        GeometryVariant(bits)
    }

    /// The variant's bits (canonical): at most [`Self::ALL_BITS`], so they fit a pipeline key's local bits.
    pub const fn bits(self) -> u16 {
        self.0
    }

    /// Whether the variant has every bit of `bits`.
    pub const fn has(self, bits: u16) -> bool {
        self.0 & bits == bits
    }

    /// The variant's defines, in bit order.
    pub fn defines(self) -> Defines {
        let mut out = Defines {
            list: [Define::on(""); DEFINE_NAMES.len() + 1],
            len: 0,
        };
        for (bit, name) in DEFINE_NAMES.iter().enumerate() {
            if self.0 & (1 << bit) != 0 {
                out.list[out.len] = Define::on(name);
                out.len += 1;
            }
        }
        out
    }

    /// The variant's module: the template composed with [`Self::defines`]. The same bytes as
    /// [`Self::compose_with`] of [`Hooks::NONE`].
    pub fn compose(self) -> Result<Composed, ComposeError> {
        compose(MODULE, SOURCE, &self.defines(), &NoIncludes)
    }

    /// The variant's module for a kind ([`crate::kind`]): the template composed with [`Self::defines`] and the
    /// defines of the hooks `hooks` fills, the hooks' chunks as the modules it includes.
    pub fn compose_with(self, hooks: &Hooks) -> Result<Composed, ComposeError> {
        compose(MODULE, SOURCE, &with_hooks(&self.defines(), hooks), hooks)
    }

    /// Every canonical variant, once each, in increasing bits.
    pub fn all() -> impl Iterator<Item = GeometryVariant> {
        (0..=Self::ALL_BITS).filter_map(|bits| {
            let variant = Self::new(bits);
            (variant.0 == bits).then_some(variant)
        })
    }

    /// The material bindings the variant declares (group [`bind::GROUP_MATERIAL`]), as a bit set of binding numbers:
    /// bit `b` for binding `b`.
    pub const fn material_bindings(self) -> u32 {
        let mut set = 1 << bind::MATERIAL;
        if self.0 & Self::BASE_COLOUR_MAP != 0 {
            set |= (1 << bind::BASE_COLOUR_TEXTURE) | (1 << bind::BASE_COLOUR_SAMPLER);
        }
        if self.0 & Self::NORMAL_MAP != 0 {
            set |= (1 << bind::NORMAL_TEXTURE) | (1 << bind::NORMAL_SAMPLER);
        }
        if self.0 & Self::METAL_ROUGHNESS_MAP != 0 {
            set |= (1 << bind::METAL_ROUGHNESS_TEXTURE) | (1 << bind::METAL_ROUGHNESS_SAMPLER);
        }
        if self.0 & Self::EMISSIVE_MAP != 0 {
            set |= (1 << bind::EMISSIVE_TEXTURE) | (1 << bind::EMISSIVE_SAMPLER);
        }
        if self.0 & Self::LIGHTMAP != 0 {
            let [light, direction] = bind::DRAW_TEXTURE_SLOTS;
            set |= (1 << bind::own_texture(light)) | (1 << bind::own_sampler(light));
            set |= (1 << bind::own_texture(direction)) | (1 << bind::own_sampler(direction));
        }
        set
    }
}

/// A variant's defines, held in place (no allocation); derefs to the slice [`compose`] takes. One spare place, for a
/// caller that adds [`LIBRARY_DEFINE`] with [`Defines::with`].
#[derive(Clone, Copy, Debug)]
pub struct Defines {
    list: [Define<'static>; DEFINE_NAMES.len() + 1],
    len: usize,
}

impl Defines {
    /// These defines and `name` (value 1), when there is room (one place is kept for it).
    pub fn with(mut self, name: &'static str) -> Self {
        if self.len < self.list.len() {
            self.list[self.len] = Define::on(name);
            self.len += 1;
        }
        self
    }
}

/// `defines`, then the defines of the hooks `hooks` fills.
pub(crate) fn with_hooks(defines: &[Define<'static>], hooks: &Hooks) -> Vec<Define<'static>> {
    let mut kind = [Define::on(""); 6];
    let count = hooks.defines(&mut kind);
    let mut out = Vec::with_capacity(defines.len() + count);
    out.extend_from_slice(defines);
    out.extend_from_slice(&kind[..count]);
    out
}

impl core::ops::Deref for Defines {
    type Target = [Define<'static>];
    fn deref(&self) -> &Self::Target {
        &self.list[..self.len]
    }
}

/// A material texture the template reads: its binding, its sampler's binding, the variant bit that declares both, what
/// it holds, and whether it is expected in an sRGB format (the hardware decodes it, as Babylon's `decode: "srgb"`
/// textures). The sampler is made from the texture's bits of the material's `sampler` column (`MATERIAL_TEXTURE_*`
/// order, which is this list's).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MaterialTexture {
    pub name: &'static str,
    pub binding: u32,
    pub sampler: u32,
    pub variant: u16,
    pub srgb: bool,
    pub holds: &'static str,
}

/// The material textures, by binding (and in `MATERIAL_TEXTURE_*` order).
pub const MATERIAL_TEXTURES: [MaterialTexture; 4] = [
    MaterialTexture {
        name: "base_colour",
        binding: bind::BASE_COLOUR_TEXTURE,
        sampler: bind::BASE_COLOUR_SAMPLER,
        variant: GeometryVariant::BASE_COLOUR_MAP,
        srgb: true,
        holds: "rgb the base colour (times the material's); a its alpha, read by a cutout",
    },
    MaterialTexture {
        name: "normal",
        binding: bind::NORMAL_TEXTURE,
        sampler: bind::NORMAL_SAMPLER,
        variant: GeometryVariant::NORMAL_MAP,
        srgb: false,
        holds: "a tangent-space normal, xyz * 0.5 + 0.5, +X along u and +Y along v (glTF's); an object-space one with NORMAL_MAP_OBJECT_SPACE",
    },
    MaterialTexture {
        name: "metal_roughness",
        binding: bind::METAL_ROUGHNESS_TEXTURE,
        sampler: bind::METAL_ROUGHNESS_SAMPLER,
        variant: GeometryVariant::METAL_ROUGHNESS_MAP,
        srgb: false,
        holds: "g the roughness, b the metal (times the material's; glTF's)",
    },
    MaterialTexture {
        name: "emissive",
        binding: bind::EMISSIVE_TEXTURE,
        sampler: bind::EMISSIVE_SAMPLER,
        variant: GeometryVariant::EMISSIVE_MAP,
        srgb: true,
        holds: "rgb the emissive colour (times the material's)",
    },
];

/// Bytes of the view's uniform (`struct View`) as a variant with neither [`GeometryVariant::FADE`],
/// [`GeometryVariant::ALPHA_HASHED`] nor code declares it.
pub const VIEW_BYTES: usize = 224;
/// Bytes of a view's record as it is written and bound ([`ViewValues::write`]): `struct View` with the members after
/// the others (the dither's index; with code, the time and the target's size). Every variant is bound this many
/// bytes; one without them declares the first [`VIEW_BYTES`] and reads no more.
pub const VIEW_RECORD_BYTES: usize = 240;
/// The frames the crossfade's dither pattern repeats after under a temporal resolve: the sixteen ranks of the 4×4
/// pattern.
pub const DITHER_PERIOD: u32 = 16;

/// The crossfade dither's index for frame `frame`: the engine's rule (`src/engine/render/babylon/temporalDither.ts`,
/// `temporalDitherIndex`; Unreal's `DitherTemporalAA`). The pattern moves each frame only while a temporal resolve
/// accumulates the view's frames (`temporal`: TAA, or the temporal upscaler in its place); without one it holds one
/// pattern (index 0), since a pattern that moves with nothing to blend it is visible noise and a still picture must
/// stay still. The core has no temporal resolve before CM6, so its views pass `false` until then.
pub const fn dither_index(frame: u32, temporal: bool) -> u32 {
    if temporal {
        frame % DITHER_PERIOD
    } else {
        0
    }
}
/// Bytes of the material's uniform (`struct Material`).
pub const MATERIAL_BYTES: usize = 80;
/// Bytes of one instance record (`struct Instance`), the storage array's stride.
pub const INSTANCE_STRIDE: usize = 160;

/// Bits of an instance record's fourth tag word: how the instance takes the light (`geometry.wgsl`'s `LIT_*`, which
/// says what each is). Five bits from [`lit::LIGHTMAP_SCALE_SHIFT`] on hold the power of two of
/// the lightmap's scale.
pub mod lit {
    /// The layers of what no light passes over.
    pub const LAYERS_ALL: u32 = u32::MAX;
    pub const RECEIVES_SHADOWS: u32 = 1;
    pub const LIGHTMAP_ALONE: u32 = 2;
    pub const LIGHTMAP: u32 = 4;
    pub const LIGHTMAP_DIRECTIONS: u32 = 8;
    /// The lightmap is read at its nearest texel (`lighting/lightmap.wgsl`, which alone reads it, has its constant).
    pub const LIGHTMAP_POINT: u32 = 16;
    pub const LIGHTMAP_SCALE_SHIFT: u32 = 8;

    /// The bits of a lightmap's scale, a power of two from 1 to 2^31 (what is not one is the one below it).
    pub fn lightmap_scale(scale: f32) -> u32 {
        let power = ((scale.to_bits() >> 23) & 0xff).saturating_sub(127);
        (if scale > 1.0 { power.min(31) } else { 0 }) << LIGHTMAP_SCALE_SHIFT
    }
}

/// The view's values (C7b writes them from the view row, layout revision 8). Matrices are column-major, as the view
/// row holds them; world positions are origin-relative.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ViewValues {
    /// `View.view_projection`: this frame's, depth 0 to 1, with this frame's jitter.
    pub view_projection: [f32; 16],
    /// Revision 8's `prev_view_projection`: the previous frame's `view_projection`, with its jitter, in the previous
    /// frame's origin (as `Drawable.prev_world` is: the two meet, so an origin shift moves nothing).
    pub prev_view_projection: [f32; 16],
    /// `View.view_matrix`: world to view, left-handed, +Z forward.
    pub view: [f32; 16],
    /// This frame's jitter in NDC: what the projection adds to x/w and y/w (Babylon's `taa_jitter`, `2 * pixels /
    /// size`). Zero unjittered.
    pub jitter: [f32; 2],
    /// The previous frame's, likewise (revision 8's `prev_jitter`).
    pub prev_jitter: [f32; 2],
    /// The camera's position, origin-relative.
    pub eye: [f32; 3],
    /// Babylon's `vEyePosition.w`: -1 for a left-handed view that is not a mirror (the faces of a mesh without
    /// normals face the camera with it).
    pub eye_w: f32,
    /// The crossfade dither's index for this view this frame ([`dither_index`]; 0 to [`DITHER_PERIOD`] − 1): read
    /// by a [`GeometryVariant::FADE`] or [`GeometryVariant::ALPHA_HASHED`] variant, and one with code.
    pub dither: u32,
    /// **A shader's view values** (ruling R120; read by a variant with code, `view.time`): the frame's time in
    /// seconds (`FrameSettings.time`, as a 32-bit float, as Babylon's graph materials are given `uMycoTime`).
    pub time: f32,
    /// `view.size`: the view's target in pixels, width and height (the surface's for a view that draws into the
    /// shared targets, its own texture's for one with targets of its own: what Babylon's `uMycoResolution` is for
    /// the main camera, the engine's render size).
    pub size: [f32; 2],
}

impl ViewValues {
    /// The record's 60 words ([`VIEW_RECORD_BYTES`]), as floats: the uniform's 56 floats, then the dither's index
    /// as an integer's bits (byte 224), the time (228) and the target's size (232 and 236), which were the record's
    /// three spare words.
    pub fn write(&self, out: &mut [f32; VIEW_RECORD_BYTES / 4]) {
        out[0..16].copy_from_slice(&self.view_projection);
        out[16..32].copy_from_slice(&self.prev_view_projection);
        out[32..48].copy_from_slice(&self.view);
        out[48..50].copy_from_slice(&self.jitter);
        out[50..52].copy_from_slice(&self.prev_jitter);
        out[52..55].copy_from_slice(&self.eye);
        out[55] = self.eye_w;
        out[56] = f32::from_bits(self.dither);
        out[57] = self.time;
        out[58..60].copy_from_slice(&self.size);
    }
}

/// A material's values: what the template reads of layout revision 8's material columns.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MaterialValues {
    /// The base colour, linear rgb, and its alpha (1 unless the surface blends).
    pub base_colour: [f32; 4],
    /// The emissive colour, linear, times its intensity.
    pub emissive: [f32; 3],
    pub metal: f32,
    pub roughness: f32,
    /// The normal map's strength (Babylon's bump texture level).
    pub normal_scale: f32,
    /// The cutout's alpha cutoff (read by [`GeometryVariant::CUTOUT`]).
    pub alpha_cutoff: f32,
    /// The upscaler's reactive value (`Surface.reactive`), written in the velocity target's blue.
    pub reactive: f32,
    /// The dielectric F0: [`Self::DIELECTRIC_F0`] times the material's F0 factor (its `f0_factor` column, Babylon's
    /// `metallicF0Factor` from the material's specular intensity, `builtinMaterials.ts` 115; 1 for a basic material):
    /// [`MaterialValues::dielectric_f0_of`].
    pub dielectric_f0: f32,
    /// The UV transform of every texture (its `uv_transform` column): scale x, y, offset x, y; `uv × scale + offset`
    /// after [`Self::uv_turn`]'s rotation, a zero scale read as 1 by the template.
    pub uv_transform: [f32; 4],
    /// The cosine and sine of the UV rotation (the material's `uv_rotation` column, Babylon's `wAng` about the UV
    /// origin, before the scale and the offset: [`MaterialValues::uv_turn_of`]); `[0, 0]`, read by the template as no
    /// rotation, for none. The template's `transform_uv`: `u' = sx·(cos·u − sin·v) + ox`, `v' = sy·(sin·u + cos·v) + oy`.
    pub uv_turn: [f32; 2],
}

impl MaterialValues {
    /// Babylon's dielectric F0 for its IOR of 1.5: `((1.5 - 1) / (1.5 + 1))²` (pbrBaseMaterial.pure.js 1653-1660, the material's F0 factor 1).
    pub const DIELECTRIC_F0: f32 = 0.04;

    /// The dielectric F0 of a material whose `f0_factor` column holds `f0_factor`: [`Self::DIELECTRIC_F0`] times it.
    /// 0 is a value like any other, a surface that reflects nothing (Babylon's `metallicF0Factor` of 0 too), not a
    /// row the host has yet to fill: such a row has no `surface_flags::CORE_COMPOSES`, which the write that gives the
    /// factor sets, and is not drawn.
    pub fn dielectric_f0_of(f0_factor: f32) -> f32 {
        Self::DIELECTRIC_F0 * f0_factor
    }

    /// [`Self::uv_turn`] of a rotation of `radians` and its cosine and sine (the caller's, so this crate needs no
    /// maths library): `[0, 0]` for a rotation of 0 or one that is not a number (no rotation: the record as before
    /// the column had a rotation), else `[cos, sin]`.
    pub fn uv_turn_of(radians: f32, cos: f32, sin: f32) -> [f32; 2] {
        if radians == 0.0 || !radians.is_finite() {
            [0.0, 0.0]
        } else {
            [cos, sin]
        }
    }

    /// The uniform's 20 floats.
    pub fn write(&self, out: &mut [f32; MATERIAL_BYTES / 4]) {
        out[0..4].copy_from_slice(&self.base_colour);
        out[4..7].copy_from_slice(&self.emissive);
        out[7] = 0.0;
        out[8] = self.metal;
        out[9] = self.roughness;
        out[10] = self.normal_scale;
        out[11] = self.alpha_cutoff;
        out[12] = self.reactive;
        out[13] = self.dielectric_f0;
        out[14] = self.uv_turn[0];
        out[15] = self.uv_turn[1];
        out[16..20].copy_from_slice(&self.uv_transform);
    }
}

impl Default for MaterialValues {
    /// A white, dielectric (metal 0, the engine's default metalness: `src/engine/models/surfaces.ts` 70 and 186),
    /// fully rough material with untransformed, unrotated UVs.
    fn default() -> Self {
        MaterialValues {
            base_colour: [1.0; 4],
            emissive: [0.0; 3],
            metal: 0.0,
            roughness: 1.0,
            normal_scale: 1.0,
            alpha_cutoff: 0.4,
            reactive: 0.0,
            dielectric_f0: Self::DIELECTRIC_F0,
            uv_transform: [1.0, 1.0, 0.0, 0.0],
            uv_turn: [0.0, 0.0],
        }
    }
}

/// One instance record's values (`struct Instance`, [`INSTANCE_STRIDE`] bytes). Matrices are column-major and
/// origin-relative.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct InstanceValues<'a> {
    pub world: &'a [f32; 16],
    /// The frame before's `world`.
    pub prev_world: &'a [f32; 16],
    /// The geometry flags (`render/geometryFlags.ts`: bit 0 receives decals, bit 1 planar receiver).
    pub flags: u32,
    /// The crossfade (the instance table's `inst_fade`: |f| the progress in sixteenths, negative for the level coming
    /// in, 0 for none), read by a [`GeometryVariant::FADE`] variant alone.
    pub fade: f32,
    /// The layers the instance is on (`Drawable.layer_mask`): what a light's and a probe's mask is met with.
    pub layers: u32,
    /// [`lit`] bits.
    pub lit: u32,
    /// The lightmap rectangle (the instance table's `inst_st`: xy the scale, zw the offset in the atlas; zeroes for an
    /// instance with none), as it is: `VertexCtx.inst_st`.
    pub lightmap: [f32; 4],
}

/// Writes one instance record, as 40 words: the two matrices, the four tags, the rectangle.
pub fn write_instance(values: &InstanceValues<'_>, out: &mut [u32; INSTANCE_STRIDE / 4]) {
    for i in 0..16 {
        out[i] = values.world[i].to_bits();
        out[16 + i] = values.prev_world[i].to_bits();
    }
    out[32..36].copy_from_slice(&[values.flags, values.fade.to_bits(), values.layers, values.lit]);
    out[36..40].copy_from_slice(&values.lightmap.map(f32::to_bits));
}

/// A target's texel format (WebGPU's names).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TargetFormat {
    R32Float,
    R16Float,
    Rg16Float,
    Rgba16Float,
    Rgba8Unorm,
    Depth32Float,
}

impl TargetFormat {
    /// WebGPU's name of the format.
    pub const fn webgpu_name(self) -> &'static str {
        match self {
            TargetFormat::R32Float => "r32float",
            TargetFormat::R16Float => "r16float",
            TargetFormat::Rg16Float => "rg16float",
            TargetFormat::Rgba16Float => "rgba16float",
            TargetFormat::Rgba8Unorm => "rgba8unorm",
            TargetFormat::Depth32Float => "depth32float",
        }
    }

    /// Bytes a texel takes (a colour target's share of the device's colour attachment bytes per sample).
    pub const fn bytes(self) -> u32 {
        match self {
            TargetFormat::R16Float => 2,
            TargetFormat::R32Float | TargetFormat::Rg16Float | TargetFormat::Rgba8Unorm => 4,
            TargetFormat::Depth32Float => 4,
            TargetFormat::Rgba16Float => 8,
        }
    }
}

/// One output of the geometry pass.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GeometryTarget {
    /// The frame graph's name (`render-core`'s `graph/names.rs`).
    pub name: &'static str,
    /// The fragment output's location; `None` for the depth attachment.
    pub location: Option<u32>,
    /// The format Babylon makes it in.
    pub format: TargetFormat,
    /// The format Babylon makes it in otherwise, and when: `None` if it has one format.
    pub otherwise: Option<(TargetFormat, &'static str)>,
}

/// The geometry outputs, by location, then the depth attachment. Babylon's formats
/// (`src/engine/render/babylon/geometryPasses.ts` 223 to 238; the depth attachment `geometryFlags.ts`'s
/// "depth32float with no stencil").
pub const TARGETS: [GeometryTarget; 6] = [
    GeometryTarget {
        name: "gbuffer.view_depth",
        location: Some(0),
        format: TargetFormat::R32Float,
        otherwise: Some((
            TargetFormat::R16Float,
            "the device cannot filter 32-bit floats (ADR 0759)",
        )),
    },
    GeometryTarget {
        name: "gbuffer.normal",
        location: Some(1),
        format: TargetFormat::Rgba16Float,
        otherwise: None,
    },
    GeometryTarget {
        name: "gbuffer.velocity",
        location: Some(2),
        format: TargetFormat::Rg16Float,
        otherwise: Some((
            TargetFormat::Rgba16Float,
            "the camera upscales: blue holds the reactive value (ADR 0780 section 1.4)",
        )),
    },
    GeometryTarget {
        name: "gbuffer.reflectivity",
        location: Some(3),
        format: TargetFormat::Rgba8Unorm,
        otherwise: None,
    },
    GeometryTarget {
        name: "gbuffer.albedo",
        location: Some(4),
        format: TargetFormat::Rgba8Unorm,
        otherwise: None,
    },
    GeometryTarget {
        name: "depth",
        location: None,
        format: TargetFormat::Depth32Float,
        otherwise: None,
    },
];
