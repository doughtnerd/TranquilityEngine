//! The registry (CM3, seam S0h): the kind that holds what the frame's materials bring beyond the built-in surface.
//! It draws nothing and declares no pass; it is the first kind of [`super::BuiltIn`], so it is the one that answers
//! for the frame's registered shaders ([`Kind::shaders`]).
//!
//! - **The host's buffers, given for the frame** ([`Registry::give`], [`Kind::host_buffers`]): a material's own
//!   block (`Material.values`, layout revision 12) is in a host buffer (`buffer_alloc`), which lives beside the
//!   device, outside the core. The boundary hands the live ones in before each frame, as it resolves a host pass's
//!   (`graph::spec::host`), and the passes that bind a material look a handle up here.
//! - **A material's own bindings** ([`own`]): what group 1 holds beyond a pass's own entries, the same binding
//!   numbers in all four record-drawing passes (`render_shader::geometry::bind`): the material's block at 9, its
//!   textures 4 to 11 at 10, 12, … 24, each with its sampler after it.
//! - **Refusals** ([`Refusals`], [`Kind::refuse`]): what was refused of a material or a registration, counted, the
//!   last one's words kept for the host to read.
//!
//! Nothing here allocates in a frame: the given buffers are a fixed list and a refusal's words a fixed block.

use core::fmt::{self, Write};

use render_abi::tables::Material;
use render_device::{
    buffer_usage, shader_stage, BindGroupLayoutEntry, BindingResource, BindingType, Device,
    SamplerBinding, TextureSampleType, TextureViewDimension,
};
use render_shader::geometry::bind;

use super::Kind;
use crate::gpu::{BindEntry, Label, PooledBuffer};
use crate::graph::spec::Given;
use crate::passes::CoreFrame;
use crate::FrameContext;

/// The host buffers given for one frame, at most (the boundary's `HOST_BUFFERS`).
pub const HOST_BUFFERS_MOST: usize = 64;

/// One host buffer, as the boundary gives it for a frame: its handle and the device's buffer of it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct HostBuffer {
    pub handle: u32,
    pub given: Given,
}

/// The bytes a refusal's words are kept in; longer words are cut.
const WORDS_MOST: usize = 240;

/// What was refused: how many times, and the last one in words (which name what was refused and why).
#[derive(Clone, Copy, Debug)]
pub struct Refusals {
    count: u32,
    words: [u8; WORDS_MOST],
    len: usize,
}

impl Default for Refusals {
    fn default() -> Self {
        Refusals {
            count: 0,
            words: [0; WORDS_MOST],
            len: 0,
        }
    }
}

impl Refusals {
    /// Counts `count` refusals more, the last of them `what`.
    pub fn note(&mut self, count: u32, what: fmt::Arguments<'_>) {
        self.count = self.count.saturating_add(count);
        self.len = 0;
        // a block that is full cuts the words: that is no error
        let _ = self.write_fmt(what);
    }

    /// How many refusals so far.
    pub fn count(&self) -> u32 {
        self.count
    }

    /// The last refusal's words (UTF-8; empty before the first).
    pub fn last(&self) -> &str {
        // cut at a byte, so perhaps inside a character: the valid part
        match core::str::from_utf8(&self.words[..self.len]) {
            Ok(text) => text,
            Err(error) => core::str::from_utf8(&self.words[..error.valid_up_to()]).unwrap_or(""),
        }
    }
}

impl Write for Refusals {
    fn write_str(&mut self, text: &str) -> fmt::Result {
        let room = WORDS_MOST - self.len;
        let take = text.len().min(room);
        self.words[self.len..self.len + take].copy_from_slice(&text.as_bytes()[..take]);
        self.len += take;
        Ok(())
    }
}

/// The registry. See the module's notes.
#[derive(Debug)]
pub struct Registry {
    given: [HostBuffer; HOST_BUFFERS_MOST],
    given_count: usize,
    refusals: Refusals,
}

impl Default for Registry {
    fn default() -> Self {
        Registry {
            given: [HostBuffer::default(); HOST_BUFFERS_MOST],
            given_count: 0,
            refusals: Refusals::default(),
        }
    }
}

impl Registry {
    /// Takes the host's live buffers for the frame about to be drawn, in the place of the frame before's: the first
    /// [`HOST_BUFFERS_MOST`] of `buffers`. Allocates nothing.
    pub fn give(&mut self, buffers: impl Iterator<Item = HostBuffer>) {
        self.given_count = 0;
        for buffer in buffers.take(HOST_BUFFERS_MOST) {
            self.given[self.given_count] = buffer;
            self.given_count += 1;
        }
    }

    /// What was refused so far.
    pub fn refusals(&self) -> &Refusals {
        &self.refusals
    }
}

