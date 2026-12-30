// The local lights' shadow maps (task D9s, rulings R162 and R107): a spot light's map and a point light's cube, read the
// same way. The maps hold their casters' true projected depth, with no bias (`local_caster.wgsl`); what is here is the
// receiver: which texels a pixel compares with, and what it compares them with.
//
// WHAT IS COMPARED: THE RECEIVER'S PLANE. A map's texel holds one depth for all the directions it spans. A tilted
// surface has other depths across them, so a receiver compared with a texel beside its own finds its own surface
// nearer than itself (acne), and a wider kernel finds more of it. So a tap is not compared with the pixel's depth but with the
// depth the pixel's own plane (through its position, across its geometric normal) has along the tap's direction, and
// no bias has to grow with the kernel. One over the distance `m` along the map's axis is linear across a map: with `n`
// the normal towards the light, `h` the light's distance from the plane and `q` the direction with 1 along the axis,
//
//     1 / m(q) = -dot(n, q) / h
//
// THE BIAS, IN WORLD UNITS. What is left is what a texel cannot tell: a tap reads texels whose centres are up to one
// texel from it each way. A texel is `t = texel * m` metres wide at the receiver (`texel`: 2 tan(half the angle) / the
// map's size), and across it the plane's depth changes by its slope against the map. Two parts, as in Unreal's rule (a constant
// part and a part scaled by the slope, both proportional to the texel, the light's own bias a scale on them):
//
//     along the normal    N = slope_bias * t * (|n.right| + |n.down|)      metres
//     towards the light   B = bias * t / 2                               metres
//
// N is exactly what the plane's depth changes by over a texel each way (0 for a surface facing the map, at most
// 1.41 t), so with it a flat surface never shadows itself whatever its slope, the map's size, the kernel or the
// distance; B is for what is not flat within a texel (a curved surface's facets, an edge). `slope_bias` is
// `Light.shadowNormalBias` over its default (0.02) and `bias` is `Light.shadowBias` over its default (0.0005): **a Light
// that leaves them alone gets exactly the rule above**, twice the default twice as much, 0 none of it (and its acne).
// Neither is a length of its own any more: a number of metres is right for one map's texel and wrong for every other.
// What the defaults detach a shadow by is N + B: under two texels of the map at the receiver, never a fixed length. Both
// are taken off in the plane's own terms: N adds `slope_bias * texel * (|n.right| + |n.down|) / h` to 1 / m, B multiplies it by
// `1 + bias * texel / 2`. A last `DEPTH_ROUNDING` is the map's 32 bits and the matrices' rounding.
//
// THE FILTER, by the light's softness, its filter and the tier (`lights/lightRules.ts`, `receiver.rs`):
// - PCF: a spot light's map by the cascades' kernels (one tap; four or nine weighted to a tent of 3 or 5 texels), a cube
//   by one tap, or four or nine in the plane across the direction, as wide. A tap of a cube is a direction, so it reads
//   whichever face it falls on, and its plane's depth is worked out along that face's axis: no seam at a border.
// - PCSS (both kinds): 16 taps look for what is nearer than the plane, 32 filter as wide as the light's disc makes the
//   penumbra: `emitter * (1 / blocker - 1 / receiver)` a metre from the light. In the plane across the direction, both.
//
// No map is read outside a spot light's cone, past the light's range, or for a light with no map: 1.

// The local shadow maps' records, a `LocalMap` each: a light's `shadow` less one.
@group(3) @binding(9) var<storage, read> light_shadows: array<vec4u>;
// The spot lights' maps, a layer each, and the point lights', a cube each.
@group(3) @binding(11) var spot_shadows: texture_depth_2d_array;
@group(3) @binding(12) var point_shadows: texture_depth_cube_array;

