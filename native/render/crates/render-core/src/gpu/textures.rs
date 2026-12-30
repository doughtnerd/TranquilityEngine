//! The core's texture table (`core-frame.md` §5.2, task C15's texture half): the textures a material row names
//! (`Material.base_color_texture`, `normal_texture`, `metal_rough_texture`, `emissive_texture`, layout revision 8), made
//! from bytes the host sends (`texture_alloc`, `texture_stage`, `texture_write`, `texture_free`; `render-wasm`'s
//! `exports/textures.rs`), and what a pass binds for one ([`GpuContext::material_binding`]).
//!
//! **A handle** is a `TextureId` of the table, never 0: the slot's index plus one in the low 16 bits and the slot's
//! generation in the high 16. A freed handle's slot is given to a later texture with the next generation, so a handle
//! kept past its free names nothing (it resolves to the fallback), never another texture.
//!
//! **Formats by use** ([`texture_format`]): a colour texture (base colour, emissive) is `rgba8unorm-srgb`, which the
//! hardware decodes to linear when it is sampled, as Babylon's `gammaSpace` textures are (the template's
//! `MaterialTexture::srgb`); a data texture (normals, metal and roughness) is `rgba8unorm`, read as it is.
//!
//! **Mips** ([`GENERATE_MIPS`]): a texture allocated with `mips` 0 has the full chain (`floor(log2(max(w, h))) + 1`
//! levels); the host writes level 0 and the core makes the rest on the GPU, each level drawn from the one above with a
//! linear sampler at the new level's texel centres: a 2 × 2 box filter of the level above, in linear light for an sRGB
//! texture (sampling an `-srgb` view decodes, writing one encodes). That is Babylon's WebGPU mip generation
//! (`@babylonjs/core/Engines/WebGPU/webgpuTextureManager.js`, `generateMipmaps`, 910 to 990: a fullscreen draw per level
//! that samples the level above through a `minFilter: "linear"` sampler, 488) and what WebGL's `generateMipmap` does
//! in the browsers. A texture allocated with `mips` n ≥ 1 has n levels, every one of them the host's to write (an asset
//! that already has its mips). The draws run where the context collects ([`GpuContext::collect`], once a frame, after
//! the passes), once the pipeline of the texture's format is ready; the texture is drawn from the frame after.
//!
//! **Ready.** A texture is bound once it is whole: its level 0 written and its chain made, or every level written. Until
//! then, and for handle 0, [`GpuContext::material_binding`] answers the fallback: a white texel (the factor alone) for
//! the base colour, the metal and roughness and the emissive texture, a flat normal for the normal map.
//!
//! **Samplers** from a material's `sampler` column (`material_sampler`'s bits, `MATERIAL_SAMPLER_BITS` a texture): one
//! sampler a combination, made once a device, each the sampler Babylon's WebGPU engine makes for the same texture
//! (`webgpuCacheSampler.js`, `_GetSamplerDescriptor` and `_GetSamplerFilterDescriptor`; the host chooses the bits from
//! the image's import settings as `babylon/materialTextures.ts`' `samplingMode` and `WRAP` choose Babylon's, and an
//! image whose mips are off is made with one level, as Babylon's `noMipmap` texture is):
//!
//! | Import settings          | Babylon's mode                     | Bits      | Sampler (mag, min, mip; anisotropy)   |
//! |--------------------------|------------------------------------|-----------|---------------------------------------|
//! | linear, mips             | `TRILINEAR` (3), level 4           | clear     | linear, linear, linear; 4             |
//! | linear, no mips          | `BILINEAR` (2), level 4, one level | clear     | linear, linear, linear; 4 (one level) |
//! | point, mips              | `NEAREST_NEAREST_MIPNEAREST` (4)   | `NEAREST` | nearest, nearest, nearest; 1          |
//! | point, no mips           | `NEAREST` (1), one level           | `NEAREST` | nearest, nearest, nearest; 1 (level 0)|
//! | wrap `repeat` (or tiled) | `WRAP_ADDRESSMODE`                 | clear     | repeat                                |
//! | wrap `clamp`             | `CLAMP_ADDRESSMODE`                | `CLAMP_U`, `CLAMP_V` | clamp to edge              |
//! | wrap `mirror`            | `MIRROR_ADDRESSMODE`               | `MIRROR`  | mirror repeat                         |
//!
//! Anisotropy 4 is Babylon's default level (`baseTexture.pure.js` 882: `DEFAULT_ANISOTROPIC_FILTERING_LEVEL = 4`), which
//! its WebGPU engine applies to `TRILINEAR` and to `BILINEAR` (`webgpuCacheSampler.js` 225 to 239, and 161 to 171: a
//! bilinear sampler with anisotropy turns its mip filter linear) and not to the nearest modes. A model's own textures
//! are Babylon's defaults (`babylon/modelMaterials.ts` 30: trilinear, repeated, mips): bits clear. A clamped axis is
//! clamped whatever `MIRROR` says (the host never sets both).
//!
//! **A replaced device.** The table keeps every handle and what it describes across an attach; the texture itself is
//! dead with its device, so on a new one every texture is not ready (the fallback is bound) until the host writes its
//! bytes again, as `api-and-models.md` §5.4 has it ("texture bytes are dropped after upload and fetched again through
//! the host after a lost device"). The host's side of that is `frame/materialTextures.ts` (its re-fetch: task F7).
//!
//! **A texture there is no memory for** (task Q34). A browser says so a frame or more after it made the texture, to the
//! memory scope it was made in ([`Device::scope_open`]; one a texture, `make_slot`), and [`GpuContext`]'s
//! `texture_answers` reads it once a frame, before any pass:
//! - **the first try is taken as made** until the answer: its levels are taken, and one the host writes every level of
//!   is bound as it always was (a browser that then says no drops the frames it was in, one to three, whole). A
//!   chain is made only once the answer is in, so a texture whose chain the core makes is never drawn before it: it
//!   shows the fallback a frame or two longer in a browser, as it does while its image is decoded;
//! - **refused**: the texture is named once with its size and draws as the fallback; its views and it are destroyed;
//!   where levels had been taken, the host is told once to write them all again ([`GpuContext::texture_answer`]);
//! - **every later try** is a level offered again: the texture is made anew and the level refused for now (`Device`)
//!   until the device has said yes, which ends it, as the free does.
//!
//! In no scope: the 1 × 1 fallbacks (nothing to draw in their place), and what [`GpuContext`] pools for the passes
//! (made and used within a frame, before any answer can come).
//!
//! **Array textures** (CM3 seam S0i; impostors' atlases and the terrain's layers are their users). A texture is
//! allocated with a **layer count** (`texture_alloc`'s depth: 1 to [`MAX_LAYERS`], and no more than the device's
//! `max_array_layers`), every layer of one size, format and chain. One layer is the plain 2D texture every material
//! texture is; more is a 2D array. **A write names its layer** ([`GpuContext::texture_write_layer`];
//! [`GpuContext::texture_write`] is layer 0), and a layer past the count is refused for good, as WebGPU refuses the
//! write. An array is whole when every layer is: each layer's level 0 written and its chain made (the core makes a
//! layer's chain as it makes a plain texture's, a layer at a time), or every level of every layer written.
//!
//! **What a slot binds.** A plain slot (a material's four and its own eight) binds a 2D view, which only a texture
//! of one layer has: an array named there is not bound, and [`GpuContext::texture_layers`] says why (WebGPU refuses
//! a view dimension the layout does not state). A slot a kind states as an array (`passes::kinds::arrays`: a draw's
//! own two) binds a 2D array view ([`GpuContext::array_binding`]): the array's whole view, or a one-layer texture's
//! array view of its one layer (made the first time one is asked for), or a one-layer white array where nothing is
//! named or the texture is not whole.
//!
//! **Radiance** (CM4, task D13a; `layouts.md` section 26, "Texture formats and kinds"). An environment's or a probe's
//! light is `rgba16float` ([`texture_format::RGBA16_FLOAT`]), linear: a panorama (a plain 2D texture) or a **cube**
//! (`TEXTURE_KIND_CUBE` in `fmt`'s high half, six square layers in the order +X, -X, +Y, -Y, +Z, -Z, each face as
//! WebGPU lays it out), whose whole view is a cube's. Its chain is made as any other's, a face at a time. As level 0 is
//! written the table projects it to nine **spherical harmonics** ([`harmonics`]), because the bytes are kept nowhere
//! after; [`GpuContext::radiance`] answers them with the view. An environment's image is let go once its cube is made
//! ([`GpuContext::radiance_release`]). A cube is no 2D array: a slot stated as one does not
//! bind it. The other float formats, the compressed ones and 3D textures are refused still.
//!
//! **Memory.** The slots grow when a texture is allocated (class A2, between frames), an array's written bits with
//! it; the staging block grows to the largest level the host sends and is given back after each write. A frame
//! allocates nothing here: the mip draws use a fixed array, and a frame with nothing to draw touches nothing.

