// The clusters' vertex stage in the scene passes (task D8b'): the second part of the clusters' `kind/vertex`
// chunk, after `clusters_pull.wgsl`.
//
// `kind_vertex` gives the template the pulled vertex. The template then transforms it by the scene instance bound
// at the draw's instance index, which is not the cluster's instance (a bin's draw has a cluster an instance, of
// many scene instances), so `kind_varyings` writes every member the template wrote from its instance again, from the
// cluster's instance. A corner of a triangle the cluster has not gets the position the template's `left_out` gives.
//
// A material's vertex code (ruling R132): it runs in the template's vertex slots, before `kind_varyings`, for the
// varyings it writes (`own0`, `own1`, the UVs), shown the pulled vertex and the draw's instance (not the cluster's:
// what it derives from the instance's matrix is not the cluster's). What it does to the position, the normal and the
// motion is written over here, so a displacement is not applied (`tests/clusters_code.rs`; the host says so once by
// the material's name).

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
