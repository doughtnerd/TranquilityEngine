// The air of the procedural sky (CM4, task D12b): the medium, the tables' coordinates and the way through its shells.
// A chunk without a binding. The numbers are `src/engine/sky/skyMath.ts`' `ATMOSPHERE`; the tables are Hillaire's (2020,
// "A Scalable and Production Ready Sky and Atmosphere Rendering Technique") as Unreal's `SkyAtmosphere.usf` has them:
//
//   transmittance   what of a light above the air reaches a height, by the light's angle (`LutTransmittanceParamsToUv`)
//   scattering      the light of every order of scattering above the first, for a light of 1: x the light's angle, y the
//                   height
//   around          the sky as the viewer sees it, for a light of 1: x the azimuth from the light, y the elevation
//
// Heights are metres over the ground, a zenith's cosine `mu` that of the angle from straight up. The planet's radius is
// 6,371 km and an f32 has a metre's half of it, so nothing here is the difference of two radii.

const GROUND_RADIUS: f32 = 6371000.0;
const AIR_DEPTH: f32 = 100000.0;
const TOP_RADIUS: f32 = 6471000.0;
// Where the sky is seen from (`ATMOSPHERE.viewerHeight`): above the haze's thickest metres, whatever the camera's height.
const VIEWER_HEIGHT: f32 = 1000.0;
// The square root of `TOP_RADIUS`^2 - `GROUND_RADIUS`^2: the way from the ground to the air's end along a level ray.
const LEVEL_WAY: f32 = 1133225.5;

const TRANSMITTANCE_SIZE: vec2f = vec2f(256.0, 64.0);
const SCATTERING_SIZE: vec2f = vec2f(32.0, 32.0);
const AROUND_SIZE: vec2f = vec2f(192.0, 104.0);

struct Medium {
    // Scattered, by air and by haze, and taken in all, a metre.
    air: vec3f,
    haze: f32,
    taken: vec3f,
}

// The air at `height`: `numbers.x` Rayleigh's scale, `y` the haze's, `w` the ozone's.
fn medium_of(numbers: vec4f, height: f32) -> Medium {
    var out: Medium;
    let h = max(height, 0.0);
    out.air = vec3f(5.5e-6, 13.0e-6, 22.4e-6) * (numbers.x * exp(-h / 8000.0));
    out.haze = 21.0e-6 * numbers.y * exp(-h / 1200.0);
    let ozone = max(0.0, 1.0 - abs(h - 25000.0) / 15000.0) * numbers.w;
    out.taken = out.air + vec3f(1.1 * out.haze) + vec3f(0.65e-6, 1.881e-6, 0.085e-6) * ozone;
    return out;
}

// The distances (near, far) along a ray from `height` to the shell at `shell`; near > far where it misses.
fn shell_crossing(height: f32, mu: f32, shell: f32) -> vec2f {
    let b = (GROUND_RADIUS + height) * mu;
    let c = (shell - height) * (2.0 * GROUND_RADIUS + shell + height);
    let d = b * b + c;
    if (d < 0.0) {
        return vec2f(1e9, -1e9);
    }
    let q = -b - sqrt(d) * select(-1.0, 1.0, b >= 0.0);
    if (abs(q) < 1e-6) {
        return vec2f(0.0, 0.0);
    }
    let other = -c / q;
    return vec2f(min(q, other), max(q, other));
}

fn meets_ground(height: f32, mu: f32) -> bool {
    let b = (GROUND_RADIUS + height) * mu;
    return mu < 0.0 && b * b >= height * (2.0 * GROUND_RADIUS + height);
}

// How high a ray from `height` is after `metres`.
fn height_after(height: f32, mu: f32, metres: f32) -> f32 {
    let r = GROUND_RADIUS + height;
    let more = height * (GROUND_RADIUS + r) + 2.0 * r * mu * metres + metres * metres;
    return more / (sqrt(max(GROUND_RADIUS * GROUND_RADIUS + more, 0.0)) + GROUND_RADIUS);
}

// 0 to 1 to the middles of a table's first and last texels, and back.
fn to_texels(unit: vec2f, size: vec2f) -> vec2f {
    return (unit * (size - 1.0) + 0.5) / size;
}
fn from_texels(uv: vec2f, size: vec2f) -> vec2f {
    return clamp((uv * size - 0.5) / (size - 1.0), vec2f(0.0), vec2f(1.0));
}

// Where the transmittance table has a light at `mu` seen from `height`: only for one the ground does not hide.
fn transmittance_uv(height: f32, mu: f32) -> vec2f {
    let rho = sqrt(max(height * (2.0 * GROUND_RADIUS + height), 0.0));
    let least = AIR_DEPTH - height;
    let most = rho + LEVEL_WAY;
    let way = max(shell_crossing(height, mu, AIR_DEPTH).y, 0.0);
    return to_texels(clamp(vec2f((way - least) / (most - least), rho / LEVEL_WAY), vec2f(0.0), vec2f(1.0)), TRANSMITTANCE_SIZE);
}

// The same undone: x the height, y `mu`.
fn transmittance_place(uv: vec2f) -> vec2f {
    let unit = from_texels(uv, TRANSMITTANCE_SIZE);
    let rho = LEVEL_WAY * unit.y;
    let height = rho * rho / (sqrt(rho * rho + GROUND_RADIUS * GROUND_RADIUS) + GROUND_RADIUS);
    let least = AIR_DEPTH - height;
    let way = least + unit.x * (rho + LEVEL_WAY - least);
    // the shell's crossing solved for the angle, the squares' difference taken apart
    let left = (LEVEL_WAY - rho) * (LEVEL_WAY + rho) - way * way;
    return vec2f(height, select(clamp(left / (2.0 * (GROUND_RADIUS + height) * way), -1.0, 1.0), 1.0, way <= 0.0));
}

// Where the table of the sky has `direction` for a light toward `sun`. Of the sky's upper half alone, for under it is the
// ground: its rows are close at the horizon, and its columns are about the light, on either side of which the air is alike.
fn around_uv(direction: vec3f, sun: vec3f) -> vec2f {
    let elevation = asin(clamp(direction.y, 0.0, 1.0));
    let across = length(direction.xz) * length(sun.xz);
    let cosine = select(1.0, dot(direction.xz, sun.xz) / max(across, 1e-9), across > 1e-7);
    let unit = vec2f(sqrt(max(0.5 - 0.5 * cosine, 0.0)), sqrt(elevation / 1.5707963));
    return to_texels(clamp(unit, vec2f(0.0), vec2f(1.0)), AROUND_SIZE);
}

// A direction the table has at `uv`, for a light in the plane of x and y.
fn around_direction(uv: vec2f) -> vec3f {
    let unit = from_texels(uv, AROUND_SIZE);
    let elevation = unit.y * unit.y * 1.5707963;
    let cosine = 1.0 - 2.0 * unit.x * unit.x;
    let flat = cos(elevation);
    return vec3f(cosine * flat, sin(elevation), sqrt(max(1.0 - cosine * cosine, 0.0)) * flat);
}
