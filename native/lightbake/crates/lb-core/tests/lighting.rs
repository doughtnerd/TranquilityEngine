//! Lightmap texels against analytic answers: furnaces, a point light, a directional light, a spot cone, a range
//! window, a rectangle light, an occluder's shadow, and a translucent one's coloured shadow.
mod common;
use common::{ground_texel, material, Builder};
use lb_core::atlas::{MASK_COVERED, MASK_PADDING};
use lb_core::{AtlasBake, AtlasResult, AtlasSettings, Scene, LIGHT_FLOATS};
use std::f32::consts::PI;
use std::sync::atomic::AtomicBool;

fn bake(
    scene: &Scene,
    atlas: u32,
    n: u32,
    samples: u32,
    bounces: u32,
    denoise: bool,
) -> AtlasResult {
    let settings = AtlasSettings {
        atlas,
        width: n,
        height: n,
        samples,
        bounces,
        directional: true,
        denoise,
        seed: 1,
    };
    let mut b = AtlasBake::new(scene, settings).unwrap();
    assert!(b.bake_all(scene, &|_, _| {}, &AtomicBool::new(false)));
    b.finish(scene)
}

fn texel(r: &AtlasResult, x: usize, y: usize) -> [f32; 3] {
    let i = (y * r.width as usize + x) * 3;
    [r.irradiance[i], r.irradiance[i + 1], r.irradiance[i + 2]]
}

fn close(a: f32, b: f32, rel: f32) -> bool {
    (a - b).abs() <= rel * b.abs().max(1e-3)
}

#[test]
fn open_furnace_a_plane_under_a_uniform_sky_sees_the_sky() {
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    s.ground(1.0, m);
    s.uniform_env([1.0, 0.5, 0.25]);
    let r = bake(&s.scene(), 0, 8, 64, 3, false);
    for y in 0..8 {
        for x in 0..8 {
            let t = texel(&r, x, y);
            assert!(
                close(t[0], 1.0, 1e-5) && close(t[1], 0.5, 1e-5) && close(t[2], 0.25, 1e-5),
                "{t:?}"
            );
        }
    }
}

#[test]
fn closed_furnace_inside_an_emissive_box_sums_the_bounces() {
    // Inside a closed box whose walls emit 1 and reflect half: L = Σ_{k=0..B} 0.5^k.
    for (bounces, expect) in [(0, 1.0), (1, 1.5), (3, 1.875), (6, 1.984_375)] {
        let mut s = Builder::new();
        let m = s.add_material(material([0.5; 3], [1.0; 3], false));
        s.cube([0.0, 0.0, 0.0], 1.0, true, m, Some(0));
        s.uniform_env([10.0; 3]); // outside: never reached
        let r = bake(&s.scene(), 0, 48, 16, bounces, true);
        let mut covered = 0;
        for (i, &mask) in r.mask.iter().enumerate() {
            if mask == MASK_COVERED {
                covered += 1;
                let v = r.irradiance[i * 3];
                assert!(close(v, expect, 1e-4), "bounces {bounces}: {v} vs {expect}");
            }
        }
        assert!(covered > 500, "{covered} covered texels");
    }
}

#[test]
fn closed_furnace_with_many_bounces_approaches_the_infinite_sum() {
    // Albedo 0.8, emission 1, 20 bounces: (1 − 0.8²¹) / (1 − 0.8).
    let mut s = Builder::new();
    let m = s.add_material(material([0.8; 3], [1.0; 3], false));
    s.cube([0.0, 0.0, 0.0], 1.0, true, m, Some(0));
    let r = bake(&s.scene(), 0, 24, 8, 20, false);
    let expect = (1.0 - 0.8f32.powi(21)) / 0.2;
    for (i, &mask) in r.mask.iter().enumerate() {
        if mask == MASK_COVERED {
            let v = r.irradiance[i * 3];
            assert!(close(v, expect, 1e-4), "{v} vs {expect}");
        }
    }
}

#[test]
fn a_point_light_lights_the_plane_by_the_inverse_square_and_cosine() {
    let (h, n, height, intensity) = (2.0, 16usize, 1.5, 3.0);
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    s.ground(h, m);
    s.point_light([0.0, height, 0.0], [intensity; 3], 0.0, 0.0);
    let r = bake(&s.scene(), 0, n as u32, 1, 0, false);
    for y in 0..n {
        for x in 0..n {
            let (px, pz) = ground_texel(h, n, x, y);
            let d2 = px * px + pz * pz + height * height;
            let expect = intensity * height / d2.sqrt() / d2;
            let got = texel(&r, x, y)[0];
            assert!(
                close(got, expect, 1e-4),
                "texel ({x}, {y}): {got} vs {expect}"
            );
        }
    }
}

