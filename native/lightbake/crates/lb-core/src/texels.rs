//! Putting texels on the surface: every lightmapped triangle of an atlas is rasterised into UV2 at the atlas's
//! resolution. A texel whose centre lies in a triangle takes that triangle's position and normal there; conservatively,
//! a texel whose centre is outside every triangle but within half a texel diagonal of one takes the triangle's closest
//! point, so thin triangles and chart borders still get texels. Where several triangles claim a texel, the one with
//! the centre inside (else the closest, then the lowest index) wins.
//!
//! Charts are the triangles connected through shared UV2 edges; each texel records its chart (for the seam pass and
//! statistics).
use crate::math::Vec3;
use crate::scene::Scene;
use std::collections::HashMap;

/// `tri` of an uncovered texel.
pub const NO_TRIANGLE: u32 = u32::MAX;

/// The rasterised texels of one atlas.
pub struct Texels {
    pub width: usize,
    pub height: usize,
    /// Per texel: the triangle that owns it, or [`NO_TRIANGLE`].
    pub tri: Vec<u32>,
    /// Per texel: world position.
    pub pos: Vec<Vec3>,
    /// Per texel: unit shading normal.
    pub normal: Vec<Vec3>,
    /// Per texel: the owning triangle's front-facing geometric normal.
    pub geo: Vec<Vec3>,
    /// Per texel: the chart (an id unique within the atlas), or `u32::MAX`.
    pub chart: Vec<u32>,
    /// Per texel: albedo (the denoiser's guide).
    pub albedo: Vec<Vec3>,
    /// Per texel: the world-space size of one texel on its triangle.
    pub size: Vec<f32>,
}

impl Texels {
    #[inline]
    pub fn covered(&self, i: usize) -> bool {
        self.tri[i] != NO_TRIANGLE
    }
}

