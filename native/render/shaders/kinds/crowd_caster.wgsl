// The crowds' vertex stage in the shadow maps (task D8c'): the last part of each crowd kind's `kind/caster_vertex`
// chunk. The caster templates transform the vertex by `worlds[instance_index]`; the kind binds worlds that are all
// the identity (one an instance of the largest bin) and moves the vertex to world space here, or after a material's
// vertex code where there is some (`crowd_slots.wgsl`).

fn kind_caster_vertex(in: ptr<function, VertexIn>, world: mat4x4f) {
    let corner = crowd_corner((*in).kind_vertex_index, (*in).instance);
    if (!corner.drawn) {
        (*in).position = vec3f(0.0);
        return;
    }
    let local = crowd_local(corner, false);
    let turn = crowd_turn(crowd_yaw(corner, false), crowd_vec3(corner.agent + CROWD_AGENT_POSITION));
#ifdef HASHED
    kind_hashed = vec4f(crowd_rest(corner), 1.0);
#endif
#ifdef SLOTS_VERTEX
    // the slots see the agent's own space, as in the scene passes; `crowd_slots_end` gives the world's
    crowd_slots_fill(turn, local);
    (*in).position = local.position;
#ifdef NORMAL
    (*in).normal = local.normal;
#endif
#else
    (*in).position = (turn * vec4f(local.position, 1.0)).xyz;
#ifdef NORMAL
    (*in).normal = normalize((turn * vec4f(local.normal, 0.0)).xyz);
#endif
#endif
#ifdef CUTOUT
    (*in).uv = crowd_uv(corner);
#endif
}
