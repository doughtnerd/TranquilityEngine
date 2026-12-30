// The terrain's vertex stage in the scene passes (task D17a; the vertex contract: `geometry.wgsl`'s head, `layouts.md`
// section 18): the last part of the terrain's `kind/vertex` chunk, after `terrain_records.wgsl`. `kind_vertex` says
// what a patch's vertex is from the terrain's records and its height map alone; the instance bound at the draw's
// instance index is not read. A terrain stands still: the frame before's vertex is this frame's.
//
// A material's vertex code (ruling R132) runs for the varyings it writes and moves nothing of a terrain.

// A terrain binds no tangent stream: its layers' normal maps are read in the terrain's own axes.
#define KIND_OWN_TANGENT

fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind: KindVertex;
    let vertex = terrain_vertex((*in).position, (*in).instance);
    kind.position = vertex.position;
    kind.normal = vertex.normal;
    kind.previous = vertex.position;
    kind.rest = vertex.position;
    kind.world = vertex.world;
    kind.prev_world = vertex.world;
    // x: the geometry flags of the terrain's material. y: no crossfade. z, w: on every layer, taking shadows.
    kind.tags = vec4u(terrain_frame[terrain_of((*in).instance) + TERRAIN_GEOMETRY_FLAGS], 0u, LIT_LAYERS_ALL,
        LIT_RECEIVES_SHADOWS);
    return kind;
}

// The terrain's own varyings (`terrain_varyings.wgsl`): where the pixel is in the terrain's own space, and which
// terrain's record its surface reads. `in.position` is the vertex `kind_vertex` made, in that space: all three, since
// the world's up is not the terrain's once its matrix turns it.
fn kind_varyings(in: VertexIn, instance: Instance, out: ptr<function, VertexOut>) {
    (*out).terrain_at = in.position;
    (*out).terrain_record = terrain_of(in.instance);
}