use alloc::vec::Vec;

use render_abi::tables::{material_sampler, texture_kind, MATERIAL_SAMPLER_BITS};
use render_abi::Status;
use render_device::{
    shader_stage, AddressMode, BindGroupDesc, BindGroupEntry, BindGroupId, BindGroupLayoutDesc,
    BindGroupLayoutEntry, BindGroupLayoutId, BindingResource, BindingType, ColorAttachment,
    ColorLoad, ColorTarget, CullMode, Device, DeviceError, DeviceResult, FilterMode, FrontFace,
    PassCommand, PipelineId, PipelineState, RenderPassDesc, RenderPipelineDesc, SamplerBinding, SamplerDesc,
    SamplerId, ScopeAnswer, ScopeId, ShaderId, TextureAspect, TextureDesc, TextureDimension, TextureFormat, TextureId,
    TextureSampleType, TextureViewDesc, TextureViewDimension, TextureViewId, TextureWrite,
    Topology,
};

use super::bind::Resource;
use super::harmonics::{self, Harmonics};
use super::{GpuContext, Label, LabelText};
use crate::results::Results;

/// The formats `texture_alloc` takes (the low half of its `fmt`; `render_abi::tables::texture_format`'s numbers).
pub mod texture_format {
    /// `rgba8unorm-srgb`: a colour texture (base colour, emissive), decoded to linear when sampled.
    pub const RGBA8_SRGB: u32 = 1;
    /// `rgba8unorm`: a data texture (normals, metal and roughness), read as it is.
    pub const RGBA8: u32 = 2;
    /// `rgba16float`: light, linear (the module's notes, "Radiance").
    pub const RGBA16_FLOAT: u32 = render_abi::tables::texture_format::RGBA16_FLOAT;
}

/// The half of `fmt` that holds the format; the other holds the kind (`render_abi::tables::texture_kind`).
const FORMAT_MASK: u32 = 0xffff;

/// What [`GpuContext::texture_answer`] says of a texture's levels.
pub mod texture_answer {
    /// The device has yet to say whether it had the memory for the texture.
    pub const WAITING: u32 = 0;
    /// It had, or nothing waits.
    pub const MADE: u32 = 1;
    /// It had not, and the levels taken before it said so are gone: write every level again.
    pub const AGAIN: u32 = 2;
}

/// What a texture's refusals are said under (`crate::refused`).
const TEXTURE: &str = "texture";

/// `texture_alloc`'s `mips` for the full chain, made by the core from level 0.
pub const GENERATE_MIPS: u32 = 0;

/// Bits of a handle that hold the slot (its index plus one).
const INDEX_BITS: u32 = 16;
const INDEX_MASK: u32 = (1 << INDEX_BITS) - 1;
/// The most slots: every index plus one fits in [`INDEX_BITS`].
pub const MAX_TEXTURES: usize = INDEX_MASK as usize;
/// The most levels a texture has (a side of 32768).
const MAX_LEVELS: usize = 16;
/// The most layers `texture_alloc` takes (WebGPU's `maxTextureArrayLayers` is 256 by default and 2,048 where a device
/// has more); a device's own `max_array_layers` is held to where the texture is made on it.
pub const MAX_LAYERS: u32 = 2048;
/// Bytes of a texel of the fallbacks (`rgba8unorm`).
const TEXEL: u32 = 4;

/// What a texture's texels are: its format by its use.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Texels {
    /// `rgba8unorm-srgb`.
    Colour,
    /// `rgba8unorm`.
    #[default]
    Data,
    /// `rgba16float`.
    Radiance,
}

impl Texels {
    /// Of `texture_alloc`'s `fmt`, its kind left out.
    const fn of(format: u32) -> Option<Texels> {
        match format {
            texture_format::RGBA8_SRGB => Some(Texels::Colour),
            texture_format::RGBA8 => Some(Texels::Data),
            texture_format::RGBA16_FLOAT => Some(Texels::Radiance),
            _ => None,
        }
    }

    const fn format(self) -> TextureFormat {
        match self {
            Texels::Colour => TextureFormat::Rgba8UnormSrgb,
            Texels::Data => TextureFormat::Rgba8Unorm,
            Texels::Radiance => TextureFormat::Rgba16Float,
        }
    }

    /// Bytes of a texel.
    const fn bytes(self) -> u32 {
        match self {
            Texels::Colour | Texels::Data => TEXEL,
            Texels::Radiance => 8,
        }
    }

    /// The last part of its texture's label.
    const fn name(self) -> &'static str {
        match self {
            Texels::Colour => "colour",
            Texels::Data => "data",
            Texels::Radiance => "radiance",
        }
    }
}

/// The mip pass's WGSL: a fullscreen triangle that samples the level above at the new level's texel centres.
const MIPS_WGSL: &str = r"
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var source_sampler: sampler;

struct Varyings {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> Varyings {
    let uv = vec2<f32>(f32((index << 1u) & 2u), f32(index & 2u));
    var out: Varyings;
    out.position = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
    out.uv = uv;
    return out;
}

@fragment
fn fs_main(in: Varyings) -> @location(0) vec4<f32> {
    return textureSampleLevel(source, source_sampler, in.uv, 0.0);
}
";

/// What a pass binds for one texture of a material row ([`GpuContext::material_binding`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MaterialBinding {
    /// The view to bind: the texture's whole view, or the fallback's.
    pub view: TextureViewId,
    /// The view's generation, for the bind-group cache ([`super::BindEntry::generation`]).
    pub generation: u32,
    /// The sampler the row's `sampler` bits of this texture name.
    pub sampler: SamplerId,
    /// Whether `view` is the row's texture (whole and on this device); false for the fallback. A pass may leave the
    /// texture's variant bit off when it is false (the fallback is drawn as "no texture").
    pub textured: bool,
}

