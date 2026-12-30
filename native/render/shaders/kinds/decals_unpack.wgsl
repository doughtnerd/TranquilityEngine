// What an opaque material does with the DBuffer's packed texel before it is lit (task D15a; ADR 0785 section 6.5): the
// body for `shaders/lighting/decals.wgsl`. Pure functions, no binding: the caller loads the texel with `textureLoad` from
// layer 0 of group 3's `screen_bits` (or its 1 by 1 neutral, 0xff000000, 0xffffffff, 0, 0xff000000, which leaves every
// value as it was) and hands it over with the surface. A surface that takes no decals, or is blended, does not call it.
//
// `src/engine/render/decalPacking.ts`' `DBUFFER_SOURCE`, function for function, and `babylon/decalSurface.ts`' mixes.
// Tests: `render-shader/tests/kernels_decals.rs`.

fn decal_decode(c: f32) -> f32 {
    if (c <= 0.04045) {
        return c / 12.92;
    }
    return pow((c + 0.055) / 1.055, 2.4);
}

fn decal_unbyte(word: u32, shift: u32) -> f32 {
    return f32((word >> shift) & 255u) / 255.0;
}

fn decal_oct(o: vec2f) -> vec3f {
    let z = 1.0 - abs(o.x) - abs(o.y);
    var xy = o;
    if (z < 0.0) {
        xy = (vec2f(1.0) - abs(o.yx)) * select(vec2f(1.0), vec2f(-1.0), o < vec2f(0.0));
    }
    return vec3f(xy, z) / sqrt(dot(xy, xy) + z * z);
}

// The decals' premultiplied albedo, linear, and the share of the surface's own left.
fn decal_albedo(word_0: u32) -> vec4f {
    return vec4f(decal_decode(decal_unbyte(word_0, 0u)), decal_decode(decal_unbyte(word_0, 8u)), decal_decode(decal_unbyte(word_0, 16u)), decal_unbyte(word_0, 24u));
}

// The product of the multiply decals' colours.
fn decal_tint(word_1: u32) -> vec3f {
    return vec3f(decal_unbyte(word_1, 0u), decal_unbyte(word_1, 8u), decal_unbyte(word_1, 16u));
}

// The decals' premultiplied world normal, and the share of the surface's own left.
fn decal_normal(word_1: u32, word_2: u32) -> vec4f {
    let left = decal_unbyte(word_1, 24u);
    let direction = decal_oct(vec2f(f32(word_2 & 65535u) / 65535.0 * 2.0 - 1.0, f32(word_2 >> 16u) / 65535.0 * 2.0 - 1.0));
    return vec4f(direction * (1.0 - left), left);
}

// The decals' premultiplied metal, occlusion and roughness, and the share of the surface's own left.
fn decal_mask(word_3: u32) -> vec4f {
    return vec4f(decal_unbyte(word_3, 0u), decal_unbyte(word_3, 8u), decal_unbyte(word_3, 16u), decal_unbyte(word_3, 24u));
}

// A surface the decals change: the base colour (before metal takes its share), the world normal, metal, occlusion and
// perceptual roughness.
struct DecalSurface {
    base_colour: vec3f,
    normal: vec3f,
    metal: f32,
    occlusion: f32,
    roughness: f32,
}

// `surface` with the decals of `texel` over it. A neutral texel answers the surface unchanged, its normal too.
fn decals_over(texel: vec4u, surface: DecalSurface) -> DecalSurface {
    let a = decal_albedo(texel.x);
    let n = decal_normal(texel.y, texel.z);
    let m = decal_mask(texel.w);
    var out: DecalSurface;
    out.base_colour = surface.base_colour * decal_tint(texel.y) * a.a + a.rgb;
    out.normal = surface.normal;
    if (n.a < 1.0) {
        out.normal = normalize(surface.normal * n.a + n.xyz);
    }
    out.metal = surface.metal * m.a + m.x;
    out.occlusion = surface.occlusion * m.a + m.y;
    out.roughness = surface.roughness * m.a + m.z;
    return out;
}
