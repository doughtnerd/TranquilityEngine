// The crowds' cull (task D8c'): a thread an agent, a dispatch a view. An agent that passes the view's tests takes the
// next slot of its bin's range of the draw list. The plan gave every bin of every view a range that holds every agent
// that may reach it, so nothing is counted first and no range can overflow (`crowds/plan.rs`).
// The twin: `crowds/twin.rs`' `cull`.

struct CrowdView {
    planes: array<vec4f, 16>,
    eye: vec4f,
    size: vec4f,
    plane_count: u32,
    flags: u32,
    first_bin: u32,
    near: f32,
}

@group(0) @binding(0) var<uniform> view: CrowdView;
@group(0) @binding(1) var<storage, read> crowd_frame: array<u32>;
@group(0) @binding(2) var<storage, read_write> crowd_list: array<u32>;
@group(0) @binding(3) var<storage, read_write> crowd_args: array<atomic<u32>>;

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

@compute @workgroup_size(64)
fn cull(@builtin(global_invocation_id) id: vec3u) {
    if (id.x >= crowd_frame[CROWD_FRAME_AGENTS]) {
        return;
    }
    let agent = crowd_frame[CROWD_FRAME_AGENTS_AT] + id.x * CROWD_AGENT_WORDS;
    let packed = crowd_frame[agent + CROWD_AGENT_ARCHETYPE];
    let flags = packed >> 16u;
    if ((flags & CROWD_HIDDEN) != 0u) {
        return;
    }
    let row = crowd_frame[CROWD_FRAME_ARCHETYPES_AT] + (packed & 0xffffu) * CROWD_ARCHETYPE_WORDS;
    let casters = (view.flags & CROWD_CASTERS) != 0u;
    if (casters && ((flags & CROWD_AGENT_CASTS) == 0u
        || (crowd_frame[row + CROWD_ARCHETYPE_FLAGS] & CROWD_ARCHETYPE_CASTS) == 0u)) {
        return;
    }
    let height = crowd_f32(row + CROWD_ARCHETYPE_HEIGHT);
    let reach = max(crowd_f32(row + CROWD_ARCHETYPE_RADIUS), height * 0.5);
    let half_size = vec3f(reach, height * 0.5, reach);
    let centre = vec3f(crowd_f32(agent), crowd_f32(agent + 1u) + height * 0.5, crowd_f32(agent + 2u));
    for (var p = 0u; p < min(view.plane_count, CROWD_PLANES); p++) {
        let plane = view.planes[p];
        if (dot(plane.xyz, centre) + dot(abs(plane.xyz), half_size) + plane.w < 0.0) {
            return;
        }
    }
    let radius2 = dot(half_size, half_size);
    if ((view.flags & CROWD_RULE_LAYER) != 0u) {
        let least = view.size.w * view.near;
        if (radius2 < least * least) {
            return;
        }
    }
    if ((view.flags & CROWD_RULE_EYE) != 0u) {
        let away = centre - view.size.xyz;
        if (radius2 < view.size.w * view.size.w * dot(away, away)) {
            return;
        }
    }
    let to_eye = centre - view.eye.xyz;
    let distance2 = dot(to_eye, to_eye);
    let most = crowd_f32(row + CROWD_ARCHETYPE_DISTANCE);
    if (most > 0.0 && distance2 > most * most) {
        return;
    }
    let tier = (crowd_frame[agent + CROWD_AGENT_LOOK] >> 16u) & 0xffu;
    let slot = crowd_slot(tier, sqrt(distance2), crowd_f32(row + CROWD_ARCHETYPE_LOD1));
    if (slot == CROWD_NONE) {
        return;
    }
    let local = crowd_frame[row + CROWD_ARCHETYPE_BINS + slot];
    if (local == CROWD_NONE) {
        return;
    }
    let bin = view.first_bin + local;
    let header = crowd_frame[CROWD_FRAME_BINS_AT] + bin * CROWD_BIN_WORDS;
    let chunks = crowd_frame[header + CROWD_BIN_CHUNKS];
    let before = atomicAdd(&crowd_args[bin * CROWD_ARGS_WORDS + 1u], chunks);
    crowd_list[crowd_frame[header + CROWD_BIN_FIRST] + before / chunks] = id.x;
}
