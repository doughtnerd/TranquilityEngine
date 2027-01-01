// A terrain's details in the shadow maps (task D17a part 2; the vertex contract): the last part of the details'
// `kind/caster_vertex` chunk, after `terrain_detail_records.wgsl`. The vertex is the scene passes'
// (`terrain_detail_scene.wgsl`): the same instance bent by the same wind and shrunk by the same camera's fade and
// thinning, so a shadow is cast by the grass that is seen. A shadow map has no view of its own to measure from: the
// eye is the frame's header's, the main camera's, as in every view.
//
// PAGED, into a page of the virtual shadow maps, a draw's instance is a pair of an instance and a page
// (`virtual_shadows/details_cull.wgsl`), whose second word is the instance's slot over the bit that says which pool the
// page is of. The pages that are kept hold the instances that stand still, as they stand without a wind; the ones made
// anew each frame hold those that sway.
//
// A caster reads no motion, no geometry flags and no crossfade, so those stay 0. `rest` is the mesh's own vertex,
// which a hashed cutout hashes.

fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind: KindVertex;
#ifdef PAGED
    let instance = detail_instance(page_pair.pool >> 1u);
    var placed: vec4f;
    if ((page_pair.pool & 1u) == 0u) {
        placed = detail_still((*in).position, instance);
    } else {
        placed = detail_now((*in).position, instance);
    }
#else
    let instance = detail_instance((*in).instance);
    let placed = detail_now((*in).position, instance);
#endif
    if (placed.w <= 0.0) {
        kind.left_out = true;
        return kind;
    }
    kind.position = placed.xyz;
#ifdef NORMAL
    kind.normal = (*in).normal;
#endif
    kind.rest = (*in).position;
    kind.world = detail_world(instance);
    return kind;
}
