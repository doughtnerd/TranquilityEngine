// The core frame's opaque lit fragment for the basic PBR surface (ADR 0827, task F5's shader half; core-frame.md
// section 3, f1, design row F5): the colour pass (`render-core/src/passes/colour.rs`, wave 4) draws every opaque and
// cutout basic material with it into `scene_colour` (rgba16float, linear HDR, before the tone map).
//
// THE SURFACE IS THE GEOMETRY TEMPLATE'S. This module defines GEOMETRY_LIBRARY and includes `geometry.wgsl`: the same
// bindings (groups 0 to 2), the same vertex stage (`vertex_all`, `vertex_plain`, `vertex_mirrored`, whose `@invariant`
// clip position meets the geometry pass's depth) and `evaluate_surface`, so the surface (base colour, alpha and cutout,
// normal and normal map, metal, roughness, F0, F90, emissive) is evaluated by the one text both passes compile. Compose
// it with the template as an include (`render_shader::geometry::MODULE`, `SOURCE`) and a `GeometryVariant`'s defines:
// every variant the geometry pass draws has its colour twin.
//
// THE PIPELINE (the pass's, not this text's): depth test less-or-equal against the geometry pass's `depth`, no depth
// write; one colour target, `scene_colour`, no blend; the cull and front face of the geometry pass's pipeline for the
// same variant and entry point.
//
// THE LIGHTING IS BABYLON'S, so the core's `scene_colour` and Babylon's can be compared (core-frame.md section 4): the
// built-in material is Babylon 9.32.0's PBRMaterial in its metallic workflow (`src/engine/render/babylon/
// builtinMaterials.ts` 154-186 on `enginePbr.ts` 22-29), drawn by its WGSL shader (`node_modules/@babylonjs/core/
// ShadersWGSL/`). As in `geometry.wgsl`, "lightFragment 137" means line 137 of the shader text (the template string)
// of `ShadersWGSL/ShadersInclude/lightFragment.js`, "pbr.fragment 545" that of `ShadersWGSL/pbr.fragment.js`. The
// defines in force for a built-in lit material, and why:
//   METALLICWORKFLOW, LEGACY_SPECULAR_ENERGY_CONSERVATION (pbrBRDFConfiguration.js 164, 235: on by default)
//   BRDF_V_HEIGHT_CORRELATED, MS_BRDF_ENERGY_CONSERVATION (pbrBRDFConfiguration.js 159-160, 208, 213)
//   BASE_DIFFUSE_MODEL = BRDF_DIFFUSE_MODEL_EON (pbrBRDFConfiguration.js 239: 0; pbrBRDFFunctions 2), with the base
//     diffuse roughness 0 (pbrBaseMaterial.pure.js 1675: `_baseDiffuseRoughness || 0`; a built-in never sets it)
//   SPECULARAA (enginePbr.ts 37; pbrBaseMaterial.pure.js 1403)
//   ENVIRONMENTBRDF (pbrBaseMaterial.pure.js 1366-1367: the scene's BRDF texture, always made, 693)
//   SPECULARTERM while the sun's specular colour is not black (materialHelper.functions.js 887-889; the sun's specular
//     is its colour, lighting.ts 858, 868): `LIGHTING_SPECULAR`
//   USEGLTFLIGHTFALLOFF (enginePbr.ts 48): the sun's radius widens its roughness (pbrDirectLightingFunctions 19-20)
//   REFLECTION where the frame has an environment (`LIGHTING_ENVIRONMENT`), not AMBIENT, not ALPHABLEND (opaque and
//   cutout only), no clear coat, sheen, iridescence, anisotropy or sub-surface (basic).
// `vLightingIntensity` is (1, 1, 1, 1) for a built-in material (pbrBaseMaterial.pure.js 277-299, 1677-1681: direct,
// emissive, environment and specular intensities, none set by the engine) and `vAmbientColor` is black (the scene's
// ambient colour times the material's, 1683, the material's never set): neither is written below.
//
// THE CHUNKS (seam S3 of milestone CM4; `layouts.md` section 27 lists their functions and owners). `lighting/<input>.wgsl`
// holds one input of the lighting: its bindings of group 3, its records and its functions, which answer "absent" for an
// input the frame has not. A task that brings an input edits its chunk, its packer
// (`render-core/src/passes/lighting/<input>.rs`) and its pass, and not this file.
//
// THE ORDER OF THE TERMS is the contract of this file: `colour` calls the chunks in it, and the slots stand in it.
//    1  the surface, and the decals over it, before anything is made of it (`decal_surface`)
//    2  each light: distance and cone, its profile [lightSkip]; an area light's form [areaLighting, areaSpecularFresnel];
//       its diffuse and specular lobes [directDiffuse, directSpecular]
//    3  its cookie, over both lobes
//    4  its shadow: a virtual map's mask or its own map, times the contact shadows [lightShadow: a cloud's]
//    5  summed: `direct.diffuse`, `direct.specular`; the ambient light's lobes with them
//    6  the lights sampled by a pass before [lightTotals]
//    7  `irradiance`, over pi: the environment, else the probe volumes, else the lightmap, else global illumination: each
//       is handed what stands so far and answers with its own in the place of it, or a share of both; then the ambient
//       light's [irradiance]
//    8  `radiance`, in the same way: the environment, the probes [probeReflection], global illumination, the planar
//       reflections; a coat's [clearcoatRadiance]
//    9  each times what the surface makes of it: the albedo [translucencyFront, translucencyIrradiance], the reflectance
//       and the energy conservation
//   10  the indirect terms alone times what reaches the pixel: the material's occlusion and the screen's
//       [finalDiffuse, fragment.beforeFinalColor]
//   11  the sum, the emitted light last (`compose_colour`, which bounds it)
//   12  a blended surface's fog: distance, height, volumes (BLENDED); an opaque one's is a pass after the reflections
//       [fragment.beforeFog, fragment.beforeOutput, fragment.end]
// Babylon's order is this one but for three things ruled on: it adds the ambient light to the direct light with a lobe
// (step 5 is Babylon's until task D9a does ruling R159), darkens everything by the occlusion where it darkens at all
// (R163: the indirect light alone), and fogs opaque surfaces here (R165). Unreal's is this one with a deferred frame's
// passes for steps: the decals before the base pass; the lightmap or probe volume times the albedo and the emitted light
// in the base pass; per light the profile, the area form, the shadow mask of map, contact and light function, and the
// lobes; the global illumination and its occlusion; reflections with the sky light as what the captures leave; then the
// fog over all, and translucent surfaces that light and fog themselves.
//
// Defines of its own: BLENDED, a surface that is blended over what is behind it (no pass draws one yet).

