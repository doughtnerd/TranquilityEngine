//! The page's texture handles (task W11): `texture_alloc`, `texture_stage`, `texture_write` and `texture_free` with the
//! core's contract (`render-wasm/src/exports/textures.rs`, `render-core/src/gpu/textures.rs`) over no device, so the
//! page's material texture source (`frame/materialTextures.ts`) runs over this module as over the core.
//!
//! **A handle** is the core's form: the slot's index plus one in the low 16 bits and its generation in the high 16; a
//! freed slot goes to a later texture with the next generation. The handle is the page's own: the worker's core hands
//! out its own handles for the same textures, and the worker maps the page's to its own (`worker/workerAssets.ts`),
//! because a worker started again, or a refusal in the worker's core (a size past its device's largest), would leave
//! two allocators in step only by chance.
//!
//! **What is refused** is what the core refuses without a device: an unknown format, a size of 0, no layer or more
//! than the core's most (2048; CM3's seam S0i: `depth` is a 2D array's layer count, 1 a plain texture), more levels
//! than the chain, a chain past 16 levels; and at the write, a handle not live, a level the texture has not (or one
//! the core makes from level 0), a layer past its count, a length that is not the level's. So the source's
//! bookkeeping (a level "taken" or not) is what it would be on the core. A level taken here is not kept: the host
//! copies it out for the worker before the write, which gives the staging block back.

use alloc::vec::Vec;

/// `texture_alloc`'s formats (the core's `texture_format`): `rgba8unorm-srgb` and `rgba8unorm`.
const RGBA8_SRGB: u32 = 1;
const RGBA8: u32 = 2;
/// `texture_alloc`'s `mips` for the full chain.
const GENERATE_MIPS: u32 = 0;
/// Bits of a handle that hold the slot (its index plus one).
const INDEX_BITS: u32 = 16;
const INDEX_MASK: u32 = (1 << INDEX_BITS) - 1;
/// The most slots, and the most levels a texture has (the core's).
const MAX_TEXTURES: usize = INDEX_MASK as usize;
const MAX_LEVELS: u32 = 16;
/// The most layers a texture has (the core's `gpu::MAX_LAYERS`).
const MAX_LAYERS: u32 = 2048;
/// Bytes of a texel of both formats.
const TEXEL: u64 = 4;

/// One texture's slot.
#[derive(Clone, Copy, Debug, Default)]
struct Slot {
    generation: u32,
    live: bool,
    width: u32,
    height: u32,
    levels: u32,
    /// 1: a plain texture; more: a 2D array's layers.
    layers: u32,
    /// The core makes levels 1 and up.
    generate: bool,
}

/// The page's texture handles and the staging block. See the module's documentation.
#[derive(Debug, Default)]
pub struct Textures {
    slots: Vec<Slot>,
    free: Vec<u32>,
    staging: Vec<u8>,
}

/// Levels of the full chain of a `width` × `height` texture (the core's `full_chain`).
fn full_chain(width: u32, height: u32) -> u32 {
    32 - width.max(height).max(1).leading_zeros()
}

impl Textures {
    /// The slot `handle` names, live.
    fn resolve(&self, handle: u32) -> Option<usize> {
        let index = (handle & INDEX_MASK).checked_sub(1)? as usize;
        let slot = self.slots.get(index)?;
        (slot.live && slot.generation == handle >> INDEX_BITS).then_some(index)
    }

    /// `texture_alloc`: a handle for a `width` × `height` texture of `depth` layers (1: plain) in `format` with
    /// `mips` levels; 0 when refused.
    pub fn alloc(&mut self, width: u32, height: u32, depth: u32, format: u32, mips: u32) -> u32 {
        if format != RGBA8_SRGB && format != RGBA8 {
            return 0;
        }
        let chain = full_chain(width, height);
        if width == 0
            || height == 0
            || depth == 0
            || depth > MAX_LAYERS
            || mips > chain
            || chain > MAX_LEVELS
        {
            return 0;
        }
        let index = match self.free.pop() {
            Some(index) => index as usize,
            None => {
                if self.slots.len() >= MAX_TEXTURES || self.slots.try_reserve(1).is_err() {
                    return 0;
                }
                self.slots.push(Slot::default());
                self.slots.len() - 1
            }
        };
        // room to give it back, so a free never allocates
        if self
            .free
            .try_reserve(self.slots.len().saturating_sub(self.free.len()))
            .is_err()
        {
            self.free.push(index as u32);
            return 0;
        }
        let generation = self.slots[index].generation.max(1);
        self.slots[index] = Slot {
            generation,
            live: true,
            width,
            height,
            levels: if mips == GENERATE_MIPS { chain } else { mips },
            layers: depth,
            generate: mips == GENERATE_MIPS && chain > 1,
        };
        (generation << INDEX_BITS) | (index as u32 + 1)
    }

