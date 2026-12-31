// The clouds over the frames (CM4, task D12b; `sky/march.wgsl`): each frame's march is a few places of a ray, moved from
// frame to frame, and the picture is their mean.
#include <sky/view>

@group(0) @binding(1) var linear_edge: sampler;
@group(0) @binding(2) var seen: texture_2d<f32>;
@group(0) @binding(3) var far: texture_2d<f32>;
@group(0) @binding(4) var before: texture_2d<f32>;
@group(0) @binding(8) var kept: texture_storage_2d<rgba16float, write>;

// The share a new march has of the picture (`cloudFrame.ts`' `CLOUD_HISTORY_BLEND`).
const NEW: f32 = 0.12;

// Where the frame before saw what stands `metres` along `ray`: a texel's place in the clouds' textures, x below 0 for
// nowhere. A cloud is a few kilometres away, and a camera that moves sees it move: taken for as far as the sky, its picture
// would slide over it and smear.
fn place_before(ray: vec3f, metres: f32) -> vec2f {
    let clip = view.to_previous * vec4f(view.eye.xyz + ray * metres, 1.0);
    if (clip.w <= 0.0) {
        return vec2f(-1.0);
    }
    let on = clip.xy / clip.w * vec2f(0.5, -0.5) + 0.5;
    if (any(on < vec2f(0.0)) || any(on > vec2f(1.0))) {
        return vec2f(-1.0);
    }
    return view.clouds.xy + on * view.clouds.zw;
}

fn resolved(at: vec2i) -> vec4f {
    let first = vec2i(view.clouds.xy);
    let last = first + vec2i(view.clouds.zw) - 1;
    let now = textureLoad(seen, at, 0);
    if (view.marched.y == 0.0) {
        return now;
    }
    // a cloud's edge goes on from the cloud, not from the sky beside it: the nearest of the texels around says how far
    var metres = 1e9;
    var least = now;
    var most = now;
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            let beside = clamp(at + vec2i(x, y), first, last);
            let light = textureLoad(seen, beside, 0);
            least = min(least, light);
            most = max(most, light);
            metres = min(metres, textureLoad(far, beside, 0).x);
        }
    }
    let was = place_before(ray_of((vec2f(at) + 0.5) * 2.0), metres);
    if (was.x < 0.0) {
        return now;
    }
    let inside = clamp(was, view.clouds.xy + 0.5, view.clouds.xy + view.clouds.zw - 0.5);
    let old = textureSampleLevel(before, linear_edge, inside / vec2f(textureDimensions(before)), 0.0);
    let slack = (most - least) * 0.25;
    return mix(clamp(old, least - slack, most + slack), now, NEW);
}

@compute @workgroup_size(8, 8)
fn cs_resolve(@builtin(global_invocation_id) id: vec3u) {
    if (f32(id.x) < view.clouds.z && f32(id.y) < view.clouds.w) {
        let at = vec2i(id.xy) + vec2i(view.clouds.xy);
        textureStore(kept, at, resolved(at));
    }
}
