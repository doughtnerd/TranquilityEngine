//! The edge-aware À-trous wavelet filter (Dammertz et al. 2010), with the variance-guided luminance term of SVGF
//! (Schied et al. 2017): five passes of the 5 × 5 B3-spline kernel at steps 1, 2, 4, 8, 16 texels, each tap weighted
//! by how alike the two texels' normals, positions (distance off the centre's plane, in texels), albedo and luminance
//! (relative to the estimate's standard deviation) are. Only covered texels are read and written; texels farther apart
//! in the world than the kernel's footprint (another chart that happens to sit next to this one in the atlas) don't mix.
use crate::math::Vec3;

/// What guides the filter, per texel.
pub struct Guides<'a> {
    pub width: usize,
    pub height: usize,
    pub covered: &'a [bool],
    pub normal: &'a [Vec3],
    pub pos: &'a [Vec3],
    pub albedo: &'a [Vec3],
    /// The world size of one texel.
    pub size: &'a [f32],
}

/// The filter's strengths.
#[derive(Clone, Copy, Debug)]
pub struct DenoiseParams {
    pub passes: u32,
    /// Exponent on the normals' cosine.
    pub sigma_normal: f32,
    /// Allowed distance off the plane, in texels.
    pub sigma_plane: f32,
    /// Allowed albedo difference.
    pub sigma_albedo: f32,
    /// Allowed luminance difference, in standard deviations of the estimate.
    pub sigma_luminance: f32,
}

impl Default for DenoiseParams {
    fn default() -> Self {
        DenoiseParams {
            passes: 5,
            sigma_normal: 64.0,
            sigma_plane: 1.0,
            sigma_albedo: 0.1,
            sigma_luminance: 4.0,
        }
    }
}

const KERNEL: [f32; 5] = [1.0 / 16.0, 1.0 / 4.0, 3.0 / 8.0, 1.0 / 4.0, 1.0 / 16.0];

/// Filters `color` in place. `variance` is each texel's variance of the mean luminance (from the sample count), also
/// filtered (with the squared weights) as the passes go. `extra` (empty, or one vector per texel: the dominant
/// directions) is filtered with the same weights.
pub fn atrous(
    g: &Guides,
    color: &mut [Vec3],
    variance: &mut [f32],
    extra: &mut [Vec3],
    params: &DenoiseParams,
) {
    let (w, h) = (g.width, g.height);
    let has_extra = !extra.is_empty();
    let mut next = color.to_vec();
    let mut next_var = variance.to_vec();
    let mut next_extra = extra.to_vec();
    for pass in 0..params.passes {
        let step = 1i64 << pass;
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                if !g.covered[i] {
                    continue;
                }
                let (nc, pc, ac, cc) = (g.normal[i], g.pos[i], g.albedo[i], color[i]);
                let lc = cc.luminance();
                let size = g.size[i].max(1e-6);
                let sd = variance[i].max(0.0).sqrt();
                let lum_scale = 1.0 / (params.sigma_luminance * sd + 1e-4);
                // Texels this far apart in the world (beyond the kernel's footprint, with slack) aren't neighbours.
                let reach = size * (2.5 * step as f32 + 1.0) * 1.5;
                let reach2 = reach * reach;
                let mut sum = Vec3::ZERO;
                let mut wsum = 0.0f32;
                let mut vsum = 0.0f32;
                let mut esum = Vec3::ZERO;
                for (ky, &hy) in KERNEL.iter().enumerate() {
                    let yy = y as i64 + (ky as i64 - 2) * step;
                    if yy < 0 || yy >= h as i64 {
                        continue;
                    }
                    for (kx, &hx) in KERNEL.iter().enumerate() {
                        let xx = x as i64 + (kx as i64 - 2) * step;
                        if xx < 0 || xx >= w as i64 {
                            continue;
                        }
                        let j = yy as usize * w + xx as usize;
                        if !g.covered[j] {
                            continue;
                        }
                        let weight = if j == i {
                            hx * hy
                        } else {
                            let dp = g.pos[j] - pc;
                            if dp.length_squared() > reach2 {
                                continue;
                            }
                            let wn = nc.dot(g.normal[j]).max(0.0).powf(params.sigma_normal);
                            let plane = nc.dot(dp) / (size * params.sigma_plane);
                            let da = g.albedo[j] - ac;
                            let wa =
                                da.length_squared() / (params.sigma_albedo * params.sigma_albedo);
                            let wl = (color[j].luminance() - lc).abs() * lum_scale;
                            hx * hy * wn * (-(plane * plane) - wa - wl).exp()
                        };
                        if weight <= 0.0 {
                            continue;
                        }
                        sum += color[j] * weight;
                        wsum += weight;
                        vsum += variance[j] * weight * weight;
                        if has_extra {
                            esum += extra[j] * weight;
                        }
                    }
                }
                if wsum > 0.0 {
                    next[i] = sum / wsum;
                    next_var[i] = vsum / (wsum * wsum);
                    if has_extra {
                        next_extra[i] = esum / wsum;
                    }
                }
            }
        }
        color.copy_from_slice(&next);
        variance.copy_from_slice(&next_var);
        extra.copy_from_slice(&next_extra);
    }
}
