// The procedural sky's tables (CM4, task D12b; `render-core/src/passes/sky/`), made when the air or the light's height
// changes and at no other time. `sky/air.wgsl` says what each is.
#include <sky/air>
#include <sky/look>

@group(0) @binding(0) var<uniform> look: SkyLook;
@group(0) @binding(1) var linear_edge: sampler;
@group(0) @binding(2) var transmittance: texture_2d<f32>;
@group(0) @binding(3) var scattering: texture_2d<f32>;
@group(0) @binding(8) var into: texture_storage_2d<rgba16float, write>;

fn table_uv(at: vec2u) -> vec2f {
    return (vec2f(at) + 0.5) / vec2f(textureDimensions(into));
}

// Hillaire's 40 steps; a way up has them grow by the square, for a step of equal length would be twice the haze's height.
const LIGHT_STEPS: i32 = 40;

fn transmitted(height: f32, mu: f32) -> vec3f {
    let metres = max(shell_crossing(height, mu, AIR_DEPTH).y, 0.0);
    var optical = vec3f(0.0);
    for (var i = 0; i < LIGHT_STEPS; i++) {
        var begin = f32(i) / f32(LIGHT_STEPS);
        var end = f32(i + 1) / f32(LIGHT_STEPS);
        if (mu >= 0.0) {
            begin *= begin;
            end *= end;
        }
        let there = height_after(height, mu, metres * (begin + end) * 0.5);
        optical += medium_of(look.air, there).taken * (metres * (end - begin));
    }
    return exp(-optical);
}

@compute @workgroup_size(8, 8)
fn cs_transmittance(@builtin(global_invocation_id) at: vec3u) {
    if (all(at.xy < textureDimensions(into))) {
        let place = transmittance_place(table_uv(at.xy));
        textureStore(into, at.xy, vec4f(transmitted(place.x, place.y), 1.0));
    }
}

// What of the light at `mu` reaches `height`: none through the planet.
fn sunlight(height: f32, mu: f32) -> vec3f {
    if (meets_ground(max(height, 0.0), mu)) {
        return vec3f(0.0);
    }
    return textureSampleLevel(transmittance, linear_edge, transmittance_uv(clamp(height, 0.0, AIR_DEPTH), mu), 0.0).rgb;
}

// Directions over the half sphere z >= 0, which stand for both halves: the light and the point are in the plane between.
const DIRECTIONS: i32 = 32;
const ORDER_STEPS: i32 = 20;

// Hillaire's equation 10, as `sky/atmosphereLut.ts` sums it: the light of the second order at a point (that of the first
// that comes to it from everywhere, the ground's among it), over 1 less the share of such light that is scattered again.
fn every_order(height: f32, sun_mu: f32) -> vec3f {
    let sun = vec2f(sqrt(max(1.0 - sun_mu * sun_mu, 0.0)), sun_mu);
    let r = GROUND_RADIUS + height;
    var second = vec3f(0.0);
    var again = vec3f(0.0);
    for (var i = 0; i < DIRECTIONS; i++) {
        let z = (f32(i) + 0.5) / f32(DIRECTIONS);
        let side = sqrt(1.0 - z * z);
        let turn = f32(i) * 2.3999632;
        let ray = vec2f(cos(turn), sin(turn)) * side;
        let ground = meets_ground(height, ray.y);
        let crossing = shell_crossing(height, ray.y, select(AIR_DEPTH, 0.0, ground));
        let metres = select(crossing.y, crossing.x, ground);
        let step = max(metres, 0.0) / f32(ORDER_STEPS);
        var through = vec3f(1.0);
        for (var k = 0; k < ORDER_STEPS; k++) {
            let way = (f32(k) + 0.5) * step;
            let there = height_after(height, ray.y, way);
            let medium = medium_of(look.air, there);
            // a step of even air, summed exactly
            let passed = exp(-medium.taken * step);
            let part = through * (medium.air + medium.haze) * (1.0 - passed) / max(medium.taken, vec3f(1e-12));
            again += part;
            let mu = (dot(ray, sun) * way + r * sun.y) / (GROUND_RADIUS + there);
            second += part * sunlight(there, mu) / 12.566370614;
            through *= passed;
        }
        if (ground) {
            let mu = (dot(ray, sun) * metres + r * sun.y) / GROUND_RADIUS;
            second += through * look.ground_albedo.rgb / 3.14159265 * sunlight(0.0, mu) * max(mu, 0.0);
        }
    }
    return second / f32(DIRECTIONS) / (1.0 - min(again / f32(DIRECTIONS), vec3f(0.999)));
}

@compute @workgroup_size(8, 8)
fn cs_scattering(@builtin(global_invocation_id) at: vec3u) {
    if (all(at.xy < textureDimensions(into))) {
        let uv = table_uv(at.xy);
        textureStore(into, at.xy, vec4f(every_order(max(uv.y * AIR_DEPTH, 1.0), uv.x * 2.0 - 1.0), 1.0));
    }
}

const VIEW_STEPS: i32 = 32;

// The light of a sun of 1 toward `sun` that the air turns to the viewer along `ray`, both in the frame whose y is up: the
// first order by each phase function, every other from the table.
fn air_light(ray: vec3f, sun: vec3f) -> vec3f {
    let ground = meets_ground(VIEWER_HEIGHT, ray.y);
    let crossing = shell_crossing(VIEWER_HEIGHT, ray.y, select(AIR_DEPTH, 0.0, ground));
    let metres = max(select(crossing.y, crossing.x, ground), 0.0);
    let mu = dot(ray, sun);
    let g = look.air.z;
    let by_air = 3.0 / (16.0 * 3.14159265) * (1.0 + mu * mu);
    let spread = max(1.0 + g * g - 2.0 * mu * g, 1e-4);
    let by_haze = 3.0 / (8.0 * 3.14159265) * ((1.0 - g * g) * (mu * mu + 1.0)) / (spread * sqrt(spread) * (2.0 + g * g));
    var through = vec3f(1.0);
    var sum = vec3f(0.0);
    for (var i = 0; i < VIEW_STEPS; i++) {
        // steps grow by the square: the dense air near the viewer has most of them
        let from_share = f32(i) / f32(VIEW_STEPS);
        let to_share = f32(i + 1) / f32(VIEW_STEPS);
        let step = metres * (to_share * to_share - from_share * from_share);
        let way = metres * from_share * from_share + step * 0.5;
        let there = height_after(VIEWER_HEIGHT, ray.y, way);
        let medium = medium_of(look.air, there);
        let sun_mu = (mu * way + (GROUND_RADIUS + VIEWER_HEIGHT) * sun.y) / (GROUND_RADIUS + there);
        let orders = textureSampleLevel(scattering, linear_edge, vec2f(sun_mu * 0.5 + 0.5, there / AIR_DEPTH), 0.0).rgb;
        let turned = sunlight(there, sun_mu) * (medium.air * by_air + medium.haze * by_haze)
            + orders * (medium.air + medium.haze) * look.air.w;
        let passed = exp(-medium.taken * step);
        sum += through * turned * (1.0 - passed) / max(medium.taken, vec3f(1e-12));
        through *= passed;
    }
    return sum;
}

@compute @workgroup_size(8, 8)
fn cs_around(@builtin(global_invocation_id) at: vec3u) {
    if (all(at.xy < textureDimensions(into))) {
        let up = look.sun.y;
        let sun = vec3f(sqrt(max(1.0 - up * up, 0.0)), up, 0.0);
        textureStore(into, at.xy, vec4f(air_light(around_direction(table_uv(at.xy)), sun), 1.0));
    }
}
