// What a pass worked out a pixel before this one, in the layers of `screen_light` and `screen_bits`: the row says which
// layer holds a term, -1 for one nothing made (`render-core/src/passes/lighting/screen.rs` numbers them). Each function
// has its own owner: the occlusion and the contact shadows D11c, the virtual shadow map's masks D8b, the many lights and
// the global illumination D8c, the planar reflections D13c.

#ifdef BLENDED
#include <fog/grid>
#endif

@group(3) @binding(16) var screen_light: texture_2d_array<f32>;
@group(3) @binding(17) var screen_bits: texture_2d_array<u32>;

// A BLENDED SURFACE takes none of the occlusion, the contact shadows and the planar mirrors: all are of the opaque
// surface behind it, the only one the depth and the normals they are made from hold.

// How much of the light from everywhere reaches `p` (`lighting.screen_shadow.x`); 1: all of it. It darkens the indirect
// light alone (ruling R163).
fn screen_occlusion(p: LitPoint) -> f32 {
#ifndef BLENDED
    if (lighting.screen_shadow.x >= 0) {
        return textureLoad(screen_light, pixel_of(p), lighting.screen_shadow.x, 0).x;
    }
#endif
    return 1.0;
}

// The share of the light a surface of `roughness` (perceptual) mirrors that `occlusion` leaves (Lagarde and de Rousiers
// 2014, "Moving Frostbite to PBR", listing 26): a rough one's light comes from everywhere and is darkened as the diffuse
// light is, a smooth one's from one way, which an occluder low over the surface hides at a grazing angle alone. An
// occlusion of 1 leaves all of it, exactly.
fn mirrored_occlusion(n_dot_v: f32, roughness: f32, occlusion: f32) -> f32 {
    if (occlusion >= 1.0) {
        return 1.0;
    }
    let sharpness = exp2(-16.0 * roughness * roughness - 1.0);
    return clamp(pow(max(n_dot_v + occlusion, 0.0), sharpness) - 1.0 + occlusion, 0.0, 1.0);
}

// The share of the reflected light that `occlusion` leaves (Babylon's `seo`, pbrIBLFunctions 9).
fn specular_occlusion(p: LitPoint, occlusion: f32) -> f32 {
    return mirrored_occlusion(p.n_dot_v, p.roughness, occlusion);
}

// `occlusion` for the diffuse light with the light that bounces between the surfaces that shut it out, by the albedo
// (Jimenez and others 2016, equation 14's fit; Unreal's `AOMultiBounce`): a white crease is not as dark as a black one. The
// fit passes 1 by a hair where nothing is shut out, which the bound takes off.
fn bounced_occlusion(p: LitPoint, occlusion: f32) -> vec3f {
    let a = 2.0404 * p.albedo - 0.3324;
    let b = -4.7951 * p.albedo + 0.6417;
    let c = 2.7552 * p.albedo + 0.6903;
    return clamp(((occlusion * a + b) * occlusion + c) * occlusion, vec3f(occlusion), vec3f(1.0));
}

// What the contact shadows let through of `light` (`lighting.screen_shadow.y`, a light a channel: `Light.contact`, the
// channel plus one).
fn contact_shadow(p: LitPoint, light: Light) -> f32 {
#ifndef BLENDED
    if (light.contact != 0u && lighting.screen_shadow.y >= 0) {
        return textureLoad(screen_light, pixel_of(p), lighting.screen_shadow.y, 0)[light.contact - 1u];
    }
#endif
    return 1.0;
}

// What the virtual shadow map lets through of `light` (`lighting.screen_shadow.z` the suns' mask,
// `lighting.screen_other.z` the local lights'); -1 where it does not hold the light, whose own map is read then.
fn virtual_shadow(p: LitPoint, light: Light) -> f32 {
    return -1.0;
}

// THE MANY LIGHTS (`lighting.screen_indirect.xy`; `many_lights.wgsl` lays them out). A light of their table
// (`LIGHT_SAMPLED`) is lit by their pass or by the loop, never by both and never by neither:
//
//   | A surface | A light of the table |
//   |---|---|
//   | opaque, of the two lobes, where the pass lit its pixel | is the pass's: the loop leaves it out |
//   | the same where it did not, or that receives no shadow | is the loop's, as it is without the pass |
//   | opaque with lobes of its own (SLOTS_LIGHTING) | is the loop's; one that no map shadows by the pass's share |
//   | blended (BLENDED) | is the loop's; one that no map shadows by its froxel's share |

// The diffuse layer at `p`: its w is 0 where the pass lit nothing.
fn many_diffuse(p: LitPoint) -> vec4f {
    if (lighting.screen_indirect.x < 0 || (p.lit & LIT_RECEIVES_SHADOWS) == 0u) {
        return vec4f(0.0);
    }
    return textureLoad(screen_light, pixel_of(p), lighting.screen_indirect.x, 0);
}