impl Kind for Registry {
    const NAME: &'static str = "registry";

    fn host_buffers(&self) -> Option<&[HostBuffer]> {
        Some(&self.given[..self.given_count])
    }

    fn refuse(&mut self, count: u32, what: fmt::Arguments<'_>) -> bool {
        self.refusals.note(count, what);
        true
    }
}

/// A material's own bindings in group 1 (the module's notes), for the passes that bind a material row.
pub(in crate::passes) mod own {
    use super::*;

    /// The entries a material's own bindings add to group 1: its block, then eight textures each with its sampler.
    pub const ENTRIES: usize = 1 + 2 * bind::OWN_TEXTURES;

    /// **The counts a stage** (WebGPU's default limits: 16 sampled textures and 16 samplers a shader stage, counted
    /// over a pipeline's layouts): a material's own eight textures and samplers are visible to both stages (a vertex
    /// slot may read a displacement), the surface's four to the fragment stage. What a pass's own groups may add to
    /// the fragment stage beside a material's twelve, and to the vertex stage beside its eight.
    pub const STAGE_MOST: usize = 16;
    pub const FRAGMENT_TEXTURES_LEFT: usize = STAGE_MOST - 4 - bind::OWN_TEXTURES;
    pub const VERTEX_TEXTURES_LEFT: usize = STAGE_MOST - bind::OWN_TEXTURES;

    /// The layout entries, in binding order (9 to 25).
    pub fn layout_entries() -> [BindGroupLayoutEntry; ENTRIES] {
        let both = shader_stage::VERTEX | shader_stage::FRAGMENT;
        let mut entries = [BindGroupLayoutEntry {
            binding: bind::MATERIAL_VALUES,
            visibility: both,
            ty: BindingType::UniformBuffer {
                dynamic_offset: false,
                // what a shader's block needs of it is checked against the bytes bound, when it draws
                min_size: 0,
            },
        }; ENTRIES];
        for at in 0..bind::OWN_TEXTURES {
            let slot = bind::OWN_TEXTURE_FIRST + at as u32;
            entries[1 + 2 * at] = BindGroupLayoutEntry {
                binding: bind::own_texture(slot),
                visibility: both,
                ty: BindingType::Texture {
                    sample: TextureSampleType::Float { filterable: true },
                    dimension: TextureViewDimension::D2,
                    multisampled: false,
                },
            };
            entries[2 + 2 * at] = BindGroupLayoutEntry {
                binding: bind::own_sampler(slot),
                visibility: both,
                ty: BindingType::Sampler(SamplerBinding::Filtering),
            };
        }
        entries
    }

    /// What a material row names of its own (layout revision 12): `Material.values`, `textures` and
    /// `texture_samplers`. The default: nothing, which every row before revision 12 has, and row 0.
    #[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
    pub struct Row {
        /// The host buffer's handle, the block's byte offset in it, its bytes (0: to the buffer's end), reserved.
        pub values: [u32; 4],
        /// The textures of slots 4 to 11 (handles of the core's texture table; 0: none).
        pub textures: [u32; bind::OWN_TEXTURES],
        /// Their samplers' bits, four a texture.
        pub samplers: u32,
    }

    impl Row {
        /// Material row `row`'s columns; the default for row 0 and a row outside the table.
        pub fn of(frame: &FrameContext, row: usize) -> Row {
            if row == 0 {
                return Row::default();
            }
            let table = frame.scene.materials();
            // SAFETY: the passes read the tables after `plan`, when nothing writes them (`scene.rs`'s `columns`).
            unsafe {
                match (
                    table.column(Material::values).get(row),
                    table.column(Material::textures).get(row),
                    table.column(Material::texture_samplers).get(row),
                ) {
                    (Some(values), Some(textures), Some(samplers)) => Row {
                        values: *values,
                        textures: *textures,
                        samplers: *samplers,
                    },
                    _ => Row::default(),
                }
            }
        }
    }

