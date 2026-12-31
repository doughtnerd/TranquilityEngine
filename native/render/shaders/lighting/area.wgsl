// Area lights by linearly transformed cosines (task D9b's chunk): a rectangle, a disc and a tube, each integrated over
// its whole shape for the diffuse lobe and for the highlight. Only a light of the kind `LIGHT_AREA` comes here.
//
// THE SHAPES are `Light.areaShape`'s, `light.size` metres: a rectangle `x` wide along `tangent` and `y` high, a disc (an
// ellipse) of those axes, both shining from the side `direction` points to and from no other; a tube `x` long along
// `tangent` and `y` thick, shining all around, its ends flat.
//
// HOW FAR ONE REACHES. A light with a range is in the clusters its range meets and lets down to nothing at the range's
// end by glTF's window, from its centre, as a point light is (`distance_falloff` less its inverse square, which the
// integral has already). A light whose range is 0 HAS NO BOUND, as a point light's 0 has none: it is among the lights
// without end, which every pixel adds. No bound worked out from its size and its intensity would do: the highlight of a
// smooth surface shows the shape at its whole brightness from any distance (a sign in a wet street), so whatever the
// cut, it would be seen. What spares the work instead changes nothing: `area_toward` lets a light go before a table is
// read where the light is wholly behind the surface, and where the pixel is behind the light.
//
// THE METHOD (Heitz, Dupuy, Hill, Neubelt 2016; Heitz and Hill 2017 for the disc and the line): a lobe of the surface
// is a clamped cosine under a linear transform fitted to it, so the light's shape under the inverse transform is
// integrated against the cosine alone. The frame has the pixel at its origin, the normal along +Z and the way to the eye
// over +X. The tables are `render_shader::lighting::area_tables`', in level 2 of `lighting_luts`.
//
// WHAT IS NOT BABYLON'S (ruling R107), and what is not `render/lights/areaShapes.ts`' text, whose integrals these are:
// - a rectangle's edges and its horizon are integrated as they are, where Babylon has a polynomial of the angle and
//   Karis' stand-in for the clipped sphere;
// - each integral is written so that nothing nearly equal is taken from another: in 32 bits a light a few hundred times
//   its own size away came out some percent off, another percent at every pixel;
// - a surface seen exactly along its normal has a frame (Babylon's has none: not a number);
// - the highlight is at least as rough as the specular anti-aliasing says, as every other light's is: a bent smooth
//   surface under a small lamp glittered.

// `light.shape` (`render_abi::tables::area_shape`).
const AREA_RECTANGLE: u32 = 0u;
const AREA_DISC: u32 = 1u;
const AREA_TUBE: u32 = 2u;

// The level of `lighting_luts` the tables are (`render_shader::lighting::table::AREA`).
const AREA_TABLES_LEVEL: f32 = 2.0;

const AREA_PI: f32 = 3.14159265358979;

// What an area light's shape gives at a pixel.
struct AreaForm {
    // The form factor under each lobe, 0 to 1, times what the light's cookie lets through there.
    diffuse: vec3f,
    specular: vec3f,
    // LTC2's two terms: what F0 and F90 - F0 are weighed by.
    fresnel: vec2f,
}

// The highlight's row of the tables for the pixel: a pixel's lights share it, so it is read once.
struct AreaLobe {
    // The roughness and the cosine to the eye it was read at.
    at: vec2f,
    // The inverse transform (`area_transform`).
    inverse: vec4f,
    fresnel: vec2f,
}

var<private> area_lobe_held: AreaLobe = AreaLobe(vec2f(-1.0), vec4f(0.0), vec2f(0.0));

fn area_lobe(roughness: f32, n_dot_v: f32) -> AreaLobe {
    let at = vec2f(roughness, n_dot_v);
    if (any(area_lobe_held.at != at)) {
        // 64 texels a side, from the middle of the first to the middle of the last; the second table is beside the first
        let uv = (vec2f(roughness, sqrt(1.0 - n_dot_v)) * 63.0 + 0.5) / 128.0;
        area_lobe_held.at = at;
        area_lobe_held.inverse = textureSampleLevel(lighting_luts, linear_clamp, uv, AREA_TABLES_LEVEL);
        area_lobe_held.fresnel = textureSampleLevel(lighting_luts, linear_clamp, uv + vec2f(0.5, 0.0), AREA_TABLES_LEVEL).xy;
    }
    return area_lobe_held;
}

