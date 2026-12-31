// The fog that is worked out in closed form (task D12b's chunk): the World's distance fog, its height fog, and its fog
// volumes. A blended surface has it over itself (`distance_fog`, `height_fog`: `colour.wgsl`, step 12); over the opaque
// surfaces and the sky it is one pass of its own, after the reflections (ruling R165; `fog/over.wgsl`), by the same
// functions, so that an opaque variant calls none of them. Absent: `LIGHTING_FOG_DISTANCE` and `LIGHTING_FOG_HEIGHT` are
// clear and `lighting.fog_light.w` is 0.
//
// WHAT IS OF THE AIR BEGINS WHERE THE VIEW'S FROXELS END (`froxel_end`): they hold the height fog and the volumes up to
// there (`fog/media.wgsl`), and every metre is counted in one of the two. The distance fog is no medium, and no froxel
// holds it: a curve over the way from the camera, it is laid over all of the way.
//
// A FOG is a vec4f: rgb the light it sends to the camera, a what it lets through of the light behind it.
#include <fog/phase>

// The way from the camera to a point.
struct FogWay {
    // Of length 1, and how long the way is, metres.
    ray: vec3f,
    whole: f32,
    // Where on it the froxels end, and its last point: world space, origin-relative; and the metres between.
    begin: vec3f,
    end: vec3f,
    metres: f32,
}

// The way to `position`, whose view depth is `depth`, from the camera at `eye` that looks along `forward`.
fn fog_way(position: vec3f, depth: f32, eye: vec3f, forward: vec3f) -> FogWay {
    // an orthographic view's ways are side by side, each from the plane of the camera
    let start = select(eye, position - forward * depth, lighting.height_fog.w == 1.0);
    var way: FogWay;
    way.end = position;
    way.whole = distance(position, start);
    way.ray = (position - start) / max(way.whole, 1e-6);
    let held = clamp(froxel_end() / max(depth, 1e-6), 0.0, 1.0);
    way.begin = mix(start, position, held);
    way.metres = way.whole * (1.0 - held);
    return way;
}

// `front` before `back`.
fn fog_before(front: vec4f, back: vec4f) -> vec4f {
    return vec4f(front.rgb + front.a * back.rgb, front.a * back.a);
}

// The light a white fog so thick that nothing is seen through it sends back along `ray`, that goes from the camera: 1 for
// a fog whose colour is what is seen of it, and for one that is lit (`Fog.colorMode`) that of the frame's lights, as the
// froxels are lit but for the shadows: each sun turned by the fog's own lobe (Unreal's directional inscattering), the
// ambient light and the environment's from everywhere.
fn fog_radiance(ray: vec3f) -> vec3f {
    if (lighting.fog_light.x == 0.0) {
        return vec3f(1.0);
    }
    var sum = lighting.ambient_radiance.rgb;
    if ((lighting.counts.x & LIGHTING_ENVIRONMENT) != 0u) {
        sum += max(lighting.environment.harmonics[0].rgb, vec3f(0.0)) * lighting.environment.turn.z;
    }
    let suns = min(lighting.counts.y, 4u);
    for (var at = 0u; at < suns; at++) {
        let sun = lighting.suns[at];
        sum += sun.radiance.rgb * phase(lighting.fog_light.y, -dot(ray, normalize(sun.direction.xyz)));
    }
    return sum;
}

// What the distance fog lets through of a point `metres` away, on the curve of `Fog.mode`: exponential squared, or linear
// between two distances, to the power 2.2 that Babylon's fog of a physical surface raises both to (the density has it
// taken out before: `lights/fog.rs`, ADR 0708).
fn distance_through(metres: f32) -> f32 {
    if ((lighting.counts.x & LIGHTING_FOG_DISTANCE) == 0u) {
        return 1.0;
    }
    if (lighting.fog_colour.w == 2.0) {
        let thick = metres * lighting.fog.z;
        return exp(-2.2 * thick * thick);
    }
    let near = lighting.fog.x;
    let far = lighting.fog.y;
    return pow(clamp((far - metres) / (far - near), 0.0, 1.0), 2.2);
}

// The distance fog over `way`.
fn distance_over(way: FogWay) -> vec4f {
    let through = distance_through(way.whole);
    return vec4f(lighting.fog_colour.rgb * fog_radiance(way.ray) * (1.0 - through), through);
}

// The optical depth of the height fog along `metres` of a straight way from the height `from_y` to `to_y`. The fog
// (`lighting.height_fog`: its density, its base, how fast it thins) is of one density up to its base and thins above it,
//
//     density                              up to the base
//     density * exp(-falloff * height)     at `height` above it
//
// so a way that crosses the base is two pieces, each exact: the share of it below, whose metres all count whole, and the
// share above, from `low` to `high` over the base, whose mean is exp(-falloff low) (1 - exp(-x)) / x for the
// x = falloff (high - low) it thins by. (Babylon's path takes the second for the whole way, from the camera's height: a
// camera above a valley then sees the fog below the base ever thicker, and one in the valley sees a hill's ever thinner.)
fn height_optical(from_y: f32, to_y: f32, metres: f32) -> f32 {
    let base = lighting.height_fog.y;
    let falloff = lighting.height_fog.z;
    let low = max(min(from_y, to_y) - base, 0.0);
    let high = max(max(from_y, to_y) - base, 0.0);
    // the share above the base; all of it where none is below, whatever the rounding of a level way
    let above = select(clamp((high - low) / max(abs(to_y - from_y), 1e-6), 0.0, 1.0), 1.0, low > 0.0);
    let x = falloff * (high - low);
    let mean = select((1.0 - exp(-x)) / max(x, 1e-6), 1.0 - x * (0.5 - x / 6.0), x < 0.01);
    return lighting.height_fog.x * metres * ((1.0 - above) + above * exp(-falloff * low) * mean);
}