#[test]
fn a_point_light_fades_out_with_the_gltf_range_window() {
    let (h, n, height, range) = (4.0, 16usize, 1.0, 3.0);
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    s.ground(h, m);
    s.point_light([0.0, height, 0.0], [1.0; 3], 0.0, range);
    let r = bake(&s.scene(), 0, n as u32, 1, 0, false);
    for y in 0..n {
        for x in 0..n {
            let (px, pz) = ground_texel(h, n, x, y);
            let d2: f32 = px * px + pz * pz + height * height;
            let window = (1.0 - (d2 / (range * range)).powi(2))
                .clamp(0.0, 1.0)
                .powi(2);
            let expect = height / d2.sqrt() / d2 * window;
            let got = texel(&r, x, y)[0];
            assert!(
                (got - expect).abs() <= 1e-4 * expect.max(1e-2),
                "texel ({x}, {y}): {got} vs {expect}"
            );
        }
    }
}

#[test]
fn a_spot_light_has_babylons_gltf_cone() {
    let (h, n, height) = (3.0, 24usize, 2.0);
    let (outer, inner) = (40f32.to_radians() / 2.0, 30f32.to_radians() / 2.0);
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    s.ground(h, m);
    let mut f = [0.0; LIGHT_FLOATS];
    f[0] = 2.0;
    f[1..4].copy_from_slice(&[2.0; 3]);
    f[4..7].copy_from_slice(&[0.0, height, 0.0]);
    f[7..10].copy_from_slice(&[0.0, -1.0, 0.0]);
    f[15] = outer.cos();
    f[16] = inner.cos();
    s.light(f);
    let r = bake(&s.scene(), 0, n as u32, 1, 0, false);
    let (mut lit, mut dark) = (0, 0);
    for y in 0..n {
        for x in 0..n {
            let (px, pz) = ground_texel(h, n, x, y);
            let d2 = px * px + pz * pz + height * height;
            let cd = height / d2.sqrt();
            let cone = ((cd - outer.cos()) / (inner.cos() - outer.cos()).max(0.001))
                .clamp(0.0, 1.0)
                .powi(2);
            let expect = 2.0 * cd / d2 * cone;
            let got = texel(&r, x, y)[0];
            assert!(
                (got - expect).abs() <= 1e-4 * expect.max(1e-2),
                "texel ({x}, {y}): {got} vs {expect}"
            );
            if expect > 0.0 {
                lit += 1;
            } else {
                dark += 1;
            }
        }
    }
    assert!(lit > 10 && dark > 10);
}

#[test]
fn a_directional_light_gives_intensity_times_cosine() {
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    s.ground(1.0, m);
    let d = 1.0 / 2f32.sqrt();
    s.directional_light([0.0, -d, -d], [1.0, 2.0, 4.0], 0.0);
    let r = bake(&s.scene(), 0, 8, 1, 0, false);
    for y in 0..8 {
        for x in 0..8 {
            let t = texel(&r, x, y);
            assert!(
                close(t[0], d, 1e-5) && close(t[1], 2.0 * d, 1e-5) && close(t[2], 4.0 * d, 1e-5),
                "{t:?}"
            );
        }
    }
    // The dominant direction points back at the light.
    let dir = r.direction.as_ref().unwrap();
    assert!(
        (dir[1] - d).abs() < 1e-4 && (dir[2] - d).abs() < 1e-4,
        "{:?}",
        &dir[..3]
    );
}

/// The form factor (irradiance over π per unit radiance) from a point to a parallel rectangle above it
/// with one corner straight above the point, sides `a` and `b` at height `h` (signed sides give signed parts).
fn corner_form_factor(a: f32, b: f32, h: f32) -> f32 {
    let (sa, sb) = (a.signum(), b.signum());
    let (x, y) = (a.abs() / h, b.abs() / h);
    let f = (x / (1.0 + x * x).sqrt() * (y / (1.0 + x * x).sqrt()).atan()
        + y / (1.0 + y * y).sqrt() * (x / (1.0 + y * y).sqrt()).atan())
        / (2.0 * PI);
    sa * sb * f
}

