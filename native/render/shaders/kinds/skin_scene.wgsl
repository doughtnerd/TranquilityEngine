// A skinned mesh's vertex in the scene passes (task D14 part 1; the vertex contract, `render_shader::kind`): the
// mesh's own streams stay bound (its rest pose: what a hashed cutout hashes, K30), and the vertex's deformed
// position, normal, tangent and its position of the frame before are pulled from the skin kernel's outputs by the
// vertex's index. The instance's record carries its first output vertex above the geometry flags
// (`skin/layout.rs`, `FIRST_SHIFT`); 0 is "none": the rest pose, as the mesh kinds draw it.

@group(2) @binding(8) var<storage, read> skin_now: array<vec4f>;
@group(2) @binding(9) var<storage, read> skin_previous: array<vec4f>;

const SKIN_FIRST_SHIFT: u32 = 8u;
const SKIN_FLAGS_MASK: u32 = 255u;
const SKIN_OUT_VECTORS: u32 = 3u;

fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    let first = kind.tags.x >> SKIN_FIRST_SHIFT;
    kind.tags.x = kind.tags.x & SKIN_FLAGS_MASK;
    if first != 0u {
        let at = first + (*in).kind_vertex_index;
        kind.position = skin_now[at * SKIN_OUT_VECTORS].xyz;
        kind.normal = skin_now[at * SKIN_OUT_VECTORS + 1u].xyz;
        // (a mesh with no tangents keeps none: w 0)
        if kind.tangent.w != 0.0 {
            kind.tangent = skin_now[at * SKIN_OUT_VECTORS + 2u];
        }
        kind.previous = skin_previous[at].xyz;
    }
    return kind;
}
