// The procedural sky as the environment's cube (CM4, task D12b): a face at a time, then its levels, which the environment's
// filter reads (`environment/filter.wgsl`), and the texels its harmonics are summed over (`gpu/harmonics.rs`). A cube's
// faces, their order and their layout are the filter's.
#include <sky/air>
#include <sky/look>

@group(0) @binding(0) var<uniform> look: SkyLook;
@group(0) @binding(1) var linear_edge: sampler;
@group(0) @binding(4) var around: texture_2d<f32>;
#include <sky/clouds>
@group(0) @binding(8) var faces: texture_storage_2d_array<rgba16float, write>;
// x: the first face of a dispatch.
@group(0) @binding(10) var<uniform> place: vec4u;
@group(0) @binding(11) var moon_image: texture_2d<f32>;
@group(0) @binding(12) var milky_way_image: texture_2d<f32>;
#include <sky/radiance>
#include <fog/height>

// The direction face `face` shows at `st`, right and down from its middle: not a unit vector, the face is one away.
fn face_direction(face: u32, st: vec2f) -> vec3f {
    switch face {
        case 0u: { return vec3f(1.0, -st.y, -st.x); }
        case 1u: { return vec3f(-1.0, -st.y, st.x); }
        case 2u: { return vec3f(st.x, 1.0, st.y); }
        case 3u: { return vec3f(st.x, -1.0, -st.y); }
        case 4u: { return vec3f(st.x, -st.y, 1.0); }
        default: { return vec3f(-st.x, -st.y, -1.0); }
    }
}

const FOG_SKY_DISTANCE: f32 = 20000.0;

// The sky from `direction` as it lights a scene: no disc and no star, the World's fog over it. The ground under the horizon
// keeps clear of the fog: it lights surfaces from below as the ground beside them would (ADR 0705).
fn baked_sky(direction: vec3f, texel: f32) -> vec3f {
    var clouds = vec4f(0.0, 0.0, 0.0, 1.0);
    let marched = look.cloud_steps.x > 0.0;
    if (marched) {
        let met = march_clouds(vec3f(0.0, -look.cloud_sun.w, 0.0), direction, look.cloud_steps.x, look.cloud_steps.y, 0.5);
        clouds = vec4f(met.light, met.through);
    }
    let light = sky_from(direction, texel, false, clouds, marched);
    let over = smoothstep(-0.03, 0.0, direction.y);
    let faded = mix(light, look.edge.rgb, edge_share(direction) * over);
    var covered = look.fog.w;
    if (look.fog_height.w > 0.5) {
        covered *= 1.0 - exp(-height_optical(look.fog_height.xyz, 0.0, direction.y * FOG_SKY_DISTANCE, FOG_SKY_DISTANCE));
    }
    return mix(faded, look.fog.rgb, covered * over);
}

@compute @workgroup_size(8, 8)
fn cs_face(@builtin(global_invocation_id) id: vec3u) {
    let side = textureDimensions(faces).x;
    if (id.x >= side || id.y >= side) {
        return;
    }
    let face = id.z + place.x;
    let st = (vec2f(id.xy) + 0.5) * 2.0 / f32(side) - 1.0;
    let light = baked_sky(normalize(face_direction(face, st)), 2.0 / f32(side));
    textureStore(faces, id.xy, face, vec4f(light, 1.0));
}
