//! The cull's equality rule (the top of `src/cull/mod.rs`) against a model of the TypeScript path in doubles, and the
//! scalar backend against the SIMD one.
//!
//! **The model** is `transformAabb` (`visibility/bounds.ts`) and `ScriptCasterCore.cull`
//! (`visibility/casterCulling.ts`) written out in `f64` over the same 32-bit inputs, results stored as `f32`, which
//! is what JavaScript does with a `Float32Array`. The TypeScript itself runs against the built module in
//! `src/engine/render/core/cullOracle.test.ts`; this file holds the rule to the same arithmetic on the native
//! build, in whichever backend `myco-simd` selects.
//!
//! **Scalar against SIMD.** [`BITS`] is the hash of every bit the stage wrote for one seeded scene. The same number
//! must come out of both backends, so run this file twice:
//!
//! ```text
//! cargo test --manifest-path native/render/Cargo.toml -p render-core --test cull_rule
//! cargo test --manifest-path native/render/Cargo.toml -p render-core --test cull_rule --features myco-simd/scalar
//! ```
//!
//! The test prints the backend it ran (`--nocapture` shows it). The scene has no NaN, no infinity and no zero of
//! either sign that an operation could tell apart, though neither loop uses the operations that would.

mod cull_host;

use cull_host::{host_of, vectors, Host, Vectors, EVERYWHERE};

/// `casterCulling.ts`'s slack, as the double JavaScript holds.
const SLACK: f64 = 1e-3;

/// `transformAabb`: the box of `local` through `m`, in doubles, stored as `f32`.
fn model_box(local: &[f32; 6], m: &[f32; 16]) -> [f32; 6] {
    let l = local.map(f64::from);
    let (cx, cy, cz) = (
        (l[0] + l[3]) / 2.0,
        (l[1] + l[4]) / 2.0,
        (l[2] + l[5]) / 2.0,
    );
    let (ex, ey, ez) = (
        (l[3] - l[0]) / 2.0,
        (l[4] - l[1]) / 2.0,
        (l[5] - l[2]) / 2.0,
    );
    let m = m.map(f64::from);
    let mut out = [0.0f32; 6];
    for r in 0..3 {
        let c = m[r] * cx + m[4 + r] * cy + m[8 + r] * cz + m[12 + r];
        let e = m[r].abs() * ex + m[4 + r].abs() * ey + m[8 + r].abs() * ez;
        out[r] = (c - e) as f32;
        out[3 + r] = (c + e) as f32;
    }
    out
}

/// The rule's `S`, an axis: the size of the terms `transformAabb` sums.
fn model_size(local: &[f32; 6], m: &[f32; 16]) -> [f64; 3] {
    let l = local.map(f64::from);
    let m = m.map(f64::from);
    let reach = |a: usize| ((l[a] + l[a + 3]) / 2.0).abs() + ((l[a + 3] - l[a]) / 2.0).abs();
    core::array::from_fn(|r| {
        m[r].abs() * reach(0)
            + m[4 + r].abs() * reach(1)
            + m[8 + r].abs() * reach(2)
            + m[12 + r].abs()
    })
}

/// `ScriptCasterCore.cull` for one box: the smallest `s + SLACK` over the planes. The box is inside when it is at
/// least 0.
fn model_margin(b: &[f32; 6], planes: &[f32; 24]) -> f64 {
    let b = b.map(f64::from);
    planes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|p| {
            let (x, y, z) = (
                if p[0] >= 0.0 { b[3] } else { b[0] },
                if p[1] >= 0.0 { b[4] } else { b[1] },
                if p[2] >= 0.0 { b[5] } else { b[2] },
            );
            f64::from(p[0]) * x
                + f64::from(p[1]) * y
                + f64::from(p[2]) * z
                + f64::from(p[3])
                + SLACK
        })
        .fold(f64::INFINITY, f64::min)
}