// A light's map, as `passes/local_shadows/record.rs` packs it.
struct LocalMap {
    // A spot light's map: its axes to the right and down (`u` and `v` grow along them), and forward.
    right: vec3f,
    down: vec3f,
    forward: vec3f,
    // The layer of `spot_shadows`, or the cube of `point_shadows`.
    place: i32,
    cube: bool,
    // PCF's kernel, 0 to 2, or `LOCAL_PCSS`.
    kernel: u32,
    // A texel's width a metre from the light, across the map's axis.
    texel: f32,
    // The depth at `m` along the axis is `depth.x + depth.y / m`.
    depth: vec2f,
    // The tangent of half the angle.
    tangent: f32,
    // Past this many metres from the light nothing is drawn.
    reach: f32,
    bias: f32,
    slope_bias: f32,
    // The radius of the light, metres, a softer light's larger.
    emitter: f32,
}

const LOCAL_MAP_ROWS: u32 = 5u;
const LOCAL_CUBE: u32 = 256u;
const LOCAL_PCSS: u32 = 3u;
// The least cosine a plane is taken to have towards the light: one more edge-on is tilted up to it.
const LEAST_COSINE: f32 = 0.05;
// The farthest a tap's place on the plane is taken to be, in distances of the receiver.
const FARTHEST_TAP: f32 = 4.0;
const DEPTH_ROUNDING: f32 = 0.0000004;
// PCSS: the widest search and filter, a tangent from the light; how near a blocker the search is wide enough for, over
// the receiver's distance (4: a fifth of the way); and the narrowest filter, texels.
const WIDEST_SEARCH: f32 = 0.25;
const SEARCH_REACH: f32 = 4.0;
const NARROWEST_PCSS: f32 = 1.5;

fn local_map(record: u32) -> LocalMap {
    let at = record * LOCAL_MAP_ROWS;
    let a = light_shadows[at];
    let b = light_shadows[at + 1u];
    let c = light_shadows[at + 2u];
    let d = bitcast<vec4f>(light_shadows[at + 3u]);
    let e = bitcast<vec4f>(light_shadows[at + 4u]);
    var map: LocalMap;
    map.right = bitcast<vec3f>(a.xyz);
    map.down = bitcast<vec3f>(b.xyz);
    map.forward = bitcast<vec3f>(c.xyz);
    map.place = i32(a.w);
    map.cube = (b.w & LOCAL_CUBE) != 0u;
    map.kernel = b.w & 255u;
    map.texel = bitcast<f32>(c.w);
    map.depth = d.xy;
    map.tangent = d.z;
    map.reach = d.w;
    map.bias = e.x;
    map.slope_bias = e.y;
    map.emitter = e.z;
    return map;
}

// What a tap compares: the receiver's plane, seen from the light.
struct LocalPlane {
    // Across the plane, towards the light, over the light's distance from it.
    normal: vec3f,
    // The least of 1 / m a tap is given, before the biases.
    least: f32,
}

// One tap: where it reads the map (a spot light's `uv`; a cube's direction), the plane's biased depth there, and the
// direction's length along the axis of the map it falls on.
struct LocalTap {
    at: vec3f,
    depth: f32,
    axis: f32,
}

// The biased depth of 1 / m = `inverse`, on a plane whose slope against the map's axis is `slope` (|n.right| + |n.down|,
// over h).
fn local_depth(map: LocalMap, inverse: f32, slope: f32) -> f32 {
    let biased = (inverse + map.slope_bias * map.texel * slope) * (1.0 + 0.5 * map.bias * map.texel);
    return clamp(map.depth.x + map.depth.y * biased - DEPTH_ROUNDING, 0.0, GREATEST_LESS_THAN_ONE);
}

// The tap at `at` of a spot light's map, -1 to 1 each way; kept inside the map.
fn spot_tap(map: LocalMap, plane: LocalPlane, at: vec2f) -> LocalTap {
    let edge = 1.0 - map.texel / map.tangent * 0.5;
    let inside = clamp(at, vec2f(-edge), vec2f(edge));
    let slope = vec2f(dot(plane.normal, map.right), dot(plane.normal, map.down));
    let inverse = max(-dot(plane.normal, map.forward) - map.tangent * dot(slope, inside), plane.least);
    let depth = local_depth(map, inverse, abs(slope.x) + abs(slope.y));
    return LocalTap(vec3f(0.5 * inside + 0.5, 0.0), depth, 1.0);
}

