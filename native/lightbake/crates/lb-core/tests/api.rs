//! The host-facing behaviour: tile by tile equals all at once, cancellation, progress, the packed blobs, input checks.
mod common;
use common::{material, Builder};
use lb_core::packed::{atlas_result_to_bytes, scene_from_bytes, scene_to_bytes};
use lb_core::{AtlasBake, AtlasSettings, BakeError, Scene, SceneInput};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

fn scene() -> Builder {
    let mut s = Builder::new();
    let m = s.add_material(material([0.6, 0.5, 0.4], [0.0; 3], false));
    let e = s.add_material(material([0.0; 3], [3.0, 1.0, 0.5], false));
    s.ground(2.0, m);
    s.cube([0.0, 0.5, 0.0], 0.5, false, m, Some(1));
    s.quad(
        [1.0, 0.0, -1.0],
        [0.0, 1.0, 0.0],
        [0.0, 0.0, 2.0],
        [-1.0, 0.0, 0.0],
        [0.0, 0.0],
        [1.0, 1.0],
        e,
        lb_core::NOT_LIGHTMAPPED,
    );
    s.uniform_env([0.2, 0.3, 0.5]);
    s.point_light([-1.0, 2.0, 0.5], [4.0; 3], 0.2, 8.0);
    s.directional_light([0.3, -1.0, 0.2], [1.0, 0.9, 0.8], 0.01);
    s
}

fn settings() -> AtlasSettings {
    AtlasSettings {
        atlas: 0,
        width: 64,
        height: 64,
        samples: 16,
        bounces: 2,
        directional: true,
        denoise: true,
        seed: 42,
    }
}

#[test]
fn tile_by_tile_equals_all_at_once_and_reports_progress() {
    let b = scene();
    let scene = b.scene();
    let mut one = AtlasBake::new(&scene, settings()).unwrap();
    let tiles = one.tile_count();
    assert!(tiles >= 4);
    for t in (0..tiles).rev() {
        one.bake_tile(&scene, t);
    }
    assert!(one.complete());
    let mut all = AtlasBake::new(&scene, settings()).unwrap();
    let calls = AtomicUsize::new(0);
    let last = AtomicUsize::new(0);
    assert!(all.bake_all(
        &scene,
        &|done, total| {
            calls.fetch_add(1, Ordering::Relaxed);
            last.fetch_max(done, Ordering::Relaxed);
            assert_eq!(total, tiles);
        },
        &AtomicBool::new(false)
    ));
    assert_eq!(calls.load(Ordering::Relaxed), tiles);
    assert_eq!(last.load(Ordering::Relaxed), tiles);
    let (a, b) = (one.finish(&scene), all.finish(&scene));
    assert_eq!(a.irradiance, b.irradiance);
    assert_eq!(a.direction, b.direction);
    assert_eq!(a.mask, b.mask);
    assert!(a.rays > 64 * 16, "{} rays", a.rays);
}

#[test]
fn a_cancelled_bake_stops() {
    let b = scene();
    let scene = b.scene();
    let mut bake = AtlasBake::new(&scene, settings()).unwrap();
    let cancel = AtomicBool::new(true);
    assert!(!bake.bake_all(&scene, &|_, _| {}, &cancel));
    assert!(!bake.complete());
}

#[test]
fn the_packed_scene_bakes_like_the_buffers() {
    let b = scene();
    let albedo = vec![0.5f32; 8 * 8 * 4];
    let emission = vec![0.0f32; 8 * 8 * 3];
    let bytes = scene_to_bytes(&b.input(), &[(1, 8, 8, &albedo, &emission)]);
    let packed = scene_from_bytes(&bytes).unwrap();
    let mut direct = b.scene();
    direct
        .set_atlas_material(1, 8, 8, &albedo, &emission)
        .unwrap();
    let bake = |s: &Scene| {
        let mut a = AtlasBake::new(s, settings()).unwrap();
        a.bake_all(s, &|_, _| {}, &AtomicBool::new(false));
        a.finish(s)
    };
    let (x, y) = (bake(&packed), bake(&direct));
    assert_eq!(x.irradiance, y.irradiance);
    let blob = atlas_result_to_bytes(&x);
    assert_eq!(blob.len(), 16 + 64 * 64 * 4 * 6 + 64 * 64);
    assert_eq!(&blob[0..4], &64u32.to_le_bytes());
    assert_eq!(&blob[8..12], &1u32.to_le_bytes());
    assert_eq!(
        f32::from_le_bytes([blob[16], blob[17], blob[18], blob[19]]),
        x.irradiance[0]
    );
    // A truncated blob is refused.
    assert!(scene_from_bytes(&bytes[..bytes.len() - 4]).is_err());
}

