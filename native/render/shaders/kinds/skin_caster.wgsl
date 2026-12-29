// A skinned mesh's vertex in the shadow maps (task D14 part 1; the vertex contract, `render_shader::kind`): as
// `skin_scene.wgsl`, but a caster's instance is the shadow pass's own (an entry of the casters stage's streams, counted
// from the pass's base), so its first output vertex is read from the kind's table of that base (`skin_firsts`, a word
// an instance of the pass; 0: the rest pose; K41). `rest` stays the mesh's own position: what a hashed cutout hashes
// (K30).

@group(2) @binding(8) var<storage, read> skin_now: array<vec4f>;
@group(2) @binding(10) var<storage, read> skin_firsts: array<u32>;

const SKIN_OUT_VECTORS: u32 = 3u;

fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    var first = 0u;
    if (*in).instance < arrayLength(&skin_firsts) {
        first = skin_firsts[(*in).instance];
    }
    if first != 0u {
        let at = first + (*in).kind_vertex_index;
        kind.position = skin_now[at * SKIN_OUT_VECTORS].xyz;
        kind.normal = skin_now[at * SKIN_OUT_VECTORS + 1u].xyz;
        if kind.tangent.w != 0.0 {
            kind.tangent = skin_now[at * SKIN_OUT_VECTORS + 2u];
        }
    }
    return kind;
}
