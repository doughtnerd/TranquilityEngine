// The clusters' vertex stage in the shadow maps (task D8b'): the second part of the clusters' `kind/caster_vertex`
// chunk, after `clusters_pull.wgsl`.
//
// The caster templates transform the vertex by `worlds[instance_index]`, which is not the cluster's instance (a
// bin's draw has a cluster an instance), and have no hook after it; so the vertex is moved to world space here, by
// the cluster's instance, and the kind binds worlds that are all the identity. The three corners of a triangle the
// cluster has not are one point, which has no area.
//
// Not drawn yet (the clusters' shadow cull is not built: a clustered instance casts by its plain mesh). Before it is,
// ruling R132 asks for what the scene passes do: the kind's position and normal written after the material's vertex
// slots, so that a displacement moves the shadow no more than the surface. Here the slots run after this function,
// in world space, and what they leave is the caster's position: that needs a hook of the caster templates after
// their slots, which is the templates' owner's to add.

fn kind_caster_vertex(in: ptr<function, VertexIn>, world: mat4x4f) {
    let pulled = cluster_pull((*in).kind_vertex_index, (*in).instance);
    if (!pulled.drawn) {
        (*in).position = vec3f(0.0);
        return;
    }
    let cluster_world = cluster_instances[pulled.instance].world;
    (*in).position = (cluster_world * vec4f(pulled.position, 1.0)).xyz;
#ifdef NORMAL
    let axes = mat3x3f(cluster_world[0].xyz, cluster_world[1].xyz, cluster_world[2].xyz);
    let scaled = pulled.normal / vec3f(dot(axes[0], axes[0]), dot(axes[1], axes[1]), dot(axes[2], axes[2]));
    (*in).normal = normalize(axes * scaled);
#endif
#ifdef CUTOUT
    (*in).uv = pulled.uv;
#endif
}
