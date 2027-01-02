// The lights a pixel is lit by: the suns, then the local lights of its cluster, and the ambient lights (task D9a's
// chunk).
//
// A LIGHT PASSES OVER an instance that is on none of its layers, whatever its kind, and lets no shadow fall on one whose
// `LIT_RECEIVES_SHADOWS` is clear: both are told by numbers the pixel has, before anything of the light is read.

// The local lights and the ambient lights of some layers alone, a record each (`render_shader::lighting::LightRecord`),
// and the clusters: a word each, the place of its first reference, then the references, two a word, each a record's
// place (`render_shader::lighting::bind`).
@group(3) @binding(7) var<storage, read> lights: array<vec4u>;
@group(3) @binding(8) var<storage, read> clusters: array<u32>;

// The `vec4u`s of a record.
const LIGHT_RECORD: u32 = 5u;

// `Light.kind`, as `render_abi::tables::light_kind`.
const LIGHT_SUN: u32 = 0u;
const LIGHT_POINT: u32 = 1u;
const LIGHT_SPOT: u32 = 2u;
const LIGHT_AREA: u32 = 4u;

// `Light.marks`: the many lights' table holds the light, and it casts a shadow that no map of its own holds
// (`LightRecord::SAMPLED`, `UNMAPPED`).
const LIGHT_SAMPLED: u32 = 8u;
const LIGHT_UNMAPPED: u32 = 128u;

// One light, whatever the kind: what a sun's row (`Sun`) or a local light's record says of it.
struct Light {
    kind: u32,
    // Its row in the light table.
    row: u32,
    // The layers it lights.
    layers: u32,
    // rgb: its linear colour times its intensity.
    colour: vec3f,
    // The way it points (a sun: the way its light travels, of any length but 0), and its +X (an area light's width).
    direction: vec3f,
    tangent: vec3f,
    // Where it is and how far it reaches, metres; 0: without end. None of a sun.
    position: vec3f,
    range: f32,
    // Babylon's `Light.radius`: what widens the highlight.
    radius: f32,
    // A spot's cone: the scale and the bias its cosine takes to the falloff.
    cone: vec2f,
    // An area light's `render_abi::tables::area_shape`, width and height.
    shape: u32,
    size: vec2f,
    // Each plus one, 0 for none: its shadow map (a sun's slot in `shadows`, a local light's record in
    // `light_shadows`; with `SHADOW_PAGED` its shadow is of the virtual maps' pages, `lighting/pages.wgsl`), its channel
    // of the contact shadows, its cookie and its profile.
    shadow: u32,
    contact: u32,
    cookie: u32,
    profile: u32,
    // `LIGHT_SAMPLED`, `LIGHT_UNMAPPED`; none of a sun.
    marks: u32,
}

// How a light reaches a pixel.
struct Toward {
    // To the light, of length 1.
    direction: vec3f,
    // Metres; of a sun the length of its direction, as Babylon reads it.
    distance: f32,
    // The falloff by distance and cone; 1 of a sun. 0: it does not reach the pixel.
    attenuation: f32,
    n_dot_l: f32,
}

// Sun `at` of the view's row as it shines at `position`: the sky's clouds are before it.
fn sun_light(at: u32, position: vec3f) -> Light {
    let sun = lighting.suns[at];
    var light: Light;
    light.kind = LIGHT_SUN;
    light.row = sun.which.x;
    light.layers = sun.which.z;
    light.colour = sun.radiance.rgb * cloud_shadow(at, position);
    light.direction = sun.direction.xyz;
    light.radius = sun.direction.w;
    light.shadow = sun.which.y;
    light.contact = sun.which.w & 0xffffu;
    light.cookie = sun.which.w >> 16u;
    return light;
}

// The local lights without end, which reach every pixel and are in no cluster: x the first place in the clusters'
// references, y how many. Called under `LIGHTING_CLUSTERED`.
fn endless_lights() -> vec2u {
    return lighting.cluster_refs.xw;
}

