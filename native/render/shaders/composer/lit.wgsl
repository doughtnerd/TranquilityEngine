// The composer's worked example: a forward lit template on the composer (task D2; chunk `composer/lit`, the
// template of `render-shader`'s tests `tests/variants.rs`). Not drawn by any pass; it shows the shape a template takes
// on the composer, which the geometry template's move (task D3′) follows:
//
// - no binding line: the bindings come from the shader's layout table (chunk `composer/bindings`);
// - no struct of a slot's context: they come from the composer's table (chunk `composer/contexts`);
// - the chunks it needs (`composer/scene`, `composer/brdf`) are found by the names it reads, its declared inputs;
// - its variants are the features `UV`, `BASE_COLOUR_MAP`, `NORMAL_MAP`, `CUTOUT`, `SHADOWS`, resolved by `#ifdef`;
// - each slot's marker sits where a `var` of the slot's context is in scope (`vertex`, `surface`, `gbuffer`, `pixel`,
//   `light`, `totals`, `env`), and each value slot's target is a `var` (`cutoff`).
//
// Engine WGSL is written to Tint's uniformity rule: every texture is sampled before the cutout's `discard`.

struct VertexIn {
    @location(0) position: vec3f,
    @location(1) normal: vec3f,
#ifdef UV
    @location(2) uv: vec2f,
#endif
}

struct VertexOut {
    @builtin(position) clip: vec4f,
    @location(0) pos_w: vec3f,
    @location(1) normal_w: vec3f,
    @location(2) uv: vec2f,
}

//@slot vertex.definitions

@vertex
fn vertex_main(in: VertexIn, @builtin(instance_index) instance_index: u32) -> VertexOut {
    let world = instances[instance_index].world;
    var vertex: VertexCtx;
    vertex.pos_local = in.position;
    vertex.pos_world = (world * vec4f(in.position, 1.0)).xyz;
    vertex.normal = normalize((world * vec4f(in.normal, 0.0)).xyz);
    vertex.uv = vec2f(0.0);
#ifdef UV
    vertex.uv = in.uv;
#endif
    vertex.instance = instance_index;
    //@slot vertex.world
    //@slot worldPosition
    vertex.prev_world = vertex.pos_world;
    //@slot previousPosition
    var out: VertexOut;
    out.clip = view.view_projection * vec4f(vertex.pos_world, 1.0);
    out.pos_w = vertex.pos_world;
    out.normal_w = vertex.normal;
    out.uv = vertex.uv;
    //@slot vertex.end
    return out;
}

//@slot fragment.definitions

// The normal perturbed by a tangent-space normal, the tangent frame from the screen derivatives.
fn perturb_normal(normal: vec3f, texel: vec3f, strength: f32, dp1: vec3f, dp2: vec3f, duv1: vec2f, duv2: vec2f) -> vec3f {
    let dp2perp = cross(dp2, normal);
    let dp1perp = cross(normal, dp1);
    let tangent = dp2perp * duv1.x + dp1perp * duv2.x;
    let bitangent = dp2perp * duv1.y + dp1perp * duv2.y;
    let inv_max = inverseSqrt(max(dot(tangent, tangent), dot(bitangent, bitangent)));
    let t = (texel * 2.0 - vec3f(1.0)) * vec3f(strength, strength, 1.0);
    return normalize(mat3x3f(tangent * inv_max, bitangent * inv_max, normal) * t);
}

// What the main light's shadow lets through at `pos_w`.
fn shadow_term(pos_w: vec3f) -> f32 {
#ifdef SHADOWS
    let p = view.shadow_matrix * vec4f(pos_w, 1.0);
    let uv = p.xy / p.w * vec2f(0.5, -0.5) + vec2f(0.5);
    return textureSampleCompareLevel(shadow_map, shadow_sampler, uv, p.z / p.w);
#else
    return 1.0;
#endif
}

// What a G-buffer could hold of the surface: all the lighting half reads.
fn to_gbuffer(s: SurfaceCtx) -> GBufferCtx {
    var g: GBufferCtx;
    g.albedo = s.albedo;
    g.normal_w = s.normal_w;
    g.roughness = s.roughness;
    g.metallic = s.metallic;
    g.reflectivity = s.reflectivity;
    g.occlusion = s.occlusion;
    g.emissive = s.emissive;
    g.pos_w = s.pos_w;
    g.view_dir = s.view_dir;
    g.shading_model = material.shading_model;
    g.params = material.params;
    return g;
}