// The tap along `q` from the light.
fn local_tap(map: LocalMap, plane: LocalPlane, q: vec3f) -> LocalTap {
    if (!map.cube) {
        let along = max(dot(q, map.forward), 0.0001);
        var tap = spot_tap(map, plane, vec2f(dot(q, map.right), dot(q, map.down)) / (along * map.tangent));
        tap.axis = along;
        return tap;
    }
    // the face the direction falls on is that of its largest component, and its axes are the world's
    let size = abs(q);
    let tilt = abs(plane.normal);
    let along = max(size.x, max(size.y, size.z));
    let slope = select(select(tilt.x + tilt.y, tilt.x + tilt.z, size.y == along), tilt.y + tilt.z, size.x == along);
    let inverse = max(-dot(plane.normal, q) / along, plane.least);
    return LocalTap(q, local_depth(map, inverse, slope), along);
}

// 1 where the map holds nothing nearer than `tap`; between texels, their share.
fn tap_lit(map: LocalMap, tap: LocalTap) -> f32 {
    if (map.cube) {
        return textureSampleCompareLevel(point_shadows, shadow_compare, tap.at, map.place, tap.depth);
    }
    return textureSampleCompareLevel(spot_shadows, shadow_compare, tap.at.xy, map.place, tap.depth);
}

// The depth the map holds at `tap`.
fn tap_held(map: LocalMap, tap: LocalTap) -> f32 {
    if (map.cube) {
        return textureSampleLevel(point_shadows, shadow_depth_sampler, tap.at, map.place, 0);
    }
    return textureSampleLevel(spot_shadows, shadow_depth_sampler, tap.at.xy, map.place, 0);
}

// PCF of a spot light's map at `at`, -1 to 1 each way: `csm_pcf3`'s and `csm_pcf5`'s taps and weights, each tap
// compared with the plane's depth at its own place.
fn spot_pcf(map: LocalMap, plane: LocalPlane, at: vec2f) -> f32 {
    if (map.kernel == 0u) {
        return tap_lit(map, spot_tap(map, plane, at));
    }
    // a texel in the map's -1 to 1, and the texels from its corner
    let texel = map.texel / map.tangent;
    let grid = (at + 1.0) / texel + 0.5;
    let st = fract(grid);
    let base = (floor(grid) - 0.5) * texel - 1.0;
    var weights = mat3x2f(3.0 - 2.0 * st, 1.0 + 2.0 * st, vec2f(0.0));
    var places = mat3x2f((2.0 - st) / weights[0] - 1.0, st / weights[1] + 1.0, vec2f(0.0));
    var taps = 2;
    var sum = 16.0;
    if (map.kernel == 2u) {
        weights = mat3x2f(4.0 - 3.0 * st, vec2f(7.0), 1.0 + 3.0 * st);
        places = mat3x2f((3.0 - 2.0 * st) / weights[0] - 2.0, (3.0 + st) / 7.0, st / weights[2] + 2.0);
        taps = 3;
        sum = 144.0;
    }
    var lit = 0.0;
    for (var y = 0; y < taps; y++) {
        for (var x = 0; x < taps; x++) {
            let place = base + vec2f(places[x].x, places[y].y) * texel;
            lit += weights[x].x * weights[y].y * tap_lit(map, spot_tap(map, plane, place));
        }
    }
    return lit / sum;
}

// Two directions across `direction` and each other, along the axes of the cube's face it falls on as near as may be: the
// taps of a cube line up with its texels, and with those of the face beside it at a border.
fn local_across(direction: vec3f) -> mat2x3f {
    let size = abs(direction);
    let along_x = size.x >= size.y && size.x >= size.z;
    let axis = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 0.0, 1.0), along_x);
    let right = normalize(axis - direction * dot(axis, direction));
    return mat2x3f(right, cross(direction, right));
}

