// The lights a pixel is lit by: the suns, then the local lights of its cluster, and the ambient light (task D9a's chunk;
// the clusters' and the local lights' bodies answer "none" until it).

// The local lights, a record each, and the clusters: ranges, then packed references (`render_shader::lighting::bind`).
@group(3) @binding(7) var<storage, read> lights: array<vec4u>;
@group(3) @binding(8) var<storage, read> clusters: array<u32>;

// `Light.kind`, as `render_abi::tables::light_kind`.
const LIGHT_SUN: u32 = 0u;
const LIGHT_POINT: u32 = 1u;
const LIGHT_SPOT: u32 = 2u;
const LIGHT_AREA: u32 = 4u;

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
    // `light_shadows`), its channel of the contact shadows, its cookie and its profile.
    shadow: u32,
    contact: u32,
    cookie: u32,
    profile: u32,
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

// Sun `at` of the view's row.
fn sun_light(at: u32) -> Light {
    let sun = lighting.suns[at];
    var light: Light;
    light.kind = LIGHT_SUN;
    light.row = sun.which.x;
    light.layers = sun.which.z;
    light.colour = sun.radiance.rgb;
    light.direction = sun.direction.xyz;
    light.radius = sun.direction.w;
    light.shadow = sun.which.y;
    return light;
}

// The local lights that may reach `p`: x the first place in the clusters' references, y how many. Called under
// `LIGHTING_CLUSTERED`. (D9a: the cluster of `p.frag.xy` in `lighting.rect` and of the slice of
// `view_depth(view.view, p.position)`.)
fn cluster_lights(p: LitPoint) -> vec2u {
    return vec2u(0u);
}

// The local light the reference at place `at` names.
fn local_light(at: u32) -> Light {
    return Light();
}

// How `light` reaches `p`: a sun (pbrDirectLightingSetupFunctions 28, lightFragment 43-93, DIRLIGHT); a local light
// not at all until D9a.
fn toward_light(p: LitPoint, light: Light) -> Toward {
    if (light.kind != LIGHT_SUN) {
        return Toward();
    }
    let to = directional_light(light.direction);
    return Toward(to.xyz, to.w, 1.0, directional_n_dot_l(p.normal, to.xyz));
}

// What of `light` its shadows let through: where a virtual shadow map holds the light its mask, else its shadow map; and
// the contact shadows.
fn light_shadow(p: LitPoint, light: Light, toward: Toward) -> f32 {
    var shadow = virtual_shadow(p, light);
    if (shadow < 0.0) {
        if (light.kind == LIGHT_SUN) {
            shadow = sun_shadow(light.shadow, p.position);
        } else {
            shadow = local_shadow(p, light, toward);
        }
    }
    return shadow * contact_shadow(p, light);
}

// Adds what `p` reflects of `source` to `sum`: steps 2 to 5 of `colour.wgsl`'s order, one body for every kind of light.
fn add_light(p: LitPoint, source: Light, sum: ptr<function, Lobes>) {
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
    let cookie = light_cookie(p, source, toward);
    var shadow = light_shadow(p, source, toward);
#ifdef SLOTS_LIGHTING
    light.shadow = shadow;
    //@slot lightShadow
    shadow = light.shadow;
#endif
    (*sum).diffuse += lobes.diffuse * cookie * shadow;
    (*sum).specular += lobes.specular * cookie * shadow;
}

// The direct light `p` reflects: the suns, then the local lights of its cluster.
fn direct_light(p: LitPoint) -> Lobes {
    var sum = Lobes(vec3f(0.0), vec3f(0.0));
    let suns = min(lighting.counts.y, 4u);
    for (var at = 0u; at < suns; at++) {
        add_light(p, sun_light(at), &sum);
    }
    if ((lighting.counts.x & LIGHTING_CLUSTERED) != 0u) {
        let found = cluster_lights(p);
        for (var at = 0u; at < found.y; at++) {
            add_light(p, local_light(found.x + at), &sum);
        }
    }
    return sum;
}

// The ambient light as a light with lobes (lightFragment 41-137, HEMILIGHT): its diffuse mix and its specular lobe about
// its direction, as Babylon draws the engine's ambient Light. (Ruling R159, D9a's, moves it to `ambient_irradiance`.)
fn ambient_light(p: LitPoint) -> Lobes {
    let radiance = lighting.ambient_radiance.rgb;
    let direction = normalize(lighting.ambient_direction.xyz);
    let n_dot_l = hemispheric_n_dot_l(p.normal, lighting.ambient_direction.xyz);
    return Lobes(
        hemispheric_diffuse(radiance, radiance, n_dot_l),
        specular_lighting(p.normal, p.view_dir, direction, n_dot_l, p.n_dot_v, p.roughness, p.aa.x, p.f0, p.f90, radiance),
    );
}

// What the ambient light adds to the irradiance.
fn ambient_irradiance(p: LitPoint) -> vec3f {
    return vec3f(0.0);
}
