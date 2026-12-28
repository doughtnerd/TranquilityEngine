// The crowds' vertex stage in the shadow maps (task D8c'; the vertex seam, CM3 wave 3): the last part of each crowd
// kind's `kind/caster_vertex` chunk. `kind_vertex` says what the agent's vertex is, as in the scene passes
// (`crowd_scene.wgsl`): the caster templates place it by the agent's matrix, with their own `world_normal`, and hash a
// hashed cutout at its rest position. The worlds bound at the draw's instance index are not read.
//
// A caster reads no motion, no geometry flags and no crossfade (a crowd's tiers switch: `tags.y` 0), so those stay 0.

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
    kind.rest = crowd_rest(corner);
    kind.world = crowd_turn(crowd_yaw(corner, false), crowd_vec3(corner.agent + CROWD_AGENT_POSITION));
#ifdef CUTOUT
    (*in).uv = crowd_uv(corner);
#endif
    return kind;
}
