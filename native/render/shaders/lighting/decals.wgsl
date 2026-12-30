// The resolved decals mixed into the surface (task D15a's chunk; ADR 0785, section 6). Absent:
// `lighting.screen_other.y`, the layer of `screen_bits` that holds them, is -1.

// Mixes what the decals leave at `pixel` (a texel of the view's target) into `surface`: its base colour, normal, metal
// and roughness, and what is made of them (the diffuse albedo, F0). The surface is as `evaluate_surface` gives it, before
// anything is lit.
fn decal_surface(surface: ptr<function, Surface>, pixel: vec2i) {
}
