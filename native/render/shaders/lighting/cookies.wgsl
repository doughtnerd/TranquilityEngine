// What a light shines through: its cookie, and its photometric profile (IES) (task D9b's chunk). Absent:
// `LIGHTING_COOKIES` and `LIGHTING_PROFILES` are clear, and a light without one has `Light.cookie`, `Light.profile` 0.
// The cookies' records are in `captures` (`lighting.captures.w` of them from `lighting.capture_first.w`), one a light.
//
// THE ATLAS (`passes/lighting/lights/atlas.rs` draws it): a square of the tier's side with every cookie's rectangle,
// `COOKIE_BORDER` texels of its own picture round it as its light goes on past its edge, and its own mips; under the
// square a row a profile, its samples in alpha, which the format does not encode. A cookie's texel is colour times
// alpha, in linear light.
//
// A COOKIE MULTIPLIES BOTH LOBES of its light and never the shadow. A spot's spans its cone, the cone's edge the
// picture's edge, and what is off it is dark; a sun's tiles its plane; a point light's is its whole sphere, octahedral;
// a rectangle shines its picture, which each lobe reads for itself (`area_form`, so `light_cookie` answers 1).
//
// WHICH LEVEL a pixel reads: that whose texel is the pixel's own footprint on the picture, worked out from the view and
// the surface's plane, not from derivatives, which a loop over a pixel's lights cannot take.
//
// WHAT IS NOT BABYLON'S PATH'S (ruling R107): a read keeps to the texels that were drawn at its level. A level's texel that the
// border does not fill whole is not drawn (it is a neighbour's too), and today's reads mix it in: a cookie far away had
// dark edges, one a tile where it repeats.

@group(3) @binding(15) var light_atlas: texture_2d_array<f32>;

// The `vec4u`s of a cookie light's record (`render_core`'s `lights/cookies.rs` writes them).
const COOKIE_RECORD: u32 = 4u;
// Texels round a rectangle, and samples a profile has.
const COOKIE_BORDER: f32 = 4.0;
const PROFILE_SAMPLES: f32 = 180.0;

struct Cookie {
    // Its rectangle in atlas texels: the corner, then the size.
    rect: vec4f,
    // The light's axes the picture lies along: u, v.
    right: vec3f,
    up: vec3f,
    // Its last level.
    last: f32,
    // A spot: x, half over the tangent of half its cone. A sun: repeats a metre, then the shift in repeats.
    lens: vec4f,
}

// Cookie `at` (`Light.cookie`, one more than its place).
fn cookie_at(at: u32) -> Cookie {
    let first = lighting.capture_first.w + (at - 1u) * COOKIE_RECORD;
    let right = bitcast<vec4f>(captures[first + 1u]);
    let up = bitcast<vec4f>(captures[first + 2u]);
    return Cookie(bitcast<vec4f>(captures[first]), right.xyz, up.xyz, right.w, bitcast<vec4f>(captures[first + 3u]));
}

// What `cookie` lets through at `uv` of it, 0 to 1, where a pixel or a lobe is `footprint` of its sides across.
fn cookie_texel(cookie: Cookie, uv: vec2f, footprint: f32) -> vec3f {
    let level = clamp(log2(max(footprint * max(cookie.rect.z, cookie.rect.w), 1e-6)), 0.0, cookie.last);
    // the texels drawn whole at the coarser of the two levels read
    let texel = exp2(ceil(level));
    let first = ceil((cookie.rect.xy - COOKIE_BORDER) / texel);
    let end = floor((cookie.rect.xy + cookie.rect.zw + COOKIE_BORDER) / texel);
    let at = clamp(cookie.rect.xy + uv * cookie.rect.zw, (first + 0.5) * texel, (end - 0.5) * texel);
    return textureSampleLevel(light_atlas, linear_clamp, at / vec2f(textureDimensions(light_atlas)), 0, level).rgb;
}

// How far `p` moves along its surface's plane for a pixel to the right, and for one down.
struct PixelSteps {
    right: vec3f,
    down: vec3f,
}

fn pixel_steps(p: LitPoint) -> PixelSteps {
    let m = view.view_projection;
    let clip = m * vec4f(p.position, 1.0);
    let ahead = vec3f(m[0].w, m[1].w, m[2].w);
    // how a pixel's place changes with the world's: these two and the plane are the step's three equations
    let scale = lighting.rect.zw * 0.5 / clip.w;
    let across = (vec3f(m[0].x, m[1].x, m[2].x) - ahead * (clip.x / clip.w)) * scale.x;
    let along = (vec3f(m[0].y, m[1].y, m[2].y) - ahead * (clip.y / clip.w)) * scale.y;
    let right = cross(along, p.geometric_normal);
    let down = cross(p.geometric_normal, across);
    // (a surface seen edge on has a step without end: the last level)
    let whole = max(abs(dot(across, right)), 1e-20);
    return PixelSteps(right / whole, down / whole);
}

