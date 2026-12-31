// What the virtual shadow maps let through of a view's sun and of its sixteen lights, from the two textures the
// projection kernel writes (`vsm.mask`, `vsm.local_mask`; `render/vsm/project.ts`) into one or two layers of
// `screen_light`, which the lit passes have bound already (CM4, task D8b3b; `render-core/src/passes/virtual_shadows/masks.rs`
// says how; `lighting/pages.wgsl` reads it back).
//
// A CHANNEL OF A LAYER is a whole number up to 2047, which half a float holds exactly: 4 bits of an even slot's light, 4 of
// the odd slot's after it, and 3 of the sun's 12. Every bit set: all of the light.

@group(0) @binding(0) var sun_mask: texture_2d<f32>;
@group(0) @binding(1) var local_mask: texture_2d<u32>;

struct Layers {
    // The sun's twelve bits, and the lights of slots 0 to 7.
    @location(0) first: vec4f,
    // The lights of slots 8 to 15.
    @location(1) second: vec4f,
}

@vertex
fn vertex_screen(@builtin(vertex_index) corner: u32) -> @builtin(position) vec4f {
    return vec4f(f32(corner & 1u) * 4.0 - 1.0, f32(corner >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

const CHANNELS: vec4u = vec4u(0u, 1u, 2u, 3u);

// The first layer's texel of the sun's share `sun` and of the eight lights' bits `lights`.
fn first_layer(sun: f32, lights: u32) -> vec4f {
    let bits = u32(clamp(sun, 0.0, 1.0) * 4095.0 + 0.5);
    let shares = (vec4u(bits) >> (CHANNELS * 3u)) & vec4u(7u);
    return vec4f(((vec4u(lights) >> (CHANNELS * 8u)) & vec4u(255u)) | (shares << vec4u(8u)));
}

fn second_layer(lights: u32) -> vec4f {
    return vec4f(((vec4u(lights) >> (CHANNELS * 8u)) & vec4u(255u)) | vec4u(0x700u));
}

@fragment
fn fragment_first(@builtin(position) at: vec4f) -> @location(0) vec4f {
    let pixel = vec2i(at.xy);
    return first_layer(textureLoad(sun_mask, pixel, 0).x, textureLoad(local_mask, pixel, 0).x);
}

@fragment
fn fragment_both(@builtin(position) at: vec4f) -> Layers {
    let pixel = vec2i(at.xy);
    let lights = textureLoad(local_mask, pixel, 0);
    return Layers(first_layer(textureLoad(sun_mask, pixel, 0).x, lights.x), second_layer(lights.y));
}