/// A texture of light, whole on this device ([`GpuContext::radiance`]).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Radiance {
    /// Its whole view: a cube's, or a panorama's 2D one.
    pub view: TextureViewId,
    /// The view's generation, as [`MaterialBinding::generation`].
    pub generation: u32,
    pub cube: bool,
    /// Texels across; a cube face's side.
    pub width: u32,
    pub height: u32,
    /// The levels its view shows.
    pub levels: u32,
    /// The host wrote every level of its chain: a cube whose levels are its roughnesses already (a baked probe, an
    /// environment file that was filtered). One level alone, or a chain the core made, is unfiltered light.
    pub filtered: bool,
    /// Its light on a surface, by the direction the texture is looked up in ([`harmonics`]).
    pub harmonics: Harmonics,
}

/// One texture of the table.
#[derive(Clone, Copy, Debug, Default)]
struct Slot {
    /// The handle's high bits while live; stepped at each free.
    generation: u32,
    live: bool,
    width: u32,
    height: u32,
    /// 1: a plain 2D texture; more: a 2D array (0 only in a slot that is not live).
    layers: u32,
    levels: u32,
    texels: Texels,
    /// Its six layers are a cube's faces.
    cube: bool,
    /// The core makes levels 1 and up.
    generate: bool,
    /// On the context's device; null until made there.
    texture: TextureId,
    /// Its whole view: 2D for one layer, a 2D array of every layer for more.
    view: TextureViewId,
    view_generation: u32,
    /// A one-layer texture's 2D array view of its one layer, for a slot a kind states as an array: null until one
    /// asks ([`GpuContext::array_binding`]).
    array_view: TextureViewId,
    array_generation: u32,
    /// Its views show level 0 alone: its chain could not be made.
    level_zero: bool,
    /// Bit `m`: level `m` written on this device (one layer; an array's bits are the table's `layer_bits`).
    written: u32,
    ready: bool,
    /// Waiting for its chain to be made.
    pending: bool,
    /// The memory scope `texture` was made in; null: the device has answered, or there was none to ask.
    scope: ScopeId,
    /// The device had no memory for it, said after it was made: until it has, no level is taken.
    short: bool,
    /// ... and levels taken before it said so went with it: the host is to write them all again
    /// ([`GpuContext::texture_answer`]).
    lost: bool,
}

impl Slot {
    /// The bytes of every level of every layer.
    fn bytes(&self) -> u64 {
        let level = |level| {
            let (width, height) = self.level_size(level);
            u64::from(width) * u64::from(height)
        };
        (0..self.levels).map(level).sum::<u64>() * u64::from(self.layers) * u64::from(self.texels.bytes())
    }

    /// Width and height of level `level`.
    fn level_size(&self, level: u32) -> (u32, u32) {
        ((self.width >> level).max(1), (self.height >> level).max(1))
    }

    /// The words of an array's written bits: a bit a level of a layer (`layer × levels + level`); none for one layer.
    fn bit_words(&self) -> usize {
        if self.layers > 1 {
            (self.layers as usize * self.levels as usize).div_ceil(32)
        } else {
            0
        }
    }

    /// Its whole view's description from level `base`: 2D for one layer, a cube's, or a 2D array of every layer.
    fn whole_view<'a>(&self, label: &'a str, base: u32) -> TextureViewDesc<'a> {
        if self.layers > 1 {
            TextureViewDesc {
                dimension: if self.cube {
                    TextureViewDimension::Cube
                } else {
                    TextureViewDimension::D2Array
                },
                layer_count: self.layers,
                ..whole_view(label, base)
            }
        } else {
            whole_view(label, base)
        }
    }
}

/// A texture of the table's own (a fallback) on the current device.
#[derive(Clone, Copy, Debug, Default)]
struct Own {
    texture: TextureId,
    view: TextureViewId,
    generation: u32,
}

/// The mip pass's objects on the current device.
#[derive(Clone, Copy, Debug, Default)]
struct MipPass {
    shader: ShaderId,
    layout: BindGroupLayoutId,
    sampler: SamplerId,
    /// By [`Texels`]. The radiance one is asked for when a radiance chain first waits.
    pipelines: [PipelineId; 3],
}

/// The table: its slots and the device objects it shares.
#[derive(Debug, Default)]
pub(crate) struct TextureTable {
    slots: Vec<Slot>,
    /// By slot: an array's written bits ([`Slot::bit_words`] of them; empty for one layer).
    layer_bits: Vec<Vec<u32>>,
    /// By slot: what each layer's level 0 projects to, for a radiance texture (empty for any other).
    projections: Vec<Vec<Harmonics>>,
    free: Vec<u32>,
    /// Slots whose chain waits to be made.
    pending: Vec<u32>,
    /// Slots whose texture waits for the device's word on its memory.
    waiting: Vec<u32>,
    /// What the host writes a level into before `texture_write` (`texture_stage`).
    staging: Vec<u8>,
    /// Counts every view the table made: a view's generation.
    views_made: u32,
    /// By `material_sampler` bits (all four): the sampler of each combination, null until made.
    samplers: [SamplerId; 16],
    white: Own,
    flat: Own,
    /// A one-layer white 2D array: what an array slot binds where nothing is named or the texture is not whole.
    white_array: Own,
    mips: MipPass,
}

impl TextureTable {
    /// The slot `handle` names, live.
    fn resolve(&self, handle: u32) -> Option<usize> {
        let index = (handle & INDEX_MASK).checked_sub(1)? as usize;
        let slot = self.slots.get(index)?;
        (slot.live && slot.generation == handle >> INDEX_BITS).then_some(index)
    }

    fn next_view_generation(&mut self) -> u32 {
        self.views_made = self.views_made.wrapping_add(1).max(1);
        self.views_made
    }

    /// Every id of the device before forgotten, nothing destroyed: the context met another device.
    pub(crate) fn forget_device(&mut self) {
        for slot in &mut self.slots {
            slot.texture = TextureId::NULL;
            slot.view = TextureViewId::NULL;
            slot.array_view = TextureViewId::NULL;
            slot.level_zero = false;
            slot.written = 0;
            slot.ready = false;
            slot.pending = false;
            // (a scope went with its device, and what it had no memory for says nothing of the next)
            slot.scope = ScopeId::NULL;
            slot.short = false;
            slot.lost = false;
        }
        for bits in &mut self.layer_bits {
            bits.fill(0);
        }
        self.pending.clear();
        self.waiting.clear();
        self.samplers = [SamplerId::NULL; 16];
        self.white = Own::default();
        self.flat = Own::default();
        self.white_array = Own::default();
        self.mips = MipPass::default();
    }

    /// Marks level `mip` of layer `layer` of the array in slot `index` written; whether every level the host writes
    /// (level 0 of each layer where the core makes the chains, else every level of each) now is.
    fn mark_layer(&mut self, index: usize, layer: u32, mip: u32) -> bool {
        let slot = self.slots[index];
        let Some(bits) = self.layer_bits.get_mut(index) else {
            return false;
        };
        let bit = (layer * slot.levels + mip) as usize;
        if let Some(word) = bits.get_mut(bit / 32) {
            *word |= 1 << (bit % 32);
        }
        let step = if slot.generate { slot.levels as usize } else { 1 };
        (0..slot.layers as usize * slot.levels as usize)
            .step_by(step)
            .all(|bit| bits.get(bit / 32).is_some_and(|word| word & (1 << (bit % 32)) != 0))
    }
}

