// The crowds' vertex pull (task D8c'): the first part of each crowd kind's vertex chunk, after `crowd_records.wgsl`.
// A bin's draw starts at a vertex of its own (`bin * CROWD_STEP`, ruling R126), by which the stage finds the bin; an
// instance is a chunk of an agent (`CROWD_STEP` corners of its part). The kind's own part follows and gives
// `crowd_local`: a vertex in the agent's space, now or before. The twin: `crowds/twin.rs`' `pull`.

@group(2) @binding(8) var<storage, read> crowd_list: array<u32>;
@group(2) @binding(9) var<storage, read> crowd_frame: array<u32>;
@group(2) @binding(10) var<storage, read> crowd_bake: array<u32>;

struct CrowdCorner {
    // The corner is one of the part's (the last chunk has fewer).
    drawn: bool,
    // Word places: the agent's record, its archetype's entry of the bake, its part.
    agent: u32,
    entry: u32,
    part: u32,
    // The vertex's index in the part.
    vertex: u32,
    // What a card turns to: xyz, w 1 a point, 0 a direction.
    facing: vec4f,
}

struct CrowdLocal {
    position: vec3f,
    normal: vec3f,
    // xyz the tangent, posed as the normal, w its handedness; w 0: the tier has none for this vertex.
    tangent: vec4f,
}

fn crowd_f32(at: u32) -> f32 {
    return bitcast<f32>(crowd_frame[at]);
}

fn crowd_vec3(at: u32) -> vec3f {
    return vec3f(crowd_f32(at), crowd_f32(at + 1u), crowd_f32(at + 2u));
}

fn crowd_baked(at: u32) -> f32 {
    return bitcast<f32>(crowd_bake[at]);
}

fn crowd_baked3(at: u32) -> vec3f {
    return vec3f(crowd_baked(at), crowd_baked(at + 1u), crowd_baked(at + 2u));
}

// The geometry flags of the bin a corner draws in (its material's: receives decals, planar receiver), which a mesh's
// draw reads from its instance's tags.
fn crowd_bin_flags(vertex_index: u32) -> u32 {
    return crowd_frame[crowd_frame[CROWD_FRAME_BINS_AT] + (vertex_index / CROWD_STEP) * CROWD_BIN_WORDS + CROWD_BIN_FLAGS];
}

#ifdef PAGED
// A page of the virtual shadow maps (`caster.wgsl`, PAGED; `passes/virtual_shadows/crowds.rs`): what a card turns to is
// the light of the page's map. The sun's lies back along the depth. A local light stands where x, y and w are 0.
fn crowd_light() -> vec4f {
    let to_light = transpose(page_maps[page_pair.map].to_light);
    if (page_maps[page_pair.map].kind == 0u) {
        return vec4f(-to_light[2].xyz, 0.0);
    }
    let x = to_light[0];
    let y = to_light[1];
    let w = to_light[3];
    let yw = cross(y.xyz, w.xyz);
    let at = x.w * yw + y.w * cross(w.xyz, x.xyz) + w.w * cross(x.xyz, y.xyz);
    return vec4f(-at / dot(x.xyz, yw), 1.0);
}