#define GEOMETRY_LIBRARY
#include <geometry>
#include <lighting/group>
#include <lighting/brdf>
#include <lighting/cascades>
#include <lighting/local_shadows>
#include <lighting/area>
#include <lighting/cookies>
#include <lighting/lights>
#include <lighting/ibl>
#include <lighting/captures>
#include <lighting/lightmap>
#include <lighting/screen>
#include <lighting/decals>
#include <lighting/fog>
#include <lighting/volumes>

#ifdef SLOTS_LIGHTING
#include <composer/shading_models>
// The lighting slots' contexts of the pixel (`render_shader::context`). A variant of this pass shades one shading model,
// so its number is the variant's. `params` is 0: a model's numbers are its shader's own values (`plugin.<owner>`). What a
// slot writes into either is not read.
fn slots_gbuffer(p: LitPoint) -> GBufferCtx {
    var gbuffer: GBufferCtx;
    gbuffer.albedo = p.albedo;
    gbuffer.normal_w = p.normal;
    gbuffer.roughness = p.roughness;
    gbuffer.metallic = p.metal;
    gbuffer.reflectivity = p.f0;
    gbuffer.occlusion = p.occlusion;
    gbuffer.emissive = p.emissive;
    gbuffer.pos_w = p.position;
    gbuffer.view_dir = p.view_dir;
#if defined(MODEL_HAIR)
    gbuffer.shading_model = SHADING_MODEL_HAIR;
#elif defined(MODEL_SKIN)
    gbuffer.shading_model = SHADING_MODEL_SKIN;
#elif defined(MODEL_EYE)
    gbuffer.shading_model = SHADING_MODEL_EYE;
#elif defined(MODEL_SUBSURFACE)
    gbuffer.shading_model = SHADING_MODEL_SUBSURFACE;
#elif defined(MODEL_SPRITE)
    gbuffer.shading_model = SHADING_MODEL_SPRITE;
#elif defined(MODEL_UNLIT)
    gbuffer.shading_model = SHADING_MODEL_UNLIT;
#else
    gbuffer.shading_model = SHADING_MODEL_DEFAULT;
#endif
    return gbuffer;
}