/// What `texture_write` answers of a device's `error`: `BadArgument` where it would answer the same however often it is
/// asked (`passes/geometry.rs`' rule for a mesh's buffers), `Device` where it may pass.
const fn refusal(error: DeviceError) -> Status {
    match error {
        DeviceError::BadDescriptor | DeviceError::Unsupported | DeviceError::NotImplemented => {
            Status::BadArgument
        }
        _ => Status::Device,
    }
}

/// Levels of the full chain of a `width` × `height` texture.
pub fn full_chain(width: u32, height: u32) -> u32 {
    32 - width.max(height).max(1).leading_zeros()
}

impl GpuContext {
    /// `texture_alloc`'s body: a texture of `width` × `height` with `depth` layers (1: a plain 2D texture, as every
    /// material texture is; more: a 2D array, the module's notes) in `format` ([`texture_format`]) with `mips` levels
    /// ([`GENERATE_MIPS`]: the full chain, made by the core). Returns its handle; 0 when refused: a size of 0 or past
    /// the device's largest, no layer or more than [`MAX_LAYERS`] (or than the device has), an unknown format, more
    /// levels than the chain has, or no room. Without a device the handle is given and the texture is made on the
    /// device its first write finds.
    pub fn texture_alloc<D: Device>(
        &mut self,
        device: Option<&mut D>,
        size: [u32; 3],
        format: u32,
        mips: u32,
    ) -> u32 {
        let [width, height, depth] = size;
        let Some(texels) = Texels::of(format & FORMAT_MASK) else {
            return 0;
        };
        let cube = match format & !FORMAT_MASK {
            0 => false,
            texture_kind::CUBE if width == height && depth == 6 => true,
            _ => return 0,
        };
        let chain = full_chain(width, height);
        if width == 0
            || height == 0
            || depth == 0
            || depth > MAX_LAYERS
            || mips > chain
            || chain as usize > MAX_LEVELS
        {
            return 0;
        }
        let table = &mut self.table;
        let index = match table.free.pop() {
            Some(index) => index as usize,
            None => {
                if table.slots.len() >= MAX_TEXTURES
                    || table.slots.try_reserve(1).is_err()
                    || table.layer_bits.try_reserve(1).is_err()
                    || table.projections.try_reserve(1).is_err()
                {
                    return 0;
                }
                table.slots.push(Slot::default());
                table.layer_bits.push(Vec::new());
                table.projections.push(Vec::new());
                table.slots.len() - 1
            }
        };
        // room to give it back and to wait for its chain, so neither ever allocates
        let slots = table.slots.len();
        if table
            .free
            .try_reserve(slots.saturating_sub(table.free.len()))
            .is_err()
            || table
                .pending
                .try_reserve(slots.saturating_sub(table.pending.len()))
                .is_err()
            || table
                .waiting
                .try_reserve(slots.saturating_sub(table.waiting.len()))
                .is_err()
        {
            table.free.push(index as u32);
            return 0;
        }
        let generation = table.slots[index].generation.max(1);
        let made = Slot {
            generation,
            live: true,
            width,
            height,
            layers: depth,
            levels: if mips == GENERATE_MIPS { chain } else { mips },
            texels,
            cube,
            generate: mips == GENERATE_MIPS && chain > 1,
            ..Slot::default()
        };
        // an array's written bits, a level of a layer each
        let bits = &mut table.layer_bits[index];
        bits.clear();
        if bits.try_reserve_exact(made.bit_words()).is_err() {
            table.free.push(index as u32);
            return 0;
        }
        bits.resize(made.bit_words(), 0);
        // (a panorama's or a cube's: an array of radiance is a probe atlas, which no direction looks up)
        let projected = if texels == Texels::Radiance && (cube || depth == 1) {
            depth as usize
        } else {
            0
        };
        let projections = &mut table.projections[index];
        projections.clear();
        if projections.try_reserve_exact(projected).is_err() {
            table.free.push(index as u32);
            return 0;
        }
        projections.resize(projected, Harmonics::default());
        table.slots[index] = made;
        let handle = (generation << INDEX_BITS) | (index as u32 + 1);
        if let Some(device) = device {
            self.sync(device);
            if self.make_slot(device, index).is_err() {
                self.texture_free(Some(device), handle);
                return 0;
            }
        }
        handle
    }

    /// `texture_stage`'s body: room for `len` bytes, where the host writes one level before `texture_write` names it.
    /// Valid until the next `texture_stage`, `texture_write` or `texture_free`. Null when refused.
    pub fn texture_stage(&mut self, len: u32) -> *mut u8 {
        let staging = &mut self.table.staging;
        staging.clear();
        if staging.try_reserve_exact(len as usize).is_err() {
            return core::ptr::null_mut();
        }
        staging.resize(len as usize, 0);
        staging.as_mut_ptr()
    }

    /// `texture_write`'s body for a texture's first layer (a plain texture's only one): [`Self::texture_write_layer`]
    /// with layer 0.
    pub fn texture_write<D: Device>(
        &mut self,
        device: &mut D,
        handle: u32,
        mip: u32,
        data: &[u8],
    ) -> Status {
        self.texture_write_layer(device, handle, mip, 0, data)
    }

    /// `texture_write`'s body: `data` into level `mip` of layer `layer` of texture `handle`: the level's texels, rows
    /// top to bottom as the texture is sampled, tightly packed (`width × 4` bytes a row, × 8 for
    /// radiance). Returns `Ok`; `BadArgument`
    /// for a handle that is not live, a level the texture has not (or one the core makes), **a layer past its count**,
    /// a length that is not the level's, or a texture this device can never make (a size or a layer count past its
    /// limit, which nothing said of one allocated without a device or on another): the same write is refused however
    /// often it comes; `Device` when the device refused it for now (no memory, lost). Gives the staging block back.
    pub fn texture_write_layer<D: Device>(
        &mut self,
        device: &mut D,
        handle: u32,
        mip: u32,
        layer: u32,
        data: &[u8],
    ) -> Status {
        self.sync(device);
        let status = self.write_level(device, handle, mip, layer, data);
        self.table.staging = Vec::new();
        status
    }

    /// How many textures are live: allocated ([`Self::texture_alloc`]) and not freed, whatever the device made of
    /// them (the diagnostics' count, the review's K63: a host that frees what it loaded reads what it read before).
    /// Every slot is live or on the free list.
    pub fn textures_live(&self) -> u32 {
        (self.table.slots.len() - self.table.free.len()) as u32
    }

    /// How many layers texture `handle` has: 1 a plain texture, more an array; 0 for a handle that is not live.
    pub fn texture_layers(&self, handle: u32) -> u32 {
        self.table
            .resolve(handle)
            .map_or(0, |index| self.table.slots[index].layers)
    }

