//! The skin kernel's sources (task D14 part 1): one storage buffer that holds, for every committed mesh with a
//! `JOINTS` or a `MORPHS` stream, the bytes the kernel reads of it, as 32-bit words. The mesh arena
//! (`passes/geometry.rs`) puts a mesh's bytes here when it commits them and takes them back with the mesh; the skin
//! kind (`passes/kinds/skin.rs`) reads where each mesh's are and gives the buffer to its kernel.
//!
//! **One buffer, because the kernel is one dispatch.** Every skin instance of a frame is deformed by one compute
//! pass with one bind group (the old batched kernel's shape, `skinBatchWgsl`), so the kernel's inputs cannot be a
//! buffer a mesh. What a mesh keeps here: its interleaved vertices, then its `TANGENT`, `JOINTS` and `MORPHS`
//! streams, back to back (its second UV set and its colours are not the kernel's and stay out).
//!
//! **It grows with content.** A mesh the buffer has no room for makes a larger one (twice the size at least, a
//! power of two, [`WORDS_LEAST`] words at least): what the old one held is copied across on the device, the mesh's
//! bytes are written after it, and readers are given the new one from then on. The old one lives for two more
//! frames ([`Sources::answers`] counts them), because the kind gives its kernel the buffer it read in the frame
//! before: a kernel declared with the old buffer still finds every mesh it knew there.
//!
//! **Memory** (task Q34's scope). The larger buffer is made in a scope and taken as made, as a mesh's first try
//! is. When the device says later that it had no memory for it, the buffer is destroyed and every mesh's place here
//! is gone: the skin kind then finds no source for them, and they draw their rest pose until they are committed
//! again. [`Sources::answers`] says so once.

use alloc::vec::Vec;

use render_device::{buffer_usage, BufferCopy, BufferDesc, BufferId, Device, DeviceError, ScopeAnswer, ScopeId};

use super::layout::NONE;
use super::ranges::Ranges;

/// The buffer's label, and its copy's encoder's.
pub const LABEL: &str = "skin/kernel/sources";
/// Words the buffer holds at least once it is made.
pub const WORDS_LEAST: u32 = 1 << 16;
/// Words it holds at most: 128 MiB, the largest storage binding a WebGPU device must take.
pub const WORDS_MOST: u32 = (128 << 20) / 4;
/// Frames a buffer grown out of lives on for.
const RETIRED_FRAMES: u8 = 2;

/// What the mesh arena says of a mesh it puts here.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Shape {
    pub vertices: u32,
    /// Words of one interleaved vertex.
    pub stride: u32,
    /// The normal's first word within a vertex; [`NONE`]: none.
    pub normal: u32,
    /// Influences a vertex of the joints stream: 0 (no stream), 4 or 8.
    pub influences: u32,
    /// Morph targets.
    pub targets: u32,
}

/// A mesh's bytes for the kernel, each a whole number of words; empty for a stream it has not.
#[derive(Clone, Copy, Debug, Default)]
pub struct Pieces<'a> {
    pub vertices: &'a [u8],
    pub tangents: &'a [u8],
    pub joints: &'a [u8],
    pub morphs: &'a [u8],
}

/// Where a mesh's words are.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Source {
    /// The mesh handle they are of; 0: the row has none.
    pub handle: u32,
    pub shape: Shape,
    /// The first word of the interleaved vertices, and how many words the mesh has in all.
    pub at: u32,
    pub words: u32,
    /// The first word of each stream; [`NONE`]: the mesh has none.
    pub tangents: u32,
    pub joints: u32,
    pub morphs: u32,
    /// The buffer's generation when they were written ([`Bound::generation`]): a buffer of that generation or a
    /// later one holds them, one of an earlier generation does not.
    pub born: u32,
}

/// The buffer as a reader binds it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Bound {
    pub buffer: BufferId,
    /// Steps whenever `buffer` names another buffer.
    pub generation: u32,
    pub bytes: u64,
}

