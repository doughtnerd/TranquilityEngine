// The environment's light (task D13a's chunk). Absent: `LIGHTING_ENVIRONMENT` is clear and the intensity
// (`lighting.environment.turn.z`) 0. The struct and what reads it are `environment/light.wgsl`'s.

@group(3) @binding(13) var sky_cube: texture_cube<f32>;

#include <environment/light>

// The environment's irradiance over pi on a surface of the world normal `normal`: times the albedo it is the light
// reflected.
fn sky_irradiance(normal: vec3f) -> vec3f {
    if ((lighting.counts.x & LIGHTING_ENVIRONMENT) == 0u) {
        return vec3f(0.0);
    }
    let row = lighting.environment;
    return environment_irradiance(row, environment_direction(row, normal)) * row.turn.z;
}

// The environment's light from the world direction `reflection` (`mirrored_direction`'s), as a surface of the perceptual roughness `roughness`
// gathers it.
fn sky_radiance(reflection: vec3f, roughness: f32) -> vec3f {
    if ((lighting.counts.x & LIGHTING_ENVIRONMENT) == 0u) {
        return vec3f(0.0);
    }
    let row = lighting.environment;
    let level = environment_level(row, roughness * roughness);
    return textureSampleLevel(sky_cube, linear_clamp, environment_direction(row, reflection), level).rgb * row.turn.z;
}