    fn write_level<D: Device>(
        &mut self,
        device: &mut D,
        handle: u32,
        mip: u32,
        layer: u32,
        data: &[u8],
    ) -> Status {
        let Some(index) = self.table.resolve(handle) else {
            return Status::BadArgument;
        };
        let slot = self.table.slots[index];
        if mip >= slot.levels || (slot.generate && mip != 0) || layer >= slot.layers {
            return Status::BadArgument;
        }
        let (width, height) = slot.level_size(mip);
        if data.len() as u64 != u64::from(width) * u64::from(height) * u64::from(slot.texels.bytes()) {
            return Status::BadArgument;
        }
        if slot.texture.is_null() {
            if let Err(error) = self.make_slot(device, index) {
                return refusal(error);
            }
        }
        let made = &self.table.slots[index];
        if made.short && !made.scope.is_null() {
            return Status::Device; // (the device had no memory for it before: nothing is taken until it says it has)
        }
        let texture = made.texture;
        let write = TextureWrite {
            mip,
            origin: [0, 0, layer],
            size: [width, height, 1],
            bytes_per_row: width * slot.texels.bytes(),
            rows_per_image: height,
        };
        if let Err(error) = device.texture_write(texture, &write, data) {
            return refusal(error);
        }
        let table = &mut self.table;
        if mip == 0 {
            if let Some(projection) = table.projections[index].get_mut(layer as usize) {
                *projection = if slot.cube {
                    harmonics::face(layer, width, data)
                } else {
                    harmonics::panorama(width, height, data)
                };
            }
        }
        // every level the host writes is written: of the one layer, or of each of an array's
        let whole = if slot.layers > 1 {
            table.mark_layer(index, layer, mip)
        } else {
            let slot = &mut table.slots[index];
            slot.written |= 1 << mip;
            slot.generate || slot.written == (1u32 << slot.levels) - 1
        };
        let slot = &mut table.slots[index];
        if whole && slot.generate {
            if !slot.pending {
                slot.pending = true;
                table.pending.push(index as u32);
            }
        } else if whole {
            slot.ready = true;
        }
        Status::Ok
    }

    /// `texture_free`'s body: ends texture `handle`; its slot goes to a later texture with the next generation. What it
    /// was on `device` is destroyed (with the cached groups that bind its view); without a device its ids are only
    /// forgotten (they are dead with the device they were of). Returns `Ok`, or `BadArgument` for a handle that is not
    /// live.
    pub fn texture_free<D: Device>(&mut self, device: Option<&mut D>, handle: u32) -> Status {
        let Some(index) = self.table.resolve(handle) else {
            return Status::BadArgument;
        };
        let slot = self.table.slots[index];
        if let Some(device) = device {
            self.sync(device);
            // the sync may have forgotten the ids: read them again
            let slot = self.table.slots[index];
            for view in [slot.view, slot.array_view] {
                if !view.is_null() {
                    self.forget(device, Resource::View(view.0));
                    device.texture_view_destroy(view);
                }
            }
            device.texture_destroy(slot.texture);
            device.scope_forget(slot.scope);
        }
        let table = &mut self.table;
        if !slot.scope.is_null() {
            table.waiting.retain(|&waiting| waiting as usize != index);
        }
        if slot.pending {
            table.pending.retain(|&waiting| waiting as usize != index);
        }
        let next = (slot.generation + 1) & INDEX_MASK;
        table.slots[index] = Slot {
            generation: next.max(1),
            ..Slot::default()
        };
        // (its room is kept for the slot's next texture: a free allocates and gives back nothing)
        table.layer_bits[index].clear();
        table.projections[index].clear();
        table.free.push(index as u32);
        Status::Ok
    }

    /// What the device has said since of the memory for the textures made on it (the module's notes): once a frame,
    /// after its poll and before any pass binds one. A texture there was no memory for is named, with its size. With
    /// nothing waiting it does nothing.
    pub fn texture_answers<D: Device>(&mut self, device: &mut D, results: &mut Results) {
        self.sync(device);
        let mut at = 0;
        while at < self.table.waiting.len() {
            let index = self.table.waiting[at] as usize;
            let slot = self.table.slots[index];
            let made = match device.scope_take(slot.scope) {
                ScopeAnswer::Waiting => {
                    at += 1;
                    continue;
                }
                ScopeAnswer::Made => true,
                ScopeAnswer::NoMemory => false,
            };
            self.table.waiting.swap_remove(at);
            self.table.slots[index].scope = ScopeId::NULL;
            let handle = (slot.generation << INDEX_BITS) | (index as u32 + 1);
            if made {
                self.table.slots[index].short = false;
                results.made(TEXTURE, handle);
                continue;
            }
            for view in [slot.view, slot.array_view] {
                if !view.is_null() {
                    self.forget(device, Resource::View(view.0));
                    device.texture_view_destroy(view);
                }
            }
            device.texture_destroy(slot.texture);
            let table = &mut self.table;
            if slot.pending {
                table.pending.retain(|&waiting| waiting as usize != index);
            }
            let bits = &mut table.layer_bits[index];
            table.slots[index] = Slot {
                texture: TextureId::NULL,
                view: TextureViewId::NULL,
                array_view: TextureViewId::NULL,
                level_zero: false,
                written: 0,
                ready: false,
                pending: false,
                scope: ScopeId::NULL,
                short: true,
                lost: slot.lost || slot.written != 0 || bits.iter().any(|&word| word != 0),
                ..slot
            };
            bits.fill(0);
            let (width, height, layers, bytes) =
                (slot.width, slot.height, slot.layers, slot.bytes());
            results.push_refused(
                TEXTURE,
                handle,
                format_args!(
                    "texture {handle} ({width} x {height}, {layers} layer(s), {bytes} bytes) draws as its fallback: \
                     the device has no memory for it"
                ),
            );
        }
    }

    /// What became of the levels taken of texture `handle` ([`texture_answer`]): asked by the host once a frame, of a
    /// texture whose levels are all taken, until it is over. "Again" is answered once for each time they were lost.
    pub fn texture_answer(&mut self, handle: u32) -> u32 {
        let Some(index) = self.table.resolve(handle) else {
            return texture_answer::MADE; // (freed: nothing waits)
        };
        let slot = &mut self.table.slots[index];
        if core::mem::take(&mut slot.lost) {
            texture_answer::AGAIN
        } else if slot.scope.is_null() {
            texture_answer::MADE
        } else {
            texture_answer::WAITING
        }
    }

    /// What a slot a kind states as a 2D array binds for texture `handle` with the sampler `bits` name
    /// (`material_sampler`'s four): the texture's 2D array view when it is whole on `device` (an array's whole view;
    /// a one-layer texture's array view of its one layer, made the first time it is asked for), else a one-layer
    /// white array. Refused with the device's refusal when a view, the fallback or the sampler can't be made.
    pub fn array_binding<D: Device>(
        &mut self,
        device: &mut D,
        handle: u32,
        bits: u32,
    ) -> DeviceResult<MaterialBinding> {
        self.sync(device);
        let sampler = self
            .material_sampler(device, bits & 0xf)
            .map_err(|error| self.refuse_shared("sampler", "sampler", error, device))?;
        if let Some(index) = self.table.resolve(handle) {
            let slot = self.table.slots[index];
            if slot.ready && !slot.view.is_null() && !slot.cube {
                let (view, generation) = if slot.layers > 1 {
                    (slot.view, slot.view_generation)
                } else if !slot.array_view.is_null() {
                    (slot.array_view, slot.array_generation)
                } else {
                    let mut desc = TextureViewDesc {
                        dimension: TextureViewDimension::D2Array,
                        ..whole_view("frame/material/array", 0)
                    };
                    if slot.level_zero {
                        desc.mip_count = 1;
                    }
                    let view = device
                        .texture_view_create(slot.texture, &desc)
                        .map_err(|error| self.refuse_shared("texture", "array", error, device))?;
                    self.made += 1;
                    let generation = self.table.next_view_generation();
                    let slot = &mut self.table.slots[index];
                    slot.array_view = view;
                    slot.array_generation = generation;
                    (view, generation)
                };
                return Ok(MaterialBinding {
                    view,
                    generation,
                    sampler,
                    textured: true,
                });
            }
        }
        let own = self
            .white_array(device)
            .map_err(|error| self.refuse_shared("texture", "fallback", error, device))?;
        Ok(MaterialBinding {
            view: own.view,
            generation: own.generation,
            sampler,
            textured: false,
        })
    }

