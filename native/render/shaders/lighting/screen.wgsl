// What a pass worked out a pixel before this one, in the layers of `screen_light` and `screen_bits`: the row says which
// layer holds a term, -1 for one nothing made (`render-core/src/passes/lighting/screen.rs` numbers them). Each function
// has its own owner: the occlusion and the contact shadows D11c, the virtual shadow map's masks D8b, the many lights and
// the global illumination D8c, the planar reflections D13c.

@group(3) @binding(16) var screen_light: texture_2d_array<f32>;
@group(3) @binding(17) var screen_bits: texture_2d_array<u32>;

// How much of the light from everywhere reaches `p` (`lighting.screen_shadow.x`); 1: all of it. It darkens the indirect
// light alone (ruling R163).
fn screen_occlusion(p: LitPoint) -> f32 {
    return 1.0;
}

// The share of the reflected light that `occlusion` leaves (Babylon's `seo`, pbrIBLFunctions 9).
fn specular_occlusion(p: LitPoint, occlusion: f32) -> f32 {
    return 1.0;
}

// What the contact shadows let through of `light` (`lighting.screen_shadow.y`, a light a channel: `Light.contact`).
fn contact_shadow(p: LitPoint, light: Light) -> f32 {
    return 1.0;
}

// What the virtual shadow map lets through of `light` (`lighting.screen_shadow.z` the suns' mask,
// `lighting.screen_other.z` the local lights'); -1 where it does not hold the light, whose own map is read then.
fn virtual_shadow(p: LitPoint, light: Light) -> f32 {
    return -1.0;
}

// The lights the many-lights pass sampled and the loop leaves out (`lighting.screen_indirect.xy`), before the albedo.
fn many_lights(p: LitPoint) -> Lobes {
    return Lobes();
}

// The irradiance over pi global illumination gathered (`lighting.screen_indirect.z`), in the place of `otherwise`.
fn screen_irradiance(p: LitPoint, otherwise: vec3f) -> vec3f {
    return otherwise;
}

// The radiance it gathered (`lighting.screen_indirect.w`), in the place of `otherwise`.
fn screen_radiance(p: LitPoint, otherwise: vec3f) -> vec3f {
    return otherwise;
}

// The planar probe's reflection over `otherwise` (`lighting.screen_other.x`).
fn planar_reflection(p: LitPoint, otherwise: vec3f) -> vec3f {
    return otherwise;
}
