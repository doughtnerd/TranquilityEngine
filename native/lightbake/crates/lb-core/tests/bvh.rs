//! The BVH finds the same closest hits as testing every triangle, and answers occlusion the same way.
use lb_core::bvh::{Bvh, Hit};
use lb_core::math::{uniform_sphere, Rng, Vec3};

fn brute(
    positions: &[Vec3],
    indices: &[[u32; 3]],
    o: Vec3,
    d: Vec3,
    t_max: f32,
) -> Option<(f32, u32)> {
    let mut best: Option<(f32, u32)> = None;
    for (i, t) in indices.iter().enumerate() {
        let [a, b, c] = t.map(|k| positions[k as usize]);
        let (e1, e2) = (b - a, c - a);
        let p = d.cross(e2);
        let det = e1.dot(p);
        if det.abs() < 1e-20 {
            continue;
        }
        let s = o - a;
        let u = s.dot(p) / det;
        let q = s.cross(e1);
        let v = d.dot(q) / det;
        let tt = e2.dot(q) / det;
        if (0.0..=1.0).contains(&u)
            && v >= 0.0
            && u + v <= 1.0
            && tt > 0.0
            && tt < t_max
            && best.is_none_or(|(bt, _)| tt < bt)
        {
            best = Some((tt, i as u32));
        }
    }
    best
}

#[test]
fn closest_hits_match_brute_force() {
    let mut rng = Rng::seeded(&[7]);
    let mut positions = Vec::new();
    let mut indices = Vec::new();
    // 2000 small random triangles in a 10 m box, plus a few large ones.
    for i in 0..2000u32 {
        let c = Vec3::new(
            rng.next_f32() * 10.0,
            rng.next_f32() * 10.0,
            rng.next_f32() * 10.0,
        );
        let size = if i % 200 == 0 { 6.0 } else { 0.6 };
        for _ in 0..3 {
            positions.push(
                c + Vec3::new(
                    rng.next_f32() - 0.5,
                    rng.next_f32() - 0.5,
                    rng.next_f32() - 0.5,
                ) * size,
            );
        }
        indices.push([i * 3, i * 3 + 1, i * 3 + 2]);
    }
    let bvh = Bvh::build(&positions, &indices);
    assert!(
        bvh.node_count() > 100,
        "the tree splits ({} nodes)",
        bvh.node_count()
    );
    let mut hits = 0;
    for _ in 0..3000 {
        let o = Vec3::new(
            rng.next_f32() * 12.0 - 1.0,
            rng.next_f32() * 12.0 - 1.0,
            rng.next_f32() * 12.0 - 1.0,
        );
        let d = uniform_sphere(rng.next_f32(), rng.next_f32());
        let expect = brute(&positions, &indices, o, d, f32::INFINITY);
        let got = bvh.intersect(o, d, 0.0, f32::INFINITY, &mut |_: &Hit| true);
        match (expect, got) {
            (None, None) => {}
            (Some((t, tri)), Some(h)) => {
                hits += 1;
                assert!((t - h.t).abs() <= 1e-4 * t.max(1.0), "t {t} vs {}", h.t);
                if (t - h.t).abs() > 1e-6 {
                    assert_eq!(tri, h.tri);
                }
            }
            (e, g) => panic!("brute force {e:?}, bvh {g:?}"),
        }
        let occluded = bvh.occluded(o, d, 0.0, 5.0, &mut |_: &Hit| true);
        assert_eq!(occluded, brute(&positions, &indices, o, d, 5.0).is_some());
    }
    assert!(hits > 500, "enough rays hit something ({hits})");
}

#[test]
fn the_filter_skips_rejected_hits() {
    // Two parallel triangles; rejecting the nearer gives the farther.
    let positions = vec![
        Vec3::new(-1.0, -1.0, 1.0),
        Vec3::new(1.0, -1.0, 1.0),
        Vec3::new(0.0, 1.0, 1.0),
        Vec3::new(-1.0, -1.0, 2.0),
        Vec3::new(1.0, -1.0, 2.0),
        Vec3::new(0.0, 1.0, 2.0),
    ];
    let bvh = Bvh::build(&positions, &[[0, 1, 2], [3, 4, 5]]);
    let d = Vec3::new(0.0, 0.0, 1.0);
    let h = bvh
        .intersect(Vec3::ZERO, d, 0.0, f32::INFINITY, &mut |_| true)
        .unwrap();
    assert_eq!((h.tri, h.t), (0, 1.0));
    let h = bvh
        .intersect(Vec3::ZERO, d, 0.0, f32::INFINITY, &mut |h| h.tri != 0)
        .unwrap();
    assert_eq!((h.tri, h.t), (1, 2.0));
    assert!(!bvh.occluded(Vec3::ZERO, d, 0.0, 0.5, &mut |_| true));
}