    /// What a pass binds for texture `which` (`MATERIAL_TEXTURE_*`: 0 base colour, 1 normal, 2 metal and roughness,
    /// 3 emissive) of a material row whose column holds `handle` and whose `sampler` column holds `sampler_column`: the
    /// texture's view when it is whole on `device`, else the fallback (white, or a flat normal for `which` 1), with the
    /// sampler that texture's bits name. Refused with the device's refusal when a fallback or a sampler can't be made.
    pub fn material_binding<D: Device>(
        &mut self,
        device: &mut D,
        which: u32,
        handle: u32,
        sampler_column: u32,
    ) -> DeviceResult<MaterialBinding> {
        self.sync(device);
        let bits = (sampler_column >> (which * MATERIAL_SAMPLER_BITS)) & 0xf;
        let sampler = self
            .material_sampler(device, bits)
            .map_err(|error| self.refuse_shared("sampler", "sampler", error, device))?;
        if let Some(index) = self.table.resolve(handle) {
            let slot = &self.table.slots[index];
            // (an array has no 2D view: named in a plain slot it is not bound, `texture_layers` says why)
            if slot.ready && !slot.view.is_null() && slot.layers == 1 {
                return Ok(MaterialBinding {
                    view: slot.view,
                    generation: slot.view_generation,
                    sampler,
                    textured: true,
                });
            }
        }
        let own = self
            .fallback(device, which == 1)
            .map_err(|error| self.refuse_shared("texture", "fallback", error, device))?;
        Ok(MaterialBinding {
            view: own.view,
            generation: own.generation,
            sampler,
            textured: false,
        })
    }

    /// The texture of light `handle` names, when it is whole on `device` and a panorama or a cube
    /// ([`texture_format::RGBA16_FLOAT`]).
    pub fn radiance<D: Device>(&mut self, device: &D, handle: u32) -> Option<Radiance> {
        self.sync(device);
        let index = self.table.resolve(handle)?;
        let slot = self.table.slots[index];
        let projections = self.table.projections.get(index)?;
        if !slot.ready || slot.view.is_null() || projections.is_empty() {
            return None;
        }
        Some(Radiance {
            view: slot.view,
            generation: slot.view_generation,
            cube: slot.cube,
            width: slot.width,
            height: slot.height,
            levels: if slot.level_zero { 1 } else { slot.levels },
            filtered: slot.cube && !slot.generate && slot.levels > 1,
            harmonics: Harmonics::sum(projections),
        })
    }

    /// Lets go of the texture of light `handle` names, which its asker has made its own cube of: its memory is the
    /// device's again, and the handle stays live and describes what it did. A write makes its texture anew, as on
    /// another device, of which every level is to be written. One that is not whole, or whose memory the device has yet
    /// to answer for, is kept.
    pub fn radiance_release<D: Device>(&mut self, device: &mut D, handle: u32) {
        self.sync(device);
        let Some(index) = self.table.resolve(handle) else {
            return;
        };
        let slot = self.table.slots[index];
        if !slot.ready || !slot.scope.is_null() || self.table.projections[index].is_empty() {
            return;
        }
        for view in [slot.view, slot.array_view] {
            if !view.is_null() {
                self.forget(device, Resource::View(view.0));
                device.texture_view_destroy(view);
            }
        }
        device.texture_destroy(slot.texture);
        self.table.slots[index] = Slot {
            texture: TextureId::NULL,
            view: TextureViewId::NULL,
            array_view: TextureViewId::NULL,
            ready: false,
            ..slot
        };
    }

    /// Keeps that `what`, one every material shares (labelled `frame/material/<name>`), was refused.
    fn refuse_shared<D: Device>(
        &mut self,
        what: &'static str,
        name: &str,
        error: DeviceError,
        device: &D,
    ) -> DeviceError {
        let label = Label::new("frame", "material", name).text();
        let label = label.unwrap_or(LabelText::NONE);
        self.refuse(what, &label, error, device.refusal())
    }

    /// The sampler of `bits` (`material_sampler`'s four), made on first use on this device: the header's table.
    fn material_sampler<D: Device>(
        &mut self,
        device: &mut D,
        bits: u32,
    ) -> DeviceResult<SamplerId> {
        let held = self.table.samplers[bits as usize];
        if !held.is_null() {
            return Ok(held);
        }
        let has = |bit: u8| bits & u32::from(bit) != 0;
        let axis = |clamp: u8| {
            if has(clamp) {
                AddressMode::ClampToEdge
            } else if has(material_sampler::MIRROR) {
                AddressMode::MirrorRepeat
            } else {
                AddressMode::Repeat
            }
        };
        let nearest = has(material_sampler::NEAREST);
        let text = Label::new(
            "frame",
            "material",
            if nearest { "nearest" } else { "trilinear" },
        )
        .text()?;
        let sampler = device.sampler_create(&SamplerDesc {
            label: text.as_str(),
            address: [
                axis(material_sampler::CLAMP_U),
                axis(material_sampler::CLAMP_V),
                AddressMode::Repeat,
            ],
            mag: if nearest {
                FilterMode::Nearest
            } else {
                FilterMode::Linear
            },
            min: if nearest {
                FilterMode::Nearest
            } else {
                FilterMode::Linear
            },
            mip: if nearest {
                FilterMode::Nearest
            } else {
                FilterMode::Linear
            },
            compare: None,
            // every level the texture has (one, for an image whose mips are off)
            lod_min: 0.0,
            lod_max: 32.0,
            anisotropy: if nearest { 1 } else { 4 },
        })?;
        self.made += 1;
        self.table.samplers[bits as usize] = sampler;
        Ok(sampler)
    }

