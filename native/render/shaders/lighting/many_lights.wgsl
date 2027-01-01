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
    // The texels of the volume as it is laid here; 0: there is no volume.
    volume: vec2i,
    // The depth the sky begins at.
    far: f32,
    unused: f32,
    // The columns and rows of a slice of the volume, and of one as it is laid: as many, or half.
    froxels: vec4i,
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

// The share of the lights that reaches the froxel laid at `at`: the mean of the volume's that stand there.
fn reaches(at: vec2i) -> f32 {
    let whole = view.froxels.xy;
    let laid = view.froxels.zw;
    let step = select(vec2i(1), vec2i(2), whole > laid);
    let slice = at / laid * whole;
    let first = at % laid * step;
    var sum = 0.0;
    for (var i = 0; i < 4; i++) {
        let beside = min(first + vec2i(i & 1, i >> 1u) * (step - 1), whole - 1);
        sum += textureLoad(lit_volume, slice + beside, 0).a;
    }
    return sum * 0.25;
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
        layers.specular.a = 1.0 + clamp(reaches(at), 0.0, 1.0);
    }
    return layers;
}