// How the area light `light` reaches `p`: the way to its centre, and the window of its range. 0 where nothing of the
// light is above the surface, or the surface is behind the light.
fn area_toward(p: LitPoint, light: Light) -> Toward {
    let offset = light.position - p.position;
    let squared = dot(offset, offset);
    let distance = max(sqrt(squared), 0.0000001);
    let direction = offset / distance;
    var attenuation = 1.0;
    if (light.range > 0.0) {
        let share = squared / (light.range * light.range);
        attenuation = saturate(1.0 - share * share);
        attenuation *= attenuation;
    }
    // the farthest any of it is from its centre
    var reach = length(light.size) * 0.5;
    if (light.shape == AREA_DISC) {
        reach = max(light.size.x, light.size.y) * 0.5;
    }
    let behind = light.shape != AREA_TUBE && dot(light.direction, offset) >= 0.0;
    if (behind || dot(p.normal, offset) <= -reach) {
        attenuation = 0.0;
    }
    return Toward(direction, distance, attenuation, directional_n_dot_l(p.normal, direction));
}

// `v` under the transform whose rows are (m.x, 0, m.z), (0, 1, 0) and (m.y, 0, m.w): what the first table's texel says
// of the lobe. (1, 0, 0, 1) is the diffuse lobe's.
fn area_transform(m: vec4f, v: vec3f) -> vec3f {
    return vec3f(m.x * v.x + m.z * v.z, v.y, m.y * v.x + m.w * v.z);
}

// The angle between two directions over its sine's length `s`: `s` is the length of their cross product, `c` their dot
// product, of any lengths. By its series where it is small, which is exact there and where a GPU's own `atan2` is not.
fn area_angle_over(s: f32, c: f32) -> f32 {
    let t = s / c;
    if (c > 0.0 && t < 0.25) {
        let u = t * t;
        return (1.0 + u * (-1.0 / 3.0 + u * (1.0 / 5.0 + u * (-1.0 / 7.0 + u * (1.0 / 9.0 - u / 11.0))))) / c;
    }
    return atan2(s, c) / max(s, 1e-30);
}

// The form factor of a sphere that has the vector form factor `f`, clipped by the horizon z = 0 (Snyder 1996; Lagarde and
// de Rousiers 2014, 4.7.2): `f`'s length is the square of the sine of its half angle.
fn area_above_horizon(f: vec3f) -> f32 {
    let size = length(f);
    if (size < 1e-20) {
        return 0.0;
    }
    let cosine = clamp(f.z / size, -1.0, 1.0);
    let squared = min(size, 0.9999);
    if (cosine * cosine > squared) {
        return squared * max(cosine, 0.0);
    }
    let sine = sqrt(1.0 - cosine * cosine);
    let x = sqrt(1.0 / squared - 1.0);
    let y = clamp(-x * cosine / sine, -1.0, 1.0);
    let across = sine * sqrt(1.0 - y * y);
    return max(((cosine * acos(y) - x * across) * squared + atan(across / x)) / AREA_PI, 0.0);
}

// The rectangle of centre `c` and half axes `x` and `y`, all three transformed.
fn area_rectangle(c: vec3f, x: vec3f, y: vec3f) -> f32 {
    let q0 = c - x - y;
    let q1 = c + x - y;
    let q2 = c + x + y;
    let q3 = c - x + y;
    // an edge's is its triangle's normal times the angle it spans over that normal's length; the normal is taken with the
    // edge itself, not between two far corners
    let n0 = cross(q0, 2.0 * x);
    let n1 = cross(q1, 2.0 * y);
    let n2 = cross(q2, -2.0 * x);
    let n3 = cross(q3, -2.0 * y);
    let sum = n0 * area_angle_over(length(n0), dot(q0, q1)) + n1 * area_angle_over(length(n1), dot(q1, q2))
        + n2 * area_angle_over(length(n2), dot(q2, q3)) + n3 * area_angle_over(length(n3), dot(q3, q0));
    return area_above_horizon(sum * (-0.5 / AREA_PI));
}

