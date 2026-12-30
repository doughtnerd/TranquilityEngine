// The DBuffer's resolve (task D15a; ADR 0785 section 6.4): two full-screen passes over what `decals_draw.wgsl` drew.
// `fragment_pack` packs the four planes into the one `rgba32uint` texel an opaque material reads before it is lit;
// `fragment_patch` writes the geometry pass's normal, reflectivity and albedo again with the decals in them, for the
// passes that read those targets. Two passes, where Babylon's resolve is one with four targets: those are 40 bytes a
// sample, and WebGPU promises 32.
//
// The packing is `src/engine/render/decalPacking.ts`' `DBUFFER_SOURCE`, function for function; the patch is
// `src/engine/render/babylon/decalBuffer.ts`' `resolveShader`. Tests: `render-shader/tests/kernels_decals.rs`.

struct DecalView {
    view_projection: mat4x4f,
    view: mat4x4f,
    inverse_view: mat4x4f,
    kind: vec4f,
}

@group(0) @binding(0) var<uniform> camera: DecalView;
@group(0) @binding(1) var plane_albedo: texture_2d<f32>;
@group(0) @binding(2) var plane_normal: texture_2d<f32>;
@group(0) @binding(3) var plane_mask: texture_2d<f32>;
@group(0) @binding(4) var plane_tint: texture_2d<f32>;
@group(0) @binding(5) var surface_normal: texture_2d<f32>;
@group(0) @binding(6) var surface_reflectivity: texture_2d<f32>;
@group(0) @binding(7) var surface_albedo: texture_2d<f32>;

@vertex
fn vertex_screen(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    let x = f32((index << 1u) & 2u);
    let y = f32(index & 2u);
    return vec4f(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
}

fn pack_encode(c: f32) -> f32 {
    let v = clamp(c, 0.0, 1.0);
    if (v <= 0.0031308) {
        return v * 12.92;
    }
    return 1.055 * pow(v, 1.0 / 2.4) - 0.055;
}

fn pack_byte(v: f32) -> u32 {
    return u32(floor(clamp(v, 0.0, 1.0) * 255.0 + 0.5));
}

fn pack_unorm16(v: f32) -> u32 {
    return u32(floor(clamp(v, 0.0, 1.0) * 65535.0 + 0.5));
}

fn pack_oct(n: vec3f) -> vec2f {
    let l1 = abs(n.x) + abs(n.y) + abs(n.z);
    if (!(l1 > 0.0)) {
        return vec2f(0.0);
    }
    let p = n.xy / l1;
    if (n.z >= 0.0) {
        return p;
    }
    let s = select(vec2f(1.0), vec2f(-1.0), p < vec2f(0.0));
    return (vec2f(1.0) - abs(p.yx)) * s;
}

// The premultiplied normal of `db1`: its rgb is the sum of `(n * 0.5 + 0.5) * share`, its alpha the share left.
fn plane_direction(d1: vec4f) -> vec3f {
    return d1.rgb * 2.0 - vec3f(1.0 - d1.a);
}

// The packed texel (`DBUFFER_PACK_WORDS`): the albedo's sRGB bytes and its weight; the tint and the normal's weight; the
// normal's direction; metal, occlusion, roughness and their weight.
fn pack_planes(d0: vec4f, d1: vec4f, d2: vec4f, d3: vec4f) -> vec4u {
    let albedo = pack_byte(pack_encode(d0.r)) | (pack_byte(pack_encode(d0.g)) << 8u) | (pack_byte(pack_encode(d0.b)) << 16u) | (pack_byte(d0.a) << 24u);
    let tint = pack_byte(d3.r) | (pack_byte(d3.g) << 8u) | (pack_byte(d3.b) << 16u) | (pack_byte(d1.a) << 24u);
    let mask = pack_byte(d2.r) | (pack_byte(d2.g) << 8u) | (pack_byte(d2.b) << 16u) | (pack_byte(d2.a) << 24u);
    let nd = plane_direction(d1);
    if (dot(nd, nd) <= 0.000000000001) {
        return vec4u(albedo, tint, 0u, mask);
    }
    let o = pack_oct(nd) * 0.5 + 0.5;
    return vec4u(albedo, tint, pack_unorm16(o.x) | (pack_unorm16(o.y) << 16u), mask);
}

@fragment
fn fragment_pack(@builtin(position) position: vec4f) -> @location(0) vec4u {
    let p = vec2i(position.xy);
    return pack_planes(textureLoad(plane_albedo, p, 0), textureLoad(plane_normal, p, 0), textureLoad(plane_mask, p, 0), textureLoad(plane_tint, p, 0));
}

// The view normal with the decals': `n`, its flags kept.
fn patch_normal(n: vec4f, d1: vec4f, view: mat4x4f) -> vec4f {
    if (d1.a < 0.999) {
        return vec4f(normalize(n.xyz * d1.a + (view * vec4f(plane_direction(d1), 0.0)).xyz), n.a);
    }
    return n;
}

// The F0 and the glossiness with the decals': a decal's F0 is 0.04 where it is not metal, its own albedo where it is.
fn patch_reflectivity(r: vec4f, d0: vec4f, d2: vec4f) -> vec4f {
    let covered = 1.0 - d2.a;
    let own = d0.rgb / max(1.0 - d0.a, 0.0001);
    let f0 = r.rgb * d2.a + vec3f(0.04) * max(covered - d2.r, 0.0) + own * d2.r;
    return vec4f(f0, clamp(r.a * d2.a + covered - d2.b, 0.0, 1.0));
}

fn patch_albedo(g: vec4f, d0: vec4f, d3: vec4f) -> vec4f {
    return vec4f(g.rgb * d3.rgb * d0.a + d0.rgb, g.a);
}

struct PatchOut {
    @location(0) normal: vec4f,
    @location(1) reflectivity: vec4f,
    @location(2) albedo: vec4f,
}

@fragment
fn fragment_patch(@builtin(position) position: vec4f) -> PatchOut {
    let p = vec2i(position.xy);
    let d0 = textureLoad(plane_albedo, p, 0);
    let d1 = textureLoad(plane_normal, p, 0);
    let d2 = textureLoad(plane_mask, p, 0);
    let d3 = textureLoad(plane_tint, p, 0);
    var out: PatchOut;
    out.normal = patch_normal(textureLoad(surface_normal, p, 0), d1, camera.view);
    out.reflectivity = patch_reflectivity(textureLoad(surface_reflectivity, p, 0), d0, d2);
    out.albedo = patch_albedo(textureLoad(surface_albedo, p, 0), d0, d3);
    return out;
}
