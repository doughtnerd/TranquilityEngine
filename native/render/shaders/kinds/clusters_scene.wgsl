// The clusters' vertex stage in the scene passes (task D8b'): the second part of the clusters' `kind/vertex`
// chunk, after `clusters_pull.wgsl`.
//
// `kind_vertex` gives the template the pulled vertex. The template then transforms it by the scene instance bound
// at the draw's instance index, which is not the cluster's instance (a bin's draw has a cluster an instance, of
// many scene instances), so `kind_varyings` writes every member the template wrote from its instance again, from the
// cluster's instance. A corner of a triangle the cluster has not gets the position the template's `left_out` gives.
//
// A material's vertex code (ruling R132 as amended): it runs in the template's vertex slots, before `kind_varyings`,
// for the varyings it writes (`own0`, `own1`, the UVs), shown the pulled vertex and, from `vertex.world` on, its world
// position and normal by the cluster's own instance (`clusters_slots.wgsl`). What it does to the position, the normal
// and the motion is written over here, so a displacement is not applied (`tests/clusters_code.rs`; the host says so
// once by the material's name).

#ifdef SLOTS_VERTEX
// First at `previousPosition`: the place before by the cluster's instance's matrix before, of the vertex as
// `vertex.position` left it (the template's rule: what moves the vertex moves its place before as much).
fn cluster_slots_previous(vertex: ptr<function, VertexCtx>) {
    (*vertex).prev_world = (cluster_slots_before * vec4f((*vertex).pos_local, 1.0)).xyz;
}
#endif

fn kind_vertex(in: ptr<function, VertexIn>, instance: Instance) -> vec3f {
    let pulled = cluster_pull((*in).kind_vertex_index, (*in).instance);
#ifdef SLOTS_VERTEX
    if (pulled.drawn) {
        cluster_slots_fill(pulled);
    }
#endif
    (*in).position = pulled.position;
#ifdef NORMAL
    (*in).normal = pulled.normal;
#endif
#ifdef UV
    (*in).uv = pulled.uv;
#endif
#ifdef VERTEX_COLOR
    (*in).colour = pulled.colour;
#endif
    return pulled.position;
}

fn kind_varyings(in: VertexIn, instance: Instance, out: ptr<function, VertexOut>) {
    let slot = cluster_slot(in.kind_vertex_index, in.instance);
    let cluster = cluster_records[cluster_list[slot + 1u]];
    if (((in.kind_vertex_index % DRAW_VERTICES) / 3u) >= (cluster.packed & TRIANGLES_MASK)) {
        (*out).position = vec4f(0.0, 0.0, 0.0, 0.0);
        return;
    }
    let world = cluster_instances[cluster_list[slot]].world;
    let previous = cluster_instances[cluster_list[slot]].previous;
    let world_position = world * vec4f(in.position, 1.0);
    (*out).position = view.view_projection * world_position;
    (*out).world_position = world_position.xyz;
    (*out).view_z = view_depth(view.view, world_position.xyz);
    (*out).current = clip_position(view.view_projection, world, in.position);
    (*out).previous = clip_position(view.prev_view_projection, previous, in.position);
    // the bin's geometry flags, where the variant carries them: with an object-space normal map they ride the frame's
    // first column, and the frame is the cluster's instance's. The crossfade is 0, none, wherever it rides: a renderer
    // that fades (one of a `LODGroup`) draws plain, so no cluster's instance has one.
    let flags = cluster_bin_flags(in.kind_vertex_index);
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
