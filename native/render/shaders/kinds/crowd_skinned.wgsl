// The crowds' skinned tiers (task D8c'): `crowd_local` from the agent's palettes (`crowd_palette.wgsl`), linear blend
// skinning as `mycoSkin` (`render/skinning/skinKernel.ts`) has it.

@group(2) @binding(11) var<storage, read> crowd_palettes: array<vec4f>;

fn crowd_local(corner: CrowdCorner, before: bool) -> CrowdLocal {
    let at = crowd_vertex_at(corner);
    let position = crowd_baked3(at);
    let normal = crowd_baked3(at + BAKE_VERTEX_NORMAL);
    // The model's tangent, where its mesh has the stream (`BAKE_PART_TANGENT`: where in a vertex's words; 0, none).
    let tangent_at = crowd_bake[corner.part + BAKE_PART_TANGENT];
    var tangent = vec4f(0.0);
    if (tangent_at != 0u) {
        tangent = vec4f(crowd_baked3(at + tangent_at), crowd_baked(at + tangent_at + 3u));
    }
    let influences = crowd_bake[corner.part + BAKE_PART_INFLUENCES];
    let palette = (crowd_frame[corner.agent + CROWD_AGENT_PALETTE] * 2u + select(0u, 1u, before))
        * crowd_frame[CROWD_FRAME_STRIDE];
    let joints_at = at + BAKE_VERTEX_JOINTS;
    let weights_at = joints_at + influences / 2u;
    var row0 = vec4f(0.0);
    var row1 = vec4f(0.0);
    var row2 = vec4f(0.0);
    var total = 0.0;
    for (var k = 0u; k < influences; k++) {
        let weight = crowd_baked(weights_at + k);
        if (weight != 0.0) {
            let joint = (crowd_bake[joints_at + k / 2u] >> ((k & 1u) * 16u)) & 0xffffu;
            let b = (palette + joint) * CROWD_JOINT_ROWS;
            row0 += crowd_palettes[b] * weight;
            row1 += crowd_palettes[b + 1u] * weight;
            row2 += crowd_palettes[b + 2u] * weight;
            total += weight;
        }
    }
    if (total == 0.0) {
        return CrowdLocal(position, normal, tangent);
    }
    let p = vec4f(position, 1.0);
    // the tangent lies in the surface: it turns with the joints as the normal does, and keeps its handedness
    return CrowdLocal(vec3f(dot(row0, p), dot(row1, p), dot(row2, p)) / total,
        vec3f(dot(row0.xyz, normal), dot(row1.xyz, normal), dot(row2.xyz, normal)),
        vec4f(dot(row0.xyz, tangent.xyz), dot(row1.xyz, tangent.xyz), dot(row2.xyz, tangent.xyz), tangent.w));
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
