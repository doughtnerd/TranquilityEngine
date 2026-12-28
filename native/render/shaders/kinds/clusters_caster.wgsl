// The clusters' vertex stage in the shadow maps (task D8b'): the last part of the clusters' `kind/caster_vertex`
// chunk, after `clusters_pull.wgsl` and `clusters_slots.wgsl`.
//
// The caster templates transform the vertex by `worlds[instance_index]`, which is not the cluster's instance (a
// bin's draw has a cluster an instance); so the kind binds worlds that are all the identity and the vertex is moved
// to world space here, by the cluster's instance, with the normal by the templates' `world_normal` as in the scene
// passes (the cofactors, ruling R107). The three corners of a triangle the cluster has not are one point, which has
// no area.
//
// With a material's vertex code (ruling R132 as amended) the slots are shown the pulled vertex in the cluster's own
// space, as in the scene passes, and the cluster's place and normal are written after them (`clusters_slots.wgsl`):
// a displacement moves the shadow no more than the surface.
//
// Not drawn yet (the clusters' shadow cull is not built, ruling R133: a clustered instance casts by its plain mesh,
// whose caster is the mesh kind's and has none of this).

fn kind_caster_vertex(in: ptr<function, VertexIn>, world: mat4x4f) {
    let pulled = cluster_pull((*in).kind_vertex_index, (*in).instance);
    if (!pulled.drawn) {
        (*in).position = vec3f(0.0);
        return;
    }
#ifdef SLOTS_VERTEX
    // the slots see the cluster's own space; `cluster_slots_end` gives the world's
    cluster_slots_fill(pulled);
    (*in).position = pulled.position;
#ifdef NORMAL
    (*in).normal = pulled.normal;
#endif
#else
    let of_cluster = cluster_instances[pulled.instance].world;
    (*in).position = (of_cluster * vec4f(pulled.position, 1.0)).xyz;
#ifdef NORMAL
    (*in).normal = world_normal(of_cluster, pulled.normal);
#endif
#endif
#ifdef CUTOUT
    (*in).uv = pulled.uv;
#endif
}
