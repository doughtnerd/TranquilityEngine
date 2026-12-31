// The light of the procedural sky from a direction (CM4, task D12b): the one text of it, for the sky behind a World and
// for the cube it is baked into. Today's sky (`src/engine/render/sky/skySource.ts`, ADR 0112) but for its air, which is
// read from the tables (`sky/air.wgsl`).
//
// From the back to the front: the air, or three colours; the night's glow; the halos; the stars and the Milky Way; the
// discs of the sun and the moon; the flat clouds; the marched clouds; what the horizon fades to.
//
// Whoever includes it includes `sky/air` and `sky/look`, and has `look`, `around`, `linear_edge` (the sampler the table is
// read by), `moon_image`, `milky_way_image` and `linear_repeat`.

fn hash12(p: vec2f) -> f32 {
    var q = fract(p.xyx * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
}

fn hash43(p: vec3f) -> vec4f {
    var q = fract(p.xyzx * vec4f(0.1031, 0.1030, 0.0973, 0.1099));
    q += dot(q, q.wzxy + 33.33);
    return fract((q.xxyz + q.yzzw) * q.zywx);
}

fn sheet_noise(p: vec2f) -> f32 {
    let i = floor(p);
    let f = p - i;
    let u = f * f * (3.0 - 2.0 * f);
    return mix(
        mix(hash12(i), hash12(i + vec2f(1.0, 0.0)), u.x),
        mix(hash12(i + vec2f(0.0, 1.0)), hash12(i + vec2f(1.0, 1.0)), u.x),
        u.y,
    );
}

fn sheet_octaves(start: vec2f) -> f32 {
    var p = start;
    var sum = 0.0;
    var share = 0.5;
    for (var i = 0.0; i < min(look.out.z, 5.0); i += 1.0) {
        sum += share * sheet_noise(p);
        p = p * 2.03 + vec2f(17.1, 9.2);
        share *= 0.5;
    }
    return sum;
}

// `behind`, with the flat layer `at` before it; without it where the layer is marched along this ray.
fn flat_clouds(behind: vec3f, direction: vec3f, at: u32, marched: bool) -> vec3f {
    let layer = look.flat[at];
    if (layer.drift.z < 0.5 || direction.y <= 0.0 || (marched && layer.drift.w > 0.5)) {
        return behind;
    }
    // (z mirrored: the pattern of the time north was -Z)
    let uv = vec2f(direction.x, -direction.z) / (direction.y + layer.shape.w) * layer.shape.z + layer.drift.xy;
    let noise = sheet_octaves(uv);
    let edge = 1.0 - layer.shape.x;
    let thickness = layer.shape.y;
    let cloud = smoothstep(edge, edge + 0.35 * (1.0 - 0.7 * thickness) + 0.02, noise);
    let covered = cloud * (0.35 + 0.65 * thickness) * smoothstep(0.0, 0.12, direction.y);
    let thick = smoothstep(edge, 1.0, noise);
    let sun = look.sun.xyz;
    let forward = pow(max(dot(direction, sun), 0.0), 6.0);
    let direct = look.cloud_light.rgb;
    let lit = layer.colour.rgb * (look.cloud_ambient.rgb + direct * (1.0 - 0.6 * thick * thickness) * (0.6 + 0.4 * sun.y))
        + direct * forward * (1.0 - thick) * 0.6;
    return mix(behind, lit, clamp(covered, 0.0, 1.0));
}

// The air's own light from `direction`, a unit vector, in the sky's units.
fn air_from(direction: vec3f) -> vec3f {
    return textureSampleLevel(around, linear_edge, around_uv(direction, look.sun.xyz), 0.0).rgb * look.sun.w;
}

// The stars and the Milky Way at `direction`, `texel` radians of it a pixel.
fn stars_at(direction: vec3f, texel: f32) -> vec3f {
    let turned = look.star_turn * direction;
    let p = turned.xyz * 160.0;
    let cell = floor(p);
    let chance = hash43(cell);
    var light = vec3f(0.0);
    if (chance.x > look.stars.x) {
        let off = length(p - (cell + 0.15 + 0.7 * chance.yzw));
        let flicker = 1.0 - look.stars.z * 0.5 * (1.0 + sin(look.stars.w * (2.0 + 6.0 * chance.y) + chance.z * 60.0));
        let colour = vec3f(0.8 + 0.2 * chance.y, 0.85, 0.8 + 0.2 * chance.z);
        light = colour * (1.0 - smoothstep(0.0, 0.12, off)) * look.stars.y * (0.3 + 2.0 * chance.w * chance.w) * flicker;
    }
    if (look.milky_way.x > 0.0) {
        let uv = vec2f(atan2(turned.x, -turned.z) / 6.2831853 + 0.5, acos(clamp(turned.y, -1.0, 1.0)) / 3.14159265);
        // its rows are half a turn; no derivative, which the seam would break
        let level = max(log2(texel * f32(textureDimensions(milky_way_image).y) / 3.14159265), 0.0);
        light += textureSampleLevel(milky_way_image, linear_repeat, uv, level).rgb * look.milky_way.x;
    }
    return light;
}

// The moon's disc over `behind`, lit by the sun as it stands.
fn moon_over(behind: vec3f, direction: vec3f, texel: f32) -> vec3f {
    let moon = look.moon.xyz;
    let right = normalize(cross(moon, select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(moon.y) < 0.99)));
    let up = cross(right, moon);
    let radius = sqrt(max(1.0 - look.moon_disc.x * look.moon_disc.x, 1e-8));
    let at = vec2f(dot(direction, right), dot(direction, up)) / radius;
    let squared = dot(at, at);
    if (squared >= 1.0) {
        return behind;
    }
    let normal = at.x * right + at.y * up + sqrt(1.0 - squared) * moon;
    let lit = max(dot(normal, look.sun.xyz), 0.0) + look.moon_colour.w;
    var albedo = vec3f(1.0);
    if (look.moon_disc.w > 0.5) {
        let level = max(log2(texel * f32(textureDimensions(moon_image).x) / (2.0 * radius)), 0.0);
        albedo = textureSampleLevel(moon_image, linear_edge, at * vec2f(0.5, -0.5) + 0.5, level).rgb;
    }
    let seen = 1.0 - smoothstep(0.92, 1.0, squared);
    return mix(behind, behind * 0.2 + look.moon_colour.rgb * albedo * lit * look.moon_disc.z * 2.0, seen);
}