    /// The fallback texture (a flat normal when `flat`, else white), made on first use on this device.
    fn fallback<D: Device>(&mut self, device: &mut D, flat: bool) -> DeviceResult<Own> {
        let held = if flat {
            self.table.flat
        } else {
            self.table.white
        };
        if !held.view.is_null() {
            return Ok(held);
        }
        let (name, texel) = if flat {
            ("flat-normal", [128u8, 128, 255, 255])
        } else {
            ("white", [255u8; 4])
        };
        let text = Label::new("frame", "material", name).text()?;
        let texture = device.texture_create(&TextureDesc {
            label: text.as_str(),
            width: 1,
            height: 1,
            depth_or_layers: 1,
            mip_levels: 1,
            samples: 1,
            dimension: TextureDimension::D2,
            format: TextureFormat::Rgba8Unorm,
            usage: render_device::texture_usage::TEXTURE_BINDING
                | render_device::texture_usage::COPY_DST,
        })?;
        let write = TextureWrite {
            mip: 0,
            origin: [0, 0, 0],
            size: [1, 1, 1],
            bytes_per_row: TEXEL,
            rows_per_image: 1,
        };
        let view = device
            .texture_write(texture, &write, &texel)
            .and_then(|()| device.texture_view_create(texture, &whole_view(text.as_str(), 0)));
        let view = match view {
            Ok(view) => view,
            Err(error) => {
                device.texture_destroy(texture);
                return Err(error);
            }
        };
        self.made += 2;
        let own = Own {
            texture,
            view,
            generation: self.table.next_view_generation(),
        };
        if flat {
            self.table.flat = own;
        } else {
            self.table.white = own;
        }
        Ok(own)
    }

    /// The one-layer white 2D array, made on first use on this device.
    fn white_array<D: Device>(&mut self, device: &mut D) -> DeviceResult<Own> {
        let held = self.table.white_array;
        if !held.view.is_null() {
            return Ok(held);
        }
        let text = Label::new("frame", "material", "white-array").text()?;
        let texture = device.texture_create(&TextureDesc {
            label: text.as_str(),
            width: 1,
            height: 1,
            depth_or_layers: 1,
            mip_levels: 1,
            samples: 1,
            dimension: TextureDimension::D2,
            format: TextureFormat::Rgba8Unorm,
            usage: render_device::texture_usage::TEXTURE_BINDING
                | render_device::texture_usage::COPY_DST,
        })?;
        let write = TextureWrite {
            mip: 0,
            origin: [0, 0, 0],
            size: [1, 1, 1],
            bytes_per_row: TEXEL,
            rows_per_image: 1,
        };
        let desc = TextureViewDesc {
            dimension: TextureViewDimension::D2Array,
            ..whole_view(text.as_str(), 0)
        };
        let view = device
            .texture_write(texture, &write, &[255u8; 4])
            .and_then(|()| device.texture_view_create(texture, &desc));
        let view = match view {
            Ok(view) => view,
            Err(error) => {
                device.texture_destroy(texture);
                return Err(error);
            }
        };
        self.made += 2;
        let own = Own {
            texture,
            view,
            generation: self.table.next_view_generation(),
        };
        self.table.white_array = own;
        Ok(own)
    }

    /// Makes slot `index`'s texture and whole view on `device` (the context is in its epoch).
    fn make_slot<D: Device>(&mut self, device: &mut D, index: usize) -> DeviceResult<()> {
        let slot = self.table.slots[index];
        // (a browser answers a texture past its limit, and says so only later, as an error of no texture's)
        if slot.width.max(slot.height) > device.caps().max_texture_size.max(1)
            || slot.layers > device.caps().max_array_layers.max(1)
        {
            return Err(DeviceError::BadDescriptor);
        }
        let text = Label::new("frame", "material", slot.texels.name()).text()?;
        let mut usage =
            render_device::texture_usage::TEXTURE_BINDING | render_device::texture_usage::COPY_DST;
        if slot.generate {
            usage |= render_device::texture_usage::RENDER_ATTACHMENT;
        }
        // (refused: too many wait, and this one is made without one; or the device is lost, and says so again)
        let scope = device.scope_open().unwrap_or_default();
        let texture = device.texture_create(&TextureDesc {
            label: text.as_str(),
            width: slot.width,
            height: slot.height,
            depth_or_layers: slot.layers,
            mip_levels: slot.levels,
            samples: 1,
            dimension: TextureDimension::D2,
            format: slot.texels.format(),
            usage,
        });
        // the rule stays the last call's refused: closing a scope refuses nothing
        if !scope.is_null() {
            device.scope_close();
        }
        let made = texture.and_then(|texture| {
            let view = device.texture_view_create(texture, &slot.whole_view(text.as_str(), 0));
            if view.is_err() {
                device.texture_destroy(texture);
            }
            Ok((texture, view?))
        });
        let (texture, view) = match made {
            Ok(made) => made,
            Err(error) => {
                device.scope_forget(scope);
                return Err(error);
            }
        };
        self.made += 2;
        let generation = self.table.next_view_generation();
        let slot = &mut self.table.slots[index];
        slot.texture = texture;
        slot.view = view;
        slot.view_generation = generation;
        slot.array_view = TextureViewId::NULL;
        slot.level_zero = false;
        slot.written = 0;
        slot.ready = false;
        slot.scope = scope;
        self.table.layer_bits[index].fill(0);
        if !scope.is_null() {
            self.table.waiting.push(index as u32);
        }
        Ok(())
    }

    /// The mip pass's objects on `device`, made on first use. Each is the table's as soon as it is made: a request the
    /// device refuses is made again by the next call, the objects before it are not. `radiance`: a radiance chain
    /// waits, whose pipeline is made with it.
    fn mip_pass<D: Device>(&mut self, device: &mut D, radiance: bool) -> DeviceResult<MipPass> {
        let wanted = if radiance { 3 } else { 2 };
        if self.table.mips.pipelines[..wanted].iter().all(|made| !made.is_null()) {
            return Ok(self.table.mips);
        }
        if self.table.mips.layout.is_null() {
            self.table.mips.layout = device.bind_group_layout_create(&BindGroupLayoutDesc {
                label: "frame/mips/source",
                entries: &[
                    BindGroupLayoutEntry {
                        binding: 0,
                        visibility: shader_stage::FRAGMENT,
                        ty: BindingType::Texture {
                            sample: TextureSampleType::Float { filterable: true },
                            dimension: TextureViewDimension::D2,
                            multisampled: false,
                        },
                    },
                    BindGroupLayoutEntry {
                        binding: 1,
                        visibility: shader_stage::FRAGMENT,
                        ty: BindingType::Sampler(SamplerBinding::Filtering),
                    },
                ],
            })?;
        }
        if self.table.mips.shader.is_null() {
            let label = Label::new("frame", "mips", "downsample");
            self.table.mips.shader = self.shader(device, label, MIPS_WGSL)?;
        }
        if self.table.mips.sampler.is_null() {
            self.table.mips.sampler = device.sampler_create(&SamplerDesc {
                label: "frame/mips/linear",
                address: [AddressMode::ClampToEdge; 3],
                mag: FilterMode::Linear,
                min: FilterMode::Linear,
                mip: FilterMode::Nearest,
                compare: None,
                lod_min: 0.0,
                lod_max: 0.0,
                anisotropy: 1,
            })?;
            self.made += 1;
        }
        let MipPass { shader, layout, .. } = self.table.mips;
        for (at, (format, name)) in [
            (TextureFormat::Rgba8UnormSrgb, "rgba8unorm-srgb"),
            (TextureFormat::Rgba8Unorm, "rgba8unorm"),
            (TextureFormat::Rgba16Float, "rgba16float"),
        ]
        .into_iter()
        .take(wanted)
        .enumerate()
        {
            if !self.table.mips.pipelines[at].is_null() {
                continue;
            }
            let layouts = [layout];
            let targets = [ColorTarget {
                format,
                blend: None,
                write_mask: 0xf,
            }];
            self.table.mips.pipelines[at] = self.render_pipeline(
                device,
                Label::new("frame", "mips", name),
                &RenderPipelineDesc {
                    label: "mips",
                    shader,
                    vertex_entry: "vs_main",
                    fragment_entry: Some("fs_main"),
                    layouts: &layouts,
                    vertex_buffers: &[],
                    topology: Topology::TriangleList,
                    cull: CullMode::None,
                    front_face: FrontFace::Ccw,
                    depth: None,
                    color_targets: &targets,
                    samples: 1,
                },
            )?;
        }
        Ok(self.table.mips)
    }

