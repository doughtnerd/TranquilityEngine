//! Probes: L1 SH in `probeVolume/sh.ts`'s pre-convolved form, and validity.
mod common;
use common::{material, Builder};
use lb_core::{ProbeBake, ProbeSettings, Scene, PROBE_FLOATS};
use std::sync::atomic::AtomicBool;

fn bake(scene: &Scene, positions: &[f32], samples: u32) -> Vec<f32> {
    let mut b = ProbeBake::new(
        positions,
        ProbeSettings {
            samples,
            bounces: 2,
            seed: 9,
        },
    )
    .unwrap();
    assert!(b.bake_all(scene, &|_, _| {}, &AtomicBool::new(false)));
    b.finish().values
}

/// Irradiance over π for normal `n` from one probe's coefficients (sh.ts's `evaluateL1`, unclamped).
fn eval(sh: &[f32], n: [f32; 3]) -> [f32; 3] {
    [0, 4, 8].map(|o| sh[o] + sh[o + 1] * n[0] + sh[o + 2] * n[1] + sh[o + 3] * n[2])
}

#[test]
fn a_uniform_sky_gives_its_radiance_and_no_direction() {
    let mut s = Builder::new();
    s.add_material(material([0.5; 3], [0.0; 3], false));
    s.uniform_env([1.0, 2.0, 3.0]);
    let v = bake(&s.scene(), &[0.0, 0.0, 0.0, 5.0, 1.0, -2.0], 1024);
    for p in 0..2 {
        let sh = &v[p * PROBE_FLOATS..(p + 1) * PROBE_FLOATS];
        for (ch, l) in [1.0, 2.0, 3.0].into_iter().enumerate() {
            assert!((sh[ch * 4] - l).abs() < 1e-5, "c0 {} vs {l}", sh[ch * 4]);
            for k in 1..4 {
                assert!(sh[ch * 4 + k].abs() < 0.02 * l, "c1 {}", sh[ch * 4 + k]);
            }
        }
        assert_eq!(sh[12], 1.0, "validity");
    }
}

#[test]
fn a_directional_light_projects_as_a_delta() {
    // E/π(n) = I max(0, n·l) projects to c0 = I/4, c1 = I l / 2.
    let mut s = Builder::new();
    s.add_material(material([0.5; 3], [0.0; 3], false));
    s.directional_light([0.0, -1.0, 0.0], [2.0, 2.0, 2.0], 0.0);
    let v = bake(&s.scene(), &[0.0, 0.0, 0.0], 64);
    assert!(
        (v[0] - 0.5).abs() < 1e-5
            && v[1].abs() < 1e-5
            && (v[2] - 1.0).abs() < 1e-5
            && v[3].abs() < 1e-5,
        "{:?}",
        &v[..4]
    );
    // Facing the light: 0.75 I (L1's ringing); facing away: −0.25 I before the clamp.
    let up = eval(&v, [0.0, 1.0, 0.0]);
    assert!((up[0] - 1.5).abs() < 1e-4);
}

#[test]
fn a_probe_lit_by_a_lit_floor_sees_bounce_light_from_below() {
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    s.ground(50.0, m);
    s.directional_light([0.0, -1.0, 0.0], [1.0; 3], 0.0);
    let v = bake(&s.scene(), &[0.0, 1.0, 0.0], 4096);
    // The floor reflects radiance 0.5 · 1 over the whole lower hemisphere (nearly: it is 50 m wide), which adds
    // mean(L) = 0.25 to c0 and 2 · mean(L ω_y) = −0.25 to c1.y.
    let c0 = v[0] - 0.25; // minus the light's own c0 (I/4)
    let cy = v[2] - 0.5; // minus the light's own c1.y (I/2)
    assert!((c0 - 0.25).abs() < 0.02, "bounce c0 {c0}");
    assert!((cy + 0.25).abs() < 0.03, "bounce c1.y {cy}");
}

#[test]
fn probes_inside_closed_geometry_are_invalid() {
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    // An outward-facing box: from inside, every ray hits a back face.
    s.cube([0.0, 0.0, 0.0], 1.0, false, m, None);
    s.uniform_env([1.0; 3]);
    let v = bake(&s.scene(), &[0.0, 0.0, 0.0, 3.0, 0.0, 0.0], 256);
    assert_eq!(v[12], 0.0, "inside");
    assert_eq!(v[PROBE_FLOATS + 12], 1.0, "outside");
}

#[test]
fn a_bounces_only_light_adds_nothing_to_a_probe_in_free_space() {
    let mut s = Builder::new();
    s.add_material(material([0.5; 3], [0.0; 3], false));
    s.directional_light([0.0, -1.0, 0.0], [2.0, 2.0, 2.0], 0.0);
    let last = s.lights.len() - 1;
    s.lights[last] = 1.0; // float 19: bounces only
    let v = bake(&s.scene(), &[0.0, 0.0, 0.0], 64);
    assert!(v[..12].iter().all(|&c| c == 0.0), "{:?}", &v[..12]);
}

#[test]
fn probe_tiles_traced_by_other_bakes_finish_like_one_bake() {
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    s.ground(4.0, m);
    s.uniform_env([1.0, 0.5, 0.25]);
    let scene = s.scene();
    // 40 probes: three tiles, the last short.
    let positions: Vec<f32> = (0..40)
        .flat_map(|i| [i as f32 * 0.1 - 2.0, 0.5, (i % 7) as f32 * 0.3 - 1.0])
        .collect();
    let settings = ProbeSettings {
        samples: 64,
        bounces: 2,
        seed: 9,
    };
    let worker = ProbeBake::new(&positions, settings).unwrap();
    let mut kept = ProbeBake::new(&positions, settings).unwrap();
    assert_eq!(kept.tile_count(), 3);
    let tiles: Vec<Vec<u8>> = (0..3)
        .map(|t| worker.trace_tile(&scene, t).to_bytes())
        .collect();
    assert!(kept.store_bytes(&tiles[2][..tiles[2].len() - 4]).is_err());
    let mut wrong = tiles[2].clone();
    wrong[4..8].copy_from_slice(&0u32.to_le_bytes()); // the short tile's probes as a full tile's
    assert!(kept.store_bytes(&wrong).is_err());
    for t in tiles.iter().rev() {
        kept.store_bytes(t).unwrap();
    }
    let mut one = ProbeBake::new(&positions, settings).unwrap();
    assert!(one.bake_all(&scene, &|_, _| {}, &AtomicBool::new(false)));
    assert_eq!(kept.finish().values, one.finish().values);
}
