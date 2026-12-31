// The crowds among the virtual shadow maps' casters (`passes/virtual_shadows/crowds.rs`): a thread an agent writes the
// agent's row, before any page's work of the frame. Which slot of its archetype an agent draws hangs on its distance
// from the first camera, as in every view (`kinds/crowd_cull.wgsl`, whose rules these are but for a view's planes and
// its small casters'), so the row is the GPU's to write.

@group(0) @binding(1) var<storage, read> crowd_frame: array<u32>;
@group(0) @binding(2) var<storage, read_write> casters: array<VsmCaster>;
// The eye, the first row, the rows; from `CROWD_BINS` on, for each bin of the crowds' plan, its bin of the maps' draws
// and its rows' flags (0: it casts nothing).
@group(0) @binding(3) var<storage, read> crowd: array<u32>;

const CROWD_BASE: u32 = 3u;
const CROWD_ROWS: u32 = 4u;
const CROWD_BINS: u32 = 8u;
const CROWD_BIN_BITS: u32 = 16u;

fn crowd_f32(at: u32) -> f32 {
    return bitcast<f32>(crowd_frame[at]);
}

// The LOD slot of a tier at a distance; CROWD_NONE: a tier that is not drawn.
fn crowd_slot(tier: u32, distance: f32, lod1: f32) -> u32 {
    if (tier == CROWD_TIER_SKINNED) {
        return select(0u, 1u, distance >= lod1);
    }
    if (tier >= CROWD_TIER_FAR && tier <= CROWD_TIER_CARD) {
        return tier;
    }
    return CROWD_NONE;
}

fn row_of(id: u32) -> VsmCaster {
    var out: VsmCaster;
    if (id >= crowd_frame[CROWD_FRAME_AGENTS]) {
        return out;
    }
    let agent = crowd_frame[CROWD_FRAME_AGENTS_AT] + id * CROWD_AGENT_WORDS;
    let packed = crowd_frame[agent + CROWD_AGENT_ARCHETYPE];
    let flags = packed >> 16u;
    let row = crowd_frame[CROWD_FRAME_ARCHETYPES_AT] + (packed & 0xffffu) * CROWD_ARCHETYPE_WORDS;
    if ((flags & CROWD_HIDDEN) != 0u || (flags & CROWD_AGENT_CASTS) == 0u
        || (crowd_frame[row + CROWD_ARCHETYPE_FLAGS] & CROWD_ARCHETYPE_CASTS) == 0u) {
        return out;
    }
    let height = crowd_f32(row + CROWD_ARCHETYPE_HEIGHT);
    let reach = max(crowd_f32(row + CROWD_ARCHETYPE_RADIUS), height * 0.5);
    let half_size = vec3f(reach, height * 0.5, reach);
    let centre = vec3f(crowd_f32(agent), crowd_f32(agent + 1u) + height * 0.5, crowd_f32(agent + 2u));
    let away = distance(centre, vec3f(bitcast<f32>(crowd[0]), bitcast<f32>(crowd[1]), bitcast<f32>(crowd[2])));
    let most = crowd_f32(row + CROWD_ARCHETYPE_DISTANCE);
    if (most > 0.0 && away > most) {
        return out;
    }
    let tier = (crowd_frame[agent + CROWD_AGENT_LOOK] >> 16u) & 0xffu;
    let slot = crowd_slot(tier, away, crowd_f32(row + CROWD_ARCHETYPE_LOD1));
    if (slot == CROWD_NONE) {
        return out;
    }
    let bin = crowd_frame[row + CROWD_ARCHETYPE_BINS + slot];
    if (bin == CROWD_NONE || crowd[CROWD_BINS + bin * 2u + 1u] == 0u) {
        return out;
    }
    out.boxMin = centre - half_size;
    out.boxMax = centre + half_size;
    out.bin = crowd[CROWD_BINS + bin * 2u];
    out.flags = crowd[CROWD_BINS + bin * 2u + 1u];
    // what the draw knows it by (`kinds/crowd_pull.wgsl`, PAGED)
    out.geometry = id | (bin << CROWD_BIN_BITS);
    return out;
}

@compute @workgroup_size(64)
fn place(@builtin(global_invocation_id) id: vec3u) {
    if (id.x < crowd[CROWD_ROWS]) {
        casters[crowd[CROWD_BASE] + id.x] = row_of(id.x);
    }
}
