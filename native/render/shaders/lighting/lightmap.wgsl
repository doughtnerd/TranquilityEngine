// The baked light (task LM's chunk). A draw without a lightmap is a variant without LIGHTMAP: it declares neither texture,
// and its bind group holds neither. One whose lightmap is not there yet has LIT_LIGHTMAP clear, and stand-ins bound.
//
// What a LIGHTMAP variant reads, at `p.lightmap`:
//   lightmap_light      RGBD: the irradiance over pi is `pow(rgb, 2.2) / max(a, 1 / 255)`, times two to the power
//                       `(p.lit >> LIT_LIGHTMAP_SCALE_SHIFT) & 31`.
//   lightmap_direction  with LIT_LIGHTMAP_DIRECTIONS: rgb the direction the light comes from, times 0.5 plus 0.5; a the
//                       normalising term.

// The irradiance over pi the lightmap holds at `p`, in the place of `otherwise`.
fn lightmap_irradiance(p: LitPoint, otherwise: vec3f) -> vec3f {
    return otherwise;
}
