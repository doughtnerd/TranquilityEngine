// A terrain's details' surface (task D17a part 2): the `kind/surface` chunk. The instance's tint (its kind's healthy
// colour to its dry one, by the instance's noise) multiplies the surface's base colour, as the plugin's Babylon
// shader multiplied the albedo; the diffuse albedo and the reflectance are made again from the tinted colour, as the
// template makes them.

fn kind_surface(in: VertexOut, front: bool, surface: ptr<function, Surface>) {
    let base = (*surface).base_colour * in.detail_tint;
    (*surface).base_colour = base;
    (*surface).albedo = surface_albedo(base, (*surface).metal, material.extra.y);
    (*surface).f0 = surface_f0(base, (*surface).metal, material.extra.y);
}