// The other local lights that may reach `p`: x the first place in the clusters' references, y how many. Called under
// `LIGHTING_CLUSTERED`. A light of another cluster does not reach `p`; one of this may not either. The pixel's cluster
// is that of its place in the view's rectangle and of its view depth, which is a distance along the view's axis in an
// orthographic view too; a depth before the first slice or past the last is in it.
fn cluster_lights(p: LitPoint) -> vec2u {
    let grid = lighting.clusters.xyz;
    let depth = max(view_depth(view.view, p.position), 1e-30);
    let slice = floor(log(depth) * lighting.cluster_scale.x + lighting.cluster_scale.y);
    // (a slice before the first in the buffer wraps past the last)
    let held = u32(clamp(slice, 0.0, f32(grid.z) - 1.0)) - lighting.cluster_refs.y;
    if (held >= lighting.cluster_refs.z) {
        return vec2u(0u);
    }
    // from the left and from the bottom
    let across = (p.frag.xy - lighting.rect.xy) / lighting.rect.zw;
    let tile = vec2u(clamp(floor(vec2f(across.x, 1.0 - across.y) * vec2f(grid.xy)), vec2f(0.0), vec2f(grid.xy) - 1.0));
    let cluster = lighting.clusters.w + (held * grid.y + tile.y) * grid.x + tile.x;
    let first = clusters[cluster];
    return vec2u(lighting.cluster_refs.x + first, clusters[cluster + 1u] - first);
}

// Where the record of the reference at place `at` begins in `lights`.
fn light_record(at: u32) -> u32 {
    return ((clusters[at >> 1u] >> ((at & 1u) * 16u)) & 0xffffu) * LIGHT_RECORD;
}

// Whether `p` is within the reach of the light of a cluster the reference at place `at` names: one read, where the whole light
// is five.
fn light_in_reach(p: LitPoint, at: u32) -> bool {
    let place = bitcast<vec4f>(lights[light_record(at)]);
    let offset = place.xyz - p.position;
    return dot(offset, offset) < place.w * place.w;
}

// The local light the reference at place `at` names.
fn local_light(at: u32) -> Light {
    let record = light_record(at);
    let place = bitcast<vec4f>(lights[record]);
    let colour = lights[record + 1u];
    let direction = bitcast<vec4f>(lights[record + 2u]);
    let tangent = lights[record + 3u];
    let last = lights[record + 4u];
    var light: Light;
    light.kind = tangent.w & 7u;
    light.shape = (tangent.w >> 4u) & 7u;
    light.marks = tangent.w & (LIGHT_SAMPLED | LIGHT_UNMAPPED);
    light.row = tangent.w >> 8u;
    light.layers = colour.w;
    light.colour = bitcast<vec3f>(colour.xyz);
    light.direction = direction.xyz;
    light.tangent = bitcast<vec3f>(tangent.xyz);
    light.position = place.xyz;
    light.range = place.w;
    light.radius = direction.w;
    // a spot's cone or an area light's size: the kind says which
    light.cone = bitcast<vec2f>(last.xy);
    light.size = light.cone;
    light.shadow = last.z & 0xffffu;
    light.contact = last.z >> 16u;
    light.cookie = last.w & 0xffffu;
    light.profile = last.w >> 16u;
    return light;
}

// What of a light `squared` metres squared away is left there, for one that reaches `range` metres (0: without end):
// glTF's falloff, the inverse square let down to nothing at the range's end (pbrDirectLightingFalloffFunctions'
// `computeDistanceLightFalloff_GLTF`).
fn distance_falloff(squared: f32, range: f32) -> f32 {
    var window = 1.0;
    if (range > 0.0) {
        let share = squared / (range * range);
        window = saturate(1.0 - share * share);
    }
    return window * window / max(squared, 0.0000001);
}

// What of a spot of cone `cone` goes a way whose cosine to its direction is `cosine`
// (`computeDirectionalLightFalloff_GLTF`).
fn cone_falloff(cosine: f32, cone: vec2f) -> f32 {
    let share = saturate(cosine * cone.x + cone.y);
    return share * share;
}

