// The crowds' vertex stage in the scene passes (task D8c'; the vertex seam, CM3 wave 3): the last part of each crowd
// kind's `kind/vertex` chunk. `kind_vertex` says once what the agent's vertex is (the vertex contract: `geometry.wgsl`'s
// head, `layouts.md` section 18), and the template makes every varying from it: the agent's matrix is its records',
// not the instance bound at the draw's instance index, which the template does not read under a kind.
//
// A material's vertex code (ruling R132) runs in the template's slots on the agent's posed vertex, shown the agent's
// matrix, for the varyings it writes; the template then takes the crowd's position, normal and motion again, so a
// displacement is not applied (the host says so once by the material's name).

// A crowd binds no tangent stream (its one bound vertex is the constant zero): the tangent is the bake's, by the pull.
#define KIND_OWN_TANGENT

fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind: KindVertex;
    let corner = crowd_corner((*in).kind_vertex_index, (*in).instance);
    if (!corner.drawn) {
        kind.left_out = true;
        return kind;
    }
    let local = crowd_local(corner, false);
    kind.position = local.position;
    kind.normal = local.normal;
    kind.tangent = local.tangent;
    kind.previous = crowd_local(corner, true).position;
    kind.rest = crowd_rest(corner);
    kind.world = crowd_turn(crowd_yaw(corner, false), crowd_vec3(corner.agent + CROWD_AGENT_POSITION));
    kind.prev_world = crowd_turn(crowd_yaw(corner, true), crowd_vec3(corner.agent + CROWD_AGENT_BEFORE));
    // x: the bin's geometry flags (its material's), which a mesh's draw reads from its instance's tags. y: no
    // crossfade, a crowd's tiers switch. z, w: an agent is on every layer, and takes shadows. (With an object-space
    // normal map the frame the template makes of `world` is the agent's turn; the map is of the bind pose, so what a
    // joint turns is not in it, as on a skinned mesh.)
    kind.tags = vec4u(crowd_bin_flags((*in).kind_vertex_index), 0u, LIT_LAYERS_ALL, LIT_RECEIVES_SHADOWS);
#ifdef UV
    (*in).uv = crowd_uv(corner);
#endif
#ifdef VERTEX_COLOR
    (*in).colour = crowd_colour(corner);
#endif
    return kind;
}
