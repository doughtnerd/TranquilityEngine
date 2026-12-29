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
// motion, no geometry flags and no crossfade (`tags.y` 0: no cluster's instance fades), so those stay 0.
//
// Drawn in the cascades (ruling R133, task D8b4): one indirect draw a shadow bin a shadow view, the early kind's
// `caster_draws`. A plain directional map and a local light's map or face are no cluster views: there a clustered
// instance casts by its plain mesh, whose caster is the mesh kind's and has none of this.

fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind: KindVertex;
    let pulled = cluster_pull((*in).kind_vertex_index, (*in).instance);
    if (!pulled.drawn) {
        kind.left_out = true;
        return kind;
    }
    kind.position = pulled.position;
    kind.normal = pulled.normal;
    kind.tangent = pulled.tangent;
    kind.rest = pulled.position;
    kind.world = cluster_instances[pulled.instance].world;
    let rectangle = cluster_instances[pulled.instance].scale_offset;
    kind.tags = vec4u(0u, 0u, pack2x16unorm(rectangle.xy), pack2x16unorm(rectangle.zw));
#ifdef CUTOUT
    (*in).uv = pulled.uv;
#endif
    return kind;
}
