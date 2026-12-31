// The clouds' shadow on the World (CM4, task D12b): what they let through of the sun to each place of the ground about the
// camera, which `lighting/clouds.wgsl` reads for a surface and for the fog.
#include <sky/air>
#include <sky/look>

@group(0) @binding(0) var<uniform> look: SkyLook;
#include <sky/clouds>
@group(0) @binding(8) var into: texture_storage_2d<rgba16float, write>;

struct Shade {
    // xy: the middle of the map, origin-relative x and z; z: its side, metres; w: the metres of a shell that count.
    map: vec4f,
}
@group(0) @binding(10) var<uniform> shade: Shade;

fn shade_at(uv: vec2f) -> f32 {
    return cloud_through(depth_over(shade.map.xy + (uv - 0.5) * shade.map.z, shade.map.w));
}

@compute @workgroup_size(8, 8)
fn cs_shade(@builtin(global_invocation_id) id: vec3u) {
    let size = textureDimensions(into);
    if (all(id.xy < size)) {
        textureStore(into, id.xy, vec4f(shade_at((vec2f(id.xy) + 0.5) / vec2f(size)), 0.0, 0.0, 1.0));
    }
}
