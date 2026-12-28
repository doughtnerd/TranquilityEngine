// The crowds' vertex-animated tier (task D8c'): `crowd_local` from the baked vertex animation, a texel (position,
// normal) a vertex a frame, linear between the two frames around the phase. One clip, no blend, as Babylon's.

fn crowd_texel(corner: CrowdCorner, frame: u32) -> u32 {
    return crowd_bake[corner.part + BAKE_PART_VAT_AT]
        + (frame * crowd_bake[corner.part + BAKE_PART_VERTICES] + corner.vertex) * BAKE_TEXEL_WORDS;
}

fn crowd_local(corner: CrowdCorner, before: bool) -> CrowdLocal {
    let clip = crowd_clip(corner, before);
    let count = crowd_bake[clip + BAKE_CLIP_VAT_FRAMES];
    if (count == 0u) {
        // the clip was not baked for this tier: the bind pose
        let at = crowd_vertex_at(corner);
        return CrowdLocal(crowd_baked3(at), crowd_baked3(at + BAKE_VERTEX_NORMAL), vec4f(0.0));
    }
    let phase = crowd_frame[corner.agent + select(CROWD_AGENT_PHASES, CROWD_AGENT_PHASES_BEFORE, before)] & 0xffffu;
    let frames = crowd_frames(phase, count);
    let first = crowd_bake[clip + BAKE_CLIP_VAT_FIRST];
    let a = crowd_texel(corner, first + frames.a);
    let b = crowd_texel(corner, first + frames.b);
    // No tangent: a texel of the baked animation (the saved `.crowdvat`) is a position and a normal, so this tier's
    // normal map is read in the derivatives' frame.
    return CrowdLocal(mix(crowd_baked3(a), crowd_baked3(b), vec3f(frames.t)),
        mix(crowd_baked3(a + 3u), crowd_baked3(b + 3u), vec3f(frames.t)), vec4f(0.0));
}

// The vertex before its pose: where the hashed cutout is read, so that its texels stay on a limb that moves.
fn crowd_rest(corner: CrowdCorner) -> vec3f {
    return crowd_baked3(crowd_vertex_at(corner));
}

fn crowd_yaw(corner: CrowdCorner, before: bool) -> f32 {
    return crowd_f32(corner.agent + select(CROWD_AGENT_HEADING, CROWD_AGENT_HEADING_BEFORE, before));
}

fn crowd_uv(corner: CrowdCorner) -> vec2f {
    let at = crowd_vertex_at(corner) + BAKE_VERTEX_UV;
    return vec2f(crowd_baked(at), crowd_baked(at + 1u));
}

fn crowd_colour(corner: CrowdCorner) -> vec4f {
    return vec4f(crowd_tint(corner), 1.0);
}
