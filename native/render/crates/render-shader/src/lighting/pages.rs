//! The `ShadowPages` uniform (`shaders/lighting/pages.wgsl`; task D8b3b): what a lookup in the virtual shadow maps' pages
//! reads of the frame, beside the page table and the two pools. The maps' kind fills it
//! (`render-core/src/passes/virtual_shadows/receivers.rs`), in two parts: up to [`COMPOSED_AT`] from memory, the rest copied
//! on the device from what the pages' kernels wrote.
//!
//! A uniform, for the frame's fragment stage has more room for one more of those than of storage buffers, and its size does
//! not depend on the World.

/// The lights that have maps at most, and the words of a row: where the light is and its range; its first map, its kind
/// (1 a spot light, 2 a point light), its slot in each of the four views (a byte each, [`NO_SLOT`] none), and its normal bias,
/// metres.
pub const LIGHTS: usize = 96;
pub const LIGHT_WORDS: usize = 8;
/// A view's byte of a light that has no slot there.
pub const NO_SLOT: u32 = 0xff;
/// The maps, a row each of `kernels::vsm::layout::map`'s words.
pub const MAPS: usize = 110;
pub const MAP_WORDS: usize = 32;
/// The most pages composed in a frame, on any tier: two words each, the first the page's entry in the table.
pub const COMPOSED: usize = 1024;

/// The words before the lights: the sun's levels, its first and its coarse one; the pools' columns; the biases.
pub const HEAD_WORDS: usize = 12;
/// Where each part begins, bytes.
pub const LIGHTS_AT: usize = HEAD_WORDS * 4;
pub const MAPS_AT: usize = LIGHTS_AT + LIGHTS * LIGHT_WORDS * 4;
/// The list of the composed pages, whose first word is how many it holds.
pub const COMPOSED_AT: usize = MAPS_AT + MAPS * MAP_WORDS * 4;
pub const LIST_BYTES: usize = 32;
/// Its pages.
pub const ITEMS_AT: usize = COMPOSED_AT + LIST_BYTES;
/// The size of the uniform.
pub const BYTES: usize = ITEMS_AT + COMPOSED * 8;

/// The bit of a light's `shadow` that says its shadow is read of the pages; below it, a local light's row here.
pub const PAGED: u32 = 0x8000;