// The ellipse of centre `c` and half axes `x` and `y`, all three transformed (so it is an ellipse still, but its axes
// need not stand square). The cone from the pixel through it is an elliptic one: its axis and its two half angles are the
// eigenvectors and eigenvalues of its matrix.
fn area_disc(c: vec3f, x: vec3f, y: vec3f) -> f32 {
    var n = cross(x, y);
    let size = length(n);
    if (size < 1e-20) {
        return 0.0;
    }
    n /= size;
    var height = dot(n, c);
    if (height < 0.0) {
        n = -n;
        height = -height;
    }
    if (height < 1e-9) {
        return 0.0;
    }
    // in its plane, in the frame (e0, e1), lengths in heights: the centre `k`, and the form `e` that is 1 on its edge
    let e0 = normalize(x);
    let e1 = cross(n, e0);
    let k = vec2f(dot(c, e0), dot(c, e1)) / height;
    let a = dot(x, e0) / height;
    let b = vec2f(dot(y, e0), dot(y, e1)) / height;
    // (the determinant of a a^T + b b^T, with nothing taken away)
    let det = a * a * b.y * b.y;
    if (det <= 0.0) {
        return 0.0;
    }
    let e = vec3f(b.y * b.y, -b.x * b.y, a * a + b.x * b.x) / det;
    let ek = vec2f(e.x * k.x + e.y * k.y, e.y * k.x + e.z * k.y);
    // the cone (q - k z)^T e (q - k z) = z^2, scaled to about 1
    let last = dot(k, ek) - 1.0;
    let scale = 1.0 / max(max(max(abs(e.x), abs(e.z)), max(abs(last), abs(e.y))), max(abs(ek.x), abs(ek.y)));
    let q00 = e.x * scale;
    let q01 = e.y * scale;
    let q02 = -ek.x * scale;
    let q11 = e.z * scale;
    let q12 = -ek.y * scale;
    let q22 = last * scale;
    // the eigenvalues (Smith 1961), two of them above 0
    let mean = (q00 + q11 + q22) / 3.0;
    let d = vec3f(q00, q11, q22) - mean;
    let spread = sqrt((dot(d, d) + 2.0 * (q01 * q01 + q02 * q02 + q12 * q12)) / 6.0);
    if (spread < 1e-12) {
        return 0.0;
    }
    let s = d / spread;
    let o = vec3f(q01, q02, q12) / spread;
    let r = 0.5 * (s.x * (s.y * s.z - o.z * o.z) - o.x * (o.x * s.z - o.z * o.y) + o.y * (o.x * o.z - s.y * o.y));
    let turn = acos(clamp(r, -1.0, 1.0)) / 3.0;
    let most = mean + 2.0 * spread * cos(turn);
    let middle = mean + 2.0 * spread * cos(turn - 2.0943951023931953);
    if (most <= 0.0 || middle <= 0.0) {
        return 0.0;
    }
    // The third by the matrix' determinant, which is -det(e): far away it is a millionth of the others, and what is left
    // of it when they are taken from their sum is rounding.
    let least = scale * scale / det / (most * middle) * scale;
    let ratio = vec2f(least / most, least / middle);
    let factor = sqrt(ratio.x * ratio.y / ((1.0 + ratio.x) * (1.0 + ratio.y)));
    // the cone's axis: square to the rows of the matrix less that eigenvalue
    let r0 = vec3f(q00 + least, q01, q02);
    let r1 = vec3f(q01, q11 + least, q12);
    let r2 = vec3f(q02, q12, q22 + least);
    var axis = cross(r0, r1);
    let second = cross(r0, r2);
    let third = cross(r1, r2);
    if (dot(second, second) > dot(axis, axis)) {
        axis = second;
    }
    if (dot(third, third) > dot(axis, axis)) {
        axis = third;
    }
    var along = normalize(e0 * axis.x + e1 * axis.y + n * axis.z);
    if (dot(along, c) < 0.0) {
        along = -along;
    }
    return area_above_horizon(along * factor);
}

// What the segment from `from` to `to` gives, a metre of width, under the transform `m` (neither end is transformed yet):
// a ribbon that faces the pixel, whose width the transform changes by itself.
fn area_line(m: vec4f, start: vec3f, end: vec3f) -> f32 {
    var o = cross(start, end - start);
    let ol = length(o);
    if (ol < 1e-12) {
        return 0.0;
    }
    o /= ol;
    // the transform's determinant over the length of its cofactors times the ribbon's normal
    let det = m.x * m.w - m.z * m.y;
    let width = abs(det) / length(vec3f(m.w * o.x - m.y * o.z, det * o.y, m.x * o.z - m.z * o.x));
    var a = area_transform(m, start);
    var b = area_transform(m, end);
    if (a.z <= 0.0 && b.z <= 0.0) {
        return 0.0;
    }
    if (a.z < 0.0) {
        a += (b - a) * (a.z / (a.z - b.z));
    } else if (b.z < 0.0) {
        b += (a - b) * (b.z / (b.z - a.z));
    }
    let ab = b - a;
    let run = length(ab);
    if (run < 1e-12) {
        return 0.0;
    }
    let t = ab / run;
    // the line's nearest point to the pixel, `d` away, and the ends' places from it
    let d = length(cross(a, t));
    if (d < 1e-9) {
        return 0.0;
    }
    let l1 = dot(a, t);
    let l2 = dot(b, t);
    let nearest = a - t * l1;
    let squares = dot(a, a) * dot(b, b);
    let facing = run * (d * d - l1 * l2) / squares + run * area_angle_over(d * run, dot(a, b));
    let sideways = -run * (l1 + l2) / squares;
    return max(width * 0.5 * (nearest.z / d * facing - d * t.z * sideways) / AREA_PI, 0.0);
}