@fragment
fn fragment_main(in: VertexOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
    var surface: SurfaceCtx;
    surface.albedo = material.base_colour.rgb;
    surface.alpha = material.base_colour.a;
    surface.pos_w = in.pos_w;
    surface.uv = in.uv;
    surface.normal_w = normalize(in.normal_w);
    if !front {
        surface.normal_w = -surface.normal_w;
    }
    //@slot fragment.begin
#ifdef BASE_COLOUR_MAP
    let base_texel = textureSample(base_colour_texture, base_colour_sampler, in.uv);
    surface.albedo *= base_texel.rgb;
    surface.alpha *= base_texel.a;
#endif
#ifdef NORMAL_MAP
    let normal_texel = textureSample(normal_texture, normal_sampler, in.uv).xyz;
    surface.normal_w = perturb_normal(surface.normal_w, normal_texel, material.normal_scale, dpdx(in.pos_w), dpdy(in.pos_w), dpdx(in.uv), dpdy(in.uv));
#endif
    //@slot albedoBlock
    //@slot surfaceNormal
#ifdef CUTOUT
    var cutoff = material.alpha_cutoff;
    //@slot alphaTestCutoff
    if surface.alpha < cutoff {
        discard;
    }
#endif
    //@slot fragment.alpha
    surface.roughness = material.roughness;
    surface.metallic = material.metal;
    //@slot fragment.metallicRoughness
    surface.reflectivity = mix(vec3f(0.04), surface.albedo, surface.metallic);
    //@slot reflectivity
    surface.occlusion = 1.0;
    surface.emissive = material.emissive;
    surface.view_dir = normalize(view.eye - in.pos_w);
    surface.ndv = max(dot(surface.normal_w, surface.view_dir), 1e-4);
    //@slot fragment.beforeLights

    var gbuffer = to_gbuffer(surface);
    var pixel: PixelCtx;
    pixel.frag_coord = in.clip;
    var totals: TotalsCtx;
    let alpha = max(gbuffer.roughness * gbuffer.roughness, 1e-3);
    let ndv = max(dot(gbuffer.normal_w, gbuffer.view_dir), 1e-4);
    for (var i = 0u; i < arrayLength(&lights); i++) {
        var light: LightCtx;
        light.index = i;
        light.dir = normalize(lights[i].dir);
        light.color = lights[i].color * lights[i].intensity;
        light.atten = 1.0;
        light.shadow = select(1.0, shadow_term(gbuffer.pos_w), i == 0u);
        light.ndl = max(dot(gbuffer.normal_w, light.dir), 0.0);
        //@slot lightShadow
        //@slot lightSkip
        let h = normalize(light.dir + gbuffer.view_dir);
        let ndh = max(dot(gbuffer.normal_w, h), 0.0);
        let vdh = max(dot(gbuffer.view_dir, h), 0.0);
        let radiance = light.color * light.atten * light.shadow * light.ndl;
        let diffuse = gbuffer.albedo * (1.0 - gbuffer.metallic) / PI;
        let specular = d_ggx(ndh, alpha) * v_smith_ggx(ndv, light.ndl, alpha) * f_schlick(gbuffer.reflectivity, vdh);
        totals.diffuse += diffuse * radiance;
        totals.specular += specular * radiance;
        //@slot directDiffuse
        //@slot directSpecular
    }
    //@slot lightTotals
    var env: EnvCtx;
    env.env_irradiance = vec3f(view.ambient);
    env.env_radiance = vec3f(0.0);
    //@slot irradiance
    //@slot probeReflection
    //@slot finalDiffuse
    //@slot fragment.beforeFinalColor
    let ambient = env.env_irradiance * gbuffer.albedo * gbuffer.occlusion;
    let colour = totals.diffuse + totals.specular + ambient + env.env_radiance + gbuffer.emissive;
    //@slot fragment.beforeOutput
    return vec4f(colour, surface.alpha);
}