fn slots_pixel(p: LitPoint) -> PixelCtx {
    return PixelCtx(p.frag);
}
#endif

#ifndef BLENDED
// The geometry flags' bit of a surface that takes decals (render/geometryFlags.ts; a renderer that refuses them has it
// off in its records).
const RECEIVES_DECALS: u32 = 1u;

// The packed texel of a pixel no decal is on (`decals::NEUTRAL`).
const DECALS_NEUTRAL: vec4u = vec4u(0xff000000u, 0xffffffffu, 0u, 0xff000000u);

// Mixes the decals at `pixel` into `surface`, before anything is made of it, and into its occlusion, which is the
// answer (1: a material has none of its own yet). `flags`: the geometry flags. What is made of the base colour and the
// metal is made again, so under a decal what a slot wrote into the diffuse albedo or F0 themselves is not kept.
fn decal_surface(surface: ptr<function, Surface>, flags: u32, pixel: vec2i) -> f32 {
    if ((flags & RECEIVES_DECALS) == 0u || lighting.screen_other.y < 0) {
        return 1.0;
    }
    let texel = textureLoad(screen_bits, pixel, lighting.screen_other.y, 0);
    if (all(texel == DECALS_NEUTRAL)) {
        return 1.0;
    }
    let made = decals_over(texel, DecalSurface((*surface).base_colour, (*surface).normal, (*surface).metal, 1.0, (*surface).roughness));
    (*surface).base_colour = made.base_colour;
    (*surface).normal = made.normal;
    (*surface).metal = made.metal;
    (*surface).micro_surface = surface_micro_surface(made.roughness);
    (*surface).roughness = 1.0 - (*surface).micro_surface;
    (*surface).albedo = surface_albedo(made.base_colour, made.metal, material.extra.y);
    (*surface).f0 = surface_f0(made.base_colour, made.metal, material.extra.y);
    return made.occlusion;
}
#endif