#[test]
fn a_rectangle_light_matches_its_form_factor() {
    let (h, n, height, size, radiance) = (2.0, 8usize, 1.0, 1.0, 2.0);
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    s.ground(h, m);
    let mut f = [0.0; LIGHT_FLOATS];
    f[0] = 3.0;
    f[1..4].copy_from_slice(&[radiance; 3]);
    f[4..7].copy_from_slice(&[0.0, height, 0.0]);
    f[7..10].copy_from_slice(&[0.0, -1.0, 0.0]);
    f[10..13].copy_from_slice(&[1.0, 0.0, 0.0]);
    f[17] = size;
    f[18] = size;
    s.light(f);
    let r = bake(&s.scene(), 0, n as u32, 4096, 0, false);
    let half = size / 2.0;
    for y in 0..n {
        for x in 0..n {
            let (px, pz) = ground_texel(h, n, x, y);
            let ff = corner_form_factor(half - px, half - pz, height)
                - corner_form_factor(-half - px, half - pz, height)
                - corner_form_factor(half - px, -half - pz, height)
                + corner_form_factor(-half - px, -half - pz, height);
            let expect = radiance * ff;
            let got = texel(&r, x, y)[0];
            assert!(
                (got - expect).abs() <= 0.03 * expect + 2e-3,
                "texel ({x}, {y}): {got} vs {expect}"
            );
        }
    }
}

#[test]
fn an_occluder_casts_a_shadow() {
    let (h, n) = (2.0, 32usize);
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    s.ground(h, m);
    // A 1 m square at y = 1, facing down, not lightmapped; a point light above it at y = 3.
    s.quad(
        [-0.5, 1.0, -0.5],
        [1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0],
        [0.0, -1.0, 0.0],
        [0.0, 0.0],
        [1.0, 1.0],
        m,
        lb_core::NOT_LIGHTMAPPED,
    );
    s.point_light([0.0, 3.0, 0.0], [9.0; 3], 0.0, 0.0);
    let r = bake(&s.scene(), 0, n as u32, 1, 0, false);
    let (mut shadowed, mut lit) = (0, 0);
    for y in 0..n {
        for x in 0..n {
            let (px, pz) = ground_texel(h, n, x, y);
            // The shadow is the square projected from the light onto y = 0: 1.5 m wide.
            let inside = px.abs() < 0.70 && pz.abs() < 0.70;
            let outside = px.abs() > 0.80 || pz.abs() > 0.80;
            let got = texel(&r, x, y)[0];
            if inside {
                assert_eq!(got, 0.0, "texel ({x}, {y}) is in the shadow");
                shadowed += 1;
            } else if outside {
                let d2 = px * px + pz * pz + 9.0;
                let expect = 9.0 * 3.0 / d2.sqrt() / d2;
                assert!(
                    close(got, expect, 1e-4),
                    "texel ({x}, {y}): {got} vs {expect}"
                );
                lit += 1;
            }
        }
    }
    assert!(shadowed > 50 && lit > 200);
}

#[test]
fn a_large_light_casts_a_soft_shadow() {
    // The same occluder under a point light with a 0.5 m radius: the shadow's border has texels between dark and lit.
    let (h, n) = (2.0, 32usize);
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    s.ground(h, m);
    s.quad(
        [-0.5, 1.0, -0.5],
        [1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0],
        [0.0, -1.0, 0.0],
        [0.0, 0.0],
        [1.0, 1.0],
        m,
        lb_core::NOT_LIGHTMAPPED,
    );
    s.point_light([0.0, 3.0, 0.0], [9.0; 3], 0.5, 0.0);
    let r = bake(&s.scene(), 0, n as u32, 256, 0, false);
    let mut penumbra = 0;
    for y in 0..n {
        for x in 0..n {
            let (px, pz) = ground_texel(h, n, x, y);
            let d2 = px * px + pz * pz + 9.0;
            let full = 9.0 * 3.0 / d2.sqrt() / d2;
            let got = texel(&r, x, y)[0];
            if got > 0.1 * full && got < 0.9 * full {
                penumbra += 1;
            }
        }
    }
    assert!(penumbra > 20, "{penumbra} penumbra texels");
}