#[test]
fn bad_input_is_refused_with_a_reason() {
    let b = scene();
    let mut input: SceneInput = b.input();
    let short = &b.normals[..b.normals.len() - 3];
    input.normals = short;
    assert_eq!(Scene::new(&input).err(), Some(BakeError::Length("normals")));
    let mut bad_index = b.indices.clone();
    bad_index[0] = 10_000;
    let mut input = b.input();
    input.indices = &bad_index;
    assert_eq!(Scene::new(&input).err(), Some(BakeError::Index("indices")));
    let mut nan = b.positions.clone();
    nan[0] = f32::NAN;
    let mut input = b.input();
    input.positions = &nan;
    assert_eq!(
        Scene::new(&input).err(),
        Some(BakeError::NotFinite("positions"))
    );
    let mut lights = b.lights.clone();
    lights[0] = 9.0;
    let mut input = b.input();
    input.lights = &lights;
    assert_eq!(Scene::new(&input).err(), Some(BakeError::LightType(9)));
    let scene = b.scene();
    assert!(AtlasBake::new(
        &scene,
        AtlasSettings {
            samples: 0,
            ..settings()
        }
    )
    .is_err());
    assert!(AtlasBake::new(
        &scene,
        AtlasSettings {
            width: 0,
            ..settings()
        }
    )
    .is_err());
}

#[test]
fn alpha_cutout_lets_light_through() {
    // An occluder above the plane, alpha 0.3 with cutoff 0.5: cut out, so the plane is fully lit.
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    let mut cut = material([0.5; 3], [0.0; 3], true);
    cut[3] = 0.3;
    cut[7] = 0.5;
    let c = s.add_material(cut);
    s.ground(1.0, m);
    s.quad(
        [-2.0, 1.0, -2.0],
        [4.0, 0.0, 0.0],
        [0.0, 0.0, 4.0],
        [0.0, -1.0, 0.0],
        [0.0, 0.0],
        [1.0, 1.0],
        c,
        lb_core::NOT_LIGHTMAPPED,
    );
    s.directional_light([0.0, -1.0, 0.0], [1.0; 3], 0.0);
    let scene = s.scene();
    let mut a = AtlasBake::new(
        &scene,
        AtlasSettings {
            atlas: 0,
            width: 8,
            height: 8,
            samples: 1,
            bounces: 0,
            directional: false,
            denoise: false,
            seed: 0,
        },
    )
    .unwrap();
    a.bake_all(&scene, &|_, _| {}, &AtomicBool::new(false));
    let r = a.finish(&scene);
    assert!(r.irradiance.chunks(3).all(|c| (c[0] - 1.0).abs() < 1e-5));
}

#[test]
fn tiles_traced_by_other_bakes_finish_like_one_bake() {
    // A pool of workers: each traces some tiles in its own bake, one bake keeps them all from their bytes.
    let b = scene();
    let scene = b.scene();
    let mut one = AtlasBake::new(&scene, settings()).unwrap();
    let tiles = one.tile_count();
    for t in 0..tiles {
        one.bake_tile(&scene, t);
    }
    let workers = [
        AtlasBake::new(&scene, settings()).unwrap(),
        AtlasBake::new(&scene, settings()).unwrap(),
    ];
    let mut kept = AtlasBake::new(&scene, settings()).unwrap();
    for t in (0..tiles).rev() {
        kept.store_bytes(&workers[t % 2].trace_tile(&scene, t).to_bytes())
            .unwrap();
    }
    assert!(kept.complete());
    let (a, b) = (one.finish(&scene), kept.finish(&scene));
    assert_eq!(a.irradiance, b.irradiance);
    assert_eq!(a.direction, b.direction);
    assert_eq!(a.mask, b.mask);
    assert_eq!(a.rays, b.rays);
}

#[test]
fn a_tile_that_isnt_this_atlas_is_refused() {
    let b = scene();
    let scene = b.scene();
    let worker = AtlasBake::new(&scene, settings()).unwrap();
    let mut kept = AtlasBake::new(&scene, settings()).unwrap();
    let bytes = worker.trace_tile(&scene, 0).to_bytes();
    assert!(matches!(
        kept.store_bytes(&bytes[..bytes.len() - 4]),
        Err(BakeError::Length(_))
    ));
    let mut bad_magic = bytes.clone();
    bad_magic[0] ^= 1;
    assert!(matches!(
        kept.store_bytes(&bad_magic),
        Err(BakeError::Length(_))
    ));
    let mut unknown = bytes.clone();
    unknown[4..8].copy_from_slice(&(kept.tile_count() as u32).to_le_bytes());
    assert!(matches!(
        kept.store_bytes(&unknown),
        Err(BakeError::Index(_))
    ));
    // Tile 0's texels presented as another tile's: outside that tile.
    let mut moved = bytes.clone();
    moved[4..8].copy_from_slice(&1u32.to_le_bytes());
    assert!(matches!(kept.store_bytes(&moved), Err(BakeError::Index(_))));
    assert!(!kept.complete());
    kept.store_bytes(&bytes).unwrap();
}
