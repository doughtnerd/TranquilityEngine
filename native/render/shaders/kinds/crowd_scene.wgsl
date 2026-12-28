// The crowds' vertex stage in the scene passes (task D8c'): the last part of each crowd kind's `kind/vertex` chunk.
// `kind_vertex` gives the template the agent's vertex; the template transforms it by the instance bound at the draw's
// instance index, which is not the agent's, so `kind_varyings` writes every member the template made of it again.

var<private> crowd_at: CrowdCorner;
var<private> crowd_before: vec3f;
#ifdef SLOTS_VERTEX
var<private> crowd_now: vec3f;

// First at `previousPosition`: the place before by the agent's matrix before, moved as `vertex.position` moved the
// vertex (the template's rule).
fn crowd_slots_previous(vertex: ptr<function, VertexCtx>) {
    let previous = crowd_turn(crowd_yaw(crowd_at, true), crowd_vec3(crowd_at.agent + CROWD_AGENT_BEFORE));
    (*vertex).prev_world = (previous * vec4f(crowd_before + ((*vertex).pos_local - crowd_now), 1.0)).xyz;
}
#endif

fn kind_vertex(in: ptr<function, VertexIn>, instance: Instance) -> vec3f {
    crowd_at = crowd_corner((*in).kind_vertex_index, (*in).instance);
    if (!crowd_at.drawn) {
        (*in).position = vec3f(0.0);
        return vec3f(0.0);
    }
    let local = crowd_local(crowd_at, false);
    crowd_before = crowd_local(crowd_at, true).position;
#ifdef SLOTS_VERTEX
    crowd_slots_fill(crowd_turn(crowd_yaw(crowd_at, false), crowd_vec3(crowd_at.agent + CROWD_AGENT_POSITION)), local);
    crowd_now = local.position;
#endif
    (*in).position = local.position;
#ifdef NORMAL
    (*in).normal = local.normal;
#endif
#ifdef UV
    (*in).uv = crowd_uv(crowd_at);
#endif
#ifdef VERTEX_COLOR
    (*in).colour = crowd_colour(crowd_at);
#endif
    return crowd_before;
}

fn kind_varyings(in: VertexIn, instance: Instance, out: ptr<function, VertexOut>) {
    if (!crowd_at.drawn) {
        (*out).position = vec4f(0.0, 0.0, 0.0, 0.0);
        return;
    }
    let world = crowd_turn(crowd_yaw(crowd_at, false), crowd_vec3(crowd_at.agent + CROWD_AGENT_POSITION));
    let previous = crowd_turn(crowd_yaw(crowd_at, true), crowd_vec3(crowd_at.agent + CROWD_AGENT_BEFORE));
    let world_position = world * vec4f(in.position, 1.0);
    (*out).position = view.view_projection * world_position;
    (*out).world_position = world_position.xyz;
    (*out).view_z = view_depth(view.view, world_position.xyz);
    (*out).current = clip_position(view.view_projection, world, in.position);
    (*out).previous = clip_position(view.prev_view_projection, previous, crowd_before);
#ifdef ALPHA_HASHED
    (*out).hashed_position = crowd_rest(crowd_at);
#endif
    // the bin's geometry flags, where the variant carries them: with an object-space normal map they ride the frame's
    // first column, and the frame is the agent's (its turn; the map is of the bind pose, so what a joint turns is not
    // in it, as on a skinned mesh). The crossfade is 0, none, wherever it rides: a crowd's tiers switch.
    let flags = crowd_bin_flags(in.kind_vertex_index);
#ifdef NORMAL_MAP_OBJECT_SPACE
    let object = object_frame(world);
    (*out).object_x = vec4f(object[0], f32(flags));
    (*out).object_y = vec4f(object[1], 0.0);
    (*out).object_z = object[2];
#else
    (*out).flags = flags;
#ifdef FADE
    (*out).fade = 0.0;
#endif
#endif
#ifdef NORMAL
    (*out).normal = world_normal(world, in.normal);
#endif
#ifdef TANGENT
    (*out).tangent = world_tangent(world, in.tangent);
#endif
}