/// The store.
#[derive(Debug, Default)]
pub struct Sources {
    rows: Vec<Source>,
    ranges: Ranges,
    buffer: BufferId,
    words: u32,
    generation: u32,
    /// The scope the buffer was made in, until the device has answered for it.
    scope: ScopeId,
    /// Buffers grown out of: each one's generation and the frames it has left.
    retired: Vec<(BufferId, u32, u8)>,
    /// Bytes the device refused since the last [`Self::answers`], at the call or later.
    refused: u64,
}

fn words_of(bytes: &[u8]) -> u32 {
    (bytes.len() / 4) as u32
}

impl Sources {
    /// Puts mesh row `row`'s bytes (of handle `handle`) in the buffer, over what the row had. Refused when the
    /// device refuses the buffer or a write, when there is no memory for the lists, and for a mesh past
    /// [`WORDS_MOST`]: the row then has nothing here.
    pub fn put<D: Device>(
        &mut self,
        device: &mut D,
        row: u32,
        handle: u32,
        shape: Shape,
        pieces: &Pieces<'_>,
    ) -> Result<(), DeviceError> {
        self.take_back(row);
        let lengths = [pieces.vertices, pieces.tangents, pieces.joints, pieces.morphs].map(words_of);
        let words: u32 = lengths.iter().sum();
        if words == 0 || handle == 0 {
            return Ok(());
        }
        let at_row = row as usize;
        if at_row >= self.rows.len() {
            self.rows
                .try_reserve(at_row + 1 - self.rows.len())
                .map_err(|_| DeviceError::OutOfMemory)?;
            self.rows.resize(at_row + 1, Source::default());
        }
        if !self.ranges.reserve(self.ranges.len() + 1) || self.retired.try_reserve(1).is_err() {
            return Err(DeviceError::OutOfMemory);
        }
        let at = match self.ranges.take(words, 0, self.words) {
            Some(at) => at,
            None => {
                let refused = self.grow(device, words);
                if let Err(error) = refused {
                    self.refused += u64::from(words) * 4;
                    return Err(error);
                }
                self.ranges.take(words, 0, self.words).ok_or(DeviceError::OutOfMemory)?
            }
        };
        let mut next = at;
        let mut firsts = [NONE; 4];
        for (first, (bytes, length)) in firsts
            .iter_mut()
            .zip([pieces.vertices, pieces.tangents, pieces.joints, pieces.morphs].into_iter().zip(lengths))
        {
            if length == 0 {
                continue;
            }
            *first = next;
            if let Err(error) = device.buffer_write(self.buffer, u64::from(next) * 4, &bytes[..length as usize * 4]) {
                self.ranges.give(at);
                return Err(error);
            }
            next += length;
        }
        self.rows[at_row] = Source {
            handle,
            shape,
            at,
            words,
            tangents: firsts[1],
            joints: firsts[2],
            morphs: firsts[3],
            born: self.generation,
        };
        Ok(())
    }