// An instance is a whole agent, its place in the frame's list in the low bits and its bin above them; the draw's
// vertices are all its part's corners.
fn crowd_corner(vertex_index: u32, instance: u32) -> CrowdCorner {
    var out: CrowdCorner;
    let header = crowd_frame[CROWD_FRAME_BINS_AT] + (instance >> 16u) * CROWD_BIN_WORDS;
    let packed = crowd_frame[header + CROWD_BIN_PART];
    out.agent = crowd_frame[CROWD_FRAME_AGENTS_AT] + (instance & 0xffffu) * CROWD_AGENT_WORDS;
    out.entry = crowd_bake[BAKE_HEADER_ROWS_AT] + (packed >> 3u) * BAKE_ROW_WORDS;
    out.part = crowd_bake[out.entry + BAKE_ROW_PARTS + (packed & 7u)];
    out.facing = crowd_light();
    out.drawn = vertex_index < crowd_bake[out.part + BAKE_PART_CORNERS];
    out.vertex = 0u;
    if (out.drawn) {
        out.vertex = crowd_bake[crowd_bake[out.part + BAKE_PART_INDICES_AT] + vertex_index];
    }
    return out;
}
#else
fn crowd_corner(vertex_index: u32, instance: u32) -> CrowdCorner {
    var out: CrowdCorner;
    let header = crowd_frame[CROWD_FRAME_BINS_AT] + (vertex_index / CROWD_STEP) * CROWD_BIN_WORDS;
    let chunks = crowd_frame[header + CROWD_BIN_CHUNKS];
    let row = crowd_list[crowd_frame[header + CROWD_BIN_FIRST] + instance / chunks];
    let packed = crowd_frame[header + CROWD_BIN_PART];
    let facing = crowd_frame[CROWD_FRAME_VIEWS_AT] + crowd_frame[header + CROWD_BIN_VIEW] * CROWD_FACING_WORDS;
    out.agent = crowd_frame[CROWD_FRAME_AGENTS_AT] + row * CROWD_AGENT_WORDS;
    out.entry = crowd_bake[BAKE_HEADER_ROWS_AT] + (packed >> 3u) * BAKE_ROW_WORDS;
    out.part = crowd_bake[out.entry + BAKE_ROW_PARTS + (packed & 7u)];
    out.facing = vec4f(crowd_vec3(facing), crowd_f32(facing + 3u));
    let corner = (instance % chunks) * CROWD_STEP + vertex_index % CROWD_STEP;
    out.drawn = corner < crowd_bake[out.part + BAKE_PART_CORNERS];
    out.vertex = 0u;
    if (out.drawn) {
        out.vertex = crowd_bake[crowd_bake[out.part + BAKE_PART_INDICES_AT] + corner];
    }
    return out;
}
#endif

// The words of the corner's vertex in the bake.
fn crowd_vertex_at(corner: CrowdCorner) -> u32 {
    return crowd_bake[corner.part + BAKE_PART_VERTICES_AT] + corner.vertex * crowd_bake[corner.part + BAKE_PART_STRIDE];
}

// The clip record of the agent's clip A, now or before.
fn crowd_clip(corner: CrowdCorner, before: bool) -> u32 {
    let clip = crowd_frame[corner.agent + select(CROWD_AGENT_CLIPS, CROWD_AGENT_CLIPS_BEFORE, before)] & 0xffffu;
    return crowd_bake[BAKE_HEADER_CLIPS_AT] + min(clip, crowd_bake[BAKE_HEADER_CLIPS] - 1u) * BAKE_CLIP_WORDS;
}

// The agent's turn about +Y (yaw 0 faces +Z) and its place.
fn crowd_turn(yaw: f32, at: vec3f) -> mat4x4f {
    let c = cos(yaw);
    let s = sin(yaw);
    return mat4x4f(vec4f(c, 0.0, -s, 0.0), vec4f(0.0, 1.0, 0.0, 0.0), vec4f(s, 0.0, c, 0.0), vec4f(at, 1.0));
}

// The tint the vertex's mask picks for the agent's variant (linear; white without variants).
fn crowd_tint(corner: CrowdCorner) -> vec3f {
    let variants = crowd_bake[corner.entry + BAKE_ROW_VARIANTS];
    if (variants == 0u) {
        return vec3f(1.0);
    }
    let slots = max(crowd_bake[corner.entry + BAKE_ROW_TINT_SLOTS], 1u);
    let variant = min((crowd_frame[corner.agent + CROWD_AGENT_LOOK] >> 8u) & 0xffu, variants - 1u);
    let mask = clamp(crowd_baked(crowd_vertex_at(corner) + BAKE_VERTEX_MASK), 0.0, 1.0);
    let slot = min(u32(floor(mask * f32(slots))), slots - 1u);
    return crowd_baked3(crowd_bake[corner.entry + BAKE_ROW_TINTS_AT] + (variant * slots + slot) * 3u);
}