// The height fog over `way`.
fn height_over(way: FogWay) -> vec4f {
    if ((lighting.counts.x & LIGHTING_FOG_HEIGHT) == 0u) {
        return vec4f(0.0, 0.0, 0.0, 1.0);
    }
    let through = exp(-height_optical(way.begin.y, way.end.y, way.metres));
    return vec4f(lighting.height_fog_colour.rgb * fog_radiance(way.ray) * (1.0 - through), through);
}

// vec4u's a fog volume in `captures` (`render-core/src/passes/lighting/fog.rs`): three rows, the world to its unit
// sphere; its linear colour and its density, a metre; its falloff.
const FOG_VOLUME_RECORD: u32 = 5u;

// The view's fog volumes over `way`: a ball's density is `density (1 - falloff r^2)` at the share `r` of its radius, whose
// sum along a line is a cubic. They are as one where they overlap, and in front of the height fog, whose air they are in.
fn volumes_over(way: FogWay) -> vec4f {
    let count = u32(lighting.fog_light.w);
    if (count == 0u) {
        return vec4f(0.0, 0.0, 0.0, 1.0);
    }
    var optical = 0.0;
    var colour = vec3f(0.0);
    for (var at = 0u; at < count; at++) {
        let first = u32(lighting.fog_light.z) + at * FOG_VOLUME_RECORD;
        let rows = mat3x4f(
            bitcast<vec4f>(captures[first]),
            bitcast<vec4f>(captures[first + 1u]),
            bitcast<vec4f>(captures[first + 2u]),
        );
        let start = vec4f(way.begin, 1.0) * rows;
        let along = vec4f(way.end, 1.0) * rows - start;
        let length = length(along);
        if (length <= 1e-9) {
            continue;
        }
        // the point of the line nearest the ball's middle, and half of what of it lies in the ball, in radii
        let step = along / length;
        let nearest = -dot(start, step);
        let aside = start + step * nearest;
        let squared = dot(aside, aside);
        if (squared >= 1.0) {
            continue;
        }
        let reach = sqrt(1.0 - squared);
        let begin = clamp(nearest - reach, 0.0, length) - nearest;
        let end = clamp(nearest + reach, 0.0, length) - nearest;
        let look = bitcast<vec4f>(captures[first + 3u]);
        let falloff = bitcast<vec4f>(captures[first + 4u]).x;
        let sum = (end - begin) * (1.0 - falloff * squared) - falloff * (end * end * end - begin * begin * begin) / 3.0;
        let thick = look.w * max(sum, 0.0) * way.metres / length;
        optical += thick;
        colour += look.rgb * thick;
    }
    if (optical <= 0.0) {
        return vec4f(0.0, 0.0, 0.0, 1.0);
    }
    let through = exp(-optical);
    return vec4f(colour / optical * fog_radiance(way.ray) * (1.0 - through), through);
}

// How far away the height fog's air ends for the sky: along a level way what is beyond is the sky's own air (Babylon's
// path, ADR 0729).
const FOG_SKY_DISTANCE: f32 = 20000.0;

// The World's fog over the sky behind everything, seen along `way` (as far as FOG_SKY_DISTANCE): `Fog.skyboxFog` of the
// sky is fog; with a height fog that share of what of it is met on the way, thin overhead and thick at the horizon.
fn sky_over(way: FogWay) -> vec4f {
    var covered = lighting.fog.w;
    if ((lighting.counts.x & LIGHTING_FOG_HEIGHT) != 0u) {
        covered *= 1.0 - exp(-height_optical(way.begin.y, way.end.y, way.metres));
    }
    return vec4f(lighting.fog_colour.rgb * fog_radiance(way.ray) * covered, 1.0 - covered);
}

fn fog_way_to(p: LitPoint) -> FogWay {
    let forward = vec3f(view.view[0].z, view.view[1].z, view.view[2].z);
    return fog_way(p.position, view_depth(view.view, p.position), view.eye.xyz, forward);
}

// `colour` at `p` behind the World's distance fog.
fn distance_fog(colour: vec3f, p: LitPoint) -> vec3f {
    let fog = distance_over(fog_way_to(p));
    return colour * fog.a + fog.rgb;
}

// `colour` at `p` behind its height fog and its fog volumes, from where the view's froxels end.
fn height_fog(colour: vec3f, p: LitPoint) -> vec3f {
    let way = fog_way_to(p);
    let fog = fog_before(volumes_over(way), height_over(way));
    return colour * fog.a + fog.rgb;
}
