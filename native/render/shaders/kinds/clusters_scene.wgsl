// The clusters' vertex stage in the scene passes (task D8b'; the vertex seam, CM3 wave 3): the second part of the
// clusters' `kind/vertex` chunk, after `clusters_pull.wgsl`.
//
// `kind_vertex` says once what the pulled vertex is (the vertex contract: `geometry.wgsl`'s head, `layouts.md` section
// 18), and the template makes every varying from it. The matrices and the tags are the cluster's own instance's (a
// bin's draw has a cluster an instance, of many scene instances), not those of the scene instance bound at the draw's
// instance index, which the template does not read under a kind. A corner of a triangle the cluster has not is left
// out.
//
// A material's vertex code (ruling R132) runs in the template's slots on the pulled vertex, shown the cluster's own
// instance's matrix and its lightmap rectangle, for the varyings it writes (`own0`, `own1`, the UVs); the template
// then takes the cluster's position, normal and motion again, so a displacement is not applied
// (`tests/clusters_code.rs`; the host says so once by the material's name).

// A bin's draw binds no tangent stream (its one bound vertex is the constant zero): the tangent is the page's, by the
// pull.
#define KIND_OWN_TANGENT
// Nor a second UV stream: the lightmap's UVs are the page's too.
#define KIND_OWN_UV2

// Where an instance's flags hold its `LIT_*` bits (`clusters/layout.rs`, `INSTANCE_LIT_SHIFT`).
const CLUSTER_LIT_SHIFT: u32 = 8u;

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
    // a cluster's vertex has no pose: where it was, and where a hashed cutout is read, is where it is
    kind.previous = pulled.position;
    kind.rest = pulled.position;
    kind.world = cluster_instances[pulled.instance].world;
    kind.prev_world = cluster_instances[pulled.instance].previous;
    // x: the bin's geometry flags (its material's), which a mesh's draw reads from its instance's tags. y: no
    // crossfade: a renderer that fades (one of a `LODGroup`) draws plain, so no cluster's instance has one. z, w: the
    // instance's own layers and `LIT_*` bits.
    kind.tags = vec4u(cluster_bin_flags((*in).kind_vertex_index), 0u, cluster_instances[pulled.instance].layers,
        cluster_instances[pulled.instance].flags >> CLUSTER_LIT_SHIFT);
    kind.lightmap = cluster_instances[pulled.instance].scale_offset;
#ifdef UV
    (*in).uv = pulled.uv;
#endif
#ifdef UV2
    kind_uv2 = pulled.uv2;
#endif
#ifdef VERTEX_COLOR
    (*in).colour = pulled.colour;
#endif
    return kind;
}
