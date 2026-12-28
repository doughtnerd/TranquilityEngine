// The crowds' records and rules (task D8c'): `render-core/src/crowds/layout.rs` in WGSL, name for name
// (`tests/crowds_wgsl.rs`), then the rules both kernels and the vertex stages read. The rules are those of
// `src/engine/render/crowds/{rules,fill,impostor}.ts`; the twin is `render-core/src/crowds/twin.rs`.

const CROWD_GROUP: u32 = 64u;
const CROWD_NONE: u32 = 0xffffffffu;
const CROWD_STEP: u32 = 384u;
const CROWD_SLOTS: u32 = 5u;
const CROWD_SLOT_FAR: u32 = 2u;
const CROWD_SLOT_CARD: u32 = 4u;
const CROWD_TIER_SKINNED: u32 = 1u;
const CROWD_TIER_FAR: u32 = 2u;
const CROWD_TIER_CARD: u32 = 4u;
const CROWD_PLANES: u32 = 16u;
const CROWD_CASTERS: u32 = 1u;
const CROWD_RULE_LAYER: u32 = 2u;
const CROWD_RULE_EYE: u32 = 4u;

const CROWD_FRAME_AGENTS_AT: u32 = 0u;
const CROWD_FRAME_BINS_AT: u32 = 1u;
const CROWD_FRAME_VIEWS_AT: u32 = 2u;
const CROWD_FRAME_SKINNED_AT: u32 = 3u;
const CROWD_FRAME_ARCHETYPES_AT: u32 = 4u;
const CROWD_FRAME_AGENTS: u32 = 5u;
const CROWD_FRAME_SKINNED: u32 = 6u;
const CROWD_FRAME_STRIDE: u32 = 7u;

const CROWD_AGENT_POSITION: u32 = 0u;
const CROWD_AGENT_HEADING: u32 = 3u;
const CROWD_AGENT_BEFORE: u32 = 4u;
const CROWD_AGENT_HEADING_BEFORE: u32 = 7u;
const CROWD_AGENT_CLIPS: u32 = 8u;
const CROWD_AGENT_PHASES: u32 = 9u;
const CROWD_AGENT_LOOK: u32 = 10u;
const CROWD_AGENT_ARCHETYPE: u32 = 11u;
const CROWD_AGENT_CLIPS_BEFORE: u32 = 12u;
const CROWD_AGENT_PHASES_BEFORE: u32 = 13u;
const CROWD_AGENT_BLEND_BEFORE: u32 = 14u;
const CROWD_AGENT_PALETTE: u32 = 15u;
const CROWD_AGENT_WORDS: u32 = 16u;
const CROWD_HIDDEN: u32 = 1u;
const CROWD_AGENT_CASTS: u32 = 2u;

const CROWD_ARCHETYPE_BINS: u32 = 0u;
const CROWD_ARCHETYPE_RADIUS: u32 = 5u;
const CROWD_ARCHETYPE_HEIGHT: u32 = 6u;
const CROWD_ARCHETYPE_LOD1: u32 = 7u;
const CROWD_ARCHETYPE_DISTANCE: u32 = 8u;
const CROWD_ARCHETYPE_FLAGS: u32 = 9u;
const CROWD_ARCHETYPE_WORDS: u32 = 10u;
const CROWD_ARCHETYPE_CASTS: u32 = 2u;

const CROWD_BIN_FIRST: u32 = 0u;
const CROWD_BIN_VIEW: u32 = 1u;
const CROWD_BIN_PART: u32 = 2u;
const CROWD_BIN_CHUNKS: u32 = 3u;
const CROWD_BIN_FLAGS: u32 = 4u;
const CROWD_BIN_WORDS: u32 = 5u;
const CROWD_FACING_WORDS: u32 = 4u;
const CROWD_ARGS_WORDS: u32 = 4u;
const CROWD_JOINT_ROWS: u32 = 3u;

const BAKE_HEADER_ROWS_AT: u32 = 2u;
const BAKE_HEADER_CLIPS: u32 = 3u;
const BAKE_HEADER_CLIPS_AT: u32 = 4u;
const BAKE_CLIP_ROWS_AT: u32 = 0u;
const BAKE_CLIP_FRAMES: u32 = 1u;
const BAKE_CLIP_JOINTS: u32 = 2u;
const BAKE_CLIP_VAT_FIRST: u32 = 3u;
const BAKE_CLIP_VAT_FRAMES: u32 = 4u;
const BAKE_CLIP_CARD: u32 = 5u;
const BAKE_CLIP_WORDS: u32 = 6u;
const BAKE_JOINT_WORDS: u32 = 12u;
const BAKE_ROW_TINTS_AT: u32 = 0u;
const BAKE_ROW_TINT_SLOTS: u32 = 1u;
const BAKE_ROW_VARIANTS: u32 = 2u;
const BAKE_ROW_PARTS: u32 = 3u;
const BAKE_ROW_WORDS: u32 = 8u;
const BAKE_PART_CORNERS: u32 = 0u;
const BAKE_PART_INDICES_AT: u32 = 1u;
const BAKE_PART_VERTICES_AT: u32 = 2u;
const BAKE_PART_STRIDE: u32 = 3u;
const BAKE_PART_VERTICES: u32 = 4u;
const BAKE_PART_INFLUENCES: u32 = 5u;
const BAKE_PART_VAT_AT: u32 = 6u;
const BAKE_PART_TANGENT: u32 = 7u;
const BAKE_PART_HALF_WIDTH: u32 = 8u;
const BAKE_PART_BOTTOM: u32 = 9u;
const BAKE_PART_TOP: u32 = 10u;
const BAKE_PART_COLUMNS: u32 = 11u;
const BAKE_PART_ROWS: u32 = 12u;
const BAKE_PART_DIRECTIONS: u32 = 13u;
const BAKE_PART_FRAMES: u32 = 14u;
const BAKE_VERTEX_NORMAL: u32 = 3u;
const BAKE_VERTEX_UV: u32 = 6u;
const BAKE_VERTEX_MASK: u32 = 8u;
const BAKE_VERTEX_JOINTS: u32 = 9u;
const BAKE_TEXEL_WORDS: u32 = 6u;

// The two baked frames around a phase (unorm16) of a clip of `frames` frames, looping, and the share between them.
struct CrowdFrames {
    a: u32,
    b: u32,
    t: f32,
}

fn crowd_frames(phase: u32, frames: u32) -> CrowdFrames {
    let count = max(frames, 1u);
    let at = f32(phase & 0xffffu) / 65536.0 * f32(count);
    let a = min(u32(floor(at)), count - 1u);
    return CrowdFrames(a, (a + 1u) % count, fract(at));
}
