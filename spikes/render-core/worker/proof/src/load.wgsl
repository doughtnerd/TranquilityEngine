// The worker proof's picture, and its GPU load (spikes/render-core/worker/README.md).
//
// One triangle over the whole target, drawn `draws` times a frame by the pass; every fragment of every draw runs
// `iterations` steps of arithmetic whose result reaches the colour, so the cost of a frame is
// draws x iterations x pixels and no compiler can fold it away.
//
// What is on screen, for a person to judge:
// - a white bar that crosses the picture once every four seconds at a constant speed: uneven frame intervals show as
//   a bar that hesitates and jumps, tearing as a bar broken along a horizontal line;
// - the stamp, a 64 x 64 block in the top left corner whose colour is the frame id the page asked for
//   (red: bits 0 to 7, green: bits 8 to 15, blue: red xor green xor 0x5a, a check), which the page reads back.

struct Frame {
    // The id the page stamped on the frame it asked for.
    stamp: u32,
    // Steps of the load in one draw's fragment.
    iterations: u32,
    // The target's size in pixels.
    size: vec2f,
    // Seconds, wrapped every 4096.
    time: f32,
    pad0: f32,
    pad1: f32,
    pad2: f32,
}

@group(0) @binding(0) var<uniform> frame: Frame;

@vertex
fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    let corner = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    return vec4f(corner * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fragment(@builtin(position) at: vec4f) -> @location(0) vec4f {
    var v = fract(at.xy / frame.size + vec2f(frame.time * 0.013, 0.37));
    var acc = 0.0;
    for (var i = 0u; i < frame.iterations; i++) {
        v = fract(v * vec2f(1.6180339, 2.2360679) + vec2f(acc * 0.5, f32(i) * 0.0001) + 0.1234);
        acc += sin(v.x * 6.2831853) * cos(v.y * 6.2831853);
    }
    let grain = acc / f32(max(frame.iterations, 1u));

    if (at.x < 64.0 && at.y < 64.0) {
        let red = frame.stamp & 0xffu;
        let green = (frame.stamp >> 8u) & 0xffu;
        let blue = red ^ green ^ 0x5au;
        return vec4f(f32(red) / 255.0, f32(green) / 255.0, f32(blue) / 255.0, 1.0);
    }

    let bar = fract(frame.time * 0.25) * frame.size.x;
    let width = max(frame.size.x * 0.012, 8.0);
    if (at.x >= bar && at.x < bar + width) {
        return vec4f(1.0, 1.0, 1.0, 1.0);
    }
    // a still grid behind the bar, so its motion has something to be read against
    let cell = frame.size.x / 16.0;
    let rule = step(fract(at.x / cell), 2.0 / cell);
    let shade = 0.10 + 0.05 * grain + 0.08 * rule;
    return vec4f(shade * 0.8, shade, shade * 1.3, 1.0);
}