// The tube of centre `c`, half axis `x` and radius `radius`, not transformed: its side, and where it is thicker than a
// tenth of its length, the ends.
fn area_tube(m: vec4f, c: vec3f, x: vec3f, radius: f32) -> f32 {
    var form = 2.0 * radius * area_line(m, c - x, c + x);
    let half_length = length(x);
    if (radius > 0.1 * half_length) {
        // two axes square to the tube, their cross product along it (Duff and others 2017)
        let t = select(vec3f(1.0, 0.0, 0.0), x / max(half_length, 1e-30), half_length > 1e-9);
        let side = select(-1.0, 1.0, t.z >= 0.0);
        let ka = -1.0 / (side + t.z);
        let kb = t.x * t.y * ka;
        let u = vec3f(1.0 + side * t.x * t.x * ka, side * kb, -side * t.x) * radius;
        let v = vec3f(kb, side + t.y * t.y * ka, -t.y) * radius;
        // an end shines away from the other
        let ends = array<vec3f, 2>(c + x, c - x);
        for (var at = 0u; at < 2u; at++) {
            let out = select(-t, t, at == 0u);
            if (dot(out, ends[at]) < 0.0) {
                form += area_disc(area_transform(m, ends[at]), area_transform(m, u), area_transform(m, v));
            }
        }
    }
    return form;
}

// The form factor of the shape `shape` under the transform `m`.
fn area_shape(shape: u32, m: vec4f, c: vec3f, x: vec3f, y: vec3f) -> f32 {
    var form: f32;
    if (shape == AREA_TUBE) {
        form = area_tube(m, c, x, length(y));
    } else if (shape == AREA_DISC) {
        form = area_disc(area_transform(m, c), area_transform(m, x), area_transform(m, y));
    } else {
        form = area_rectangle(area_transform(m, c), area_transform(m, x), area_transform(m, y));
    }
    return saturate(form);
}

// The frame of the pixel: the way to the eye over the first axis, the normal the third.
fn area_frame(normal: vec3f, view_dir: vec3f) -> mat3x3f {
    var across = view_dir - normal * dot(view_dir, normal);
    if (dot(across, across) < 1e-8) {
        // seen along its normal: any way across is as good
        across = select(vec3f(0.0, normal.z, -normal.y), vec3f(-normal.z, 0.0, normal.x), abs(normal.x) > abs(normal.y));
    }
    let first = normalize(across);
    return mat3x3f(first, cross(normal, first), normal);
}

// The form factors of the area light `light` at `p`, which it reaches (`area_toward`).
fn area_form(p: LitPoint, light: Light) -> AreaForm {
    let lobe = area_lobe(max(p.roughness, p.aa.x), saturate(dot(p.normal, p.view_dir)));
    let frame = area_frame(p.normal, p.view_dir);
    let c = (light.position - p.position) * frame;
    let x = light.tangent * (light.size.x * 0.5) * frame;
    let y = cross(light.direction, light.tangent) * (light.size.y * 0.5) * frame;
    let plain = vec4f(1.0, 0.0, 0.0, 1.0);
    var form = AreaForm(vec3f(area_shape(light.shape, plain, c, x, y)), vec3f(area_shape(light.shape, lobe.inverse, c, x, y)), lobe.fresnel);
    if (light.cookie != 0u && light.shape == AREA_RECTANGLE) {
        // each lobe sees another part of the picture, another blur of it
        form.diffuse *= rectangle_cookie(light.cookie, c, x, y);
        form.specular *= rectangle_cookie(light.cookie, area_transform(lobe.inverse, c), area_transform(lobe.inverse, x), area_transform(lobe.inverse, y));
    }
    return form;
}

// What `p` reflects of an area light of the form `form`, `colour` its light at the pixel.
fn area_lobes(p: LitPoint, form: AreaForm, colour: vec3f) -> Lobes {
    let fresnel = p.f0 * form.fresnel.x + (p.f90 - p.f0) * form.fresnel.y;
    return Lobes(form.diffuse * colour, form.specular * fresnel * colour);
}