// How far the horizon's fade covers `direction`.
fn edge_share(direction: vec3f) -> f32 {
    return clamp(look.edge.w * (1.0 - smoothstep(0.0, max(look.out.y, 1e-3), max(direction.y, 0.0))), 0.0, 1.0);
}

// The sky from `direction`, of length 1, `texel` radians of it a pixel; as the picture's light, before the horizon's fade
// and any fog. `seen`: with what is a light or a point besides, the discs and the stars, which a cube that lights a scene
// has not. `clouds`: what the march found along it (light and what is let through), where `marched`.
fn sky_from(direction: vec3f, texel: f32, seen: bool, clouds: vec4f, marched: bool) -> vec3f {
    let up = direction.y;
    let sun = look.sun.xyz;
    var light: vec3f;
    if (look.moon.w < 0.5) {
        light = air_from(normalize(vec3f(direction.x, max(up, 0.002), direction.z)));
        if (up < 0.0) {
            // the ground: level, lit by the sky's sun and by the air over it
            let ground = look.ground.rgb + look.ground_albedo.rgb * air_from(vec3f(0.0, 1.0, 0.0));
            light = mix(light, ground, 1.0 - smoothstep(-0.03, 0.0, up));
        }
    } else {
        let far = pow(clamp(abs(up), 0.0, 1.0), 1.0 / max(look.zenith.w, 0.1));
        light = mix(look.horizon.rgb, select(look.nadir.rgb, look.zenith.rgb, up >= 0.0), far);
    }
    light += look.night.rgb * smoothstep(-0.05, 0.3, up + 0.05);
    let to_sun = dot(direction, sun);
    let to_moon = dot(direction, look.moon.xyz);
    let halo = 0.02 * pow(max(to_sun, 0.0), 8.0) + 0.25 * pow(max(to_sun, 0.0), 120.0);
    light += look.sun_colour.rgb * look.sun_colour.w * look.sun_disc.y * halo * step(-0.02, up);
    light += look.moon_colour.rgb * look.moon_disc.z * look.moon_disc.y * 0.05 * pow(max(to_moon, 0.0), 60.0) * step(0.0, up);
    if (seen && up > -0.02) {
        let dark = clamp(1.0 - dot(light, vec3f(0.2126, 0.7152, 0.0722)) * 8.0, 0.0, 1.0) * smoothstep(-0.02, 0.15, up);
        if (dark > 0.0 && look.stars.y > 0.0) {
            light += stars_at(direction, texel) * dark;
        }
        if (look.sun_colour.w > 0.0 && to_sun > look.sun_disc.x) {
            let out = sqrt(clamp((1.0 - to_sun) / max(1.0 - look.sun_disc.x, 1e-6), 0.0, 1.0));
            // darker toward its limb
            let limb = 1.0 - 0.6 * (1.0 - sqrt(max(1.0 - out * out, 0.0)));
            light += look.sun_colour.rgb * look.sun_colour.w * 40.0 * limb * (1.0 - smoothstep(0.85, 1.0, out));
        }
        if (look.moon_disc.z > 0.0 && to_moon > look.moon_disc.x) {
            light = moon_over(light, direction, texel);
        }
    }
    light = flat_clouds(light, direction, 0u, marched);
    light = flat_clouds(light, direction, 1u, marched);
    return max((light * clouds.a + clouds.rgb) * look.out.x, vec3f(0.0));
}
