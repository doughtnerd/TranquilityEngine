// The clusters' vertex stage in the shadow maps (task D8b'; the vertex seam, CM3 wave 3): the last part of the
// clusters' `kind/caster_vertex` chunk, after `clusters_pull.wgsl`.
//
// `kind_vertex` says what the pulled vertex is, as in the scene passes (`clusters_scene.wgsl`): the caster templates
// place it by the cluster's own instance's matrix, with their own `world_normal` (the cofactors, ruling R107), and
// hash a hashed cutout at the pulled position (`rest`: the review's K29, so its holes do not swim). The worlds bound
// at the draw's instance index are not read. A corner of a triangle the cluster has not is left out.
//
// A material's vertex code (ruling R132) is shown the pulled vertex, the cluster's instance's matrix and its lightmap
// rectangle, as in the scene passes; a displacement moves the shadow no more than the surface. A caster reads no
// motion, no geometry flags, no light and no crossfade (no cluster's instance fades), so `tags` stays 0.
//
// Drawn in the cascades, the spot lights' maps and the point lights' faces (ruling R133, tasks D8b4 and K49): one
// indirect draw a shadow bin a shadow view, the early kind's `caster_draws`. In a map that is no cluster view (a plain
// directional map) a clustered instance casts by its plain mesh, whose caster is the mesh kind's and has none of this.

fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind: KindVertex;
#ifdef PAGED
    // the cull's own pair of the caster names no cluster (`passes/virtual_shadows/clusters.rs`)
    if ((page_pair.pool & 2u) == 0u) {
        kind.left_out = true;
        return kind;
    }
#endif
    let pulled = cluster_pull((*in).kind_vertex_index, (*in).instance);
    if (!pulled.drawn) {
        kind.left_out = true;
        return kind;
    }
    kind.position = pulled.position;
    kind.normal = pulled.normal;
    kind.tangent = pulled.tangent;
    kind.rest = pulled.position;
#ifdef PAGED
    kind.world = page_caster.world;
#else
    kind.world = cluster_instances[pulled.instance].world;
    kind.lightmap = cluster_instances[pulled.instance].scale_offset;
#endif
#ifdef CUTOUT
    (*in).uv = pulled.uv;
#endif
    return kind;
}
