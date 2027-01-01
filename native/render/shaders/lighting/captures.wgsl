// What was captured of the World: reflection probes, and the volumes of irradiance probes (task D13b's chunk; ruling R164:
// both chosen a pixel, with continuous weights). Absent: `LIGHTING_CAPTURES` and `LIGHTING_PROBE_VOLUMES` are clear.
// Records of a kind are `lighting.captures`' lane of them from `lighting.capture_first`'s: x probes, y planar probes, z
// volumes, w cookies. `render-core/src/lights/probe.rs` writes the two kinds read here, and says which are there: those whose
// box a camera sees, the one that wins first.
//
// CHOSEN BY A LOOP, not through the clusters: a World has a few boxes (the samples' largest, sixteen) and a view sees fewer,
// so a pixel tests every record, three reads and a rotation each, and a list a cluster would cost two reads before the first
// of them. A pixel that is covered stops there.
//
// THE BLEND is Unreal's (`CompositeReflectionCapturesAndSkylight`): from the smallest box out, each probe gives its weight of
// what the ones before it left, and the environment takes the rest. A weight is 0 on the box's faces and 1 `blendDistance`
// inside them, with no corner at either end, so nothing jumps where a box begins, ends or crosses another. A cube holds
// what was drawn, times how much of it was drawn (its alpha): where a capture saw no surface, no sky and no background, the
// environment shows through at the strength it has now.
//
// THE INTENSITY of the environment multiplies the environment alone. A capture holds the light at the strength it was taken
// at, as Unreal's do (its captures have a brightness of their own, and the sky light's scales the sky light); Babylon
// multiplies every probe by it a second time.

// A cube a slot: its levels are the environment's (`environment/filter.wgsl`), of the light and of the alpha.
@group(3) @binding(14) var capture_cubes: texture_cube_array<f32>;
// Its first slice: row `slot` is a cube's harmonics, irradiance over pi against `environment/light.wgsl`'s nine functions,
// and in alpha the same of what was drawn. After it, the volumes: `probeVolume/pack.ts`' texels, each volume from its slice.
@group(3) @binding(19) var irradiance_volume: texture_3d<f32>;

// vec4u's a record, of a probe and of a volume.
const CAPTURE_RECORD: u32 = 4u;
// Below this share of the light nothing more is looked for (Unreal's 0.001).
const CAPTURE_LEAST: f32 = 0.001;
// The probe's reflections are of the box about it, not of the far away.
const PROBE_BOX_PROJECTION: u32 = 1u;
// The roughness a volume's light begins to correct the specular at, and at which it does so whole (Unreal's
// r.ReflectionEnvironmentBeginMixingRoughness and r.ReflectionEnvironmentEndMixingRoughness).
const MIXING_BEGIN: f32 = 0.1;
const MIXING_END: f32 = 0.3;
const LUMINANCE: vec3f = vec3f(0.2126, 0.7152, 0.0722);

// `v` turned by the unit quaternion `q`.
fn capture_turn(q: vec4f, v: vec3f) -> vec3f {
    return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v);
}

// A probe about a pixel: its weight there, and what is needed to look into its cube.
struct ProbeAt {
    weight: f32,
    slot: i32,
    side: f32,
    // The array's level its cube begins at: a cube of fewer texels than the array's stands in the smaller levels.
    first_level: f32,
    intensity: f32,
    projected: bool,
    extent: vec3f,
    // The box's axes to the world's, and the pixel from its middle along its own axes.
    rotation: vec4f,
    local: vec3f,
}

// Record `at` as the pixel at `position` sees it.
fn probe_at(at: u32, position: vec3f) -> ProbeAt {
    let first = lighting.capture_first.x + at * CAPTURE_RECORD;
    let centre = captures[first];
    let box_half = bitcast<vec4f>(captures[first + 1u]);
    let rotation = bitcast<vec4f>(captures[first + 2u]);
    let local = capture_turn(vec4f(-rotation.xyz, rotation.w), position - bitcast<vec3f>(centre.xyz));
    let depth = box_half.xyz - abs(local);
    let inside = min(depth.x, min(depth.y, depth.z));
    var out: ProbeAt;
    if inside < 0.0 {
        return out;
    }
    let more = captures[first + 3u];
    out.weight = 1.0;
    if box_half.w > 0.0 {
        out.weight = smoothstep(0.0, box_half.w, inside);
    }
    out.slot = i32(centre.w);
    out.side = bitcast<f32>(more.w);
    out.intensity = bitcast<f32>(more.x);
    out.first_level = f32(more.y >> 8u);
    out.projected = (more.y & PROBE_BOX_PROJECTION) != 0u;
    out.extent = box_half.xyz;
    out.rotation = rotation;
    out.local = local;
    return out;
}

