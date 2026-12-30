// Area lights by linearly transformed cosines (task D9b's chunk). Only a light of the kind `LIGHT_AREA` comes here, and
// there is none until the clusters hold local lights (`LIGHTING_AREA` tells that some of them are area lights). The two
// LTC tables join the BRDF table in `lighting_luts`.

// What an area light's shape gives at a pixel (Babylon's `computeAreaPreLightingInfo`).
struct AreaForm {
    // The form factor of the identity, and of the highlight's transform.
    diffuse: vec3f,
    specular: vec3f,
    // LTC2's two terms: what F0 and F90 - F0 are weighed by.
    fresnel: vec2f,
}

// The form factors of the area light `light` at `p`.
fn area_form(p: LitPoint, light: Light) -> AreaForm {
    return AreaForm();
}

// What `p` reflects of an area light of the form `form`, `colour` its light at the pixel.
fn area_lobes(p: LitPoint, form: AreaForm, colour: vec3f) -> Lobes {
    return Lobes();
}
