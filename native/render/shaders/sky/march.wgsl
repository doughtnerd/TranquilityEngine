// The clouds of a view (CM4, task D12b; `render-core/src/passes/sky/`), at half its size: Unreal's volumetric clouds draw
// a tracing pass and rebuild it over the frames (`VolumetricCloud.usf`, `VolumetricRenderTarget.usf`), as these do.
//
//   cs_march     seen: the light to the camera and what is let through; far: the metres to it
//   cs_resolve   kept: that, blended into what the frame before had where the cloud was
#include <sky/air>
#include <sky/look>
#include <sky/view>

@group(0) @binding(1) var<uniform> look: SkyLook;
#include <sky/clouds>
@group(0) @binding(8) var seen: texture_storage_2d<rgba16float, write>;
@group(0) @binding(9) var far: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8)
fn cs_march(@builtin(global_invocation_id) id: vec3u) {
    let part = view.clouds;
    if (f32(id.x) >= part.z || f32(id.y) >= part.w) {
        return;
    }
    let at = vec2f(id.xy) + part.xy;
    // interleaved gradient noise, moved on every frame (Jimenez 2014)
    let noise = fract(52.9829189 * fract(dot(vec2f(id.xy), vec2f(0.06711056, 0.00583715))));
    let ray = ray_of((at + 0.5) * 2.0);
    let met = march_clouds(view.eye.xyz, ray, look.cloud_steps.x, look.cloud_steps.y, fract(noise + view.marched.z));
    textureStore(seen, vec2u(at), vec4f(met.light, met.through));
    textureStore(far, vec2u(at), vec4f(met.metres, 0.0, 0.0, 0.0));
}