    /// Why a row's own bindings were not made.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum Short {
        /// The row names a block no host buffer given holds: a handle that is dead (freed, or of a device since
        /// replaced), an offset that is no multiple of 256, bytes past the buffer's end or past
        /// [`bind::OWN_VALUES_BYTES_MOST`].
        Values,
        /// The row names a texture in this slot (4 to 11) that is not bound: not whole yet, or freed.
        Texture(u8),
        /// The draw names its own texture `n` (`DrawRecord::with_textures`) and it is not bound.
        DrawTexture(u8),
        /// The device refused a fallback, a sampler or the group.
        Device,
    }

    impl fmt::Display for Short {
        fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            match self {
                Short::Values => f.write_str(
                    "its values (Material.values) name no block of a live host buffer",
                ),
                Short::Texture(slot) => {
                    write!(f, "its texture slot {slot} (Material.textures) is named and not bound")
                }
                Short::DrawTexture(at) => {
                    write!(f, "a draw's own texture {at} is named and not bound")
                }
                Short::Device => f.write_str("the device refused its group"),
            }
        }
    }

    /// The zeroes a row that names no block binds: `held`, or [`bind::OWN_VALUES_BYTES_MOST`] zero bytes made and
    /// written now (once a device: the caller forgets `held` with its other buffers). `None` when the device
    /// refused.
    pub fn zeroes<D: Device>(
        frame: &mut CoreFrame<'_, D>,
        held: Option<PooledBuffer>,
    ) -> Option<PooledBuffer> {
        if held.is_some() {
            return held;
        }
        const ZEROES: [u8; bind::OWN_VALUES_BYTES_MOST as usize] =
            [0; bind::OWN_VALUES_BYTES_MOST as usize];
        let made = frame
            .gpu
            .buffer(
                frame.device,
                Label::new("frame", "material", "zeroes"),
                ZEROES.len() as u64,
                buffer_usage::UNIFORM | buffer_usage::COPY_DST,
            )
            .ok()?;
        frame.device.buffer_write(made.id, 0, &ZEROES).ok()?;
        Some(made)
    }

    /// The entries of `row`'s own bindings, in [`layout_entries`]' order: its block (in the host buffer of `given`
    /// its handle names, or `zeroes`), and each of its textures with the sampler its bits name (the white fallback
    /// for a slot it leaves empty). `draw` is the draw's own textures (`DrawRecord::with_textures`; 0: none), each
    /// bound in the place of the row's at its slot (`bind::DRAW_TEXTURE_SLOTS`). `samplers` is the generation the
    /// caller's samplers are of (its layouts': a sampler is made once a device).
    pub fn entries<D: Device>(
        frame: &mut CoreFrame<'_, D>,
        given: &[HostBuffer],
        zeroes: PooledBuffer,
        row: &Row,
        draw: [u32; bind::DRAW_TEXTURES],
        samplers: u32,
    ) -> Result<[BindEntry; ENTRIES], Short> {
        let mut entries = [BindEntry::default(); ENTRIES];
        entries[0] = if row.values[0] == 0 {
            BindEntry {
                binding: bind::MATERIAL_VALUES,
                resource: BindingResource::Buffer {
                    buffer: zeroes.id,
                    offset: 0,
                    size: u64::from(bind::OWN_VALUES_BYTES_MOST),
                },
                generation: zeroes.generation,
            }
        } else {
            let [handle, offset, bytes, _] = row.values;
            let held = given
                .iter()
                .find(|held| held.handle == handle && !held.given.buffer.is_null())
                .ok_or(Short::Values)?;
            let offset = u64::from(offset);
            let bytes = if bytes == 0 {
                held.given.size.saturating_sub(offset)
            } else {
                u64::from(bytes)
            };
            if offset % 256 != 0
                || bytes == 0
                || bytes > u64::from(bind::OWN_VALUES_BYTES_MOST)
                || offset + bytes > held.given.size
            {
                return Err(Short::Values);
            }
            BindEntry {
                binding: bind::MATERIAL_VALUES,
                resource: BindingResource::Buffer {
                    buffer: held.given.buffer,
                    offset,
                    size: bytes,
                },
                generation: held.given.generation,
            }
        };
        for at in 0..bind::OWN_TEXTURES {
            let slot = bind::OWN_TEXTURE_FIRST + at as u32;
            let of_draw = bind::DRAW_TEXTURE_SLOTS
                .iter()
                .position(|&taken| taken == slot)
                .filter(|&n| draw[n] != 0);
            let handle = match of_draw {
                Some(n) => draw[n],
                None => row.textures[at],
            };
            let bits = (row.samplers >> (4 * at)) & 0xf;
            // texture 0's place in the call: the white fallback, and the low four bits as the sampler's
            let bound = frame
                .gpu
                .material_binding(frame.device, 0, handle, bits)
                .map_err(|_| Short::Device)?;
            if handle != 0 && !bound.textured {
                return Err(match of_draw {
                    Some(n) => Short::DrawTexture(n as u8),
                    None => Short::Texture(slot as u8),
                });
            }
            entries[1 + 2 * at] = BindEntry {
                binding: bind::own_texture(slot),
                resource: BindingResource::TextureView(bound.view),
                generation: bound.generation,
            };
            entries[2 + 2 * at] = BindEntry {
                binding: bind::own_sampler(slot),
                resource: BindingResource::Sampler(bound.sampler),
                generation: samplers,
            };
        }
        Ok(entries)
    }
}
