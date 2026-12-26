// The composer's worked example: a chunk of pure functions (chunk `composer/brdf`; gives `PI`, `d_ggx`,
// `v_smith_ggx`, `f_schlick`; needs nothing). The standard isotropic GGX terms.

const PI: f32 = 3.14159265358979;

// Trowbridge-Reitz normal distribution, `alpha` the squared perceptual roughness.
fn d_ggx(ndh: f32, alpha: f32) -> f32 {
    let a2 = alpha * alpha;
    let d = ndh * ndh * (a2 - 1.0) + 1.0;
    return a2 / (PI * d * d);
}

// Height-correlated Smith visibility.
fn v_smith_ggx(ndv: f32, ndl: f32, alpha: f32) -> f32 {
    let a2 = alpha * alpha;
    let gv = ndl * sqrt(ndv * ndv * (1.0 - a2) + a2);
    let gl = ndv * sqrt(ndl * ndl * (1.0 - a2) + a2);
    return 0.5 / max(gv + gl, 1e-5);
}

// Schlick's Fresnel.
fn f_schlick(f0: vec3f, vdh: f32) -> vec3f {
    return f0 + (vec3f(1.0) - f0) * pow(1.0 - vdh, 5.0);
}