// How many probes the view reads: none while it draws a face of one, which must not hold the probes' own picture (theirs
// of the frame before, its own among them).
fn probes_seen() -> u32 {
    if (lighting.counts.x & LIGHTING_CAPTURES) == 0u {
        return 0u;
    }
    let count = lighting.captures.x;
    // (every record holds the row of the view that captures, plus one)
    return select(count, 0u, captures[lighting.capture_first.x + 3u].z == lighting.counts.w + 1u);
}

// The world direction the cube is asked along for the ray `reflected` from the pixel: the ray's own; or with the box
// projection the direction from the box's middle, where the cube was taken, to where the ray leaves the box.
fn probe_direction(probe: ProbeAt, reflected: vec3f) -> vec3f {
    if !probe.projected {
        return reflected;
    }
    let ray = capture_turn(vec4f(-probe.rotation.xyz, probe.rotation.w), reflected);
    // a ray along a face meets it nowhere: a very small slope stands in for none, on either side
    let slope = select(ray, vec3f(1e-6), abs(ray) < vec3f(1e-6));
    let faces = max((probe.extent - probe.local) / slope, (-probe.extent - probe.local) / slope);
    return capture_turn(probe.rotation, probe.local + ray * min(faces.x, min(faces.y, faces.z)));
}

// The level a cube of `side` texels a face, filtered to its last level, keeps the alpha `alpha` in
// (`environment_level`'s rule).
fn probe_level(side: f32, alpha: f32) -> f32 {
    return clamp(0.8 * log2(max(alpha * side, 1e-6)), 0.0, log2(side));
}

// The irradiance over pi the cube in `slot` gives a surface of the normal `n`; in w how much of it was drawn.
fn probe_harmonics(slot: i32, n: vec3f) -> vec4f {
    let sum = textureLoad(irradiance_volume, vec3i(0, slot, 0), 0)
        + textureLoad(irradiance_volume, vec3i(1, slot, 0), 0) * n.y
        + textureLoad(irradiance_volume, vec3i(2, slot, 0), 0) * n.z
        + textureLoad(irradiance_volume, vec3i(3, slot, 0), 0) * n.x
        + textureLoad(irradiance_volume, vec3i(4, slot, 0), 0) * (n.x * n.y)
        + textureLoad(irradiance_volume, vec3i(5, slot, 0), 0) * (n.y * n.z)
        + textureLoad(irradiance_volume, vec3i(6, slot, 0), 0) * (3.0 * n.z * n.z - 1.0)
        + textureLoad(irradiance_volume, vec3i(7, slot, 0), 0) * (n.x * n.z)
        + textureLoad(irradiance_volume, vec3i(8, slot, 0), 0) * (n.x * n.x - n.y * n.y);
    return vec4f(max(sum.rgb, vec3f(0.0)), clamp(sum.a, 0.0, 1.0));
}

// The irradiance over pi of the probes about `position` on a surface of the normal `n`, over `otherwise`.
fn probe_irradiance(position: vec3f, n: vec3f, otherwise: vec3f) -> vec3f {
    let count = probes_seen();
    var sum = vec3f(0.0);
    var left = 1.0;
    for (var at = 0u; at < count && left > CAPTURE_LEAST; at++) {
        let probe = probe_at(at, position);
        if probe.weight > 0.0 {
            let light = probe_harmonics(probe.slot, n) * probe.weight;
            sum += light.rgb * (probe.intensity * left);
            left *= 1.0 - light.a;
        }
    }
    return sum + otherwise * left;
}

