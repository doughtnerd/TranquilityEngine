//! The crowds' GPU records, in words (task D8c′). `shaders/kinds/crowd_records.wgsl` declares each constant again
//! under the same name (`tests/crowds_wgsl.rs` holds the two together), and the host's bake writer
//! (`frame/crowdRows.ts`) writes the bake's by the same numbers.

/// An invocation count a workgroup, both kernels.
pub const CROWD_GROUP: u32 = 64;
/// No bin, no part, no palette, no impostor clip.
pub const CROWD_NONE: u32 = 0xffff_ffff;

/// The corners an instance of a bin's draw has at most, and the vertices between two bins' draws: a part of more
/// corners draws as several instances an agent ("chunks").
pub const CROWD_STEP: u32 = 384;

/// The LOD slots an archetype has (`render_abi::tables::crowd_lod`).
pub const CROWD_SLOTS: u32 = 5;
pub const CROWD_SLOT_FAR: u32 = 2;
pub const CROWD_SLOT_CARD: u32 = 4;

/// An agent row's tiers.
pub const CROWD_TIER_SKINNED: u32 = 1;
pub const CROWD_TIER_FAR: u32 = 2;
pub const CROWD_TIER_CARD: u32 = 4;

// ---- `CrowdArchetype.meshes[slot]`: 0, no such slot; else what the plan must know of the slot's part.

/// The part's corners, the low bits.
pub const MESH_CORNERS_MASK: u32 = 0x003f_ffff;
/// Its skeleton's joints, above them (a skinned part's; 0 for the others).
pub const MESH_JOINTS_SHIFT: u32 = 22;

// ---- The view block (a uniform).

pub const CROWD_VIEW_PLANES: usize = 0;
/// The planes a view has room for (`CascadeView.planes`).
pub const CROWD_PLANES: u32 = 16;
/// xyz: the eye LOD and the draw distance are measured from.
pub const CROWD_VIEW_EYE: usize = 64;
/// The small caster's rule: xyz the eye, w the threshold.
pub const CROWD_VIEW_SIZE: usize = 68;
pub const CROWD_VIEW_PLANE_COUNT: usize = 72;
/// `CROWD_CASTERS`, `CROWD_RULE_LAYER`, `CROWD_RULE_EYE`.
pub const CROWD_VIEW_FLAGS: usize = 73;
/// The view's first bin of the frame.
pub const CROWD_VIEW_FIRST_BIN: usize = 74;
/// The near split of the cascade (`CROWD_RULE_LAYER`).
pub const CROWD_VIEW_NEAR: usize = 75;
pub const CROWD_VIEW_WORDS: usize = 76;
pub const CROWD_VIEW_BYTES: u64 = (CROWD_VIEW_WORDS * 4) as u64;
pub const CROWD_VIEW_STRIDE: u64 = 512;

/// Only agents that cast (the agent's flag and its archetype's).
pub const CROWD_CASTERS: u32 = 1;
/// The cascade layer's small-caster rule (`render_plan::shadows::layer_big_enough`, ruling R113a).
pub const CROWD_RULE_LAYER: u32 = 2;
/// The plain map's, from the eye (`vis_cull::Size`, which the casters stage culls the map's drawables by).
pub const CROWD_RULE_EYE: u32 = 4;

// ---- The frame's records (one storage buffer): a header, then the parts it names the places of.

pub const CROWD_FRAME_AGENTS_AT: usize = 0;
pub const CROWD_FRAME_BINS_AT: usize = 1;
pub const CROWD_FRAME_VIEWS_AT: usize = 2;
pub const CROWD_FRAME_SKINNED_AT: usize = 3;
pub const CROWD_FRAME_ARCHETYPES_AT: usize = 4;
pub const CROWD_FRAME_AGENTS: usize = 5;
pub const CROWD_FRAME_SKINNED: usize = 6;
/// Joints a palette has.
pub const CROWD_FRAME_STRIDE: usize = 7;
pub const CROWD_FRAME_WORDS: usize = 8;

/// An agent: its place and heading, last frame's in last frame's space, its pose now and before, its palette.
pub const CROWD_AGENT_POSITION: usize = 0;
pub const CROWD_AGENT_HEADING: usize = 3;
pub const CROWD_AGENT_BEFORE: usize = 4;
pub const CROWD_AGENT_HEADING_BEFORE: usize = 7;
pub const CROWD_AGENT_CLIPS: usize = 8;
pub const CROWD_AGENT_PHASES: usize = 9;
pub const CROWD_AGENT_LOOK: usize = 10;
/// Archetype (low 16), flags (high 16).
pub const CROWD_AGENT_ARCHETYPE: usize = 11;
pub const CROWD_AGENT_CLIPS_BEFORE: usize = 12;
pub const CROWD_AGENT_PHASES_BEFORE: usize = 13;
pub const CROWD_AGENT_BLEND_BEFORE: usize = 14;
/// Its palette (`CROWD_NONE`: none).
pub const CROWD_AGENT_PALETTE: usize = 15;
pub const CROWD_AGENT_WORDS: usize = 16;

/// `CrowdAgent.flags`.
pub const CROWD_HIDDEN: u32 = 1;
pub const CROWD_AGENT_CASTS: u32 = 2;