#[test]
fn padding_is_filled_and_bakes_are_deterministic() {
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    // The quad covers only the middle of the atlas.
    s.quad(
        [-1.0, 0.0, -1.0],
        [2.0, 0.0, 0.0],
        [0.0, 0.0, 2.0],
        [0.0, 1.0, 0.0],
        [0.25, 0.25],
        [0.75, 0.75],
        m,
        0,
    );
    s.uniform_env([0.3, 0.6, 0.9]);
    s.point_light([0.3, 1.0, 0.2], [2.0; 3], 0.1, 0.0);
    let scene = s.scene();
    let a = bake(&scene, 0, 32, 32, 2, true);
    let b = bake(&scene, 0, 32, 32, 2, true);
    assert_eq!(a.irradiance, b.irradiance, "same seed, same result");
    assert!(a.mask.contains(&MASK_PADDING));
    for (i, &mask) in a.mask.iter().enumerate() {
        let v = a.irradiance[i * 3];
        assert!(v > 0.25, "texel {i} (mask {mask}) is filled: {v}");
    }
}

#[test]
fn a_bounces_only_light_lights_what_the_texel_sees_but_not_the_texel() {
    // A ground plane and a white wall beside it (not lightmapped), both under a directional light.
    let build = |bounce_only: bool| {
        let mut s = Builder::new();
        let m = s.add_material(material([0.8; 3], [0.0; 3], true));
        s.ground(1.0, m);
        s.quad(
            [1.0, 0.0, -1.0],
            [0.0, 2.0, 0.0],
            [0.0, 0.0, 2.0],
            [-1.0, 0.0, 0.0],
            [0.0, 0.0],
            [1.0, 1.0],
            m,
            lb_core::NOT_LIGHTMAPPED,
        );
        let mut f = [0.0; LIGHT_FLOATS];
        let d = 1.0 / 3f32.sqrt();
        f[1..4].copy_from_slice(&[1.0; 3]);
        f[7..10].copy_from_slice(&[d, -d, d]);
        f[19] = bounce_only as u32 as f32;
        s.light(f);
        s.scene()
    };
    let (mixed, baked) = (build(true), build(false));
    // No bounces: a bounces-only light leaves the texels dark.
    let r = bake(&mixed, 0, 8, 16, 0, false);
    assert!(r.irradiance.iter().all(|&v| v == 0.0));
    // One bounce: the wall's reflected light reaches the ground; baked − mixed is the direct light.
    let m1 = bake(&mixed, 0, 8, 512, 1, false);
    let b1 = bake(&baked, 0, 8, 512, 1, false);
    let d = 1.0 / 3f32.sqrt();
    let (tm, tb) = (texel(&m1, 5, 4)[0], texel(&b1, 5, 4)[0]);
    assert!(tm > 0.01, "bounced light reaches the ground: {tm}");
    assert!(
        close(tb - tm, d, 0.15),
        "baked − mixed = direct: {} vs {d}",
        tb - tm
    );
}

#[test]
fn a_translucent_sheet_filters_the_light_by_lightmass_transmission() {
    // A sheet over the ground, half opaque and reddish, between it and a sun straight overhead: the ground under it
    // gets the sun times lerp(1, base colour, opacity) per crossing (Lightmass's coloured translucent shadows), and
    // the sheet doesn't bounce. Unlit, the base colour is its emission (which also glows: the sun's share is the
    // difference with the sun off).
    for (unlit, base) in [(false, [0.8, 0.2, 0.1]), (true, [0.3, 0.6, 0.9])] {
        let texel_with = |sun: f32| {
            let mut s = Builder::new();
            let ground = s.add_material(material([0.5; 3], [0.0; 3], false));
            let mut glass = if unlit {
                material([0.0; 3], base, true)
            } else {
                material(base, [0.0; 3], true)
            };
            glass[3] = 0.5;
            glass[9] = if unlit { 2.0 } else { 1.0 };
            let glass = s.add_material(glass);
            s.ground(1.0, ground);
            s.quad(
                [-5.0, 1.0, -5.0],
                [10.0, 0.0, 0.0],
                [0.0, 0.0, 10.0],
                [0.0, 1.0, 0.0],
                [0.0, 0.0],
                [1.0, 1.0],
                glass,
                lb_core::NOT_LIGHTMAPPED,
            );
            s.directional_light([0.0, -1.0, 0.0], [sun; 3], 0.0);
            let r = bake(&s.scene(), 0, 4, 4, 2, false);
            texel(&r, 1, 2) // off the sheet's diagonal, where a ray would cross both its triangles
        };
        let (on, off) = (texel_with(2.0), texel_with(0.0));
        for c in 0..3 {
            let expect = 2.0 * (1.0 + (base[c] - 1.0) * 0.5);
            assert!(close(on[c] - off[c], expect, 1e-3), "unlit {unlit}: {on:?} − {off:?}");
        }
    }
}