    /// Makes the chains that wait, on `device` (from [`GpuContext::collect`]): each texture whose pipeline is ready gets
    /// its levels drawn and is whole from the next frame; one whose pipeline failed, or whose draws the device refused,
    /// is bound with its level 0 alone. Allocates nothing.
    pub(crate) fn make_chains<D: Device>(&mut self, device: &mut D) {
        if self.table.pending.is_empty() {
            return;
        }
        let table = &self.table;
        let waits = |&index: &u32| table.slots[index as usize].texels == Texels::Radiance;
        let radiance = table.pending.iter().any(waits);
        let Ok(pass) = self.mip_pass(device, radiance) else {
            return;
        };
        let mut at = 0;
        while at < self.table.pending.len() {
            let index = self.table.pending[at] as usize;
            let slot = self.table.slots[index];
            if !slot.scope.is_null() {
                at += 1; // (nothing is drawn into a texture there may be no memory for)
                continue;
            }
            let pipeline = pass.pipelines[slot.texels as usize];
            let made = match device.render_pipeline_state(pipeline) {
                PipelineState::Pending => {
                    at += 1;
                    continue;
                }
                // a layer at a time: every layer's chain, or level 0 alone for all of them
                PipelineState::Ready => {
                    (0..slot.layers).all(|layer| draw_chain(device, &pass, pipeline, &slot, layer).is_ok())
                }
                PipelineState::Failed => false,
            };
            if !made {
                self.level_zero_only(device, index);
            }
            let slot = &mut self.table.slots[index];
            slot.pending = false;
            slot.ready = true;
            self.table.pending.swap_remove(at);
        }
    }

    /// Slot `index` bound with its level 0 alone: its chain could not be made.
    fn level_zero_only<D: Device>(&mut self, device: &mut D, index: usize) {
        let slot = self.table.slots[index];
        let mut desc = slot.whole_view("frame/material/level0", 0);
        desc.mip_count = 1;
        if let Ok(view) = device.texture_view_create(slot.texture, &desc) {
            // (a one-layer texture's array view is made again, of level 0, when a slot next asks for it)
            for old in [slot.view, slot.array_view] {
                if !old.is_null() {
                    self.forget(device, Resource::View(old.0));
                    device.texture_view_destroy(old);
                }
            }
            let generation = self.table.next_view_generation();
            let slot = &mut self.table.slots[index];
            slot.view = view;
            slot.view_generation = generation;
            slot.array_view = TextureViewId::NULL;
            slot.level_zero = true;
        }
    }

    /// The table's part of the core's teardown: every texture and object it made destroyed; handles stay (not ready).
    pub(crate) fn clear_textures<D: Device>(&mut self, device: &mut D) {
        let table = &mut self.table;
        for slot in &table.slots {
            if !slot.view.is_null() {
                device.texture_view_destroy(slot.view);
            }
            if !slot.array_view.is_null() {
                device.texture_view_destroy(slot.array_view);
            }
            device.texture_destroy(slot.texture);
            device.scope_forget(slot.scope);
        }
        for own in [table.white, table.flat, table.white_array] {
            device.texture_view_destroy(own.view);
            device.texture_destroy(own.texture);
        }
        for sampler in table.samplers {
            device.sampler_destroy(sampler);
        }
        let pass = table.mips;
        device.sampler_destroy(pass.sampler);
        for pipeline in pass.pipelines {
            device.render_pipeline_destroy(pipeline);
        }
        device.shader_destroy(pass.shader);
        device.bind_group_layout_destroy(pass.layout);
        table.forget_device();
    }
}

/// A view of every level from `base` (mip count 0: to the last).
fn whole_view(label: &str, base: u32) -> TextureViewDesc<'_> {
    TextureViewDesc {
        label,
        dimension: TextureViewDimension::D2,
        aspect: TextureAspect::All,
        base_mip: base,
        mip_count: 0,
        base_layer: 0,
        layer_count: 1,
    }
}

/// A 2D view of level `level` of layer `layer` alone.
fn level_view(label: &str, level: u32, layer: u32) -> TextureViewDesc<'_> {
    TextureViewDesc {
        mip_count: 1,
        base_layer: layer,
        ..whole_view(label, level)
    }
}

/// Draws layer `layer` of `slot`'s levels 1 and up, each from the one above, into one encoder, submitted; the views
/// and groups made for it are destroyed after the submit.
fn draw_chain<D: Device>(
    device: &mut D,
    pass: &MipPass,
    pipeline: PipelineId,
    slot: &Slot,
    layer: u32,
) -> DeviceResult<()> {
    let mut made = [(TextureViewId::NULL, TextureViewId::NULL, BindGroupId::NULL); MAX_LEVELS];
    let encoder = device.encoder_begin("frame/mips/downsample")?;
    let mut result = Ok(());
    for level in 1..slot.levels.min(MAX_LEVELS as u32) {
        let step = (|| -> DeviceResult<()> {
            let source = device.texture_view_create(
                slot.texture,
                &level_view("frame/mips/source", level - 1, layer),
            )?;
            made[level as usize].0 = source;
            let target = device
                .texture_view_create(slot.texture, &level_view("frame/mips/target", level, layer))?;
            made[level as usize].1 = target;
            let group = device.bind_group_create(&BindGroupDesc {
                label: "frame/mips/source",
                layout: pass.layout,
                entries: &[
                    BindGroupEntry {
                        binding: 0,
                        resource: BindingResource::TextureView(source),
                    },
                    BindGroupEntry {
                        binding: 1,
                        resource: BindingResource::Sampler(pass.sampler),
                    },
                ],
            })?;
            made[level as usize].2 = group;
            let colour = [ColorAttachment {
                view: target,
                load: ColorLoad::Clear([0.0; 4]),
                store: true,
            }];
            let commands = [
                PassCommand::SetPipeline(pipeline),
                PassCommand::SetBindGroup {
                    index: 0,
                    group,
                    offset_first: 0,
                    offset_count: 0,
                },
                PassCommand::Draw {
                    first_vertex: 0,
                    vertex_count: 3,
                    first_instance: 0,
                    instance_count: 1,
                },
            ];
            device.render_pass(
                encoder,
                &RenderPassDesc {
                    label: "frame/mips/level",
                    color: &colour,
                    depth: None,
                    timestamp: None,
                },
                &commands,
                &[],
            )
        })();
        if step.is_err() {
            result = step;
            break;
        }
    }
    // an encoder is submitted whatever was recorded: it is dead afterwards either way
    let sent = device.submit(encoder);
    for (source, target, group) in made {
        device.bind_group_destroy(group);
        device.texture_view_destroy(source);
        device.texture_view_destroy(target);
    }
    result.and(sent)
}
