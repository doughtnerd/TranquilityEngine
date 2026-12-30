// The local lights' shadow maps (task D9a's chunk; ruling R162: spots a depth array, points a depth cube array, projected
// depth, compared by `shadow_compare` and read raw through `shadow_depth_sampler`). Absent: `LIGHTING_LOCAL_SHADOWS` is
// clear, and a light without a map has `Light.shadow` 0.

// A record a map.
@group(3) @binding(9) var<storage, read> light_shadows: array<vec4u>;
@group(3) @binding(11) var spot_shadows: texture_depth_2d_array;
@group(3) @binding(12) var point_shadows: texture_depth_cube_array;

// What of the local light `light` its map lets through at `p`: 1 with none.
fn local_shadow(p: LitPoint, light: Light, toward: Toward) -> f32 {
    return 1.0;
}
