// The environment's light (task D13a's chunk). Absent: `LIGHTING_ENVIRONMENT` is clear and the intensity
// (`lighting.environment.turn.z`) 0. The struct and the functions that read it are `environment/light.wgsl`'s, which this
// chunk includes in the struct's place once that task's branch is merged.

@group(3) @binding(13) var sky_cube: texture_cube<f32>;

// 176 bytes, `render_shader::lighting::EnvironmentLight`.
struct EnvironmentLight {
    // rgb of each: irradiance over pi, against 1, y, z, x, xy, yz, 3z^2 - 1, xz, x^2 - y^2 of the turned direction.
    harmonics: array<vec4f, 9>,
    // The rotation's cosine and sine (a world direction `d` is looked up at `(d.x * cos - d.z * sin, d.y, d.x * sin +
    // d.z * cos)`), the intensity, the cube's side in texels.
    turn: vec4f,
    // x: the cube's last level; a roughness whose square is `a` is at level `0.8 * log2(side * a)`.
    levels: vec4f,
}

// The environment's irradiance over pi on a surface of the world normal `normal`: times the albedo it is the light
// reflected.
fn sky_irradiance(normal: vec3f) -> vec3f {
    return vec3f(0.0);
}

// The environment's light from the world direction `reflection`, as a surface of the perceptual roughness `roughness`
// gathers it.
fn sky_radiance(reflection: vec3f, roughness: f32) -> vec3f {
    return vec3f(0.0);
}