// The colour `light`'s cookie lets through at `p`, for both its lobes: 1 with none.
fn light_cookie(p: LitPoint, light: Light, toward: Toward) -> vec3f {
    if (light.cookie == 0u || light.kind == LIGHT_AREA) {
        return vec3f(1.0);
    }
    let cookie = cookie_at(light.cookie);
    let steps = pixel_steps(p);
    if (light.kind == LIGHT_SUN) {
        // tiled: its size is of the unwrapped place, so the seam has no level of its own
        let uv = vec2f(dot(p.position, cookie.right), dot(p.position, cookie.up)) * cookie.lens.xy + cookie.lens.zw;
        let x = vec2f(dot(steps.right, cookie.right), dot(steps.right, cookie.up)) * cookie.lens.xy;
        let y = vec2f(dot(steps.down, cookie.right), dot(steps.down, cookie.up)) * cookie.lens.xy;
        return cookie_texel(cookie, fract(uv), sqrt(max(dot(x, x), dot(y, y))));
    }
    let away = p.position - light.position;
    let across = vec2f(dot(away, cookie.right), dot(away, cookie.up));
    let ahead = dot(away, light.direction);
    if (light.kind == LIGHT_POINT) {
        // an octahedral square of side s has about 0.45 s texels a radian
        let turned = sqrt(max(dot(steps.right, steps.right), dot(steps.down, steps.down))) / toward.distance;
        return cookie_texel(cookie, octahedral(vec3f(across, ahead)), turned * 0.45);
    }
    if (ahead <= 0.0) {
        return vec3f(0.0);
    }
    let uv = 0.5 + across * (cookie.lens.x / ahead);
    if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) {
        return vec3f(0.0);
    }
    let on = across / ahead;
    let x = vec2f(dot(steps.right, cookie.right), dot(steps.right, cookie.up)) - on * dot(steps.right, light.direction);
    let y = vec2f(dot(steps.down, cookie.right), dot(steps.down, cookie.up)) - on * dot(steps.down, light.direction);
    return cookie_texel(cookie, uv, sqrt(max(dot(x, x), dot(y, y))) * abs(cookie.lens.x / ahead));
}

// The place in the octahedral square, 0 to 1, of a light's own direction (`octahedral.ts`' `octEncode`).
fn octahedral(direction: vec3f) -> vec2f {
    let size = abs(direction.x) + abs(direction.y) + abs(direction.z);
    if (size <= 0.0) {
        return vec2f(0.5);
    }
    var at = direction.xy / size;
    if (direction.z < 0.0) {
        at = (1.0 - abs(at.yx)) * select(vec2f(-1.0), vec2f(1.0), at >= vec2f(0.0));
    }
    return at * 0.5 + 0.5;
}

// What a lobe sees of the picture `at` of the rectangle of centre `c` and half axes `x` and `y`, all in the lobe's frame
// (Heitz and Hill 2016, section 6): the picture at the plane's nearest point to the pixel, blurred by how far that
// is. From in front, u goes right, which is the light's -X, and v up.
fn rectangle_cookie(at: u32, c: vec3f, x: vec3f, y: vec3f) -> vec3f {
    let u = -2.0 * x;
    let v = 2.0 * y;
    let corner = c + x - y;
    let n = cross(u, v);
    let squared = max(dot(n, n), 1e-30);
    let area = sqrt(squared);
    let height = dot(corner, n);
    let nearest = n * (height / squared) - corner;
    let uv = vec2f(dot(cross(nearest, v), n), dot(cross(u, nearest), n)) / squared;
    return cookie_texel(cookie_at(at), saturate(uv), abs(height) / (area * sqrt(area)));
}

// The share of its intensity that `light`'s profile sends along `toward`: 1 with none. A spot's alone, in the place of
// its cone: sample i is the intensity i + 0.5 degrees from its axis, straight back the last.
fn light_profile(light: Light, toward: Toward) -> f32 {
    if (light.profile == 0u || light.kind != LIGHT_SPOT) {
        return 1.0;
    }
    let turned = acos(clamp(-dot(light.direction, toward.direction), -1.0, 1.0)) / AREA_PI;
    let at = clamp(turned * PROFILE_SAMPLES - 0.5, 0.0, PROFILE_SAMPLES - 1.0);
    // the profiles' rows go up from the atlas's last
    let row = textureDimensions(light_atlas).y - light.profile;
    let first = u32(at);
    let below = textureLoad(light_atlas, vec2u(first, row), 0, 0).a;
    let above = textureLoad(light_atlas, vec2u(min(first + 1u, u32(PROFILE_SAMPLES) - 1u), row), 0, 0).a;
    return mix(below, above, fract(at));
}