// Whether the many lights' pass lit the pixel of `p`, all of it.
fn many_lit(p: LitPoint) -> bool {
#ifdef BLENDED
    return false;
#else
#ifdef SLOTS_LIGHTING
    return false;
#else
    return p.layers != 0u && many_diffuse(p).w > 0.0;
#endif
#endif
}

// What the pass lit `p` by, before the albedo.
fn many_lights(p: LitPoint) -> Lobes {
    if (!many_lit(p)) {
        return Lobes();
    }
    let specular = textureLoad(screen_light, pixel_of(p), lighting.screen_indirect.y, 0).rgb;
    let is_mirrored = (lighting.counts.x & LIGHTING_SPECULAR) != 0u;
    return Lobes(many_diffuse(p).rgb, select(vec3f(0.0), specular, is_mirrored));
}

// How much of `light` reaches `p`, of one of the table that casts a shadow no map holds: the share the pass's rays found
// of all its lights there. -1 where that is not told, and the light is lit as it is without the pass.
fn many_share(p: LitPoint, light: Light) -> f32 {
    if ((light.marks & LIGHT_UNMAPPED) == 0u) {
        return -1.0;
    }
#ifdef BLENDED
    return many_froxel(p);
#else
#ifdef SLOTS_LIGHTING
    return many_diffuse(p).w - 1.0;
#else
    return -1.0;
#endif
#endif
}

#ifdef BLENDED
// The share of the lights that reaches the froxel of `p`, -1 where there is none: the pass's volume has a froxel for two of
// the fog's each way, and its slices stand side by side from the view's corner (`manyLights/volume.ts`' `volumeGrid`).
fn many_froxel(p: LitPoint) -> f32 {
    let layer = lighting.screen_indirect.y;
    let is_foggy = (lighting.counts.x & LIGHTING_FROXELS) != 0u;
    if (layer < 0 || !is_foggy || lighting.froxels.z == 0.0 || (p.lit & LIT_RECEIVES_SHADOWS) == 0u) {
        return -1.0;
    }
    let covers = f32(u32(lighting.froxels.w) & 255u);
    let slices = round(froxel_slice(lighting.froxels.z, lighting.froxels));
    let size = max(ceil(vec3f(ceil(lighting.rect.zw / covers), slices) * 0.5), vec3f(1.0));
    // (the count is whole, and a root of one that is a hair above it is no more)
    let across = ceil(sqrt(size.z) - 0.001);
    let place = clamp((p.frag.xy - lighting.rect.xy) / lighting.rect.zw * size.xy, vec2f(0.5), size.xy - 0.5);
    let slice = froxel_slice(view_depth(view.view, p.position), lighting.froxels) / slices * size.z - 0.5;
    let at = clamp(slice, 0.0, size.z - 1.0);
    let near = many_slice(floor(at), across, size.xy, place, layer);
    let far = many_slice(min(floor(at) + 1.0, size.z - 1.0), across, size.xy, place, layer);
    return mix(near, far, fract(at)) - 1.0;
}

// Slice `slice` of the volume at `place` of its `size`.
fn many_slice(slice: f32, across: f32, size: vec2f, place: vec2f, layer: i32) -> f32 {
    let row = floor((slice + 0.5) / across);
    let texel = lighting.rect.xy + vec2f(slice - row * across, row) * size + place;
    return textureSampleLevel(screen_light, linear_clamp, texel / vec2f(textureDimensions(screen_light)), layer, 0.0).a;
}
#endif

// The irradiance over pi global illumination gathered (`lighting.screen_indirect.z`), in the place of `otherwise`.
fn screen_irradiance(p: LitPoint, otherwise: vec3f) -> vec3f {
    return otherwise;
}

// The radiance it gathered (`lighting.screen_indirect.w`), in the place of `otherwise`.
fn screen_radiance(p: LitPoint, otherwise: vec3f) -> vec3f {
    return otherwise;
}

// The planar mirror's reflection over `otherwise` (`lighting.screen_other.x`; `planar/mirror.wgsl` makes it): its light
// times its weight, and its weight, 0 where no mirror answers. A blended surface keeps `otherwise`, its probes and the
// environment: the mirror at its pixel is the opaque surface's behind it.
fn planar_reflection(p: LitPoint, otherwise: vec3f) -> vec3f {
#ifndef BLENDED
    if (lighting.screen_other.x >= 0) {
        let mirrored = textureLoad(screen_light, pixel_of(p), lighting.screen_other.x, 0);
        return otherwise * (1.0 - mirrored.w) + mirrored.xyz;
    }
#endif
    return otherwise;
}
