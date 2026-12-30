// What was captured of the World: reflection probes, and the volumes of irradiance probes (task D13b's chunk; ruling R164:
// both chosen a pixel, with continuous weights). Absent: `LIGHTING_CAPTURES` and `LIGHTING_PROBE_VOLUMES` are clear.
// Records of a kind are `lighting.captures`' lane of them from `lighting.capture_first`'s: x probes, y planar probes, z
// volumes, w cookies.

@group(3) @binding(10) var<storage, read> captures: array<vec4u>;
@group(3) @binding(14) var capture_cubes: texture_cube_array<f32>;
@group(3) @binding(19) var irradiance_volume: texture_3d<f32>;

// The light the probes about `p` hold from the direction `reflected` (`mirrored_direction`'s), for a surface of the perceptual roughness
// `roughness`; `otherwise` (the environment's) where none reaches, and what their weights leave of it.
fn probe_radiance(p: LitPoint, reflected: vec3f, roughness: f32, otherwise: vec3f) -> vec3f {
    return otherwise;
}

// The irradiance over pi the volumes about `p` hold; `otherwise` where none reaches, and what their weights leave of it.
fn volume_irradiance(p: LitPoint, otherwise: vec3f) -> vec3f {
    return otherwise;
}