// How `light` reaches `p`: a sun (pbrDirectLightingSetupFunctions 28, lightFragment 43-93, DIRLIGHT); a point or a spot
// light (`computePointAndSpotPreLightingInfo`, with USEGLTFLIGHTFALLOFF); an area light by its range alone (`area_toward`).
fn toward_light(p: LitPoint, light: Light) -> Toward {
    if (light.kind == LIGHT_SUN) {
        let to = directional_light(light.direction);
        return Toward(to.xyz, to.w, 1.0, directional_n_dot_l(p.normal, to.xyz));
    }
    if (light.kind == LIGHT_AREA) {
        return area_toward(p, light);
    }
    if (light.kind != LIGHT_POINT && light.kind != LIGHT_SPOT) {
        return Toward();
    }
    let offset = light.position - p.position;
    let squared = dot(offset, offset);
    let distance = max(sqrt(squared), 0.0000001);
    // (a point the light stands on has no way to it, and is lit as one seen edge on)
    let direction = offset / distance;
    var attenuation = distance_falloff(squared, light.range);
    // a profile says what goes each way in the place of the cone
    if (light.kind == LIGHT_SPOT && light.profile == 0u) {
        attenuation *= cone_falloff(-dot(light.direction, direction), light.cone);
    }
    return Toward(direction, distance, attenuation, directional_n_dot_l(p.normal, direction));
}

// What of `light` its shadows let through: all of it for an instance that receives none; where a virtual shadow map holds
// the light its mask, else its shadow map; and the contact shadows.
fn light_shadow(p: LitPoint, light: Light, toward: Toward) -> f32 {
    if ((p.lit & LIT_RECEIVES_SHADOWS) == 0u) {
        return 1.0;
    }
    var shadow = virtual_shadow(p, light);
    if (shadow < 0.0) {
        if ((lighting.counts.x & LIGHTING_PAGES) != 0u) {
            // the pages stand where its map would: a view without masks, in a World with more lights than they hold
            shadow = 1.0;
        } else if (light.kind == LIGHT_SUN) {
            shadow = sun_shadow(light.shadow, p.position, p.geometric_normal);
        } else {
            shadow = local_shadow(p, light, toward);
        }
    }
    return shadow * contact_shadow(p, light);
}

// Adds what `p` reflects of `source` to `sum`: steps 2 to 5 of `colour.wgsl`'s order, one body for every kind of light.
fn add_light(p: LitPoint, source: Light, sum: ptr<function, Lobes>) {
    if ((source.layers & p.layers) == 0u) {
        return;
    }
    let toward = toward_light(p, source);
    var attenuation = toward.attenuation * light_profile(source, toward);
#ifdef SLOTS_LIGHTING
    var gbuffer = slots_gbuffer(p);
    var pixel = slots_pixel(p);
    var light = LightCtx(source.row, toward.direction, source.colour, attenuation, 1.0, toward.n_dot_l);
    // `light.atten` is kept: 0 skips the light, its shadow with it.
    //@slot lightSkip
    attenuation = light.atten;
#endif
    if (attenuation == 0.0) {
        return;
    }
    let colour = source.colour * attenuation;
    var lobes: Lobes;
    if (source.kind == LIGHT_AREA) {
        var form = area_form(p, source);
#ifdef SLOTS_LIGHTING
        {
            var area = AreaCtx(form.diffuse, form.specular, form.fresnel);
            //@slot areaLighting
            //@slot areaSpecularFresnel
            form = AreaForm(area.area_diffuse, area.area_specular, area.area_fresnel);
        }
#endif
        lobes = area_lobes(p, form, colour);
    } else {
        let roughness = light_roughness(p.roughness, source.radius, toward.distance);
        lobes.diffuse = diffuse_lighting(p.albedo, DIFFUSE_ROUGHNESS, toward.n_dot_l, p.n_dot_v, dot(toward.direction, p.view_dir), colour);
        lobes.specular = specular_lighting(p.normal, p.view_dir, toward.direction, toward.n_dot_l, p.n_dot_v, roughness, p.aa.x, p.f0, p.f90, colour);
    }
#ifdef SLOTS_LIGHTING
    {
        // This light's own two lobes, before its cookie, its shadow and the albedo.
        var totals = TotalsCtx(lobes.diffuse, lobes.specular);
        //@slot directDiffuse
        //@slot directSpecular
        lobes = Lobes(totals.diffuse, totals.specular);
    }
#endif
    var cookie = light_cookie(p, source, toward);
    var shadow = light_shadow(p, source, toward);
    let share = many_share(p, source);
    if (share >= 0.0) {
        shadow = share;
#ifndef BLENDED
        // (what the cookies take is in the share)
        cookie = vec3f(1.0);
#endif
    }
#ifdef SLOTS_LIGHTING
    light.shadow = shadow;
    //@slot lightShadow
    shadow = light.shadow;
#endif
    (*sum).diffuse += lobes.diffuse * cookie * shadow;
    (*sum).specular += lobes.specular * cookie * shadow;
}

