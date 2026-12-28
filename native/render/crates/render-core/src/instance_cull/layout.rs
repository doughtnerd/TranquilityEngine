//! The instance cull's GPU records, in words (task F25). `shaders/kinds/instance_cull.wgsl` declares the same
//! constants and structs, held to these by `tests/instance_cull_wgsl.rs`.

use render_shader::geometry::INSTANCE_STRIDE;

/// The words of an instance record (`render_shader::geometry::write_instance`): the kernel copies one whole.
pub const INSTANCE_WORDS: usize = INSTANCE_STRIDE / 4;

/// A region's first record is a multiple of this: `REGION_ALIGN × INSTANCE_STRIDE` bytes is a multiple of 256, the
/// alignment a GPU asks of a storage binding's offset (`graph::spec::DYNAMIC_OFFSET_ALIGNMENT`), so the scene passes
/// can bind a draw's region of the compacted records at its first record.
pub const REGION_ALIGN: u32 = 16;
const _: () = assert!((REGION_ALIGN as usize * INSTANCE_STRIDE) % 256 == 0);

/// The threads of a workgroup of either step.
pub const WORKGROUP: u32 = 64;

/// The views a frame culls at most (the depth pyramid's).
pub const VIEWS_MOST: usize = crate::clusters::plan::VIEWS_MOST;

// A view's block: `VIEW_WORDS` words, `VIEW_STRIDE` bytes apart (a uniform block a repetition).
pub const VIEW_WORDS: usize = 36;
pub const VIEW_STRIDE: u64 = 256;
/// The pyramid's clip matrix: the view-projection the frame before drew its depth with (column-major).
pub const VIEW_CLIP: usize = 0;
/// What is added to a point of this frame to have it in the frame before's origin-relative space (`View.origin_shift`).
pub const VIEW_SHIFT: usize = 16;
/// How far the view's eye moved since the frame before, in metres: every box is grown by it on every axis.
pub const VIEW_GROW: usize = 19;
/// `VIEW_TESTS`, `VIEW_ORTHOGRAPHIC`.
pub const VIEW_FLAGS: usize = 20;
/// The view's source size in the pyramid, in texels, and its first texel and coarsest texel in the buffer.
pub const VIEW_PYRAMID_WIDTH: usize = 21;
pub const VIEW_PYRAMID_HEIGHT: usize = 22;
pub const VIEW_PYRAMID_FIRST: usize = 23;
pub const VIEW_PYRAMID_TOP: usize = 24;
pub const VIEW_NEAR: usize = 25;
/// A pyramid texel's depth in metres: `depth × a + b`, its reciprocal for a perspective view.
pub const VIEW_UNPROJECT_A: usize = 26;
pub const VIEW_UNPROJECT_B: usize = 27;
/// The view's items and draws: the first of each and how many.
pub const VIEW_FIRST_ITEM: usize = 28;
pub const VIEW_ITEMS: usize = 29;
pub const VIEW_FIRST_DRAW: usize = 30;
pub const VIEW_DRAWS: usize = 31;
/// The view's slot of the counters.
pub const VIEW_SLOT: usize = 32;

/// The view's instances are tested against the pyramid (a view without it keeps every instance).
pub const VIEW_TESTS: u32 = 1;
pub const VIEW_ORTHOGRAPHIC: u32 = 2;

// An item: one instance of one region. `ITEM_WORDS` words.
pub const ITEM_WORDS: usize = 8;
/// The instance's box this frame, origin-relative: its least corner and its greatest.
pub const ITEM_LO: usize = 0;
/// The item's region ([`ITEM_REGION_MASK`]) and [`ITEM_STILL`].
pub const ITEM_REGION: usize = 3;
pub const ITEM_HI: usize = 4;
/// Its record among the records given.
pub const ITEM_RECORD: usize = 7;
/// The pyramid may hide the instance: it did not move since the frame before (a moving one could be behind the depth
/// it drew itself), its drawable may be hidden (`drawable_flags::OCCLUDABLE`: a renderer whose occlusion is "none" is
/// always drawn) and it has a box. An item without the bit is kept untested.
pub const ITEM_STILL: u32 = 1 << 31;
pub const ITEM_REGION_MASK: u32 = 0x7fff_ffff;

// A region: the records of one range of one view with one value of the geometry flags. `REGION_WORDS` words.
pub const REGION_WORDS: usize = 4;
/// Its first record among the compacted ones (a multiple of [`REGION_ALIGN`]).
pub const REGION_FIRST: usize = 0;
/// The instances given: its room, and what is drawn of it in a frame the kernel did not run in.
pub const REGION_INSTANCES: usize = 1;
/// The instances kept: counted by the kernel from 0.
pub const REGION_COUNT: usize = 2;

// A draw: an indexed indirect draw's five arguments, then the kernel's own. `ARGS_WORDS` words.
pub const ARGS_WORDS: usize = 8;
pub const ARGS_BYTES: u32 = (ARGS_WORDS * 4) as u32;
pub const ARGS_INDEX_COUNT: usize = 0;
/// The instances drawn: its region's count, written by `spread`.
pub const ARGS_INSTANCES: usize = 1;
pub const ARGS_FIRST_INDEX: usize = 2;
pub const ARGS_BASE_VERTEX: usize = 3;
/// 0: a draw finds its records through the buffer it binds.
pub const ARGS_FIRST_INSTANCE: usize = 4;
/// The region whose records it draws.
pub const ARGS_REGION: usize = 5;
/// The triangles of one instance.
pub const ARGS_TRIANGLES: usize = 6;

// A view's counters: `COUNTER_WORDS` words a slot, read back.
pub const COUNTER_WORDS: usize = 4;
/// Instances tested against the pyramid.
pub const COUNTER_TESTED: usize = 0;
/// Instances the pyramid hid.
pub const COUNTER_CULLED: usize = 1;
/// The triangles of the view's draws, every instance kept counted (wrapping).
pub const COUNTER_TRIANGLES: usize = 2;
/// Instances kept.
pub const COUNTER_KEPT: usize = 3;
/// The counters' bytes: every slot a frame may have.
pub const COUNTERS_BYTES: u64 = (VIEWS_MOST * COUNTER_WORDS * 4) as u64;

/// `count` records rounded up to a region's alignment.
pub const fn aligned(count: u32) -> u32 {
    count.div_ceil(REGION_ALIGN) * REGION_ALIGN
}
