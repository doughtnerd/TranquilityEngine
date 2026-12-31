// What becomes of a reflection probe's six faces before and beside the GGX prefilter, and of a probe volume's atlas (CM4,
// task D13b): what `render-core/src/passes/captures/` runs, outside the frame's graph.
//
//   cs_take       the first level of a source cube from a cube of any side (a baked probe's file)
//   cs_reduce     a level of a source cube from the level above it: the mean of four texels, of the light and of the alpha
//   cs_harmonics  a source cube's nine harmonics, of the light and of the alpha
//   cs_install    a level of a prefiltered cube into a cube of the array every pixel reads
//   cs_volume     a volume's atlas, rows of slices, into its slices of the 3D texture
//
// The prefilter itself is the environment's (`environment/filter.wgsl`): one for every cube. A cube's faces, their order and
// their layout are that file's too, and the harmonics `gpu/harmonics.rs`', whose twin `cs_harmonics` is.
//
// A texel's alpha is how much of it was drawn, and its light is multiplied by it already, as blending leaves it: both are
// averaged alike.

@group(0) @binding(0) var cube: texture_cube<f32>;
@group(0) @binding(1) var linear_sampler: sampler;
@group(0) @binding(2) var above: texture_2d_array<f32>;
@group(0) @binding(3) var into: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(4) var coefficients: texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var atlas: texture_2d<f32>;
@group(0) @binding(6) var volume: texture_storage_3d<rgba16float, write>;
// x: the slice the volume begins at; y: its probes along y.
@group(0) @binding(7) var<uniform> place: vec4u;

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

// The middle of texel `at` of a face of `side` texels, -1 to 1.
fn texel_place(at: vec2u, side: u32) -> vec2f {
    return (vec2f(at) + 0.5) * 2.0 / f32(side) - 1.0;
}

@compute @workgroup_size(8, 8)
fn cs_take(@builtin(global_invocation_id) id: vec3u) {
    let side = textureDimensions(into).x;
    if id.x >= side || id.y >= side {
        return;
    }
    let direction = face_direction(id.z, texel_place(id.xy, side));
    textureStore(into, id.xy, id.z, textureSampleLevel(cube, linear_sampler, direction, 0.0));
}

// The mean of the four texels of face `face` of `above` that texel `at` of the next level covers.
fn reduced(at: vec2u, face: u32) -> vec4f {
    let first = at * 2u;
    let sum = textureLoad(above, first, face, 0) + textureLoad(above, first + vec2u(1u, 0u), face, 0)
        + textureLoad(above, first + vec2u(0u, 1u), face, 0) + textureLoad(above, first + vec2u(1u, 1u), face, 0);
    return sum * 0.25;
}

@compute @workgroup_size(8, 8)
fn cs_reduce(@builtin(global_invocation_id) id: vec3u) {
    let side = textureDimensions(into).x;
    if id.x >= side || id.y >= side {
        return;
    }
    textureStore(into, id.xy, id.z, reduced(id.xy, id.z));
}

@compute @workgroup_size(8, 8)
fn cs_install(@builtin(global_invocation_id) id: vec3u) {
    let side = textureDimensions(above).x;
    if id.x >= side || id.y >= side {
        return;
    }
    textureStore(into, id.xy, id.z, textureLoad(above, id.xy, id.z, 0));
}

// A bright texel is held at this a channel (`gpu/harmonics.rs`' `LIGHT_MOST`): nine numbers cannot hold a small sun.
const LIGHT_MOST: f32 = 4096.0;

// What each function's coefficient is of the integral (`gpu/harmonics.rs`' `FOLDED`), times pi.
const FOLDED: array<f32, 9> = array<f32, 9>(0.25, 0.5, 0.5, 0.5, 0.9375, 0.9375, 0.078125, 0.9375, 0.234375);

// The nine coefficients of the cube `above`, whose faces are its layers.
fn harmonics() -> array<vec4f, 9> {
    let side = textureDimensions(above).x;
    var sum = array<vec4f, 9>();
    var covered = 0.0;
    for (var face = 0u; face < 6u; face++) {
        for (var y = 0u; y < side; y++) {
            for (var x = 0u; x < side; x++) {
                let st = texel_place(vec2u(x, y), side);
                // a texel weighs what it covers of the sphere
                let near = inverseSqrt(1.0 + dot(st, st));
                let weight = near * near * near;
                let n = face_direction(face, st) * near;
                let light = clamp(textureLoad(above, vec2u(x, y), face, 0), vec4f(0.0), vec4f(LIGHT_MOST)) * weight;
                covered += weight;
                sum[0] += light;
                sum[1] += light * n.y;
                sum[2] += light * n.z;
                sum[3] += light * n.x;
                sum[4] += light * (n.x * n.y);
                sum[5] += light * (n.y * n.z);
                sum[6] += light * (3.0 * n.z * n.z - 1.0);
                sum[7] += light * (n.x * n.z);
                sum[8] += light * (n.x * n.x - n.y * n.y);
            }
        }
    }
    // the whole sphere, 4 pi, over pi
    let whole = 4.0 / covered;
    var folded = FOLDED;
    for (var k = 0u; k < 9u; k++) {
        sum[k] *= folded[k] * whole;
    }
    return sum;
}

@compute @workgroup_size(1)
fn cs_harmonics() {
    var nine = harmonics();
    for (var k = 0u; k < 9u; k++) {
        textureStore(coefficients, vec2u(k, 0u), nine[k]);
    }
}

// The texel of the atlas that probe texel `id` of the volume is: its slices stand one under another.
fn atlas_texel(id: vec3u) -> vec2u {
    return vec2u(id.x, id.y + id.z * place.y);
}

@compute @workgroup_size(8, 8, 4)
fn cs_volume(@builtin(global_invocation_id) id: vec3u) {
    let at = atlas_texel(id);
    let size = textureDimensions(atlas);
    if at.x >= size.x || at.y >= size.y || id.y >= place.y {
        return;
    }
    textureStore(volume, vec3u(id.xy, id.z + place.x), textureLoad(atlas, at, 0));
}
