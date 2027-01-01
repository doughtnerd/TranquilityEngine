// What a pass worked out a pixel before this one, in the layers of `screen_light` and `screen_bits`: the row says which
// layer holds a term, -1 for one nothing made (`render-core/src/passes/lighting/screen.rs` numbers them). Each function
// has its own owner: the occlusion and the contact shadows D11c, the virtual shadow maps' masks D8b3b, the many lights and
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

// What the virtual shadow maps' masks let through of `light` at `p`; -1 where they do not hold it. `virtual_shadows/masks.wgsl`
// packs them: a channel is 4 bits of an even slot's light, 4 of the odd slot's after it and 3 of the sun's 12. The first
// layer (`lighting.screen_shadow.z`) has the sun and the slots 0 to 7, the second (`lighting.screen_other.z`) 8 to 15.
fn masked_shadow(p: LitPoint, light: Light) -> f32 {
    if (lighting.screen_shadow.z < 0 || lighting.screen_shadow.w < 0) {
        return -1.0;
    }
    if (light.kind == LIGHT_SUN) {
        let shares = vec4u(textureLoad(screen_light, pixel_of(p), lighting.screen_shadow.z, 0)) >> vec4u(8u);
        return f32(dot(shares, vec4u(1u, 8u, 64u, 512u))) / 4095.0;
    }
    let slots = shadow_pages.lights[min(light.shadow & 0x7fffu, 95u)].slots;
    let slot = (slots >> (u32(lighting.screen_shadow.w) * 8u)) & 255u;
    let layer = select(lighting.screen_other.z, lighting.screen_shadow.z, slot < 8u);
    if (slot > 15u || layer < 0) {
        return -1.0;
    }
    let two = u32(textureLoad(screen_light, pixel_of(p), layer, 0)[(slot / 2u) & 3u]);
    return f32((two >> ((slot & 1u) * 4u)) & 15u) / 15.0;
}

// What the virtual shadow maps let through of `light`, one whose shadow is of their pages: the mask's, and where that does
// not hold it (a blended surface, a probe's face, a mirror) a lookup of the pages. -1 for a light with a map of its own.
fn virtual_shadow(p: LitPoint, light: Light) -> f32 {
    if ((light.shadow & SHADOW_PAGED) == 0u) {
        return -1.0;
    }
#ifndef BLENDED
    let masked = masked_shadow(p, light);
    if (masked >= 0.0) {
        return masked;
    }
#endif
    if ((lighting.counts.x & LIGHTING_PAGES) == 0u) {
        return 1.0;
    }
    let footprint = picture_footprint(p.position);
    if (light.kind == LIGHT_SUN) {
        return paged_sun(p.position, p.geometric_normal, footprint);
    }
    return paged_local(light.shadow & 0x7fffu, p.position, p.geometric_normal, footprint);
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

// GLOBAL ILLUMINATION (`lighting.screen_indirect.zw`; `global_illumination.wgsl` lays them out). Each answers in the place
// of `otherwise`, never beside it: what the rays found holds the sky, and every light the captures and the lightmaps
// stand for. An alpha of 0 says that nothing was gathered for the pixel. A blended surface keeps `otherwise`, which is the
// world's probes then (`captures.wgsl`'s volumes): what was gathered at its pixel is of the surface behind it.

// The irradiance over pi that was gathered on the surface.
fn screen_irradiance(p: LitPoint, otherwise: vec3f) -> vec3f {
#ifndef BLENDED
    if (lighting.screen_indirect.z >= 0) {
        let gathered = textureLoad(screen_light, pixel_of(p), lighting.screen_indirect.z, 0);
        return select(otherwise, gathered.rgb, gathered.w > 0.0);
    }
#endif
    return otherwise;
}

// The radiance that was gathered for what the surface mirrors, its roughness in it.
fn screen_radiance(p: LitPoint, otherwise: vec3f) -> vec3f {
#ifndef BLENDED
    if (lighting.screen_indirect.w >= 0) {
        let gathered = textureLoad(screen_light, pixel_of(p), lighting.screen_indirect.w, 0);
        return select(otherwise, gathered.rgb, gathered.w > 0.0);
    }
#endif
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
