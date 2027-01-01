// Lays what global illumination's kernels gathered for a view into the two layers a lit surface reads (CM4, task D8c3;
// `render-core/src/passes/global_illumination/lay.rs`). The kernels write a view's own textures, from its corner; the lit
// passes read a target set's, in the pixels they draw.
//
//   diffuse    rgb: the irradiance over pi on the pixel's surface; a: 1, and 0 where nothing was gathered
//   specular   rgb: the light the surface mirrors, before what it makes of it; a: the same
struct View {
    // The view's corner in its target, pixels, and its size.
    rect: vec4i,
    // The depth the sky begins at.
    far: f32,
    unused_a: f32,
    unused_b: f32,
    unused_c: f32,
}

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var gathered_diffuse: texture_2d<f32>;
@group(0) @binding(2) var gathered_specular: texture_2d<f32>;
@group(0) @binding(3) var view_depths: texture_2d<f32>;

@vertex
fn vertex_screen(@builtin(vertex_index) corner: u32) -> @builtin(position) vec4f {
    return vec4f(f32(corner & 1u) * 4.0 - 1.0, f32(corner >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

struct Layers {
    @location(0) diffuse: vec4f,
    @location(1) specular: vec4f,
}

@fragment
fn fragment_layers(@builtin(position) place: vec4f) -> Layers {
    let pixel = vec2i(place.xy);
    let at = pixel - view.rect.xy;
    let depth = textureLoad(view_depths, pixel, 0).x;
    // (the kernels' own rule of what is no surface)
    if (depth <= 0.0 || depth >= view.far * 0.9999) {
        return Layers(vec4f(0.0), vec4f(0.0));
    }
    return Layers(
        vec4f(textureLoad(gathered_diffuse, at, 0).rgb, 1.0),
        vec4f(textureLoad(gathered_specular, at, 0).rgb, 1.0),
    );
}
