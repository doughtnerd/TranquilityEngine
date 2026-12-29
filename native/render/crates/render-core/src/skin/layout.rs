//! The skin kernel's records, in words (task D14 part 1; `layouts.md` section 21): what `twin.rs` reads, what
//! `native/render/shaders/kinds/skin.wgsl` reads (`tests/skin_wgsl.rs` ties the two), and what the kind writes
//! (`passes/kinds/skin.rs`).
//!
//! # The buffers
//!
//! - **sources**: every skinned mesh's bytes the kernel reads, as 32-bit words, each mesh a range of them
//!   (`sources.rs`): its interleaved vertices as the host wrote them, then its `TANGENT` stream, its `JOINTS`
//!   stream and its `MORPHS` stream, each where the mesh has it.
//! - **palette**: the palette arena (`skin/mod.rs`), [`PALETTE_FLOATS`] floats a joint, a row of the 3×4 matrix after
//!   another.
//! - **weights**: the frame's morph weights (table 22), a float each.
//! - **runs**: [`RUN_WORDS`] words a skin instance the kernel runs for this frame.
//! - **work**: [`WORK_WORDS`] words a workgroup: its run, and the run's first vertex it deforms; a workgroup deforms
//!   [`WORKGROUP`] vertices of one run.
//! - **now**: the output, [`OUT_VECTORS`] `vec4f` a vertex (`SKIN_OUTPUT_STRIDE` bytes): position xyz and 1, normal
//!   xyz and 0, tangent xyz and its handedness.
//! - **previous**: a `vec4f` a vertex: the position the kernel wrote the frame before, xyz and 1 (ruling R138).

use render_abi::tables::{MORPH_DELTA_STRIDE, SKIN_OUTPUT_STRIDE};

/// Vertices a workgroup deforms (the old batched kernel's, `SKIN_BATCH_WORKGROUP`).
pub const WORKGROUP: u32 = 64;

/// "None" in a run's offsets.
pub const NONE: u32 = u32::MAX;

/// Words of one run.
pub const RUN_WORDS: usize = 16;
/// The mesh's vertices.
pub const RUN_VERTICES: usize = 0;
/// The first word of its interleaved vertices in the sources.
pub const RUN_AT: usize = 1;
/// Words of one interleaved vertex (the position is its first three).
pub const RUN_STRIDE: usize = 2;
/// The normal's first word within a vertex; [`NONE`]: the mesh has no normal (the kernel writes 0).
pub const RUN_NORMAL: usize = 3;
/// The first word of its tangent stream (four floats a vertex); [`NONE`]: no tangents (the kernel writes 0).
pub const RUN_TANGENT: usize = 4;
/// The first word of its joints stream; [`NONE`]: not skinned (morphs alone).
pub const RUN_JOINTS: usize = 5;
/// Influences a vertex: 4 or 8 (0 with no joints stream). A vertex of the stream is `influences / 2` words of
/// 16-bit joint pairs (the low half first), then `influences` weights.
pub const RUN_INFLUENCES: usize = 6;
/// The first word of its morph deltas ([`MORPH_WORDS`] words a vertex a target, target-major); [`NONE`]: none.
pub const RUN_MORPHS: usize = 7;
/// Morph targets read: the mesh's, at most the instance's weights.
pub const RUN_TARGETS: usize = 8;
/// The instance's first joint in the palette; 0: no palette (the identity).
pub const RUN_PALETTE: usize = 9;
/// Joints of its palette: a joint index at or past it reads the identity.
pub const RUN_PALETTE_JOINTS: usize = 10;
/// Its first morph weight in the weights.
pub const RUN_WEIGHTS: usize = 11;
/// Its first vertex in the outputs.
pub const RUN_OUT: usize = 12;
/// [`RUN_SEED`].
pub const RUN_FLAGS: usize = 13;

/// A run's flag: its range holds no position of the frame before (a skin's first frame, a device made again, a
/// range given again), so the previous position written is the one deformed now (R138).
pub const RUN_SEED: u32 = 1;

/// Words of one workgroup's work.
pub const WORK_WORDS: usize = 2;
/// The run's index.
pub const WORK_RUN: usize = 0;
/// The run's first vertex the workgroup deforms.
pub const WORK_FIRST: usize = 1;

/// Floats a joint of the palette: a 3×4 matrix, a row after another (`skin::FLOATS_PER_JOINT`).
pub const PALETTE_FLOATS: usize = 12;
/// Words a vertex a morph target: the position's delta, then the normal's.
pub const MORPH_WORDS: usize = (MORPH_DELTA_STRIDE / 4) as usize;
/// `vec4f` a vertex of the output.
pub const OUT_VECTORS: usize = (SKIN_OUTPUT_STRIDE / 16) as usize;
/// Bytes a vertex of the previous positions.
pub const PREVIOUS_STRIDE: u32 = 16;

/// The weight under which a vertex's joints are taken as none, and it keeps the pose its morphs gave it (the old
/// kernel's).
pub const WEIGHT_LEAST: f32 = 1e-6;
/// The length under which a vector is not made a unit (the old kernel's `skinUnit`).
pub const UNIT_LEAST: f32 = 1e-20;

/// A view's instance record carries its instance's first output vertex above the geometry flags (its `tags.x`):
/// the flags keep the low [`FIRST_SHIFT`] bits, and a first vertex of 0 is "none" (the rest pose).
pub const FIRST_SHIFT: u32 = 8;
/// The geometry flags' bits of the word.
pub const FLAGS_MASK: u32 = (1 << FIRST_SHIFT) - 1;
/// Output vertices at most: what the word's upper bits hold.
pub const VERTICES_MOST: u32 = 1 << (32 - FIRST_SHIFT);
