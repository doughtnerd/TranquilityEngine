// The impostor kind's vertex stage (task D14 part 2 of CM3; `render-core/src/passes/kinds/impostors.rs`): `kind/vertex`
// in the geometry template and, through it, the colour pass's. After `impostor_maths.wgsl`.
//
// WHAT THE DRAW BINDS, all of its material row's own (layout revision 12; `layouts.md`, "A material's own bindings"):
// its block (binding 9) with the sphere and the atlas's shape, and its own texture slots 4 and 5 (bindings 10 to 13)
// with the two atlases. The host writes them (`src/engine/render/core/frame/impostorRows.ts`); a row short of one is
// not drawn (`scene::follow_bindings`), so a card never shows a fallback texture as a solid square.
struct ImpostorValues {
    // xyz: the centre of the model's bounding sphere, model space; w: its radius.
    sphere: vec4f,
    // x: the frames a side of the atlas; y: a frame's pixels; z: 1 for the upper hemisphere, 0 for the whole sphere.
    atlas: vec4f,
}

@group(1) @binding(9) var<uniform> impostor: ImpostorValues;
// The colour atlas: the colour in rgb (an sRGB format: decoded before it is filtered), the coverage in alpha.
@group(1) @binding(10) var impostor_colour: texture_2d<f32>;
@group(1) @binding(11) var impostor_colour_sampler: sampler;
// The normal atlas: the model-space normal in rgb, the depth along the frame's direction in alpha (0.5: its plane).
@group(1) @binding(12) var impostor_normal: texture_2d<f32>;
@group(1) @binding(13) var impostor_normal_sampler: sampler;

// The view's forward axis in the world, unit length (`View.view` is left-handed, +Z forward: its third row).
fn impostor_forward() -> vec3f {
    return impostor_unit(vec3f(view.view[0][2], view.view[1][2], view.view[2][2]));
}

// A matrix that only moves to `at`.
fn impostor_moved_to(at: vec3f) -> mat4x4f {
    return mat4x4f(vec4f(1.0, 0.0, 0.0, 0.0), vec4f(0.0, 1.0, 0.0, 0.0), vec4f(0.0, 0.0, 1.0, 0.0), vec4f(at, 1.0));
}

// THE CARD. The mesh's four corners (their UVs say which; without a UV set, their place about the centre) turn about
// the sphere's centre to what the view looks from, grown so the sphere's silhouette fits (`impostor_card`).
//
// The vertex is handed as an offset from the sphere's centre in the world, under a matrix that only moves it there:
// the card faces the view whichever way the model is turned, so the model's turn is no part of where its corners
// are, this frame or the one before. The previous position is the same offset about the centre's previous place (the
// model's motion; ruling R138: a card keeps its motion vectors), and a range of mirrored and plain instances draws
// each instance once, in the plain draw (the matrix handed mirrors nothing; the card has no side to cull).
//
// A model flattened to nothing (a matrix with no inverse) has no view to show: left out.
fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    let bound = instances[(*in).instance];
    var kind: KindVertex;
    kind.tags = bound.tags;
    kind.lightmap = bound.lightmap;
    let axes = mat3x3f(bound.world[0].xyz, bound.world[1].xyz, bound.world[2].xyz);
    if (determinant(axes) == 0.0) {
        kind.left_out = true;
        return kind;
    }
    let centre = (bound.world * vec4f(impostor.sphere.xyz, 1.0)).xyz;
    let radius = impostor_world_radius(axes, impostor.sphere.w);
    let card = impostor_card(centre, radius, view.eye.xyz, impostor_forward(), impostor_orthographic(view.view_projection));
#ifdef UV
    let corner = (*in).uv * 2.0 - 1.0;
#else
    let corner = ((*in).position.xy - impostor.sphere.xy) / impostor.sphere.w;
#endif
    let offset = (card.right * corner.x + card.up * corner.y) * (radius * card.grow);
    kind.position = offset;
    kind.previous = offset;
    kind.rest = (*in).position;
    kind.normal = card.to_eye;
    kind.world = impostor_moved_to(centre);
    kind.prev_world = impostor_moved_to((bound.prev_world * vec4f(impostor.sphere.xyz, 1.0)).xyz);
    return kind;
}

// The kind's varyings (`impostor_varyings.wgsl`): the inverse of the instance's linear part, and the sphere's centre
// in the world in the three w. The same for every corner of an instance.
fn kind_varyings(in: VertexIn, instance: Instance, out: ptr<function, VertexOut>) {
    let bound = instances[in.instance];
    let inverse = impostor_inverse(mat3x3f(bound.world[0].xyz, bound.world[1].xyz, bound.world[2].xyz));
    let centre = (bound.world * vec4f(impostor.sphere.xyz, 1.0)).xyz;
    (*out).impostor_x = vec4f(inverse[0], centre.x);
    (*out).impostor_y = vec4f(inverse[1], centre.y);
    (*out).impostor_z = vec4f(inverse[2], centre.z);
}