/// The rule's `δ` for a row and a view: how far below the slack TypeScript's value may be where the core still
/// keeps the row.
fn band(size: &[f64; 3], planes: &[f32; 24]) -> f64 {
    let normal = planes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|p| f64::from(p[0].abs()) + f64::from(p[1].abs()) + f64::from(p[2].abs()))
        .fold(0.0, f64::max);
    let offset = planes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|p| f64::from(p[3].abs()))
        .fold(0.0, f64::max);
    (normal * (size[0] + size[1] + size[2]) + offset) / f64::from(1u32 << 18)
}

/// Checks the rule for every row of `vectors` in `host`, after its `plan`. Returns how many rows are in at least one
/// view, how many in none, and how many the core keeps in a view where the model culls them.
fn check(host: &mut Host, handles: &[u32], vectors: &Vectors) -> (usize, usize, usize) {
    let (mut inside, mut outside, mut kept) = (0, 0, 0);
    for (i, &handle) in handles.iter().enumerate() {
        let local = &vectors.locals[vectors.mesh_of[i]];
        let world = &vectors.worlds[i];
        let model = model_box(local, world);
        let size = model_size(local, world);
        let bounds = host.bounds(handle);
        for axis in 0..3 {
            let slack = size[axis] / f64::from(1u32 << 19);
            let (min, max) = (f64::from(bounds[axis]), f64::from(bounds[4 + axis]));
            let (model_min, model_max) = (f64::from(model[axis]), f64::from(model[3 + axis]));
            assert!(
                min <= model_min && min >= model_min - slack,
                "row {i} axis {axis}: min {min} against the model's {model_min} (S {})",
                size[axis]
            );
            assert!(
                max >= model_max && max <= model_max + slack,
                "row {i} axis {axis}: max {max} against the model's {model_max} (S {})",
                size[axis]
            );
        }
        let vis = host.vis(handle);
        assert_eq!(vis >> vectors.views.len(), 0, "row {i}: a bit of no view");
        for (view, planes) in vectors.views.iter().enumerate() {
            let core = vis & (1 << view) != 0;
            let margin = model_margin(&model, planes);
            if margin >= 0.0 {
                assert!(
                    core,
                    "row {i} view {view}: culled, and TypeScript keeps it (margin {margin})"
                );
            } else if core {
                let band = band(&size, planes);
                assert!(
                    margin >= -band,
                    "row {i} view {view}: kept at {margin}, outside the band of {band}"
                );
                kept += 1;
            }
        }
        if vis != 0 {
            inside += 1;
        } else {
            outside += 1;
        }
    }
    (inside, outside, kept)
}

/// The 2,000 boxes ADR 0739's test uses, here with a matrix each, against five views.
#[test]
fn two_thousand_boxes_follow_the_rule() {
    let vectors = vectors(7, 2000, 64, 5, 40.0);
    let (mut host, handles, _) = host_of(&vectors);
    host.plan();
    let (inside, outside, _) = check(&mut host, &handles, &vectors);
    assert!(inside > 100, "{inside} rows inside a view");
    assert!(outside > 100, "{outside} rows outside every view");
}

#[test]
fn a_hundred_thousand_rows_over_kilometres_follow_the_rule() {
    let vectors = vectors(11, 100_000, 512, 5, 4000.0);
    let (mut host, handles, _) = host_of(&vectors);
    host.plan();
    let (inside, outside, _) = check(&mut host, &handles, &vectors);
    assert!(inside > 1000, "{inside} rows inside a view");
    assert!(outside > 1000, "{outside} rows outside every view");
}

