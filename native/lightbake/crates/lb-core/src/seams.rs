//! Seam stitching: where two triangles of one atlas share an edge in the world but not in UV2 (a UV seam), the texels
//! along both sides are walked together at half-texel steps and the texels bilinear filtering reads on each side are
//! pulled to their common average, so the two charts meet without a visible line. Two passes, so texels touched by
//! several samples settle.
use crate::math::Vec3;
use crate::scene::Scene;
use crate::texels::Texels;

/// A world position quantised for matching.
type PosKey = (i64, i64, i64);

/// One side of a seam edge: the triangle and its two UV2 endpoints (in texels), ordered like the world endpoints.
#[derive(Clone, Copy)]
struct Side {
    tri: u32,
    uv: [[f32; 2]; 2],
}

/// The seams of atlas `atlas`: pairs of sides sharing a world edge with different UV2. The edges are listed as
/// (triangle, edge) and sorted by their world endpoints' keys, computed where compared: 8 bytes an edge, where a map
/// from keys to sides took a few hundred (an atlas of millions of triangles ran the wasm bake out of memory).
fn seam_pairs(scene: &Scene, atlas: u32, tex: &Texels) -> Vec<(Side, Side)> {
    let q = (scene.epsilon * 4.0).max(1e-6);
    let key = |p: Vec3| {
        (
            (p.x / q).round() as i64,
            (p.y / q).round() as i64,
            (p.z / q).round() as i64,
        )
    };
    let ends = |&(t, k): &(u32, u8)| {
        let idx = scene.indices[t as usize];
        let (ia, ib) = (idx[k as usize] as usize, idx[(k as usize + 1) % 3] as usize);
        (ia, ib, key(scene.positions[ia]), key(scene.positions[ib]))
    };
    let edge_key = |e: &(u32, u8)| -> (PosKey, PosKey) {
        let (_, _, ka, kb) = ends(e);
        if ka < kb {
            (ka, kb)
        } else {
            (kb, ka)
        }
    };
    let side = |e: &(u32, u8)| {
        let (ia, ib, ka, kb) = ends(e);
        let to_tex = |uv: [f32; 2]| [uv[0] * tex.width as f32, uv[1] * tex.height as f32];
        let (ua, ub) = (to_tex(scene.uv2[ia]), to_tex(scene.uv2[ib]));
        Side {
            tri: e.0,
            uv: if ka < kb { [ua, ub] } else { [ub, ua] },
        }
    };
    let mut edges: Vec<(u32, u8)> = Vec::new();
    for t in 0..scene.indices.len() {
        if scene.tri_atlas[t] != atlas {
            continue;
        }
        for k in 0..3u8 {
            let (_, _, ka, kb) = ends(&(t as u32, k));
            if ka != kb {
                edges.push((t as u32, k));
            }
        }
    }
    // Ties keep triangle order, as the sides of an edge were listed before.
    edges.sort_unstable_by(|a, b| edge_key(a).cmp(&edge_key(b)).then(a.cmp(b)));
    let mut out = Vec::new();
    let mut sides: Vec<Side> = Vec::new();
    let mut i = 0;
    while i < edges.len() {
        let k = edge_key(&edges[i]);
        let mut j = i + 1;
        while j < edges.len() && edge_key(&edges[j]) == k {
            j += 1;
        }
        sides.clear();
        sides.extend(edges[i..j].iter().map(side));
        i = j;
        for a in 0..sides.len() {
            for b in a + 1..sides.len() {
                let (sa, sb) = (sides[a], sides[b]);
                let same = (0..2).all(|e| {
                    (sa.uv[e][0] - sb.uv[e][0]).abs() < 1e-3
                        && (sa.uv[e][1] - sb.uv[e][1]).abs() < 1e-3
                });
                if !same {
                    out.push((sa, sb));
                }
            }
        }
    }
    out
}

/// Up to 4 texel indices, without a heap allocation of their own.
#[derive(Clone, Copy, PartialEq)]
struct Footprint {
    texels: [u32; 4],
    len: u8,
}

