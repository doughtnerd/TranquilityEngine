// The sky's volumetric clouds (CM4, task D12b): what a shell of cloud is made of, and the light in it. The model is
// today's (`src/engine/render/clouds/cloudShader.ts`, ADR 0689, 0774): Perlin-Worley noise cut by the coverage under a
// profile of the kind's height (Schneider 2015), a detail that eats at its edges, two lobes that turn the light, and the
// light's way through the shell. One text for the march over a view, the baked sky and the shadow on the ground.
//
// Whoever includes it includes `sky/air` and `sky/look` and has `var<uniform> look: SkyLook`.

@group(0) @binding(5) var shape_noise: texture_3d<f32>;
@group(0) @binding(6) var detail_noise: texture_3d<f32>;
@group(0) @binding(7) var linear_repeat: sampler;

fn remap(x: f32, a: f32, b: f32, c: f32, d: f32) -> f32 {
    return c + (x - a) * (d - c) / max(b - a, 1e-5);
}

// The stretch of a ray from `height` inside the shell between `bottom` and `top`: where it enters and leaves, the first
// larger where it never does (a ray that looks down from under the shell meets the ground).
fn shell_span(height: f32, mu: f32, bottom: f32, top: f32) -> vec2f {
    let none = vec2f(1e9, -1e9);
    let inner = shell_crossing(height, mu, bottom);
    let outer = shell_crossing(height, mu, top);
    if (height < bottom) {
        if (meets_ground(max(height, 0.0), mu)) {
            return none;
        }
        return vec2f(inner.y, outer.y);
    }
    let under = inner.x <= inner.y && inner.x > 0.0;
    if (height <= top) {
        return vec2f(0.0, select(outer.y, inner.x, under));
    }
    if (outer.x > outer.y || outer.x < 0.0) {
        return none;
    }
    return vec2f(outer.x, select(outer.y, inner.x, under));
}

// Henyey and Greenstein's lobe, times 4 pi: 1 on average.
fn lobe(mu: f32, g: f32) -> f32 {
    let spread = max(1.0 + g * g - 2.0 * g * mu, 1e-4);
    return (1.0 - g * g) / (spread * sqrt(spread));
}

// How a cloud turns light: mostly forwards (the silver lining), a little back.
fn cloud_phase(mu: f32) -> f32 {
    return mix(lobe(mu, -0.3), lobe(mu, 0.8), 0.7);
}

// What is left of a light behind the optical depth `depth` of cloud. A droplet takes almost nothing and turns most light
// a little, so what leaves the beam goes on beside it: the long tail stands for every order of scattering (Wrenninge's
// octaves, as Unreal's clouds are lit). A cloud's inside and the ground under it are lit by the one curve.
fn cloud_through(depth: f32) -> f32 {
    return max(exp(-depth), 0.7 * exp(-0.25 * depth));
}

// How much cloud a shell holds at `h`, 0 at its bottom and 1 at its top, for a kind of cloud.
fn cloud_profile(h: f32, kind: f32) -> f32 {
    let stratus = smoothstep(0.0, 0.08, h) * (1.0 - smoothstep(0.15, 0.3, h));
    let between = smoothstep(0.0, 0.2, h) * (1.0 - smoothstep(0.35, 0.65, h));
    let cumulus = smoothstep(0.0, 0.1, h) * (1.0 - smoothstep(0.6, 0.95, h));
    return mix(mix(stratus, between, clamp(kind * 2.0, 0.0, 1.0)), cumulus, clamp(kind * 2.0 - 1.0, 0.0, 1.0));
}

// The light the shell takes a metre at `place`: x and z in the metres of its noise, y over the ground.
fn cloud_density(place: vec3f, at: u32, detailed: bool) -> f32 {
    let shell = look.shells[at];
    let h = (place.y - shell.bounds.x) / max(shell.bounds.y - shell.bounds.x, 1.0);
    if (h < 0.0 || h > 1.0 || shell.bounds.z <= 0.0) {
        return 0.0;
    }
    let noise = textureSampleLevel(shape_noise, linear_repeat, place.xzy * shell.shape.x, 0.0);
    let low = dot(noise.yzw, vec3f(0.625, 0.25, 0.125));
    // spread evenly over 0 to 1, so that the coverage is the share of the shell that holds cloud (ADR 0774)
    let spread = smoothstep(0.763, 0.899, remap(noise.x, low - 1.0, 1.0, 0.0, 1.0));
    var cloud = clamp(remap(spread * cloud_profile(h, shell.shape.z), 1.0 - shell.bounds.z, 1.0, 0.0, 1.0), 0.0, 1.0);
    if (cloud <= 0.0) {
        return 0.0;
    }
    if (detailed) {
        let fine = dot(textureSampleLevel(detail_noise, linear_repeat, place.xzy * shell.shape.y, 0.0).xyz, vec3f(0.625, 0.25, 0.125));
        // wisps under a cloud, billows over it
        let eaten = mix(fine, 1.0 - fine, clamp(h * 10.0, 0.0, 1.0));
        cloud = clamp(remap(cloud, eaten * 0.35, 1.0, 0.0, 1.0), 0.0, 1.0);
    }
    return cloud * shell.bounds.w;
}

