// The light cookies' atlas (task D9b; `passes/lighting/lights/atlas.rs` says what is drawn when): a cookie's level 0 from
// its image, and each level after from the one above. `lights/cookieTexels.ts` is the rule; a cookie is a quad a level.
//
// THE IMAGE is as the texture table holds it: sRGB, straight alpha, its bottom row first, so v goes up. What is averaged is
// colour times alpha in linear light, read texel by texel: a filtered read would weigh a colour nobody sees.
//
// WHAT IS NOT `cookieTexels.ts`' (ruling R107): a sun's cookie repeats up and down as it does across where its image is made
// larger; and a point light's cube with more texels than its square takes as many reads as it has.

struct Cookie {
    // Its rectangle in atlas texels, the border not counted: the corner, then the size.
    rect: vec4i,
    // `render_abi::tables::cookie_projection`, its levels, the atlas's width and height.
    how: vec4u,
}

@group(0) @binding(0) var<uniform> cookies: array<Cookie, 64>;
// Level 0: the cookie's image. A level after: the atlas's level above, alone.
@group(0) @binding(1) var source: texture_2d<f32>;

const BORDER: i32 = 4;
const PROJECTS_POINT: u32 = 2u;
const PROJECTS_SUN: u32 = 3u;
const PROJECTS_AREA: u32 = 4u;
// The most reads a side of a texel's footprint: a box of so many covers an image sixteen times the rectangle.
const MOST_TAPS: f32 = 8.0;
const PI: f32 = 3.14159265358979;

struct Quad {
    @builtin(position) position: vec4f,
    @location(0) @interpolate(flat) cookie: u32,
    @location(1) @interpolate(flat) level: u32,
}

// The texels of level `level` that lie wholly in a cookie's rectangle and border: the first, and one past the last.
fn drawn(rect: vec4i, level: u32) -> vec4i {
    let texel = exp2(f32(level));
    let start = ceil(vec2f(rect.xy - BORDER) / texel);
    let end = floor(vec2f(rect.xy + rect.zw + BORDER) / texel);
    return vec4i(vec2i(start), vec2i(end));
}

// Six vertices a level: a draw's first vertex says which.
@vertex
fn vs_cookie(@builtin(vertex_index) vertex: u32, @builtin(instance_index) at: u32) -> Quad {
    let level = vertex / 6u;
    let corner = array(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0))[vertex % 6u];
    let cookie = cookies[at];
    let texels = vec4f(drawn(cookie.rect, level));
    let place = mix(texels.xy, texels.zw, corner) / vec2f(max(cookie.how.zw >> vec2u(level), vec2u(1u)));
    return Quad(vec4f(place.x * 2.0 - 1.0, 1.0 - place.y * 2.0, 0.0, 1.0), at, level);
}

fn wrapped(at: vec2i, size: vec2i) -> vec2i {
    return ((at % size) + size) % size;
}

// The cookie's own texel that a texel of its slot repeats: a border goes on as the light does past the edge.
fn own_texel(at: vec2i, size: vec2i, projects: u32) -> vec2i {
    if (projects == PROJECTS_SUN) {
        return wrapped(at, size);
    }
    if (projects != PROJECTS_POINT) {
        return clamp(at, vec2i(0), size - 1);
    }
    // the octahedral fold: across a side the map goes on mirrored
    var own = at;
    if (own.x < 0 || own.x >= size.x) {
        own = vec2i(select(2 * size.x - 1 - own.x, -1 - own.x, own.x < 0), size.y - 1 - own.y);
    }
    if (own.y < 0 || own.y >= size.y) {
        own = vec2i(size.x - 1 - own.x, select(2 * size.y - 1 - own.y, -1 - own.y, own.y < 0));
    }
    return clamp(own, vec2i(0), size - 1);
}

// The image at `at` of its texels, bilinear between those of the box from `start` to before `end`, or round it (`wraps`, 1 an axis).
fn picture(at: vec2f, start: vec2i, end: vec2i, wraps: vec2i) -> vec3f {
    let first = floor(at - 0.5);
    let share = at - 0.5 - first;
    let size = end - start;
    var sum = vec3f(0.0);
    for (var corner = 0; corner < 4; corner++) {
        let step = vec2i(corner & 1, corner >> 1u);
        let texel = vec2i(first) + step;
        let inside = select(clamp(texel, start, end - 1), start + wrapped(texel - start, size), wraps == vec2i(1));
        let weights = select(1.0 - share, share, step == vec2i(1));
        let read = textureLoad(source, inside, 0);
        sum += read.rgb * (read.a * weights.x * weights.y);
    }
    return sum;
}

// The direction a place of the octahedral square stands for (`octahedral.ts`' `octDecode`).
fn way_of(at: vec2f) -> vec3f {
    let on = at * 2.0 - 1.0;
    let z = 1.0 - abs(on.x) - abs(on.y);
    if (z >= 0.0) {
        return normalize(vec3f(on, z));
    }
    return normalize(vec3f((1.0 - abs(on.yx)) * select(vec2f(-1.0), vec2f(1.0), on >= vec2f(0.0)), z));
}

// How an image holds a cube, by its shape: the columns and rows of its faces; 0: it is a panorama.
fn faces_of(size: vec2i) -> vec2i {
    if (size.x == 6 * size.y) {
        return vec2i(6, 1);
    }
    if (size.y == 6 * size.x) {
        return vec2i(1, 6);
    }
    if (3 * size.x == 4 * size.y) {
        return vec2i(4, 3);
    }
    if (4 * size.x == 3 * size.y) {
        return vec2i(3, 4);
    }
    return vec2i(0);
}