/// 2D closest point on triangle `(a, b, c)` to `p` (Ericson, Real-Time Collision Detection §5.1.5), as barycentrics
/// `(wa, wb, wc)`.
fn closest_barycentric(p: [f32; 2], a: [f32; 2], b: [f32; 2], c: [f32; 2]) -> [f32; 3] {
    let sub = |x: [f32; 2], y: [f32; 2]| [x[0] - y[0], x[1] - y[1]];
    let dot = |x: [f32; 2], y: [f32; 2]| x[0] * y[0] + x[1] * y[1];
    let ab = sub(b, a);
    let ac = sub(c, a);
    let ap = sub(p, a);
    let d1 = dot(ab, ap);
    let d2 = dot(ac, ap);
    if d1 <= 0.0 && d2 <= 0.0 {
        return [1.0, 0.0, 0.0];
    }
    let bp = sub(p, b);
    let d3 = dot(ab, bp);
    let d4 = dot(ac, bp);
    if d3 >= 0.0 && d4 <= d3 {
        return [0.0, 1.0, 0.0];
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
        let v = d1 / (d1 - d3);
        return [1.0 - v, v, 0.0];
    }
    let cp = sub(p, c);
    let d5 = dot(ab, cp);
    let d6 = dot(ac, cp);
    if d6 >= 0.0 && d5 <= d6 {
        return [0.0, 0.0, 1.0];
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
        let w = d2 / (d2 - d6);
        return [1.0 - w, 0.0, w];
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0.0 && (d4 - d3) >= 0.0 && (d5 - d6) >= 0.0 {
        let w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
        return [0.0, 1.0 - w, w];
    }
    let denom = 1.0 / (va + vb + vc);
    let v = vb * denom;
    let w = vc * denom;
    [1.0 - v - w, v, w]
}

/// Barycentrics `w` raised to at least `min` each, renormalised.
fn inset(w: [f32; 3], min: &[f32; 3]) -> [f32; 3] {
    let r = [w[0].max(min[0]), w[1].max(min[1]), w[2].max(min[2])];
    let s = r[0] + r[1] + r[2];
    [r[0] / s, r[1] / s, r[2] / s]
}

/// Union-find with path halving.
fn find(parent: &mut [u32], mut x: u32) -> u32 {
    while parent[x as usize] != x {
        parent[x as usize] = parent[parent[x as usize] as usize];
        x = parent[x as usize];
    }
    x
}

/// A quantised UV2 point.
type UvKey = (i32, i32);

/// A UV2 point quantised for matching (2⁻²⁰ of the atlas).
#[inline]
fn quant_uv(uv: [f32; 2]) -> (i32, i32) {
    (
        (uv[0] * 1_048_576.0).round() as i32,
        (uv[1] * 1_048_576.0).round() as i32,
    )
}

/// Chart ids for the triangles of atlas `atlas`: connected through edges whose UV2 endpoints match. Other triangles
/// get `u32::MAX`.
pub fn charts(scene: &Scene, atlas: u32) -> Vec<u32> {
    uv_topology(scene, atlas).0
}

/// Chart ids (as [`charts`]) and, per triangle edge `k` (vertex `k` to `k + 1`), whether another triangle shares it in
/// UV2 (false: a chart border).
fn uv_topology(scene: &Scene, atlas: u32) -> (Vec<u32>, Vec<[bool; 3]>) {
    let n = scene.indices.len();
    let mut parent: Vec<u32> = (0..n as u32).collect();
    let mut shared = vec![[false; 3]; n];
    let mut edges: HashMap<(UvKey, UvKey), (u32, usize)> = HashMap::new();
    for (t, idx) in scene.indices.iter().enumerate() {
        if scene.tri_atlas[t] != atlas {
            continue;
        }
        for k in 0..3 {
            let a = quant_uv(scene.uv2[idx[k] as usize]);
            let b = quant_uv(scene.uv2[idx[(k + 1) % 3] as usize]);
            let key = if a <= b { (a, b) } else { (b, a) };
            match edges.get(&key) {
                Some(&(other, ok)) => {
                    shared[t][k] = true;
                    shared[other as usize][ok] = true;
                    let (ra, rb) = (find(&mut parent, t as u32), find(&mut parent, other));
                    if ra != rb {
                        parent[ra.max(rb) as usize] = ra.min(rb);
                    }
                }
                None => {
                    edges.insert(key, (t as u32, k));
                }
            }
        }
    }
    let charts = (0..n)
        .map(|t| {
            if scene.tri_atlas[t] == atlas {
                find(&mut parent, t as u32)
            } else {
                u32::MAX
            }
        })
        .collect();
    (charts, shared)
}

/// Rasterises atlas `atlas` at `width × height`.
pub fn rasterise(scene: &Scene, atlas: u32, width: usize, height: usize) -> Texels {
    let count = width * height;
    let mut tex = Texels {
        width,
        height,
        tri: vec![NO_TRIANGLE; count],
        pos: vec![Vec3::ZERO; count],
        normal: vec![Vec3::ZERO; count],
        geo: vec![Vec3::ZERO; count],
        chart: vec![u32::MAX; count],
        albedo: vec![Vec3::ZERO; count],
        size: vec![0.0; count],
    };
    // Per texel: the claim's squared distance (in texels) from the centre to the triangle.
    let mut score = vec![f32::INFINITY; count];
    let (chart_of, shared) = uv_topology(scene, atlas);
    // Half a texel's diagonal, squared: how far outside a triangle a centre may be and still be covered.
    const REACH2: f32 = 0.5;
    for (t, idx) in scene.indices.iter().enumerate() {
        if scene.tri_atlas[t] != atlas {
            continue;
        }
        let uv = idx.map(|k| {
            let u = scene.uv2[k as usize];
            [u[0] * width as f32, u[1] * height as f32]
        });
        let p = idx.map(|k| scene.positions[k as usize]);
        let nrm = idx.map(|k| scene.normals[k as usize]);
        let uv_area = ((uv[1][0] - uv[0][0]) * (uv[2][1] - uv[0][1])
            - (uv[2][0] - uv[0][0]) * (uv[1][1] - uv[0][1]))
            .abs()
            * 0.5;
        let world_area = (p[1] - p[0]).cross(p[2] - p[0]).length() * 0.5;
        let texel_size = if uv_area > 0.0 {
            (world_area / uv_area).sqrt()
        } else {
            0.0
        };
        let min_x = uv.iter().map(|q| q[0]).fold(f32::INFINITY, f32::min);
        let max_x = uv.iter().map(|q| q[0]).fold(f32::NEG_INFINITY, f32::max);
        let min_y = uv.iter().map(|q| q[1]).fold(f32::INFINITY, f32::min);
        let max_y = uv.iter().map(|q| q[1]).fold(f32::NEG_INFINITY, f32::max);
        let x0 = ((min_x - 1.0).floor().max(0.0)) as usize;
        let y0 = ((min_y - 1.0).floor().max(0.0)) as usize;
        let x1 = ((max_x + 1.0).ceil().max(0.0) as usize).min(width);
        let y1 = ((max_y + 1.0).ceil().max(0.0) as usize).min(height);
        // The least barycentric per vertex that keeps a texel's point a little way from the opposite edge in the
        // world when that edge is a chart border, so texels on a border (conservative ones above all) don't start
        // their rays on a neighbouring face's plane. Edges inside a chart need no inset.
        let inset_dist = scene.epsilon * 8.0;
        let min_w: [f32; 3] = core::array::from_fn(|k| {
            if shared[t][(k + 1) % 3] {
                return 0.0;
            }
            let edge = (p[(k + 2) % 3] - p[(k + 1) % 3]).length();
            let altitude = if edge > 0.0 {
                2.0 * world_area / edge
            } else {
                0.0
            };
            if altitude > 0.0 {
                (inset_dist / altitude).min(1.0 / 3.0)
            } else {
                1.0 / 3.0
            }
        });
        let (albedo, _, _) = {
            // The guide albedo: the material's constant (atlas texels when given), at the triangle's centre.
            let hit = crate::bvh::Hit {
                t: 0.0,
                u: 1.0 / 3.0,
                v: 1.0 / 3.0,
                tri: t as u32,
                inst: crate::bvh::NO_INSTANCE,
            };
            scene.surface(&hit)
        };
        for y in y0..y1 {
            for x in x0..x1 {
                let c = [x as f32 + 0.5, y as f32 + 0.5];
                let w0 = closest_barycentric(c, uv[0], uv[1], uv[2]);
                let q = [
                    uv[0][0] * w0[0] + uv[1][0] * w0[1] + uv[2][0] * w0[2],
                    uv[0][1] * w0[0] + uv[1][1] * w0[1] + uv[2][1] * w0[2],
                ];
                let d2 = (q[0] - c[0]) * (q[0] - c[0]) + (q[1] - c[1]) * (q[1] - c[1]);
                if d2 > REACH2 {
                    continue;
                }
                let i = y * width + x;
                // Inside wins (distance about 0); then the closer; ties keep the lower triangle index.
                let s = if d2 < 1e-10 { 0.0 } else { d2 };
                if s >= score[i] {
                    continue;
                }
                score[i] = s;
                let w = inset(w0, &min_w);
                tex.tri[i] = t as u32;
                tex.pos[i] = p[0] * w[0] + p[1] * w[1] + p[2] * w[2];
                let n = (nrm[0] * w[0] + nrm[1] * w[1] + nrm[2] * w[2]).normalize();
                let g = scene.tri_normal[t];
                tex.normal[i] = if n == Vec3::ZERO || n.dot(g) <= 0.0 {
                    g
                } else {
                    n
                };
                tex.geo[i] = g;
                tex.chart[i] = chart_of[t];
                tex.albedo[i] = albedo;
                tex.size[i] = texel_size;
            }
        }
    }
    tex
}