// The lights that may reach a pixel, told apart by their place: the suns, the lights without end, its cluster's.
//
// ONE LOOP goes over them all, for a shader's compiler puts a function's whole body wherever it is called: with a loop a
// kind of light, each of them held every filter of every shadow and both integrals of an area light, and the fog's kernel
// was 17 seconds of compiling on a desktop card.
struct LightWalk {
    suns: u32,
    // The first reference (`local_light`) and how many.
    endless: vec2u,
    found: vec2u,
    count: u32,
}

fn lights_about(p: LitPoint) -> LightWalk {
    var walk: LightWalk;
    walk.suns = min(lighting.counts.y, 4u);
    if ((lighting.counts.x & LIGHTING_CLUSTERED) != 0u) {
        walk.endless = endless_lights();
        walk.found = cluster_lights(p);
    }
    walk.count = walk.suns + walk.endless.y + walk.found.y;
    return walk;
}

// Light `at` of `walk`. One of the cluster's that does not reach `p` is on no layer, and lights nothing; nor does one with a
// mark of `taken`, unless it is of the kind `but` (`LIGHT_SUN`: whatever its kind).
fn light_about(p: LitPoint, walk: LightWalk, at: u32, taken: u32, but: u32) -> Light {
    if (at < walk.suns) {
        return sun_light(at, p.position);
    }
    let local = at - walk.suns;
    let is_found = local >= walk.endless.y;
    let reference = select(walk.endless.x + local, walk.found.x + (local - walk.endless.y), is_found);
    // (a word of a light the pixel leaves to another pass, where the whole is twenty)
    let word = lights[light_record(reference) + 3u].w;
    if ((word & taken) != 0u && (word & 7u) != but) {
        return Light();
    }
    if (is_found && !light_in_reach(p, reference)) {
        return Light();
    }
    return local_light(reference);
}

// The direct light `p` reflects: the suns, then the local lights of its cluster. Where the many lights' pass lit its pixel
// the lights of that pass's table are left to `many_lights`.
fn direct_light(p: LitPoint) -> Lobes {
    var sum = Lobes(vec3f(0.0), vec3f(0.0));
    let walk = lights_about(p);
    let taken = select(0u, LIGHT_SAMPLED, many_lit(p));
    for (var at = 0u; at < walk.count; at++) {
        add_light(p, light_about(p, walk, at, taken, LIGHT_SUN), &sum);
    }
    return sum;
}

// What the ambient lights add to the irradiance: the same from every direction, so they have no highlight (Babylon's
// hemispheric light draws one about its direction; ruling R159). Those of some layers alone are records.
fn ambient_irradiance(p: LitPoint) -> vec3f {
    var sum = lighting.ambient_radiance.rgb;
    for (var at = 0u; at < lighting.ambient_masked.y; at++) {
        let light = lights[(lighting.ambient_masked.x + at) * LIGHT_RECORD + 1u];
        if ((light.w & p.layers) != 0u) {
            sum += bitcast<vec3f>(light.xyz);
        }
    }
    return sum;
}