#[test]
fn a_translucent_surface_glows_by_its_emission_times_its_opacity() {
    // An emissive sheet over the ground and nothing else: opaque, the ground sees its emission; half opaque and
    // translucent, half of it, as alpha blending draws it (the bake once let such surfaces light nothing).
    let texel_under = |translucent: bool| {
        let mut s = Builder::new();
        let ground = s.add_material(material([0.5; 3], [0.0; 3], false));
        let mut sheet = material([0.0; 3], [1.0, 2.0, 3.0], true);
        if translucent {
            sheet[3] = 0.5;
            sheet[9] = 1.0;
        }
        let sheet = s.add_material(sheet);
        s.ground(1.0, ground);
        s.quad(
            [-5.0, 1.0, -5.0],
            [10.0, 0.0, 0.0],
            [0.0, 0.0, 10.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0],
            [1.0, 1.0],
            sheet,
            lb_core::NOT_LIGHTMAPPED,
        );
        texel(&bake(&s.scene(), 0, 4, 64, 1, false), 1, 2)
    };
    let (opaque, glass) = (texel_under(false), texel_under(true));
    for c in 0..3 {
        assert!(opaque[c] > 0.5 * (c as f32 + 1.0), "{opaque:?}");
        assert!(close(glass[c], 0.5 * opaque[c], 1e-3), "{glass:?} vs {opaque:?}");
    }
}

#[test]
fn a_wall_beside_a_sunlit_floor_gets_the_floors_bounce_by_its_view_factor() {
    // ADR 0809's analytic check: a black, one-sided wall at x = 0 facing +X, 2 m tall and 2 m wide, on a grey floor
    // (albedo 0.5) lit by a sun shining along the wall's plane (none reaches the wall, and a wall of no thickness casts
    // no shadow), under a black sky. The wall's irradiance is the floor's radiance (albedo × the sun's irradiance / π)
    // times π times the view factor from the wall point to the floor in front of it (½ for an endless floor).
    let half = 50.0;
    let mut s = Builder::new();
    let floor = s.add_material(material([0.5; 3], [0.0; 3], false));
    let wall = s.add_material(material([0.0; 3], [0.0; 3], false));
    s.quad(
        [-half, 0.0, -half],
        [2.0 * half, 0.0, 0.0],
        [0.0, 0.0, 2.0 * half],
        [0.0, 1.0, 0.0],
        [0.0, 0.0],
        [1.0, 1.0],
        floor,
        lb_core::NOT_LIGHTMAPPED,
    );
    // UV2 u along z, v up the wall.
    s.quad(
        [0.0, 0.0, 1.0],
        [0.0, 0.0, -2.0],
        [0.0, 2.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 0.0],
        [1.0, 1.0],
        wall,
        0,
    );
    let (sin, cos) = (0.6f32, 0.8f32);
    s.directional_light([0.0, -sin, -cos], [10.0; 3], 0.0);
    let n = 8;
    let r = bake(&s.scene(), 0, n, 4096, 1, false);
    for (x, y) in [(3, 1), (4, 3), (3, 6)] {
        let height = 2.0 * (y as f32 + 0.5) / n as f32;
        let z = 1.0 - 2.0 * (x as f32 + 0.5) / n as f32;
        // The view factor from the wall point (0, height, z), facing +X, to the floor x ∈ (0, half), z ∈ (−half, half).
        let mut f = 0.0f64;
        let (cells, step) = (2000usize, half as f64 / 2000.0);
        for i in 0..cells {
            let px = (i as f64 + 0.5) * step;
            for j in 0..2 * cells {
                let pz = -half as f64 + (j as f64 + 0.5) * step - z as f64;
                let r2 = px * px + pz * pz + (height as f64).powi(2);
                f += px * height as f64 / (r2 * r2) * step * step;
            }
        }
        f /= std::f64::consts::PI;
        let expect = 0.5 * 10.0 * sin * f as f32;
        let t = texel(&r, x, y);
        assert!(close(t[0], expect, 0.03), "texel ({x}, {y}) at height {height}: {t:?}, analytic {expect} (F {f:.4})");
    }
}
