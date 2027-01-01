// Lays what the many lights' kernels made of a view into the two layers a lit surface reads (CM4, task D8c2;
// `render-core/src/passes/many_lights/resolve.rs`). The kernels write a view's own textures, from its corner; the lit
// passes read a target set's, in the pixels they draw.
//
//   diffuse    rgb: the light on the pixel, no surface colour in it; a: 1 more than the share of the lights that reaches
//              it, 0 where the pass lit no surface
//   specular   rgb: the highlights; a: of the froxels' volume, whose slices stand side by side from the view's corner, 1
//              more than the share of the lights that reaches the froxel, 0 where there is none
struct View {
    // The view's corner in its target, pixels, and its size.
    rect: vec4i,
    // The volume's texels; 0: there is no volume.
    volume: vec2i,
    // The depth the sky begins at.
    far: f32,
    unused: f32,
}

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var lit_diffuse: texture_2d<f32>;
@group(0) @binding(2) var lit_specular: texture_2d<f32>;
@group(0) @binding(3) var lit_volume: texture_2d<f32>;
@group(0) @binding(4) var view_depths: texture_2d<f32>;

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
    var layers = Layers(vec4f(0.0), vec4f(0.0));
    let depth = textureLoad(view_depths, pixel, 0).x;
    // (`depthChain.ts`' `mlIsSky`)
    if (depth > 0.0 && depth < view.far * 0.9999) {
        let diffuse = textureLoad(lit_diffuse, at, 0);
        layers.diffuse = vec4f(diffuse.rgb, 1.0 + clamp(diffuse.a, 0.0, 1.0));
        layers.specular = vec4f(textureLoad(lit_specular, at, 0).rgb, 0.0);
    }
    if (all(at < view.volume)) {
        layers.specular.a = 1.0 + clamp(textureLoad(lit_volume, at, 0).a, 0.0, 1.0);
    }
    return layers;
}