/// An archetype as the cull reads it: a view's bin by LOD slot, then its values.
pub const CROWD_ARCHETYPE_BINS: usize = 0;
pub const CROWD_ARCHETYPE_RADIUS: usize = 5;
pub const CROWD_ARCHETYPE_HEIGHT: usize = 6;
pub const CROWD_ARCHETYPE_LOD1: usize = 7;
pub const CROWD_ARCHETYPE_DISTANCE: usize = 8;
/// `CrowdArchetype.flags`.
pub const CROWD_ARCHETYPE_FLAGS: usize = 9;
pub const CROWD_ARCHETYPE_WORDS: usize = 10;
pub const CROWD_ARCHETYPE_CASTS: u32 = 2;

/// A bin of a view: its first slot of the draw list, its view, its archetype and slot, its chunks, its flags.
pub const CROWD_BIN_FIRST: usize = 0;
pub const CROWD_BIN_VIEW: usize = 1;
/// The archetype row (from bit 3) and the LOD slot (bits 0 to 2).
pub const CROWD_BIN_PART: usize = 2;
pub const CROWD_BIN_CHUNKS: usize = 3;
/// `Material.geometry_flags` of its material (0 for the default material), which its draws carry as a mesh's do.
pub const CROWD_BIN_FLAGS: usize = 4;
pub const CROWD_BIN_WORDS: usize = 5;

/// What a card turns to in a view: xyz a point (w 1) or a direction (w 0).
pub const CROWD_FACING_WORDS: usize = 4;
/// Indirect draw arguments.
pub const CROWD_ARGS_WORDS: usize = 4;
/// `vec4f`s a joint of a palette.
pub const CROWD_JOINT_ROWS: u32 = 3;

// ---- The bake: one buffer of the host's for every archetype. Offsets are words from its start.

pub const BAKE_MAGIC: u32 = 0x4b42_4343;
pub const BAKE_HEADER_MAGIC: usize = 0;
/// Archetype rows the directory has, and where it starts.
pub const BAKE_HEADER_ROWS: usize = 1;
pub const BAKE_HEADER_ROWS_AT: usize = 2;
pub const BAKE_HEADER_CLIPS: usize = 3;
pub const BAKE_HEADER_CLIPS_AT: usize = 4;
pub const BAKE_HEADER_WORDS: usize = 8;

/// A clip: its first palette row's word, its frames and joints, its VAT's first frame and frames (0: none), its
/// impostor clip (`CROWD_NONE`: none).
pub const BAKE_CLIP_ROWS_AT: usize = 0;
pub const BAKE_CLIP_FRAMES: usize = 1;
pub const BAKE_CLIP_JOINTS: usize = 2;
pub const BAKE_CLIP_VAT_FIRST: usize = 3;
pub const BAKE_CLIP_VAT_FRAMES: usize = 4;
pub const BAKE_CLIP_CARD: usize = 5;
pub const BAKE_CLIP_WORDS: usize = 6;
/// Words a baked joint has: three rows of four.
pub const BAKE_JOINT_WORDS: u32 = 12;

/// An archetype's entry: its tints (rgb each, by variant then slot), slots, variants, and its parts by LOD slot.
pub const BAKE_ROW_TINTS_AT: usize = 0;
pub const BAKE_ROW_TINT_SLOTS: usize = 1;
pub const BAKE_ROW_VARIANTS: usize = 2;
pub const BAKE_ROW_PARTS: usize = 3;
pub const BAKE_ROW_WORDS: usize = 8;

/// A part: corners, where its indices and vertices are, a vertex's words, vertices, influences, its VAT's texels.
pub const BAKE_PART_CORNERS: usize = 0;
pub const BAKE_PART_INDICES_AT: usize = 1;
pub const BAKE_PART_VERTICES_AT: usize = 2;
pub const BAKE_PART_STRIDE: usize = 3;
pub const BAKE_PART_VERTICES: usize = 4;
pub const BAKE_PART_INFLUENCES: usize = 5;
pub const BAKE_PART_VAT_AT: usize = 6;
/// Where in a vertex's words its tangent is (x, y, z and the bitangent's sign, as the model's stream has them: the
/// vertex seam of CM3, the review's K18); 0: its meshes have none. The skinned part's alone: a vertex animation's
/// texel is a position and a normal, so its part says 0 and draws in the derivatives' frame.
pub const BAKE_PART_TANGENT: usize = 7;
/// A card's half width, bottom and top (metres), and its atlas: columns, rows, directions, frames.
pub const BAKE_PART_HALF_WIDTH: usize = 8;
pub const BAKE_PART_BOTTOM: usize = 9;
pub const BAKE_PART_TOP: usize = 10;
pub const BAKE_PART_COLUMNS: usize = 11;
pub const BAKE_PART_ROWS: usize = 12;
pub const BAKE_PART_DIRECTIONS: usize = 13;
pub const BAKE_PART_FRAMES: usize = 14;
pub const BAKE_PART_WORDS: usize = 16;

/// A vertex: position, normal, UV, the tint's mask; then a skinned one's joints (two a word) and weights; then its
/// tangent (four words) where the part has one (`BAKE_PART_TANGENT`).
pub const BAKE_VERTEX_NORMAL: usize = 3;
pub const BAKE_VERTEX_UV: usize = 6;
pub const BAKE_VERTEX_MASK: usize = 8;
pub const BAKE_VERTEX_JOINTS: usize = 9;
/// A VAT's texel: position, normal.
pub const BAKE_TEXEL_WORDS: u32 = 6;
