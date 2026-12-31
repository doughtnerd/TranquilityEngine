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
    let at = vec3f(column.x + f32(packed >> 8u), column.y, max(slice, 1.0) - 0.5) / size;
    let walked = textureSampleLevel(froxels, linear_clamp, at, 0.0);
    // before the first texel is the camera's side of the first slice: clear
    return mix(vec4f(0.0, 0.0, 0.0, 1.0), walked, min(slice, 1.0));
}

// `colour` at `p` behind the view's froxels.
fn froxel_fog(colour: vec3f, p: LitPoint) -> vec3f {
    let fog = froxels_before(p.frag.xy, view_depth(view.view, p.position));
    return colour * fog.a + fog.rgb;
}
