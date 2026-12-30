// A terrain's details' surface (task D17a part 2): the `kind/surface` chunk. The instance's tint (its kind's healthy
// colour to its dry one, by the instance's noise) multiplies the surface's base colour, as the plugin's Babylon
// shader multiplied the albedo; the diffuse albedo and the reflectance are made again from the tinted colour, as the
// template makes them.
//
// A two-sided material's normal is turned round on a back face (`two_sided_normal`), which is right for a leaf's card
// and wrong for the plugin's grass clump: its normals are bent towards up so that a field is lit alike from both sides
// (`grassClump.ts`), and turned round they point into the ground, a blade seen from behind near black (K77). A row
// that keeps its mesh's normals has them turned back.

fn kind_surface(in: VertexOut, front: bool, surface: ptr<function, Surface>) {
    let base = (*surface).base_colour * in.detail_tint.rgb;
    (*surface).base_colour = base;
    (*surface).albedo = surface_albedo(base, (*surface).metal, material.extra.y);
    (*surface).f0 = surface_f0(base, (*surface).metal, material.extra.y);
#if defined(TWO_SIDED) && defined(NORMAL)
    if (!front && in.detail_tint.w > 0.5) {
        (*surface).normal = -(*surface).normal;
        (*surface).geometric_normal = -(*surface).geometric_normal;
    }
#endif
}