// The optical depth from `place` toward the light, through what is left of its shell.
fn depth_to_light(place: vec3f, at: u32, steps: f32) -> f32 {
    let toward = look.cloud_sun.xyz;
    let metres = min(max(look.shells[at].bounds.y - place.y, 0.0) / max(toward.y, 0.15), 3000.0);
    let step = metres / max(steps, 1.0);
    var depth = 0.0;
    for (var k = 0.0; k < min(steps, 8.0); k += 1.0) {
        depth += cloud_density(place + toward * (step * (k + 0.5)), at, false) * step;
    }
    return depth;
}

// What a view ray meets of the clouds.
struct Cloud {
    // The light to the camera, and what is let through of what is behind.
    light: vec3f,
    through: f32,
    // The way to it, metres: the mean of where the ray's light comes from. The longest march's for none.
    metres: f32,
}

// Shell `at` along `ray` from `eye` (origin-relative), `steps` places of it, moved by `jitter` of a step.
fn march_shell(eye: vec3f, ray: vec3f, at: u32, steps: f32, light_steps: f32, jitter: f32) -> Cloud {
    let shell = look.shells[at];
    let far = look.cloud_steps.z;
    let none = Cloud(vec3f(0.0), 1.0, far);
    // a camera on the ground is a metre over it, or the horizon is under its feet
    let height = max(eye.y + look.cloud_sun.w, 1.0);
    if (shell.shape.w < 0.5) {
        return none;
    }
    let span = shell_span(height, ray.y, shell.bounds.x, shell.bounds.y);
    if (span.x > span.y || span.x > far) {
        return none;
    }
    let step = (min(span.y, far) - span.x) / max(steps, 1.0);
    let toward = cloud_phase(dot(ray, look.cloud_sun.xyz));
    let start = vec3f(shell.wind.x + eye.x, 0.0, shell.wind.y + eye.z);
    var light = vec3f(0.0);
    var through = 1.0;
    var ways = 0.0;
    for (var i = 0.0; i < min(steps, 128.0); i += 1.0) {
        if (through < 0.01) {
            break;
        }
        let way = span.x + step * (i + jitter);
        let place = start + vec3f(ray.x * way, height_after(height, ray.y, way), ray.z * way);
        let density = cloud_density(place, at, true);
        if (density > 0.0) {
            let depth = depth_to_light(place, at, light_steps);
            let h = clamp((place.y - shell.bounds.x) / max(shell.bounds.y - shell.bounds.x, 1.0), 0.0, 1.0);
            // thin cloud has turned little light yet: Schneider's "powder"
            let direct = toward * cloud_through(depth) * (1.0 - 0.5 * exp(-2.0 * depth));
            let turned = shell.colour.rgb * (look.cloud_light.rgb * direct + look.cloud_ambient.rgb * (0.4 + 0.6 * h));
            let passed = exp(-density * step);
            let share = through * (1.0 - passed);
            light += turned * share;
            ways += way * share;
            through *= passed;
        }
    }
    let met = 1.0 - through;
    if (met <= 0.0) {
        return none;
    }
    // a far cloud goes over into the sky
    let seen = 1.0 - smoothstep(0.5 * far, far, span.x);
    return Cloud(light * seen, mix(1.0, through, seen), ways / met);
}

// Every shell along `ray`, the lower one, which comes first in `look`, before the other.
fn march_clouds(eye: vec3f, ray: vec3f, steps: f32, light_steps: f32, jitter: f32) -> Cloud {
    let near = march_shell(eye, ray, 0u, steps, light_steps, jitter);
    if (near.through < 0.01) {
        return near;
    }
    let far = march_shell(eye, ray, 1u, steps, light_steps, jitter);
    let through = near.through * far.through;
    let of_near = 1.0 - near.through;
    let of_far = near.through * (1.0 - far.through);
    let metres = select((near.metres * of_near + far.metres * of_far) / max(of_near + of_far, 1e-6), look.cloud_steps.z, of_near + of_far <= 1e-6);
    return Cloud(near.light + far.light * near.through, through, metres);
}

// The optical depth of the shells between the ground at `place` (origin-relative x and z) and the light, over at most
// `reach` metres of each (Unreal's `ShadowTracingDistance`): a low sun's ray crosses tens of kilometres of a shell.
fn depth_over(place: vec2f, reach: f32) -> f32 {
    let toward = look.cloud_sun.xyz;
    let mu = max(toward.y, 0.0);
    var depth = 0.0;
    for (var at = 0u; at < 2u; at++) {
        let shell = look.shells[at];
        let span = shell_span(0.0, mu, shell.bounds.x, shell.bounds.y);
        if (shell.shape.w < 0.5 || span.x > span.y) {
            continue;
        }
        let step = (min(span.y, span.x + reach) - span.x) / 8.0;
        for (var k = 0.0; k < 8.0; k += 1.0) {
            let way = span.x + step * (k + 0.5);
            let there = vec3f(shell.wind.x + place.x + toward.x * way, height_after(0.0, mu, way), shell.wind.y + place.y + toward.z * way);
            depth += cloud_density(there, at, false) * step;
        }
    }
    return depth;
}
