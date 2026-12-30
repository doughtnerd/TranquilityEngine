// The baked light (task LM's chunk). A draw without a lightmap is a variant without LIGHTMAP.

// The irradiance over pi the lightmap holds at `p`, in the place of `otherwise`.
fn lightmap_irradiance(p: LitPoint, otherwise: vec3f) -> vec3f {
    return otherwise;
}
