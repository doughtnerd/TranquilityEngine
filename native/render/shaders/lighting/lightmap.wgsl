// The baked light (task LM's chunk). A draw without a lightmap is a variant without LIGHTMAP: it declares neither texture,
// and its bind group holds neither. One whose lightmap is not there yet has LIT_LIGHTMAP clear, and stand-ins bound.
//
// What a LIGHTMAP variant reads, at `p.lightmap`:
//   lightmap_light      RGBD (`src/engine/render/lightmaps/rgbd.ts`): the irradiance over pi is
//                       `pow(rgb, 2.2) / max(a, 1 / 255)`, times two to the power
//                       `(p.lit >> LIT_LIGHTMAP_SCALE_SHIFT) & 31`.
//   lightmap_direction  with LIT_LIGHTMAP_DIRECTIONS (`lightmaps/directional.ts`): rgb the direction the light comes
//                       from, times 0.5 plus 0.5; a the normalising term.
//
// Both hold linear bytes and are read as the bake's file has them: the 2.2 power is the file's encoding, not a display's.
// Level 0 alone: a smaller level would mix a chart with its neighbour. Within level 0 a bilinear read at a chart's border
// takes half a texel past it, and the bake has two texels of gutter round every chart, filled from the chart itself
// (`lightmaps/packing.ts`, `lightbake`'s `dilate.rs`), so nothing is clamped to the chart here. At the atlas's own edge
// the read is clamped (`linear_clamp`), as `lightmapPlugin.ts` has it: the draw's textures come with the material row's
// samplers, which repeat.
#ifdef LIGHTMAP
// A bit of `p.lit` beside `geometry.wgsl`'s (`render_shader::geometry::lit::LIGHTMAP_POINT`): the lightmap is read at its
// nearest texel (the scene's `lightmapping.filtering`).
const LIT_LIGHTMAP_POINT: u32 = 16u;

// Where `atlas` is read for `at`: there, or with LIT_LIGHTMAP_POINT at the centre of the texel it is in.
fn lightmap_place(atlas: texture_2d<f32>, at: vec2f, lit: u32) -> vec2f {
    if ((lit & LIT_LIGHTMAP_POINT) == 0u) {
        return at;
    }
    let size = vec2f(textureDimensions(atlas));
    return (floor(at * size) + 0.5) / size;
}
#endif

// The irradiance over pi the surface at `p` takes of its lightmap, in the place of `otherwise`. None in a World with
// global illumination, whose rays find the same light as it is now, and whose baked lights shine.
fn lightmap_irradiance(p: LitPoint, otherwise: vec3f) -> vec3f {
    if ((lighting.counts.x & LIGHTING_GLOBAL_ILLUMINATION) != 0u) {
        return otherwise;
    }
    return lightmap_held(p, otherwise);
}

// What the lightmap holds at `p`; `otherwise` without one.
fn lightmap_held(p: LitPoint, otherwise: vec3f) -> vec3f {
#ifdef LIGHTMAP
    if ((p.lit & LIT_LIGHTMAP) == 0u) {
        return otherwise;
    }
    let held = textureSampleLevel(lightmap_light, linear_clamp, lightmap_place(lightmap_light, p.lightmap, p.lit), 0.0);
    let scale = f32(1u << ((p.lit >> LIT_LIGHTMAP_SCALE_SHIFT) & 31u));
    var light = pow(held.rgb, vec3f(2.2)) / max(held.a, 1.0 / 255.0) * scale;
    if ((p.lit & LIT_LIGHTMAP_DIRECTIONS) != 0u) {
        let from_way = textureSampleLevel(lightmap_direction, linear_clamp,
            lightmap_place(lightmap_direction, p.lightmap, p.lit), 0.0);
        // the baked normal gets the baked light back exactly; one turned towards the light more, one turned away less
        light *= (dot(p.normal, from_way.xyz * 2.0 - 1.0) * 0.5 + 0.5) / max(from_way.w, 1e-4);
    }
    return light;
#else
    return otherwise;
#endif
}

// The light `lit` of the pixel, or for an instance that shows its lightmap alone (LIT_LIGHTMAP_ALONE: the scene view's
// "baked" view) what `lightmapDebug.ts`'s white surface gives of it: no light but the lightmap's, no colour of its own, no
// highlight, nothing emitted. Black while the lightmap is not there, as Babylon's stand-in atlas is.
fn lightmap_alone(p: LitPoint, lit: vec3f) -> vec3f {
    if ((p.lit & LIT_LIGHTMAP_ALONE) == 0u) {
        return lit;
    }
    return min(max(lightmap_held(p, vec3f(0.0)), vec3f(0.0)), vec3f(65504.0));
}
