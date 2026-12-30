// What a surface takes from the environment (CM4, task D13a): the reading half of `filter.wgsl`. A chunk without a
// binding: whoever includes it hands in the row and samples the prefiltered cube (group 3's binding 13, by the trilinear
// sampler) with what these answer. Its conventions are in `render-core/src/passes/environment/mod.rs`.
//
// For a surface of normal `n`, reflection `r` and alpha (roughness squared) `alpha`:
//
//   irradiance ÷ π:  environment_irradiance(row, environment_direction(row, n)) * row.turn.z
//   radiance:        textureSampleLevel(cube, trilinear, environment_direction(row, r),
//                                       environment_level(row, alpha)).rgb * row.turn.z
//
// The first times the diffuse colour is the reflected light: it has no other factor of π.

// 176 bytes, `render_shader::lighting::EnvironmentLight`.
struct EnvironmentLight {
    // rgb of each: irradiance ÷ π, against 1, y, z, x, xy, yz, 3z² − 1, xz, x² − y² of the turned direction.
    harmonics: array<vec4f, 9>,
    // The rotation's cosine and sine, the intensity, the prefiltered cube's side in texels.
    turn: vec4f,
    // x: the prefiltered cube's last level.
    levels: vec4f,
}

// Where the environment is looked up for the world direction `world`: it stands turned clockwise about +Y seen from
// above, so the direction is turned back.
fn environment_direction(row: EnvironmentLight, world: vec3f) -> vec3f {
    let cosine = row.turn.x;
    let sine = row.turn.y;
    return vec3f(world.x * cosine - world.z * sine, world.y, world.x * sine + world.z * cosine);
}

// Irradiance ÷ π on a surface whose normal, turned, is `n`. Never less than nothing: nine numbers ring below it on the
// side away from a small bright light.
fn environment_irradiance(row: EnvironmentLight, n: vec3f) -> vec3f {
    let sum = row.harmonics[0].rgb + row.harmonics[1].rgb * n.y + row.harmonics[2].rgb * n.z
        + row.harmonics[3].rgb * n.x + row.harmonics[4].rgb * (n.x * n.y) + row.harmonics[5].rgb * (n.y * n.z)
        + row.harmonics[6].rgb * (3.0 * n.z * n.z - 1.0) + row.harmonics[7].rgb * (n.x * n.z)
        + row.harmonics[8].rgb * (n.x * n.x - n.y * n.y);
    return max(sum, vec3f(0.0));
}

// The level of the prefiltered cube made for `alpha` (`filter.wgsl`'s `filter_alpha`, solved for its level).
fn environment_level(row: EnvironmentLight, alpha: f32) -> f32 {
    return clamp(0.8 * log2(max(alpha * row.turn.w, 1e-6)), 0.0, row.levels.x);
}