/// Boxes placed on a plane's edge, a hair either side of where TypeScript's slack ends: the rows it keeps are kept,
/// the rows it culls by more than the band are culled, and between the two the core may keep.
#[test]
fn boxes_on_a_plane_are_kept_wherever_typescript_keeps_them() {
    const VIEWS: usize = 8;
    const BOXES: usize = 125;
    // how far the furthest corner is behind the plane: around the slack of 1e-3, and well past the band
    const DEPTHS: [f32; 6] = [0.0, 0.9e-3, 1e-3, 1.01e-3, 1.5e-3, 0.1];
    let mut r = cull_host::Sequence::new(23);
    let mut locals = Vec::new();
    let mut worlds = Vec::new();
    let mut views = Vec::new();
    for _ in 0..VIEWS {
        let (a, b, c) = (
            r.between(-1.0, 1.0),
            r.between(-1.0, 1.0),
            r.between(-1.0, 1.0),
        );
        let length = (a * a + b * b + c * c).sqrt().max(1e-3);
        let (a, b, c) = (a / length, b / length, c / length);
        let d = r.between(-900.0, 900.0);
        let mut planes = [0.0; 24];
        planes[..4].copy_from_slice(&[a, b, c, d]);
        for plane in planes[4..].as_chunks_mut::<4>().0 {
            plane.copy_from_slice(&EVERYWHERE);
        }
        views.push(planes);
        for _ in 0..BOXES {
            for depth in DEPTHS {
                let half = r.between(0.1, 5.0);
                // a point anywhere, dropped onto the plane, then moved along the normal until the furthest corner
                // is `depth` behind the plane
                let reach = half * (a.abs() + b.abs() + c.abs());
                let along = -(d + reach + depth);
                let (tx, ty, tz) = (
                    r.between(-300.0, 300.0),
                    r.between(-300.0, 300.0),
                    r.between(-300.0, 300.0),
                );
                let off = tx * a + ty * b + tz * c;
                locals.push(cull_host::cube(half));
                worlds.push(cull_host::translation(
                    a * along + tx - off * a,
                    b * along + ty - off * b,
                    c * along + tz - off * c,
                ));
            }
        }
    }
    let vectors = Vectors {
        mesh_of: (0..locals.len()).collect(),
        locals,
        worlds,
        views,
    };
    let (mut host, handles, _) = host_of(&vectors);
    host.plan();
    // the rule holds for every box against every view's planes
    let (_, _, kept) = check(&mut host, &handles, &vectors);
    // and the boxes were where they were meant to be: some in the band, the deep ones out of their own view
    assert!(kept > 0, "no box was in the band");
    let per_view = BOXES * DEPTHS.len();
    let culled = handles
        .iter()
        .enumerate()
        .filter(|&(i, &handle)| host.vis(handle) & (1 << (i / per_view)) == 0)
        .count();
    assert!(
        culled >= VIEWS * BOXES,
        "{culled} boxes outside their own plane"
    );
    assert!(
        culled < handles.len() / 2,
        "{culled} boxes outside their own plane"
    );
}

/// Every bit the stage wrote for one seeded scene, hashed (FNV-1a over `world_bounds` then `vis_mask`, row by row).
const BITS: u64 = 0xbe2d_d35f_a8ce_25f5;

#[test]
fn the_scalar_and_the_simd_backend_write_the_same_bits() {
    // 4,099 rows: the table ends inside a step of four; seven views
    let vectors = vectors(3, 4099, 97, 7, 150.0);
    let (mut host, handles, _) = host_of(&vectors);
    host.plan();
    // a second frame moves a third of the rows, so rows whose bounds were kept are hashed beside rows that were not
    host.begin(7);
    let moved = cull_host::vectors(5, 4099, 97, 7, 150.0);
    for (i, &handle) in handles.iter().enumerate() {
        if i % 3 == 0 {
            host.set_world(handle, moved.worlds[i]);
        }
    }
    host.plan();

    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    let mut mix = |word: u32| {
        for byte in word.to_le_bytes() {
            hash = (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3);
        }
    };
    let rows = host.core.frame.cull.rows as usize;
    assert_eq!(rows, 4100);
    for row in 0..rows {
        for lane in host.bounds_at(row) {
            mix(lane.to_bits());
        }
        mix(host.vis_at(row));
    }
    println!("backend {}: {hash:#018x}", myco_simd::BACKEND);
    assert_eq!(
        hash,
        BITS,
        "backend {}: the bits differ from the recorded ones ({hash:#018x})",
        myco_simd::BACKEND
    );
}
