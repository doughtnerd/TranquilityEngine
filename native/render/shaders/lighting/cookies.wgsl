// What a light shines through: its cookie, and its photometric profile (IES) (task D9b's chunk). Absent:
// `LIGHTING_COOKIES` and `LIGHTING_PROFILES` are clear, and a light without one has `Light.cookie`, `Light.profile` 0.
// The cookies' records are in `captures` (`lighting.captures.w` of them from `lighting.capture_first.w`).

@group(3) @binding(15) var light_atlas: texture_2d_array<f32>;

// The colour `light`'s cookie lets through at `p`, for both its lobes: 1 with none.
fn light_cookie(p: LitPoint, light: Light, toward: Toward) -> vec3f {
    return vec3f(1.0);
}

// The share of its intensity that `light`'s profile sends along `toward`: 1 with none.
fn light_profile(light: Light, toward: Toward) -> f32 {
    return 1.0;
}