// The lit colour of the pixel, linear HDR, alpha the surface's (1 for an opaque surface and a kept cutout pixel). A
// cutout's pixel that fails its test is discarded by `evaluate_surface`.
@fragment
fn colour(in: VertexOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
    // 1. The surface.
    var surface = evaluate_surface(in, front);
    var own_occlusion = 1.0;
#ifndef BLENDED
#ifdef NORMAL_MAP_OBJECT_SPACE
    let flags = u32(in.object_x.w);
#else
    let flags = in.flags;
#endif
    own_occlusion = decal_surface(&surface, flags, vec2i(in.position.xy));
#endif
    var p: LitPoint;
    p.position = in.world_position;
    p.normal = surface.normal;
    p.geometric_normal = surface.geometric_normal;
    p.view_dir = view_direction(view.eye.xyz, in.world_position);
    p.n_dot_v = normal_dot_view(p.normal, p.view_dir);
    // `getAARoughnessFactors(normalW)` (pbrBlockGeometryInfo 1): the final shading normal's derivatives.
    p.aa = specular_aa(dpdx(p.normal), dpdy(p.normal));
    p.albedo = surface.albedo;
    p.metal = surface.metal;
    p.roughness = surface.roughness;
    p.f0 = surface.f0;
    p.f90 = surface.f90;
    p.emissive = surface.emissive;
    p.occlusion = own_occlusion;
    p.layers = in.lit.x;
    p.lit = in.lit.y;
#ifdef LIGHTMAP
    p.lightmap = in.lightmap;
#endif
    p.frag = in.position;
    // `getBRDFLookup(NdotV, roughness)` (pbrBlockGeometryInfo 6), the perceptual roughness (pbrBlockReflectivity 156).
    // One level, so the explicit level is the implicit one's value.
    let brdf = textureSampleLevel(lighting_luts, linear_clamp, vec2f(p.n_dot_v, p.roughness), 0.0);
#ifdef SLOTS_LIGHTING
    var gbuffer = slots_gbuffer(p);
    var pixel = slots_pixel(p);
#endif

    // 2 to 5. The lights (the sums: lightFragment 370 and 376), and the ambient light with them.
    var direct = direct_light(p);
    let ambient = ambient_light(p);
    direct.diffuse += ambient.diffuse;
    direct.specular = (direct.specular + ambient.specular) * select(0.0, 1.0, (lighting.counts.x & LIGHTING_SPECULAR) != 0u);

    // 6. The lights a pass sampled.
    let many = many_lights(p);
    direct.diffuse += many.diffuse;
    direct.specular += many.specular;
#ifdef SLOTS_LIGHTING
    {
        var totals = TotalsCtx(direct.diffuse, direct.specular);
        //@slot lightTotals
        direct = Lobes(totals.diffuse, totals.specular);
    }
#endif

    // 7. The irradiance over pi.
    var irradiance = sky_irradiance(p.normal);
    irradiance = volume_irradiance(p, irradiance);
    irradiance = lightmap_irradiance(p, irradiance);
    irradiance = screen_irradiance(p, irradiance) + ambient_irradiance(p);

    // 8. The radiance the surface mirrors.
    let reflected = reflect(-p.view_dir, p.normal);
    let mirrored = indirect_roughness(p.roughness, p.aa.y);
    var radiance = probe_radiance(p, reflected, mirrored, sky_radiance(reflected, mirrored));
#ifdef SLOTS_LIGHTING
    var coat_light = vec3f(0.0);
    {
        var env = EnvCtx(irradiance, radiance);
        //@slot irradiance
        //@slot probeReflection
        // The surface has no coat: `coat` is a smooth one along the geometric normal, and what a slot makes of
        // `coat_radiance` is the light the coat reflects, as the sum takes it.
        var coat = CoatCtx(p.geometric_normal, 0.0, vec3f(0.0));
        //@slot clearcoatRadiance
        irradiance = env.env_irradiance;
        radiance = env.env_radiance;
        coat_light = coat.coat_radiance;
    }
#endif
    radiance = planar_reflection(p, screen_radiance(p, radiance));

    // 9. What the surface makes of each (pbrBlockFinalUnlitComponents, pbrBlockFinalLitComponents).
    let energy = energy_conservation(p.f0, brdf.y);
    var diffuse = final_diffuse(direct.diffuse, p.albedo);
    var specular = final_specular(direct.specular, energy);
    irradiance *= p.albedo;
#ifdef SLOTS_LIGHTING
    {
        var env = EnvCtx(irradiance, radiance);
        // The share of the irradiance kept on the front (all of it), and what comes through the surface (nothing).
        var translucency = TranslucencyCtx(1.0, vec3f(0.0));
        //@slot translucencyFront
        //@slot translucencyIrradiance
        irradiance = irradiance * translucency.translucency + translucency.transmitted;
    }
#endif
    radiance *= environment_reflectance(p.f0, p.f90, brdf.xy) * energy;

    // 10. What of the indirect light reaches the pixel.
    let occlusion = p.occlusion * screen_occlusion(p);
    irradiance *= occlusion;
    radiance *= specular_occlusion(p, occlusion);
#ifdef SLOTS_LIGHTING
    radiance += coat_light;
    {
        var totals = TotalsCtx(diffuse, specular);
        var env = EnvCtx(irradiance, radiance);
        //@slot finalDiffuse
        //@slot fragment.beforeFinalColor
        diffuse = totals.diffuse;
        specular = totals.specular;
        irradiance = env.env_irradiance;
        radiance = env.env_radiance;
    }
#endif

    // 11. The sum.
    var lit = compose_colour(irradiance, specular, radiance, diffuse, p.emissive);
#ifdef BLENDED
    // 12. The fog in front of a surface that is blended over what is behind it.
    lit = froxel_fog(height_fog(distance_fog(lit, p), p), p);
#endif
    // An instance that shows its lightmap alone (a debug view) shows nothing of the above.
    lit = lightmap_alone(p, lit);
#ifdef SLOTS_SURFACE
    // The output's slots (seam S0h; `geometry.wgsl`'s head): the surface is lit, so of what a slot writes here the
    // alpha alone reaches the target.
    {
        let made = &surface;
        var surface = slots_surface(*made, true, in);
        //@slot fragment.beforeFog
        //@slot fragment.beforeOutput
        slots_keep(surface, true, made);
        //@slot fragment.end
    }
#endif
    return vec4f(lit, surface.alpha);
}
