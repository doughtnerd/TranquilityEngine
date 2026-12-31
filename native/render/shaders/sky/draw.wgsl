// The sky behind the World (CM4, task D12b; `render-core/src/passes/sky/`): one triangle a view at the far plane, drawn
// where no surface is, after the colour pass and before whatever reflects or fogs the picture. Linear light: the tone map
// exposes it with the surfaces.
#include <lighting/group>
#include <lighting/ibl>
#include <lighting/clouds>
#include <lighting/captures>
#include <lighting/fog>
#include <lighting/volumes>
#include <sky/view>

// `geometry.wgsl`'s, which the lighting's chunks name.
const LIT_RECEIVES_SHADOWS: u32 = 1u;

fn view_depth(view_matrix: mat4x4f, world_position: vec3f) -> f32 {
    return (view_matrix * vec4f(world_position, 1.0)).z;
}

@vertex
fn sky_vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    let corner = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    // (the depth is 1 where nothing was drawn)
    return vec4f(corner * 2.0 - 1.0, 1.0, 1.0);
}

#ifdef SKYBOX
struct Skybox {
    // x: what the image's light is multiplied by. y: the level of the cube it is shown at.
    look: vec4f,
}
@group(0) @binding(1) var<uniform> skybox: Skybox;

// The environment's image, turned as its light is.
@fragment
fn sky(@builtin(position) at: vec4f) -> @location(0) vec4f {
    let direction = environment_direction(lighting.environment, ray_of(at.xy));
    return vec4f(textureSampleLevel(sky_cube, linear_clamp, direction, skybox.look.y).rgb * skybox.look.x, 1.0);
}
#else
#include <sky/air>
#include <sky/look>
@group(0) @binding(1) var<uniform> look: SkyLook;
@group(0) @binding(2) var linear_edge: sampler;
@group(0) @binding(3) var linear_repeat: sampler;
@group(0) @binding(4) var around: texture_2d<f32>;
// The marched clouds, at half the picture's size.
@group(0) @binding(5) var clouds_seen: texture_2d<f32>;
@group(0) @binding(6) var moon_image: texture_2d<f32>;
@group(0) @binding(7) var milky_way_image: texture_2d<f32>;
#include <sky/radiance>

fn clouds_at(pixel: vec2f) -> vec4f {
    if (view.marched.x == 0.0) {
        return vec4f(0.0, 0.0, 0.0, 1.0);
    }
    // half a texel inside the view's own part: the filter reads no other view's
    let part = view.clouds;
    let at = clamp(pixel * 0.5, part.xy + 0.5, part.xy + part.zw - 0.5);
    return textureSampleLevel(clouds_seen, linear_edge, at / vec2f(textureDimensions(clouds_seen)), 0.0);
}

@fragment
fn sky(@builtin(position) at: vec4f) -> @location(0) vec4f {
    let direction = ray_of(at.xy);
    let light = sky_from(direction, abs(view.place.x), view.marched.w == 0.0, clouds_at(at.xy), view.marched.x != 0.0);
    // the horizon goes over into the fog's colour, as the fog is lit
    let edge = look.edge.rgb * select(vec3f(1.0), fog_radiance(direction), look.out.w > 0.5);
    return vec4f(mix(light, edge, edge_share(direction)), 1.0);
}
#endif