    /// `texture_stage`: room for `len` bytes, valid until the next stage, write or free; null when refused.
    pub fn stage(&mut self, len: u32) -> *mut u8 {
        let staging = &mut self.staging;
        staging.clear();
        if staging.try_reserve_exact(len as usize).is_err() {
            return core::ptr::null_mut();
        }
        staging.resize(len as usize, 0);
        staging.as_mut_ptr()
    }

    /// `texture_write`: whether level `mip` of layer `layer` of `handle` takes `len` bytes (1) or not (0), as the
    /// core with a device answers; the staging block is given back either way.
    pub fn write(&mut self, handle: u32, mip: u32, layer: u32, len: u32) -> u32 {
        self.staging = Vec::new();
        let Some(index) = self.resolve(handle) else {
            return 0;
        };
        let slot = self.slots[index];
        if mip >= slot.levels || (slot.generate && mip != 0) || layer >= slot.layers {
            return 0;
        }
        let (width, height) = ((slot.width >> mip).max(1), (slot.height >> mip).max(1));
        u32::from(u64::from(len) == u64::from(width) * u64::from(height) * TEXEL)
    }

    /// `texture_free`: ends `handle`; its slot goes to a later texture with the next generation. False for a handle
    /// that is not live.
    pub fn free(&mut self, handle: u32) -> bool {
        let Some(index) = self.resolve(handle) else {
            return false;
        };
        let next = (self.slots[index].generation + 1) & INDEX_MASK;
        self.slots[index] = Slot {
            generation: next.max(1),
            ..Slot::default()
        };
        self.free.push(index as u32);
        self.staging = Vec::new();
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handles_are_the_cores_form_and_a_freed_slot_comes_back_with_the_next_generation() {
        let mut t = Textures::default();
        let a = t.alloc(8, 4, 1, RGBA8_SRGB, GENERATE_MIPS);
        let b = t.alloc(2, 2, 1, RGBA8, 1);
        assert_eq!(a, (1 << 16) | 1);
        assert_eq!(b, (1 << 16) | 2);
        assert!(t.free(a));
        assert!(!t.free(a), "a handle freed is not live");
        assert_eq!(t.alloc(1, 1, 1, RGBA8, 0), (2 << 16) | 1);
    }

    #[test]
    fn refuses_what_the_core_refuses() {
        let mut t = Textures::default();
        assert_eq!(t.alloc(8, 8, 1, 3, 0), 0, "an unknown format");
        assert_eq!(t.alloc(0, 8, 1, RGBA8, 0), 0, "a size of 0");
        assert_eq!(t.alloc(8, 8, 0, RGBA8, 0), 0, "no layer");
        assert_eq!(
            t.alloc(8, 8, MAX_LAYERS + 1, RGBA8, 0),
            0,
            "more layers than the core's most"
        );
        assert_eq!(t.alloc(8, 8, 1, RGBA8, 5), 0, "more levels than the chain");
        assert_eq!(
            t.alloc(1 << 16, 1, 1, RGBA8, 0),
            0,
            "a chain past 16 levels"
        );
    }

    #[test]
    fn a_write_is_taken_only_for_a_live_level_of_its_length() {
        let mut t = Textures::default();
        let chain = t.alloc(8, 4, 1, RGBA8_SRGB, GENERATE_MIPS);
        let own = t.alloc(8, 4, 1, RGBA8, 2);
        assert!(!t.stage(128).is_null());
        assert_eq!(t.write(chain, 0, 0, 8 * 4 * 4), 1);
        assert_eq!(
            t.write(chain, 1, 0, 4 * 2 * 4),
            0,
            "the core makes the chain's levels"
        );
        assert_eq!(t.write(chain, 0, 0, 12), 0, "not the level's length");
        assert_eq!(t.write(chain, 0, 1, 8 * 4 * 4), 0, "a plain texture has one layer");
        assert_eq!(t.write(own, 1, 0, 4 * 2 * 4), 1);
        assert_eq!(t.write(own, 2, 0, 2 * 4), 0, "a level it has not");
        assert!(t.free(own));
        assert_eq!(t.write(own, 0, 0, 8 * 4 * 4), 0, "a handle not live");
        assert_eq!(t.staging.capacity(), 0, "the staging block is given back");
    }

    #[test]
    fn an_array_takes_a_level_of_each_of_its_layers_and_none_past_them() {
        // CM3's seam S0i
        let mut t = Textures::default();
        let array = t.alloc(8, 4, 3, RGBA8, 2);
        assert_ne!(array, 0);
        for layer in 0..3 {
            assert_eq!(t.write(array, 0, layer, 8 * 4 * 4), 1, "layer {layer}");
            assert_eq!(t.write(array, 1, layer, 4 * 2 * 4), 1, "layer {layer}");
        }
        assert_eq!(t.write(array, 0, 3, 8 * 4 * 4), 0, "a layer past its count");
    }
}
