// The core frame's present (task D23; `render-core/src/passes/present.rs`): each camera's finish drawn over the
// canvas. One fullscreen triangle a camera, into that camera's viewport and scissor on the surface's texture; the
// fragment reads the finish at its own pixel, because the finish is the surface's size and each camera drew into its
// own rectangle of it. No sampler: a texel is read, never filtered.
//
// `finish` is `rgba8unorm` holding sRGB-encoded values (the tone map's encode). A surface of a plain format
// (`bgra8unorm`, `rgba8unorm`, `rgba16float`) takes them as they are (`fs_main`); a surface of an `-srgb` format would
// encode again on write, so `fs_decode` decodes first and the surface's write gives back the same values.

@group(0) @binding(0) var finish: texture_2d<f32>;

struct VertexOut {
    @builtin(position) position: vec4<f32>,
}

// The fullscreen triangle: vertices 0, 1, 2 at (-1, -1), (3, -1), (-1, 3) cover the viewport.
@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> VertexOut {
    let x = f32((index << 1u) & 2u);
    let y = f32(index & 2u);
    var out: VertexOut;
    out.position = vec4<f32>(x * 2.0 - 1.0, y * 2.0 - 1.0, 0.0, 1.0);
    return out;
}

fn finish_at(position: vec4<f32>) -> vec4<f32> {
    let size = vec2<i32>(textureDimensions(finish));
    let texel = clamp(vec2<i32>(floor(position.xy)), vec2<i32>(0), size - vec2<i32>(1));
    return textureLoad(finish, texel, 0);
}

// A surface is opaque (`render_device::SurfaceDesc`): alpha is written as 1.
@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4<f32> {
    return vec4<f32>(finish_at(in.position).rgb, 1.0);
}

// The sRGB transfer function's inverse (IEC 61966-2-1), per channel.
fn srgb_to_linear(c: vec3<f32>) -> vec3<f32> {
    let low = c / 12.92;
    let high = pow((c + vec3<f32>(0.055)) / 1.055, vec3<f32>(2.4));
    return select(high, low, c <= vec3<f32>(0.04045));
}

@fragment
fn fs_decode(in: VertexOut) -> @location(0) vec4<f32> {
    return vec4<f32>(srgb_to_linear(finish_at(in.position).rgb), 1.0);
}
