// The fog's other two kernels (CM4, task D12a): what a froxel remembers, and the walk from the camera through each column.
//
//   remember   the frame's scattering blended into that of the frames before
//   walk       rgb: the light scattered to the camera up to the far side of a slice; a: what is let through that far
#include <fog/view>

@group(1) @binding(0) var fog: texture_3d<f32>;
@group(1) @binding(1) var before: texture_3d<f32>;
@group(1) @binding(2) var linear_clamp: sampler;
@group(2) @binding(0) var made: texture_storage_3d<rgba16float, write>;

fn scattered_at(at: vec3i) -> vec4f {
    let inside = clamp(at, vec3i(0), vec3i(view.grid.xyz) - 1);
    return textureLoad(fog, froxel_texel(vec3u(inside)), 0);
}

// Where in the frame before's grid (columns, rows, slices, and shares of them) the middle of froxel `at` was; -1 where
// that was out of sight.
fn place_before(at: vec3u) -> vec3f {
    let clip = view.to_previous * vec4f(froxel_place(vec3f(at) + 0.5), 1.0);
    if (clip.w <= 0.0) {
        return vec3f(-1.0);
    }
    let across = clip.xy / clip.w * vec2f(0.5, -0.5) + 0.5;
    let slice = froxel_slice(dot(clip, view.previous_depth), view.slicing);
    if (any(across < vec2f(0.0)) || any(across > vec2f(1.0)) || slice < 0.0 || slice > f32(view.grid.z)) {
        return vec3f(-1.0);
    }
    return vec3f(across * view.rect.zw / view.slicing.w, slice);
}

// Froxel `at`, with what it was: the frame before's fog there (`Unreal`'s share of it, 0.9), held between the least and
// the most of the froxel and its six neighbours now, so that a light put out leaves no trail.
fn remembered(at: vec3u) -> vec4f {
    let now = scattered_at(vec3i(at));
    if (view.turn.z == 0.0) {
        return now;
    }
    let place = place_before(at);
    if (place.x < 0.0) {
        return now;
    }
    var least = now;
    var most = now;
    for (var axis = 0; axis < 3; axis++) {
        for (var side = -1; side <= 1; side += 2) {
            let step = vec3i(select(0, side, axis == 0), select(0, side, axis == 1), select(0, side, axis == 2));
            let beside = scattered_at(vec3i(at) + step);
            least = min(least, beside);
            most = max(most, beside);
        }
    }
    // the filter reads no other view's froxels
    let inside = clamp(place, vec3f(0.5), vec3f(view.grid.xyz) - 0.5) + vec3f(f32(view.grid.w), 0.0, 0.0);
    let was = textureSampleLevel(before, linear_clamp, inside / vec3f(textureDimensions(before)), 0.0);
    return mix(now, clamp(was, least, most), view.turn.w);
}

@compute @workgroup_size(4, 4, 4)
fn remember(@builtin(global_invocation_id) at: vec3u) {
    if (all(at < view.grid.xyz)) {
        textureStore(made, froxel_texel(at), remembered(at));
    }
}

// `walked` (the light so far, and what is let through) and then `metres` of the medium `here`: the light it scatters is
// dimmed by the medium it is scattered in (Hillaire 2015, "Physically Based and Unified Volumetric Rendering in
// Frostbite", its energy-conserving integral), so a thick slice gives no more light than it takes.
fn walked_on(walked: vec4f, here: vec4f, metres: f32) -> vec4f {
    let through = exp(-here.w * metres);
    let share = select(metres, (1.0 - through) / max(here.w, 1e-6), here.w > 1e-6);
    return vec4f(walked.rgb + here.rgb * (share * walked.w), walked.w * through);
}

@compute @workgroup_size(8, 8)
fn walk(@builtin(global_invocation_id) at: vec3u) {
    if (any(at.xy >= view.grid.xy)) {
        return;
    }
    // the metres of a column's middle a metre of depth is
    let across = froxel_across(vec2f(at.xy) + 0.5);
    let slant = select(sqrt(1.0 + dot(across, across)), 1.0, view.eye.w == 1.0);
    var walked = vec4f(0.0, 0.0, 0.0, 1.0);
    var depth = froxel_depth(0.0, view.slicing);
    for (var slice = 0u; slice < view.grid.z; slice++) {
        let end = froxel_depth(f32(slice) + 1.0, view.slicing);
        walked = walked_on(walked, scattered_at(vec3i(vec3u(at.xy, slice))), (end - depth) * slant);
        depth = end;
        textureStore(made, froxel_texel(vec3u(at.xy, slice)), walked);
    }
}
