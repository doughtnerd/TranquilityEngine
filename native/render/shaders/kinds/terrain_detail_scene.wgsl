// A terrain's details in the scene passes (task D17a part 2; the vertex contract: `geometry.wgsl`'s head,
// `layouts.md` section 18): the last part of the details' `kind/vertex` chunk, after `terrain_detail_records.wgsl`.
// `kind_vertex` says what a vertex of an instance is from the details' own buffers: the instance bound at the draw's
// instance index is not read (the index is the instance's slot).
//
// - `position` is the mesh's vertex bent by this frame's wind and shrunk by this frame's fade and thinning;
// - `previous` is the same vertex by the frame before's camera, time and wind (ruling R138: what the frame before
//   drew), so the motion vectors hold the sway and the shrinking;
// - `rest` is the mesh's own vertex, which a hashed cutout hashes (K30): the pattern does not crawl with the wind;
// - an instance that is shrunk to nothing is left out.
//
// The matrix is the instance's at its terrain's corner; a terrain stands still, so the frame before's is the same.
// The normal and the tangent are the mesh's (a blade's bend does not turn them). A material's vertex code (ruling
// R132) runs for the varyings it writes and moves nothing of a detail.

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
#ifdef TANGENT
    kind.tangent = (*in).tangent;
#endif
    kind.previous = detail_before((*in).position, instance).xyz;
    kind.rest = (*in).position;
    kind.world = detail_world(instance);
    kind.prev_world = kind.world;
    // x: the geometry flags of the row's material. y: no crossfade. z, w: on every layer, taking shadows.
    kind.tags = vec4u(detail_frame[instance.record + DETAIL_ROW_GEOMETRY_FLAGS], 0u, LIT_LAYERS_ALL,
        LIT_RECEIVES_SHADOWS);
    return kind;
}

// The details' own varying (`terrain_detail_varyings.wgsl`): the instance's tint, between its kind's healthy and
// dry colours by the instance's noise, and whether its mesh's normals are kept on a back face.
fn kind_varyings(in: VertexIn, instance: Instance, out: ptr<function, VertexOut>) {
    let detail = detail_instance(in.instance);
    let tint = mix(detail_vec3(detail.record + DETAIL_ROW_HEALTHY), detail_vec3(detail.record + DETAIL_ROW_DRY), detail.noise);
    (*out).detail_tint = vec4f(tint, f32(detail_frame[detail.record + DETAIL_ROW_KEEPS_NORMALS]));
}