// Where face `face` (+X, -X, +Y, -Y, +Z, -Z) is in an image of `faces`, columns from the left and rows from the top.
fn face_place(face: i32, faces: vec2i) -> vec2i {
    if (faces.x == 6) {
        return vec2i(face, 0);
    }
    if (faces.x == 1) {
        return vec2i(0, face);
    }
    let cross = array(vec2i(2, 1), vec2i(0, 1), vec2i(1, 0), vec2i(1, 2), vec2i(1, 1), vec2i(3, 1));
    return select(cross[face], vec2i(1, 3), face == 5 && faces.x == 3);
}

// The cube or the panorama `size` texels large in the direction `way`.
fn around(way: vec3f, size: vec2i, faces: vec2i) -> vec3f {
    if (faces.x == 0) {
        // longitude about +Y from +Z in the middle, latitude up
        let on = vec2f(0.5 + atan2(way.x, way.z) / (2.0 * PI), 0.5 + asin(clamp(way.y, -1.0, 1.0)) / PI);
        return picture(on * vec2f(size), vec2i(0), size, vec2i(1, 0));
    }
    // the face, and where on it as seen from inside: across, and down
    let far = abs(way);
    var face: i32;
    var on: vec2f;
    var most: f32;
    if (far.x >= far.y && far.x >= far.z) {
        face = select(1, 0, way.x >= 0.0);
        on = vec2f(select(way.z, -way.z, way.x >= 0.0), -way.y);
        most = far.x;
    } else if (far.y >= far.z) {
        face = select(3, 2, way.y >= 0.0);
        on = vec2f(way.x, select(-way.z, way.z, way.y >= 0.0));
        most = far.y;
    } else {
        face = select(5, 4, way.z >= 0.0);
        on = vec2f(select(-way.x, way.x, way.z >= 0.0), -way.y);
        most = far.z;
    }
    on = on / max(most, 1e-9) * 0.5 + 0.5;
    // (a vertical cross has its back face upside down)
    on = select(on, 1.0 - on, face == 5 && faces.x == 3);
    let side = size / faces;
    let place = face_place(face, faces);
    let corner = vec2i(place.x, faces.y - 1 - place.y) * side;
    return picture(vec2f(corner) + vec2f(on.x, 1.0 - on.y) * vec2f(side), corner, corner + side, vec2i(0));
}

// Level 0 from the image.
@fragment
fn fs_picture(quad: Quad) -> @location(0) vec4f {
    let cookie = cookies[quad.cookie];
    let projects = cookie.how.x;
    let own = vec2f(own_texel(vec2i(quad.position.xy) - cookie.rect.xy, cookie.rect.zw, projects));
    let size = vec2i(textureDimensions(source));
    let rect = vec2f(cookie.rect.zw);
    let faces = faces_of(size);
    // the image's texels under one of the cookie's: a box of bilinear reads over them
    var under = vec2f(size) / rect;
    var least = 1.0;
    if (projects == PROJECTS_POINT) {
        // an octahedral square of side s holds about a cube of faces s / 2; the map bends across a texel
        under = select(vec2f(f32(size.x / max(faces.x, 1)) / (rect.x * 0.5)), vec2f(f32(size.y) / rect.y), faces.x == 0);
        least = 2.0;
    }
    let taps = clamp(ceil(under - 1e-4), vec2f(least), vec2f(MOST_TAPS));
    var sum = vec3f(0.0);
    for (var y = 0.5; y < taps.y; y += 1.0) {
        for (var x = 0.5; x < taps.x; x += 1.0) {
            let at = (own + vec2f(x, y) / taps) / rect;
            if (projects == PROJECTS_POINT) {
                sum += around(way_of(at), size, faces);
            } else {
                sum += picture(at * vec2f(size), vec2i(0), size, vec2i(i32(projects == PROJECTS_SUN)));
            }
        }
    }
    return vec4f(sum / (taps.x * taps.y), 1.0);
}

// A level from the one above: the mean of the four texels under it; a rectangle light's is a Gaussian's over the sixteen about
// them (1 3 3 1), whose level is the picture as a lobe that wide sees it.
@fragment
fn fs_level(quad: Quad) -> @location(0) vec4f {
    let cookie = cookies[quad.cookie];
    let first = vec2i(quad.position.xy) * 2;
    var sum = vec3f(0.0);
    if (cookie.how.x != PROJECTS_AREA) {
        for (var at = 0; at < 4; at++) {
            sum += textureLoad(source, first + vec2i(at & 1, at >> 1u), 0).rgb;
        }
        return vec4f(sum * 0.25, 1.0);
    }
    let held = drawn(cookie.rect, quad.level - 1u);
    for (var y = -1; y < 3; y++) {
        for (var x = -1; x < 3; x++) {
            let weights = select(vec2f(3.0), vec2f(1.0), (vec2i(x, y) < vec2i(0)) | (vec2i(x, y) > vec2i(1)));
            sum += textureLoad(source, clamp(first + vec2i(x, y), held.xy, held.zw - 1), 0).rgb * (weights.x * weights.y);
        }
    }
    return vec4f(sum / 64.0, 1.0);
}
