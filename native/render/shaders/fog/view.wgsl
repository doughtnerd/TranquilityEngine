// What the fog's kernels are told of a view (CM4, task D12a; `render-core/src/passes/froxels/look.rs` writes it), and
// where a froxel is in it. It takes the place `geometry.wgsl` has for a drawn surface: the lighting's chunks read
// `view.view` and `view.eye` and call `view_depth`.
//
// A VIEW'S GRID is a box of the frame's volumes, `grid.xyz` froxels from `(grid.w, 0, 0)`: the views of one picture stand
// side by side in them, since they read them through one lighting group. Column (x, y) is the square of `slicing.w` pixels
// from the view's top left corner, y down, as a fragment's position is.
#include <fog/grid>

struct View {
    // The world (origin-relative) to the view; left-handed, +Z forward. And the view to the world.
    view: mat4x4f,
    world: mat4x4f,
    // This frame's view space to the clip space of the frame before, of what stood still; the view depth there is
    // `dot(clip, previous_depth)`.
    to_previous: mat4x4f,
    previous_depth: vec4f,
    // xyz: the camera; w: 1 for an orthographic view.
    eye: vec4f,
    // A pixel's place from the view's corner to its x and y: `pixel * place.xy + place.zw`, a metre away in a perspective
    // view and as it is in an orthographic one.
    place: vec4f,
    // xyz: the grid's columns, rows and slices; w: its first column in the volumes.
    grid: vec4u,
    // xyz: `fog/grid.wgsl`'s; w: the pixels a froxel covers each way.
    slicing: vec4f,
    // The view's rectangle in its target, pixels from the top left: x, y, width, height.
    rect: vec4f,
    // Where a froxel reads the fog in its slice: x how many points, spread evenly; y where the first is, as a share of
    // their distance; z 1 for another place in every froxel; w 1 where it is lit at the point, 0 in its middle.
    points: vec4f,
    // xy: where in its column (a share of its square). z: 1 where the frame before's fog is this view's. w: the share of
    // it that is kept.
    turn: vec4f,
    // The height fog: x its density (extinction a metre), y the height it is whole up to, z how fast it thins above;
    // w how much noise moves it, 0 to 1.
    height: vec4f,
    // The noise a point meets: `position * noise.w + noise.xyz`.
    noise: vec4f,
    // rgb: how much of the light it meets the fog scatters, linear; w: how forward (Henyey and Greenstein's g).
    albedo: vec4f,
    // Places in `media`: x of the first volume, z of the first particle, w of the first tile's list. y: how many volumes.
    media: vec4u,
    // x: the share of the ambient light the fog scatters. y: 1 where the frame has particles. z: at how many places a
    // froxel that the frame before did not have is lit, `misses.length` at most. w: the slices in a row of the many
    // lights' volume of this view, below 0 where its froxels are two of these wide; 0: it has none, and every light is met
    // here.
    ambient: vec4f,
    // Those places: xy in its column and z in its slice, a share each.
    misses: array<vec4f, 4>,
}

@group(0) @binding(0) var<uniform> view: View;

// As `geometry.wgsl`'s: a light's shadow falls on the fog, and every layer's lights light it.
const LIT_RECEIVES_SHADOWS: u32 = 1u;
const LIT_LAYERS_ALL: u32 = 0xffffffffu;

fn view_depth(view_matrix: mat4x4f, world_position: vec3f) -> f32 {
    return (view_matrix * vec4f(world_position, 1.0)).z;
}

// The way a point of `froxel`'s column (in froxels, a share of them too) lies from the camera, in view space, for a
// metre of depth.
fn froxel_across(froxel: vec2f) -> vec2f {
    return froxel * view.slicing.w * view.place.xy + view.place.zw;
}

// The view-space place of `froxel`: columns, rows and slices from the view's corner, and shares of them.
fn froxel_place(froxel: vec3f) -> vec3f {
    let depth = froxel_depth(froxel.z, view.slicing);
    return vec3f(froxel_across(froxel.xy) * select(depth, 1.0, view.eye.w == 1.0), depth);
}

fn froxel_world(froxel: vec3f) -> vec3f {
    return (view.world * vec4f(froxel_place(froxel), 1.0)).xyz;
}

// The texel of the frame's volumes that is the view's froxel `at`.
fn froxel_texel(at: vec3u) -> vec3u {
    return vec3u(at.x + view.grid.w, at.yz);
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
