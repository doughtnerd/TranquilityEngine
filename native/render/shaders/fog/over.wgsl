// The fog over the opaque surfaces and the sky (CM4, task D12b; ruling R165; `render-core/src/passes/fog/`): one triangle
// a view after everything that lights what it covers, blended over `scene_colour` as `light + colour * through`. The fog
// is the chunks' own (`lighting/fog.wgsl`, `lighting/volumes.wgsl`), which a blended surface calls for itself.
//
// From the back to the front: the distance fog (the sky has its own share of the World's fog in the place of it and of the
// height fog), the height fog and the volumes from where the froxels end, the froxels.
#include <lighting/group>
#include <lighting/ibl>
#include <lighting/clouds>
#include <lighting/captures>
#include <lighting/fog>
#include <lighting/volumes>

// `render-core/src/passes/fog/mod.rs` writes it. It takes the place `geometry.wgsl` has for a drawn surface: the
// lighting's chunks read `view.view` and `view.eye` and call `view_depth`.
struct View {
    // The world (origin-relative) to the view; left-handed, +Z forward. And the view to the world.
    view: mat4x4f,
    world: mat4x4f,
    // xyz: the camera; w: 1 for an orthographic view.
    eye: vec4f,
    // A pixel's place in the target to its x and y in the view: `pixel * place.xy + place.zw`, a metre away in a
    // perspective view and as it is in an orthographic one.
    place: vec4f,
    // The projection's two numbers that make a view depth of the depth buffer's. z: 1 where there is something behind
    // the World for the fog to cover (the sky, or a background), 0 where the picture is left clear; w: what the World's fog
    // is multiplied by there (a sky in physical units has a fog of its own units over it: ADR 0725).
    lens: vec4f,
    // xy: what the projection's depth gains with x and y, for a lens whose near plane is a mirror's; 0 for any other.
    // z: 1 for what a mirror shows, whose near plane is the mirror.
    bend: vec4f,
}

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var depth_map: texture_depth_2d;

// `geometry.wgsl`'s, which the lighting's chunks name.
const LIT_RECEIVES_SHADOWS: u32 = 1u;

fn view_depth(view_matrix: mat4x4f, world_position: vec3f) -> f32 {
    return (view_matrix * vec4f(world_position, 1.0)).z;
}

@vertex
fn fog_vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    let corner = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    return vec4f(corner * 2.0 - 1.0, 0.0, 1.0);
}

// The view depth of what the depth buffer has at `depth`, `across` from the view's middle.
fn depth_of(across: vec2f, depth: f32) -> f32 {
    let plain = depth - dot(view.bend.xy, across);
    return select(view.lens.y / (plain - view.lens.x), (plain - view.lens.y) / view.lens.x, view.eye.w == 1.0);
}

// The fog between the camera and what the depth buffer has at `pixel` (`depth`, 1 where it has nothing).
fn fog_at(pixel: vec2f, depth: f32) -> vec4f {
    let across = pixel * view.place.xy + view.place.zw;
    let forward = view.world[2].xyz;
    let flat = view.eye.w == 1.0;
    if (depth >= 1.0) {
        if (view.lens.z == 0.0) {
            return vec4f(0.0, 0.0, 0.0, 1.0);
        }
        // a point of the ray as far away as the sky's fog goes
        let deep = FOG_SKY_DISTANCE / select(sqrt(1.0 + dot(across, across)), 1.0, flat);
        let place = vec3f(across * select(deep, 1.0, flat), deep);
        let way = fog_way((view.world * vec4f(place, 1.0)).xyz, deep, view.eye.xyz, forward);
        let sky = sky_over(way) * vec4f(vec3f(view.lens.w), 1.0);
        return fog_before(froxels_before(pixel, deep), fog_before(volumes_over(way), sky));
    }
    let deep = depth_of(across, depth);
    let place = vec3f(across * select(deep, 1.0, flat), deep);
    let way = fog_way((view.world * vec4f(place, 1.0)).xyz, deep, view.eye.xyz, forward);
    let air = fog_before(volumes_over(way), fog_before(height_over(way), distance_over(way)));
    return fog_before(froxels_before(pixel, deep), air);
}

// The fog the view's picture has at `pixel`: all of it, or, for what a mirror shows, that from the mirror on. What is
// before the mirror is the fog of the picture the mirror is seen in: laid over this one there, it makes the fog of the
// whole way again.
fn fog_shown(pixel: vec2f, depth: f32) -> vec4f {
    let all = fog_at(pixel, depth);
    if (view.bend.z == 0.0 || depth_of(pixel * view.place.xy + view.place.zw, 0.0) <= 0.0) {
        return all;
    }
    let before = fog_at(pixel, 0.0);
    let through = max(before.w, 1e-3);
    return vec4f(max(all.rgb - before.rgb, vec3f(0.0)), min(all.w, before.w)) / through;
}

@fragment
fn fog(@builtin(position) at: vec4f) -> @location(0) vec4f {
    return fog_shown(at.xy, textureLoad(depth_map, vec2i(at.xy), 0));
}