impl Footprint {
    fn clear(&mut self) {
        self.len = 0;
    }
    fn push(&mut self, i: usize) {
        self.texels[self.len as usize] = i as u32;
        self.len += 1;
    }
    fn is_empty(&self) -> bool {
        self.len == 0
    }
    fn len(&self) -> usize {
        self.len as usize
    }
    fn iter(&self) -> impl Iterator<Item = usize> + '_ {
        self.texels[..self.len as usize].iter().map(|&i| i as usize)
    }
}

/// The covered texels of `chart` that bilinear filtering at `uv` (in texels) reads: the 2 × 2 footprint.
fn footprint(tex: &Texels, chart: u32, uv: [f32; 2], out: &mut Footprint) {
    out.clear();
    let (x0, y0) = ((uv[0] - 0.5).floor() as i64, (uv[1] - 0.5).floor() as i64);
    for y in y0..=y0 + 1 {
        for x in x0..=x0 + 1 {
            if x < 0 || y < 0 || x >= tex.width as i64 || y >= tex.height as i64 {
                continue;
            }
            let i = y as usize * tex.width + x as usize;
            if tex.covered(i) && tex.chart[i] == chart {
                out.push(i);
            }
        }
    }
}

/// Stitches the seams of `tex`'s atlas in `data` (`channels` floats per texel): at half-texel steps along each seam,
/// the texels bilinear filtering reads on either side are pulled to the average of both sides' means.
pub fn stitch(scene: &Scene, atlas: u32, tex: &Texels, data: &mut [f32], channels: usize) {
    let pairs = seam_pairs(scene, atlas, tex);
    if pairs.is_empty() {
        return;
    }
    let charts = crate::texels::charts(scene, atlas);
    // The footprint pairs, collected once.
    let mut links: Vec<(Footprint, Footprint)> = Vec::new();
    let empty = Footprint {
        texels: [0; 4],
        len: 0,
    };
    let (mut fa, mut fb) = (empty, empty);
    for (a, b) in &pairs {
        let len = |s: &Side| {
            let (dx, dy) = (s.uv[1][0] - s.uv[0][0], s.uv[1][1] - s.uv[0][1]);
            (dx * dx + dy * dy).sqrt()
        };
        let steps = ((len(a).max(len(b)) * 2.0).ceil() as usize).max(1);
        for s in 0..=steps {
            let t = s as f32 / steps as f32;
            let at = |side: &Side| {
                [
                    side.uv[0][0] + (side.uv[1][0] - side.uv[0][0]) * t,
                    side.uv[0][1] + (side.uv[1][1] - side.uv[0][1]) * t,
                ]
            };
            footprint(tex, charts[a.tri as usize], at(a), &mut fa);
            footprint(tex, charts[b.tri as usize], at(b), &mut fb);
            if !fa.is_empty() && !fb.is_empty() && fa != fb {
                links.push((fa, fb));
            }
        }
    }
    let mut sum = vec![0.0f32; tex.width * tex.height * channels];
    let mut count = vec![0u32; tex.width * tex.height];
    let mut target = vec![0.0f32; channels];
    for _ in 0..2 {
        sum.iter_mut().for_each(|v| *v = 0.0);
        count.iter_mut().for_each(|v| *v = 0);
        for (sa, sb) in &links {
            for (c, tc) in target.iter_mut().enumerate() {
                let ma = sa.iter().map(|i| data[i * channels + c]).sum::<f32>() / sa.len() as f32;
                let mb = sb.iter().map(|i| data[i * channels + c]).sum::<f32>() / sb.len() as f32;
                *tc = 0.5 * (ma + mb);
            }
            for i in sa.iter().chain(sb.iter()) {
                for c in 0..channels {
                    sum[i * channels + c] += target[c];
                }
                count[i] += 1;
            }
        }
        for (i, &n) in count.iter().enumerate() {
            if n > 0 {
                for c in 0..channels {
                    data[i * channels + c] = sum[i * channels + c] / n as f32;
                }
            }
        }
    }
}
