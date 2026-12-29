// A terrain's details in the shadow maps (task D17a part 2; the vertex contract): the last part of the details'
// `kind/caster_vertex` chunk, after `terrain_detail_records.wgsl`. The vertex is the scene passes'
// (`terrain_detail_scene.wgsl`): the same instance bent by the same wind and shrunk by the same camera's fade and
// thinning, so a shadow is cast by the grass that is seen. A shadow map has no view of its own to measure from: the
// eye is the frame's header's, the main camera's, as in every view.
//
// A caster reads no motion, no geometry flags and no crossfade, so those stay 0. `rest` is the mesh's own vertex,
// which a hashed cutout hashes.

fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind: KindVertex;
    let instance = detail_instance((*in).instance);
    let placed = detail_now((*in).position, instance);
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
