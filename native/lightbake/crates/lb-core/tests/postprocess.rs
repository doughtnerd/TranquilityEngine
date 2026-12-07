//! Rasterisation, the denoiser, dilation and seam stitching, through their own interfaces.
#![allow(clippy::type_complexity)]
mod common;
use common::{material, Builder};
use lb_core::denoise::{atrous, DenoiseParams, Guides};
use lb_core::dilate::dilate;
use lb_core::math::{Rng, Vec3};
use lb_core::seams::stitch;
use lb_core::texels::rasterise;

#[test]
fn conservative_rasterisation_gives_thin_triangles_texels() {
    // A sliver a tenth of a texel wide crossing the atlas diagonally: no texel centre lies inside it.
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    let n = 16.0;
    s.positions
        .extend_from_slice(&[0.0, 0.0, 0.0, 4.0, 0.0, 4.0, 4.0, 0.0, 4.1]);
    s.normals
        .extend_from_slice(&[0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0]);
    s.uv2
        .extend_from_slice(&[0.2 / n, 0.0, 15.8 / n, 15.6 / n, 15.8 / n, 15.7 / n]);
    s.indices.extend_from_slice(&[0, 1, 2]);
    s.triangles.extend_from_slice(&[m, 0]);
    let scene = s.scene();
    let t = rasterise(&scene, 0, 16, 16);
    let covered = (0..256).filter(|&i| t.covered(i)).count();
    assert!(covered >= 16, "{covered} texels along the sliver");
}

#[test]
fn rasterised_texels_lie_on_the_surface_with_its_normal() {
    let mut s = Builder::new();
    let m = s.add_material(material([0.25, 0.5, 0.75], [0.0; 3], false));
    s.ground(1.0, m);
    let scene = s.scene();
    let t = rasterise(&scene, 0, 8, 8);
    for i in 0..64 {
        assert!(t.covered(i));
        assert!(t.pos[i].y.abs() < 1e-6 && (t.normal[i].y - 1.0).abs() < 1e-6);
        assert!((t.size[i] - 0.25).abs() < 1e-5, "texel size {}", t.size[i]);
        assert_eq!(t.albedo[i], Vec3::new(0.25, 0.5, 0.75));
    }
    let (x, y) = (3, 5);
    let p = t.pos[y * 8 + x];
    assert!((p.x - (-1.0 + 0.25 * 3.5)).abs() < 1e-5 && (p.z - (-1.0 + 0.25 * 5.5)).abs() < 1e-5);
}

/// A 32 × 32 grid: left half facing +Y with value 1, right half facing +X with value 0.1, plus noise of the given
/// relative size.
fn edge_image(noise: f32) -> (Vec<Vec3>, Vec<Vec3>, Vec<Vec3>, Vec<f32>, Vec<f32>) {
    let n = 32;
    let mut rng = Rng::seeded(&[3]);
    let mut color = Vec::new();
    let mut normal = Vec::new();
    let mut pos = Vec::new();
    let mut var = Vec::new();
    for y in 0..n {
        for x in 0..n {
            let left = x < n / 2;
            let base = if left { 1.0 } else { 0.1 };
            let v = base * (1.0 + noise * (rng.next_f32() * 2.0 - 1.0));
            color.push(Vec3::splat(v));
            normal.push(if left {
                Vec3::new(0.0, 1.0, 0.0)
            } else {
                Vec3::new(1.0, 0.0, 0.0)
            });
            pos.push(Vec3::new(x as f32 * 0.1, 0.0, y as f32 * 0.1));
            // Variance of the mean for this noise (uniform noise: (2a)² / 12).
            var.push((base * noise * 2.0).powi(2) / 12.0);
        }
    }
    let size = vec![0.1; n * n];
    (color, normal, pos, var, size)
}

fn spread(values: &[f32]) -> f32 {
    let mean = values.iter().sum::<f32>() / values.len() as f32;
    (values.iter().map(|v| (v - mean).powi(2)).sum::<f32>() / values.len() as f32).sqrt()
}

#[test]
fn the_denoiser_smooths_noise_and_keeps_edges() {
    let n = 32;
    let (mut color, normal, pos, mut var, size) = edge_image(0.4);
    let covered = vec![true; n * n];
    let albedo = vec![Vec3::splat(0.5); n * n];
    let before: Vec<f32> = (0..n * n)
        .filter(|i| i % n < n / 2 - 2)
        .map(|i| color[i].x)
        .collect();
    let g = Guides {
        width: n,
        height: n,
        covered: &covered,
        normal: &normal,
        pos: &pos,
        albedo: &albedo,
        size: &size,
    };
    atrous(&g, &mut color, &mut var, &mut [], &DenoiseParams::default());
    let after: Vec<f32> = (0..n * n)
        .filter(|i| i % n < n / 2 - 2)
        .map(|i| color[i].x)
        .collect();
    assert!(
        spread(&after) < spread(&before) * 0.35,
        "noise {} -> {}",
        spread(&before),
        spread(&after)
    );
    // Across the edge (columns 15 and 16) the two sides keep their own levels.
    for y in 0..n {
        let l = color[y * n + n / 2 - 1].x;
        let r = color[y * n + n / 2].x;
        assert!(l > 0.8 && r < 0.15, "row {y}: {l} | {r}");
    }
}