// PCF of a cube along `direction`: four taps, or nine, spread as `spot_pcf`'s tents are.
fn cube_pcf(map: LocalMap, plane: LocalPlane, direction: vec3f) -> f32 {
    if (map.kernel == 0u) {
        return tap_lit(map, local_tap(map, plane, direction));
    }
    let size = abs(direction);
    // a texel where the direction meets the face, on the plane a metre away across the direction
    let across = local_across(direction) * (map.texel * max(size.x, max(size.y, size.z)));
    var lit = 0.0;
    if (map.kernel == 1u) {
        for (var i = 0; i < 4; i++) {
            let q = direction + across * vec2f(f32(i & 1) - 0.5, f32(i >> 1u) - 0.5);
            lit += tap_lit(map, local_tap(map, plane, q));
        }
        return lit * 0.25;
    }
    for (var i = 0; i < 9; i++) {
        let cell = vec2f(f32(i % 3) - 1.0, f32(i / 3) - 1.0);
        let weight = (0.44 - 0.16 * abs(cell.x)) * (0.44 - 0.16 * abs(cell.y));
        lit += weight * tap_lit(map, local_tap(map, plane, direction + across * (1.25 * cell)));
    }
    return lit;
}

// PCSS along `direction`, for a receiver `metres` from the light.
fn local_pcss(map: LocalMap, plane: LocalPlane, direction: vec3f, metres: f32) -> f32 {
    let across = local_across(direction);
    let narrowest = NARROWEST_PCSS * map.texel;
    let search = clamp(SEARCH_REACH * map.emitter / metres, narrowest, WIDEST_SEARCH);
    var blockers = 0.0;
    var nearness = 0.0;
    for (var i = 0; i < 16; i++) {
        let tap = local_tap(map, plane, direction + across * (POISSON_32[i].xy * search));
        let held = tap_held(map, tap);
        if (held < tap.depth) {
            blockers += 1.0;
            // one over the blocker's distance along the direction
            nearness += (held - map.depth.x) / map.depth.y * tap.axis;
        }
    }
    if (blockers == 0.0) {
        return 1.0;
    }
    let width = clamp(map.emitter * (nearness / blockers - 1.0 / metres), narrowest, WIDEST_SEARCH);
    let turn = shadow_rand(metres * (direction.xy + direction.z)) * 6.2831853;
    let turned = across * mat2x2f(cos(turn), sin(turn), -sin(turn), cos(turn)) * width;
    var lit = 0.0;
    for (var i = 0; i < 32; i++) {
        lit += tap_lit(map, local_tap(map, plane, direction + turned * POISSON_32[i].xy));
    }
    return lit / 32.0;
}

// What of local light `light` its shadow map lets through to `p`: 1 with no map (`light.shadow` 0).
fn local_shadow(p: LitPoint, light: Light, toward: Toward) -> f32 {
    if (light.shadow == 0u) {
        return 1.0;
    }
    let map = local_map(light.shadow - 1u);
    let away = p.position - light.position;
    let metres = length(away);
    if (metres >= map.reach || metres == 0.0) {
        return 1.0;
    }
    let direction = away / metres;
    let along = dot(direction, map.forward);
    let at = vec2f(dot(direction, map.right), dot(direction, map.down)) / (max(along, 0.0001) * map.tangent);
    // a spot light's cone is the circle its map holds
    if (!map.cube && (along <= 0.0 || dot(at, at) >= 1.0)) {
        return 1.0;
    }
    // the plane, tilted towards the light where it is edge-on or turned away (then its own surface is what shadows it)
    let facing = -dot(p.geometric_normal, direction);
    let normal = normalize(p.geometric_normal - direction * max(LEAST_COSINE - facing, 0.0));
    var plane: LocalPlane;
    plane.normal = normal / (-dot(normal, direction) * metres);
    let axis = select(along, max(abs(direction.x), max(abs(direction.y), abs(direction.z))), map.cube);
    plane.least = 1.0 / (FARTHEST_TAP * metres * axis);
    if (map.kernel == LOCAL_PCSS) {
        return local_pcss(map, plane, direction, metres);
    }
    if (map.cube) {
        return cube_pcf(map, plane, direction);
    }
    return spot_pcf(map, plane, at);
}