    /// A buffer with room for `more` words after what is held, with what is held copied into it.
    fn grow<D: Device>(&mut self, device: &mut D, more: u32) -> Result<(), DeviceError> {
        let held = self.ranges.end();
        let need = held.checked_add(more).filter(|&need| need <= WORDS_MOST).ok_or(DeviceError::OutOfMemory)?;
        let words = need.max(WORDS_LEAST).next_power_of_two().min(WORDS_MOST);
        // (with too many scopes waiting it is made without one, and taken as made)
        let scope = device.scope_open().unwrap_or(ScopeId::NULL);
        let made = device.buffer_create(&BufferDesc {
            label: LABEL,
            size: u64::from(words) * 4,
            usage: buffer_usage::STORAGE | buffer_usage::COPY_DST | buffer_usage::COPY_SRC,
        });
        device.scope_close();
        let buffer = match made {
            Ok(buffer) => buffer,
            Err(error) => {
                device.scope_forget(scope);
                return Err(error);
            }
        };
        if !self.buffer.is_null() {
            let mut copied = held == 0;
            if !copied {
                if let Ok(encoder) = device.encoder_begin(LABEL) {
                    let copy = device.buffer_copy(
                        encoder,
                        &BufferCopy {
                            source: self.buffer,
                            source_offset: 0,
                            destination: buffer,
                            destination_offset: 0,
                            size: u64::from(held) * 4,
                        },
                    );
                    copied = device.submit(encoder).is_ok() && copy.is_ok();
                }
            }
            if !copied {
                device.buffer_destroy(buffer);
                device.scope_forget(scope);
                return Err(DeviceError::OutOfMemory);
            }
            // the scope of the buffer grown out of is given up: what it held is this one's to answer for
            device.scope_forget(core::mem::take(&mut self.scope));
            self.retired.push((self.buffer, self.generation, RETIRED_FRAMES));
        }
        self.buffer = buffer;
        self.words = words;
        self.scope = scope;
        self.generation = self.generation.wrapping_add(1);
        Ok(())
    }

    /// Takes mesh row `row`'s place back: the row has nothing here. Whether it had.
    pub fn take_back(&mut self, row: u32) -> bool {
        let Some(source) = self.rows.get_mut(row as usize) else {
            return false;
        };
        if source.handle == 0 {
            return false;
        }
        let at = source.at;
        *source = Source::default();
        self.ranges.give(at)
    }

    /// Where the words of mesh row `row` are, if they are those of `handle`.
    pub fn get(&self, row: u32, handle: u32) -> Option<Source> {
        let source = self.rows.get(row as usize)?;
        (source.handle == handle && handle != 0).then_some(*source)
    }

    /// The buffer; `None` while there is none.
    pub fn bound(&self) -> Option<Bound> {
        (!self.buffer.is_null()).then_some(Bound {
            buffer: self.buffer,
            generation: self.generation,
            bytes: u64::from(self.words) * 4,
        })
    }

    /// Whether the buffer of generation `generation` is still there: the one readers are given now, or one grown
    /// out of less than two frames ago.
    pub fn holds(&self, generation: u32) -> bool {
        (!self.buffer.is_null() && generation == self.generation)
            || self.retired.iter().any(|&(_, retired, _)| retired == generation)
    }

    /// Once a frame, after the device's poll: ends the buffers grown out of two frames ago, and takes what the
    /// device said of the buffer's memory. Returns the bytes it refused since the last call (0: none): the caller
    /// says so. A buffer it had no memory for is destroyed, and every row's place with it.
    pub fn answers<D: Device>(&mut self, device: &mut D) -> u64 {
        self.retired.retain_mut(|(buffer, _, frames)| {
            *frames -= 1;
            if *frames == 0 {
                device.buffer_destroy(*buffer);
            }
            *frames != 0
        });
        if !self.scope.is_null() {
            match device.scope_take(self.scope) {
                ScopeAnswer::Waiting => {}
                ScopeAnswer::Made => self.scope = ScopeId::NULL,
                ScopeAnswer::NoMemory => {
                    self.scope = ScopeId::NULL;
                    self.refused += u64::from(self.words) * 4;
                    device.buffer_destroy(core::mem::take(&mut self.buffer));
                    self.words = 0;
                    self.generation = self.generation.wrapping_add(1);
                    self.ranges.clear();
                    self.rows.clear();
                }
            }
        }
        core::mem::take(&mut self.refused)
    }

    /// Another device: nothing made on the one before is this one's, and nothing is destroyed here (an id may name
    /// something else now).
    pub fn forget(&mut self) {
        self.rows.clear();
        self.ranges.clear();
        self.retired.clear();
        self.buffer = BufferId::NULL;
        self.words = 0;
        self.scope = ScopeId::NULL;
        self.refused = 0;
        self.generation = self.generation.wrapping_add(1);
    }
}
