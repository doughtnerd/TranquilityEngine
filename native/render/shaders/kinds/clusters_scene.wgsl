// The clusters' vertex stage in the scene passes (task D8b'): the second part of the clusters' `kind/vertex`
// chunk, after `clusters_pull.wgsl`.
//
// `kind_vertex` gives the template the pulled vertex. The template then transforms it by the scene instance bound
// at the draw's instance index, which is not the cluster's instance (a bin's draw has a cluster an instance, of
// many scene instances), so `kind_varyings` writes every member the template wrote from its instance again, from the
// cluster's instance. A corner of a triangle the cluster has not gets the position the template's `left_out` gives.

fn kind_vertex(in: ptr<function, VertexIn>, instance: Instance) -> vec3f {
    let pulled = cluster_pull((*in).kind_vertex_index, (*in).instance);
    (*in).position = pulled.position;
#ifdef NORMAL
    (*in).normal = pulled.normal;
#endif
#ifdef UV
    (*in).uv = pulled.uv;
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
    (*out).flags = cluster_instances[cluster_list[slot]].tags;
#ifdef NORMAL
    (*out).normal = world_normal(world, in.normal);
#endif
}
