// The impostor kind's surface (`kind/surface`; task D14 part 2 of CM3): what the three baked views make of the
// pixel, in the place of what the template made of the card. Lit after it as the frame lights any surface.
//
//   The base colour is the frames' colour over their coverage. The atlas is in an sRGB format, so each texel is
//   decoded by the exact curve before it is filtered and blended: the blend is in linear light. Babylon's path reads
//   the atlas as data, blends the encoded values and raises the result to 2.2 (ruling R107: not the reference
//   there; the two differ most where neighbouring texels differ most).
//   The normal is the frames' model-space normal turned to the world by the instance's inverse transpose, whole
//   (Babylon's path turns it by the matrix's axes made unit length, which is the inverse transpose only under a
//   uniform scale). Frames whose normals cancel leave the card's own, which faces the view.
//   Metal and roughness are the material row's, the bake's two numbers, as the template read them; the diffuse
//   albedo and F0 are made again from the new base colour, as the template makes them.
fn kind_surface(in: VertexOut, front: bool, surface: ptr<function, Surface>) {
    let blend = impostor_blend;
    let base = max(blend.colour.rgb / max(blend.colour.a, 1e-6), vec3f(0.0));
    let inverse = mat3x3f(in.impostor_x.xyz, in.impostor_y.xyz, in.impostor_z.xyz);
    let turned = transpose(inverse) * blend.normal;
    // (the card's own normal faces the view; the template turned it round where the rasteriser calls the card's back
    // its front, as for a range whose instances all mirror)
    let looks_from = select(view.eye.xyz - in.world_position, -impostor_forward(), impostor_orthographic(view.view_projection));
    let card = (*surface).normal * select(-1.0, 1.0, dot((*surface).normal, looks_from) >= 0.0);
    let normal = select(impostor_unit(turned), card, dot(turned, turned) < 1e-12);
    (*surface).base_colour = base;
    (*surface).albedo = surface_albedo(base, (*surface).metal, material.extra.y);
    (*surface).f0 = surface_f0(base, (*surface).metal, material.extra.y);
    (*surface).alpha = 1.0;
    (*surface).normal = normal;
    (*surface).geometric_normal = normal;
}
