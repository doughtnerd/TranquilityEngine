// The terrain's vertex stage in the shadow maps (task D17a; the vertex contract): the last part of the terrain's
// `kind/caster_vertex` chunk, after `terrain_records.wgsl`. The vertex is the scene passes' (`terrain_scene.wgsl`):
// the same texel of the same height map, so a shadow is cast by the surface that is lit. Which patches a map draws
// is the map's own choice (`render-core/src/terrain/select.rs`, ruling R136), not the camera's.
//
// A caster reads no motion, no geometry flags and no crossfade, so those stay 0.

fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind: KindVertex;
    let vertex = terrain_vertex((*in).position, (*in).instance);
    kind.position = vertex.position;
    kind.normal = vertex.normal;
    kind.rest = vertex.position;
    kind.world = vertex.world;
    return kind;
}
