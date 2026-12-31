// The clouds' two noises (CM4, task D12b), made once a device: volumes that repeat, as `clouds/cloudShader.ts` has them in
// atlases of slices.
//
//   cs_shape    x Perlin noise billowed by Worley's, yzw Worley's in three octaves, 4, 8 and 16 cells across
//   cs_detail   xyz Worley's from 2, 4 and 8 cells across

@group(0) @binding(9) var volume: texture_storage_3d<rgba8unorm, write>;
// x: the first slice of a dispatch, for a frame makes a slab of the larger one.
@group(0) @binding(10) var<uniform> place: vec4u;

// Three numbers to three in 0 to 1, that look like chance (Hoskins, "Hash without Sine").
fn hash33(p: vec3f) -> vec3f {
    var q = fract(p * vec3f(0.1031, 0.1030, 0.0973));
    q += dot(q, q.yxz + 33.33);
    return fract((q.xxy + q.yxx) * q.zyx);
}

fn wrapped(cell: vec3f, period: f32) -> vec3f {
    return cell - period * floor(cell / period);
}

// 1 at a cell's point, falling to 0 a cell away from it.
fn worley(p: vec3f, cells: f32) -> f32 {
    let x = p * cells;
    let cell = floor(x);
    let inside = x - cell;
    var nearest = 1e9;
    for (var k = 0; k < 27; k++) {
        let next = vec3f(f32(k % 3), f32((k / 3) % 3), f32(k / 9)) - 1.0;
        let to = next + hash33(wrapped(cell + next, cells)) - inside;
        nearest = min(nearest, dot(to, to));
    }
    return 1.0 - clamp(sqrt(nearest), 0.0, 1.0);
}

fn worley_octaves(p: vec3f, cells: f32) -> f32 {
    return worley(p, cells) * 0.625 + worley(p, cells * 2.0) * 0.25 + worley(p, cells * 4.0) * 0.125;
}

fn slope(corner: vec3f, to: vec3f, period: f32) -> f32 {
    return dot(normalize(hash33(wrapped(corner, period)) * 2.0 - 1.0 + 1e-4), to);
}

fn perlin(p: vec3f, cells: f32) -> f32 {
    let x = p * cells;
    let i = floor(x);
    let f = x - i;
    let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    var rows: array<f32, 4>;
    for (var k = 0u; k < 4u; k++) {
        let row = vec3f(0.0, f32(k & 1u), f32(k >> 1u));
        let end = row + vec3f(1.0, 0.0, 0.0);
        rows[k] = mix(slope(i + row, f - row, cells), slope(i + end, f - end, cells), u.x);
    }
    return mix(mix(rows[0], rows[1], u.y), mix(rows[2], rows[3], u.y), u.z);
}

fn perlin_octaves(p: vec3f, cells: f32) -> f32 {
    let sum = perlin(p, cells) * 0.5 + perlin(p, cells * 2.0) * 0.25 + perlin(p, cells * 4.0) * 0.125;
    return clamp(sum / 0.875 * 0.5 + 0.5, 0.0, 1.0);
}

fn shape_at(p: vec3f) -> vec4f {
    let billows = worley_octaves(p, 4.0);
    let mist = perlin_octaves(p, 4.0);
    return vec4f(clamp(billows + mist * (1.0 - billows), 0.0, 1.0), billows, worley_octaves(p, 8.0), worley_octaves(p, 16.0));
}

@compute @workgroup_size(4, 4, 4)
fn cs_shape(@builtin(global_invocation_id) id: vec3u) {
    let at = vec3u(id.xy, id.z + place.x);
    textureStore(volume, at, shape_at((vec3f(at) + 0.5) / vec3f(textureDimensions(volume))));
}

@compute @workgroup_size(4, 4, 4)
fn cs_detail(@builtin(global_invocation_id) id: vec3u) {
    let at = vec3u(id.xy, id.z + place.x);
    let p = (vec3f(at) + 0.5) / vec3f(textureDimensions(volume));
    textureStore(volume, at, vec4f(worley_octaves(p, 2.0), worley_octaves(p, 4.0), worley_octaves(p, 8.0), 1.0));
}