#[test]
fn the_denoiser_keeps_albedo_and_luminance_edges_on_a_flat_surface() {
    // One plane; the right half has another albedo and a sharp shadow (value 0.05). Normals don't separate them.
    let n = 32;
    let (mut color, _, pos, mut var, size) = edge_image(0.2);
    let normal = vec![Vec3::new(0.0, 1.0, 0.0); n * n];
    let covered = vec![true; n * n];
    for (i, c) in color.iter_mut().enumerate() {
        if i % n >= n / 2 {
            *c = Vec3::splat(0.05);
            var[i] = 1e-6;
        }
    }
    let albedo: Vec<Vec3> = (0..n * n)
        .map(|i| {
            if i % n < n / 2 {
                Vec3::splat(0.8)
            } else {
                Vec3::splat(0.2)
            }
        })
        .collect();
    let g = Guides {
        width: n,
        height: n,
        covered: &covered,
        normal: &normal,
        pos: &pos,
        albedo: &albedo,
        size: &size,
    };
    atrous(&g, &mut color, &mut var, &mut [], &DenoiseParams::default());
    for y in 0..n {
        let l = color[y * n + n / 2 - 1].x;
        let r = color[y * n + n / 2].x;
        assert!(l > 0.8 && r < 0.07, "row {y}: {l} | {r}");
    }
}

#[test]
fn dilation_fills_every_padding_texel_from_its_neighbours() {
    let (w, h) = (8usize, 8usize);
    let mut data = vec![0.0f32; w * h * 3];
    let mut filled = vec![false; w * h];
    // Two covered texels in the middle: red at (3, 3), green at (4, 3).
    for (x, c) in [(3usize, [1.0, 0.0, 0.0]), (4, [0.0, 1.0, 0.0])] {
        let i = 3 * w + x;
        data[i * 3..i * 3 + 3].copy_from_slice(&c);
        filled[i] = true;
    }
    dilate(w, h, &mut data, 3, &mut filled);
    assert!(filled.iter().all(|&f| f));
    // The left border is red, the right border green, everything a mix that sums to 1.
    assert_eq!(&data[(3 * w) * 3..(3 * w) * 3 + 3], &[1.0, 0.0, 0.0]);
    assert_eq!(
        &data[(3 * w + 7) * 3..(3 * w + 7) * 3 + 3],
        &[0.0, 1.0, 0.0]
    );
    for i in 0..w * h {
        let s = data[i * 3] + data[i * 3 + 1] + data[i * 3 + 2];
        assert!((s - 1.0).abs() < 1e-5, "texel {i}: {s}");
    }
}

#[test]
fn seams_meet_at_the_average_of_both_sides() {
    // Two quads sharing the world edge x = 0, mapped to separate charts: left in u ∈ [0.05, 0.45], right in
    // u ∈ [0.55, 0.95], the shared edge at u = 0.45 on the left and u = 0.55 on the right.
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    s.quad(
        [-1.0, 0.0, -1.0],
        [1.0, 0.0, 0.0],
        [0.0, 0.0, 2.0],
        [0.0, 1.0, 0.0],
        [0.05, 0.05],
        [0.45, 0.95],
        m,
        0,
    );
    s.quad(
        [0.0, 0.0, -1.0],
        [1.0, 0.0, 0.0],
        [0.0, 0.0, 2.0],
        [0.0, 1.0, 0.0],
        [0.55, 0.05],
        [0.95, 0.95],
        m,
        0,
    );
    let scene = s.scene();
    let n = 40;
    let tex = rasterise(&scene, 0, n, n);
    let charts: Vec<u32> = tex.chart.clone();
    let left_chart = charts[20 * n + 5];
    let right_chart = charts[20 * n + 30];
    assert_ne!(left_chart, right_chart);
    // Left chart 1, right chart 0.
    let mut data: Vec<f32> = (0..n * n)
        .map(|i| {
            if tex.covered(i) && charts[i] == left_chart {
                1.0
            } else {
                0.0
            }
        })
        .collect();
    stitch(&scene, 0, &tex, &mut data, 1);
    // The texels bilinear filtering reads on both sides of the seam (columns 17, 18 left; 21, 22 right) meet.
    for y in 4..36 {
        let (l, r) = (data[y * n + 18], data[y * n + 21]);
        assert!((l - r).abs() < 0.05, "row {y}: {l} vs {r}");
        assert!((l - 0.5).abs() < 0.05, "row {y}: {l}");
    }
    // Away from the seam nothing changes.
    assert_eq!(data[20 * n + 5], 1.0);
    assert_eq!(data[20 * n + 30], 0.0);
}
