// The volumetric fog in front of a surface (task D12a's chunk). Absent: `LIGHTING_FROXELS` is clear. A view has it from
// the camera to `froxel_end()`, metres along the view's axis; whatever fog is beyond is an analytic one's, and lies
// behind it: it is laid over the colour first (`colour.wgsl`, step 12).
//
// `froxel_fog` is a blended surface's, which `colour.wgsl` calls (as `fog.wgsl`'s, an opaque variant does not).
// `froxels_before` is any pixel's: the fog pass over the opaque ones (task D12b, ruling R165) calls it with a pixel and
// the depth found there, and a pixel of the sky with a depth of any size.

#include <fog/grid>

// rgb: the light scattered to the camera up to a depth; a: what is let through that far. `shaders/fog/walk.wgsl` says
// where a slice's texel is; the grid of the view is a box of it (`shaders/fog/view.wgsl`).
@group(3) @binding(18) var froxels: texture_3d<f32>;

// The view depth its froxels end at; 0 where the view has none.
fn froxel_end() -> f32 {
    return select(0.0, lighting.froxels.z, (lighting.counts.x & LIGHTING_FROXELS) != 0u);
}

fn froxel_read(at: vec3f) -> vec4f {
    return textureSampleLevel(froxels, linear_clamp, at, 0.0);
}

// The fog between the camera and the view depth `depth` (metres along the view's axis) at `pixel`, a place in the view's
// target: rgb the light it scatters to the camera, a what it lets through. At the grid's end for all that is beyond.
fn froxels_before(pixel: vec2f, depth: f32) -> vec4f {
    if ((lighting.counts.x & LIGHTING_FROXELS) == 0u) {
        return vec4f(0.0, 0.0, 0.0, 1.0);
    }
    let size = vec3f(textureDimensions(froxels));
    // w: the grid's first column times 256, and the pixels a froxel covers
    let packed = u32(lighting.froxels.w);
    let covers = f32(packed & 255u);
    // half a texel inside the view's own box: the filter reads no other view's
    let last = max(ceil(lighting.rect.zw / covers), vec2f(1.0)) - 0.5;
    let column = clamp((pixel - lighting.rect.xy) / covers, vec2f(0.5), last);
    // a slice's texel holds the walk up to its far side
    let slice = clamp(froxel_slice(depth, lighting.froxels), 0.0, size.z);
    // Between the columns the fog is a smooth curve (a quadratic spline of the nearest three each way, in four reads): a
    // straight line from one to the next shows each as a square with a bright ridge (K134).
    let middle = floor(column) + 0.5;
    let off = column - middle;
    let before = 0.5 * (0.5 - off) * (0.5 - off);
    let after = 0.5 * (0.5 + off) * (0.5 + off);
    let half_own = 0.5 * (0.75 - off * off);
    let least = clamp(middle - before / (before + half_own), vec2f(0.5), last);
    let most = clamp(middle + after / (after + half_own), vec2f(0.5), last);
    let share = after + half_own;
    let deep = max(slice, 1.0) - 0.5;
    let first = f32(packed >> 8u);
    let upper = mix(froxel_read(vec3f(least.x + first, least.y, deep) / size), froxel_read(vec3f(most.x + first, least.y, deep) / size), share.x);
    let lower = mix(froxel_read(vec3f(least.x + first, most.y, deep) / size), froxel_read(vec3f(most.x + first, most.y, deep) / size), share.x);
    let walked = mix(upper, lower, share.y);
    // before the first texel is the camera's side of the first slice: clear
    return mix(vec4f(0.0, 0.0, 0.0, 1.0), walked, min(slice, 1.0));
}

// `colour` at `p` behind the view's froxels.
fn froxel_fog(colour: vec3f, p: LitPoint) -> vec3f {
    let fog = froxels_before(p.frag.xy, view_depth(view.view, p.position));
    return colour * fog.a + fog.rgb;
}