// The irradiance over pi of the volumes about `p` on a surface facing `n`, each times its share; in w the share they leave.
// A volume is read a little off the surface (its normal bias), so that no probe behind a wall lights its front.
fn volumes_along(p: LitPoint, n: vec3f) -> vec4f {
    var sum = vec3f(0.0);
    var left = 1.0;
    if (lighting.counts.x & LIGHTING_PROBE_VOLUMES) == 0u {
        return vec4f(sum, left);
    }
    for (var at = 0u; at < lighting.captures.z && left > CAPTURE_LEAST; at++) {
        let first = lighting.capture_first.z + at * CAPTURE_RECORD;
        // the least corner and the blend distance; the size and the bias; the probes an axis and the intensity
        let corner = bitcast<vec4f>(captures[first]);
        let size = bitcast<vec4f>(captures[first + 1u]);
        let into = p.position - corner.xyz;
        let near = min(into, size.xyz - into);
        let inside = min(near.x, min(near.y, near.z));
        if inside < 0.0 {
            continue;
        }
        let weight = select(1.0, clamp(inside / max(corner.w, 1e-6), 0.0, 1.0), corner.w > 0.0);
        let probes = bitcast<vec4f>(captures[first + 2u]);
        let grid = clamp((into + p.normal * size.w) / size.xyz, vec3f(0.0), vec3f(1.0)) * (probes.xyz - 1.0) + 0.5;
        // the slice the volume begins at, and one over the texture's size
        let texture_of = captures[first + 3u];
        let texel = bitcast<vec3f>(texture_of.yzw);
        // the three channels stand side by side; between the outer texels' middles, so no two are ever blended
        var place = vec3f(grid.xy, grid.z + f32(texture_of.x)) * texel;
        let next = probes.x * texel.x;
        let along = vec4f(1.0, n);
        let red = dot(textureSampleLevel(irradiance_volume, linear_clamp, place, 0.0), along);
        place.x += next;
        let green = dot(textureSampleLevel(irradiance_volume, linear_clamp, place, 0.0), along);
        place.x += next;
        let blue = dot(textureSampleLevel(irradiance_volume, linear_clamp, place, 0.0), along);
        sum += max(vec3f(red, green, blue), vec3f(0.0)) * (probes.w * weight * left);
        left *= 1.0 - weight;
    }
    return vec4f(sum, left);
}

// What a cube's light is multiplied by where volumes know better how much light reaches the pixel (a cube taken in the middle
// of a room lights its corners as brightly): Unreal's mixing of its captures with the lightmaps (`ComputeMixingWeight`),
// the volumes' irradiance in the mirrored direction over the cubes'. A smooth surface mirrors what is there and is left
// alone. Where global illumination was gathered its answer takes the cube's place, and nothing is asked here.
fn volume_correction(p: LitPoint, reflected: vec3f, roughness: f32) -> f32 {
    let mixing = smoothstep(MIXING_BEGIN, MIXING_END, roughness);
    if (lighting.counts.x & LIGHTING_PROBE_VOLUMES) == 0u || mixing == 0.0 {
        return 1.0;
    }
#ifndef BLENDED
    if lighting.screen_indirect.w >= 0 {
        return 1.0;
    }
#endif
    let volumes = volumes_along(p, reflected);
    let share = 1.0 - volumes.w;
    let cubes = dot(probe_irradiance(p.position, reflected, sky_irradiance(reflected)), LUMINANCE);
    if share <= 0.0 || cubes < 1e-4 {
        return 1.0;
    }
    return mix(1.0, clamp(dot(volumes.rgb, LUMINANCE) / (share * cubes), 0.0, 2.0), mixing * share);
}

// The light the probes about `p` hold from the direction `reflected` (`mirrored_direction`'s), for a surface of the
// perceptual roughness `roughness`; `otherwise` (the environment's) where none reaches, and what their weights leave of it.
//
// `reflected` is bent towards the normal already (ruling R172), and the box projection comes after: the bend says which
// ray a rough surface gathers most along, a direction at the pixel; the projection says where that ray ends in the room.
// Bent after it, the direction would be one from the box's middle, about which the surface's normal says nothing.
fn probe_radiance(p: LitPoint, reflected: vec3f, roughness: f32, otherwise: vec3f) -> vec3f {
    let count = probes_seen();
    var sum = vec3f(0.0);
    var left = 1.0;
    for (var at = 0u; at < count && left > CAPTURE_LEAST; at++) {
        let probe = probe_at(at, p.position);
        if probe.weight > 0.0 {
            let level = probe.first_level + probe_level(probe.side, roughness * roughness);
            let along = probe_direction(probe, reflected);
            let light = textureSampleLevel(capture_cubes, linear_clamp, along, probe.slot, level) * probe.weight;
            sum += light.rgb * (probe.intensity * left);
            left *= 1.0 - light.a;
        }
    }
    return (sum + otherwise * left) * volume_correction(p, reflected, roughness);
}

// The irradiance over pi the volumes about `p` hold; `otherwise` where none reaches, and what their weights leave of it.
fn volume_irradiance(p: LitPoint, otherwise: vec3f) -> vec3f {
    // a volume knows the light where the pixel is, a probe that of its room's middle: volumes first, then probes
    let volumes = volumes_along(p, p.normal);
    if volumes.w <= CAPTURE_LEAST {
        return volumes.rgb;
    }
    return volumes.rgb + probe_irradiance(p.position, p.normal, otherwise) * volumes.w;
}
