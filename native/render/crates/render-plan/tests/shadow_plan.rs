//! The core frame's shadow plan (task F8) through `render_plan::shadows`' interface: the rows it writes into the
//! tables, against Babylon's own shadow generators (`testdata/shadows/vectors.txt`, written by `generate.mjs` there)
//! and against the contract's rules (`render-core/src/passes/shadows.rs`): the rows' order, layers, budgets, the tier's
//! and the light's counts and sizes, and the cascade cache's draws, saves and restores over frames.

use render_abi::tables::{
    cascade_flags, frame_flags, light_flags, light_kind, pass_kind, pass_which, shadow_filter,
    shadow_target, tier_flags, view_flags, CascadeView, Light, Pass, View,
};
use render_abi::{Capacities, FrameSettings, Status};
use render_plan::shadows::{plan_shadows, ShadowIn, ShadowOut, ShadowPlanner};

const VECTORS: &str = include_str!("../../../testdata/shadows/vectors.txt");

#[repr(C, align(64))]
#[derive(Clone, Copy)]
struct Align([u8; 64]);

fn block(bytes: u64) -> Vec<Align> {
    vec![Align([0; 64]); bytes as usize / 64 + 1]
}

/// The four tables the plan reads and writes, over memory of their own.
struct Tables {
    _blocks: [Vec<Align>; 4],
    lights: Light,
    views: View,
    passes: Pass,
    cascades: CascadeView,
}

fn tables(lights: u32, passes: u32, cascades: u32) -> Tables {
    let mut b = [
        block(Light::block_bytes(lights)),
        block(View::block_bytes(4)),
        block(Pass::block_bytes(passes)),
        block(CascadeView::block_bytes(cascades)),
    ];
    // SAFETY: each block holds its table's `block_bytes` on a 64-byte boundary and lives as long as the accessor.
    unsafe {
        let lights = Light::from_block(b[0].as_mut_ptr().cast(), lights);
        let views = View::from_block(b[1].as_mut_ptr().cast(), 4);
        let passes = Pass::from_block(b[2].as_mut_ptr().cast(), passes);
        let cascades = CascadeView::from_block(b[3].as_mut_ptr().cast(), cascades);
        Tables {
            _blocks: b,
            lights,
            views,
            passes,
            cascades,
        }
    }
}

const CASTING: u16 = light_flags::LIVE | light_flags::ENABLED | light_flags::CASTS_SHADOWS;

impl Tables {
    /// View row `row`: a camera at `eye` looking along +Z (or the given view matrix), as `render_plan::views` writes it.
    fn camera(
        &self,
        row: usize,
        flags: u16,
        view: [f32; 16],
        sx: f32,
        sy: f32,
        near: f32,
        far: f32,
    ) {
        // SAFETY: one slice of a column at a time, nothing else holds the tables.
        unsafe {
            self.views.column_mut(View::flags)[row] = flags;
            self.views.column_mut(View::view_matrix)[row] = view;
            let mut p = [0.0; 16];
            p[0] = sx;
            p[5] = sy;
            self.views.column_mut(View::projection)[row] = p;
            self.views.column_mut(View::near)[row] = near;
            self.views.column_mut(View::far)[row] = far;
        }
    }

    /// The main view of the behaviour tests: at (0, 2, -10) along +Z, 60° vertical at 16:9, 0.1 to 1000.
    fn main_camera(&self, x: f32) {
        let mut view = [
            1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, -2.0, 10.0, 1.0,
        ];
        view[12] = -x;
        let sy = 1.0 / (30f32.to_radians()).tan();
        self.camera(
            0,
            view_flags::MAIN,
            view,
            sy / (16.0 / 9.0),
            sy,
            0.1,
            1000.0,
        );
    }

    fn sun(&self, row: usize, flags: u16, dir: [f32; 3]) {
        self.light(
            row,
            flags | CASTING | light_flags::CASCADED,
            light_kind::DIRECTIONAL,
            [0.0; 4],
            dir,
        );
    }

    fn light(&self, row: usize, flags: u16, kind: u8, pos: [f32; 4], dir: [f32; 3]) {
        // SAFETY: as above.
        unsafe {
            self.lights.column_mut(Light::flags)[row] = flags;
            self.lights.column_mut(Light::kind)[row] = kind;
            self.lights.column_mut(Light::position_range)[row] = pos;
            self.lights.column_mut(Light::direction)[row] = [dir[0], dir[1], dir[2], 0.0];
            self.lights.column_mut(Light::spot_angles)[row] = [0.8, 0.6];
            self.lights.column_mut(Light::shadow_params)[row] = [0.001, 0.02, 0.3, 100.0];
        }
    }

    fn view_row(&self, i: usize) -> ViewOut {
        // SAFETY: read only.
        unsafe {
            ViewOut {
                light: self.cascades.column(CascadeView::light)[i],
                layer: self.cascades.column(CascadeView::layer)[i],
                flags: self.cascades.column(CascadeView::flags)[i],
                map_size: self.cascades.column(CascadeView::map_size)[i],
                transform: self.cascades.column(CascadeView::view_projection)[i],
                split: self.cascades.column(CascadeView::split)[i],
                normal_bias: self.cascades.column(CascadeView::normal_bias)[i],
                caster_size: self.cascades.column(CascadeView::caster_size)[i],
                plane_count: self.cascades.column(CascadeView::plane_count)[i],
                planes: self.cascades.column(CascadeView::planes)[i],
            }
        }
    }

    /// Pass rows `first..first + n` as (kind, which, view, graph_target, target_layer, source_layer, load).
    fn pass_rows(&self, first: usize, n: usize) -> Vec<(u8, u8, u16, u8, u16, u16, u8)> {
        // SAFETY: read only.
        unsafe {
            (first..first + n)
                .map(|i| {
                    (
                        self.passes.column(Pass::kind)[i],
                        self.passes.column(Pass::which)[i],
                        self.passes.column(Pass::view)[i],
                        self.passes.column(Pass::graph_target)[i],
                        self.passes.column(Pass::target_layer)[i],
                        self.passes.column(Pass::source_layer)[i],
                        self.passes.column(Pass::load_mask)[i],
                    )
                })
                .collect()
        }
    }
}

#[derive(Debug)]
struct ViewOut {
    light: u32,
    layer: u8,
    flags: u16,
    map_size: u16,
    transform: [f32; 16],
    split: [f32; 2],
    normal_bias: f32,
    caster_size: [f32; 4],
    plane_count: u8,
    planes: [f32; 64],
}

fn settings() -> FrameSettings {
    FrameSettings {
        flags: frame_flags::CORE_FRAME,
        shadow_quality: 2,
        shadow_map_log2: 11,
        shadow_cascades: 4,
        cascaded_lights: 4,
        cascade_lambda: 0.8,
        cascade_blend: 0.1,
        shadow_caster_threshold: 0.02,
        shadow_distance: 150.0,
        view_count: 1,
        ..FrameSettings::default()
    }
}

fn planner(t: &Tables) -> ShadowPlanner {
    let mut p = ShadowPlanner::default();
    let caps = Capacities {
        lights: t.lights.capacity(),
        casters: 64,
        ..Capacities::default()
    };
    assert_eq!(p.reserve(&caps), Status::Ok);
    p
}

fn run(p: &mut ShadowPlanner, t: &Tables, s: &FrameSettings, pass_first: u32) -> ShadowOut {
    run_with(
        p,
        t,
        s,
        pass_first,
        Some(([-500.0, 0.0, -500.0], [500.0, 10.0, 500.0])),
    )
}

fn run_with(
    p: &mut ShadowPlanner,
    t: &Tables,
    s: &FrameSettings,
    pass_first: u32,
    casters: Option<([f64; 3], [f64; 3])>,
) -> ShadowOut {
    let input = ShadowIn {
        settings: s,
        lights: &t.lights,
        views: &t.views,
        view_rows: 1,
        pass_first,
        casters,
        epoch: 1,
    };
    plan_shadows(p, &input, &t.passes, &t.cascades)
}

// --- Babylon's vectors ------------------------------------------------------------------------------------------

fn f(hex: &str) -> f32 {
    f32::from_bits(u32::from_str_radix(hex, 16).unwrap())
}

fn floats<const N: usize>(words: &[&str]) -> [f32; N] {
    let mut out = [0.0; N];
    for (o, w) in out.iter_mut().zip(words) {
        *o = f(w);
    }
    out
}

/// The largest difference between two matrices over the larger magnitude of Babylon's (a matrix-relative error).
fn matrix_error(got: &[f32; 16], want: &[f32; 16]) -> f64 {
    let scale = want.iter().fold(0f64, |m, v| m.max((*v as f64).abs()));
    let worst = got
        .iter()
        .zip(want)
        .fold(0f64, |m, (a, b)| m.max((*a as f64 - *b as f64).abs()));
    worst / scale
}

/// Tolerances: none. The plan repeats Babylon's operations in its order with its `f32` stores (`render-plan/src/shadows/`
/// `babylon.rs`), the inverse of the camera's view-projection included, so every element is Babylon's to the bit.
const MATRIX_TOLERANCE: f64 = 0.0;
const SPLIT_TOLERANCE: f64 = 0.0;

#[test]
fn the_cascades_equal_babylons_cascaded_shadow_generator() {
    let mut cases = 0;
    let mut worst = 0f64;
    let mut lines = VECTORS.lines().filter(|l| !l.starts_with('#')).peekable();
    while let Some(line) = lines.next() {
        if !line.starts_with("cascade_case") {
            continue;
        }
        let camera: Vec<&str> = lines.next().unwrap().split(' ').skip(1).collect();
        let sun: Vec<&str> = lines.next().unwrap().split(' ').skip(1).collect();
        let casters: Vec<&str> = lines.next().unwrap().split(' ').skip(1).collect();
        let t = tables(2, 32, 8);
        t.camera(
            0,
            view_flags::MAIN,
            floats::<16>(&camera[..16]),
            f(camera[16]),
            f(camera[17]),
            f(camera[18]),
            f(camera[19]),
        );
        let dir: [f32; 3] = floats(&sun[..3]);
        let size_log2: u8 = sun[3].parse().unwrap();
        let count: u8 = sun[4].parse().unwrap();
        let pcss = sun[7] == "1";
        t.sun(0, light_flags::MAIN, dir);
        // SAFETY: one column at a time.
        unsafe {
            t.lights.column_mut(Light::shadow_size_log2)[0] = size_log2;
            t.lights.column_mut(Light::cascade_count)[0] = count;
            t.lights.column_mut(Light::shadow_filter)[0] = if pcss {
                shadow_filter::PCSS
            } else {
                shadow_filter::PCF
            };
        }
        let mut s = settings();
        s.cascade_lambda = f(sun[5]);
        s.shadow_distance = f(sun[6]) as f64;
        s.tier_flags = tier_flags::SOFT_SHADOWS;
        let b: [f32; 6] = floats(&casters);
        let box_ = (
            [b[0] as f64, b[1] as f64, b[2] as f64],
            [b[3] as f64, b[4] as f64, b[5] as f64],
        );
        let mut p = planner(&t);
        let out = run_with(&mut p, &t, &s, 0, Some(box_));
        assert_eq!(out.cascades, u32::from(count), "{line}");
        for i in 0..count as usize {
            let w: Vec<&str> = lines.next().unwrap().split(' ').skip(2).collect();
            let transform: [f32; 16] = floats(&w[..16]);
            let split: [f32; 2] = floats(&w[16..18]);
            let scale_x = f(w[18]) as f64;
            let row = t.view_row(i);
            let e = matrix_error(&row.transform, &transform);
            worst = worst.max(e);
            assert!(
                e <= MATRIX_TOLERANCE,
                "{line} cascade {i}: error {e:e}\n got {:?}\nwant {transform:?}",
                row.transform
            );
            for k in 0..2 {
                let d = (row.split[k] as f64 - split[k] as f64).abs()
                    / (split[k] as f64).abs().max(1.0);
                assert!(
                    d <= SPLIT_TOLERANCE,
                    "{line} cascade {i} split {k}: {:?} against {split:?}",
                    row.split
                );
            }
            // `cascadeNormalBias` with the cascade's projection: PCSS's kernel is medium, PCF's from softness 0.3
            let texels = 1.5;
            let want = 0.02f32 as f64 + texels * 2.0 / (scale_x.abs() * (1u32 << size_log2) as f64);
            assert_eq!(
                row.normal_bias, want as f32,
                "{line} cascade {i} normal bias"
            );
            assert_eq!(row.map_size as u32, 1 << size_log2);
            assert_eq!(row.layer as usize, i);
        }
        cases += 1;
    }
    assert!(cases >= 20, "{cases} cases");
    println!("cascades: {cases} cases, worst matrix error {worst:e}");
}

#[test]
fn the_local_views_equal_babylons_shadow_generator() {
    let mut cases = 0;
    let mut worst = 0f64;
    let mut lines = VECTORS.lines().filter(|l| !l.starts_with('#')).peekable();
    while let Some(line) = lines.next() {
        let spot = line.starts_with("spot_case");
        if !spot && !line.starts_with("point_case") {
            continue;
        }
        let w: Vec<&str> = line.split(' ').skip(2).collect();
        let pos: [f32; 4] = floats(&w[..4]);
        let t = tables(2, 32, 8);
        t.main_camera(0.0);
        let mut s = settings();
        s.shadow_cascades = 1;
        let faces = if spot { 1 } else { 6 };
        let size_log2: u8;
        if spot {
            let dir: [f32; 3] = floats(&w[4..7]);
            size_log2 = w[8].parse().unwrap();
            t.light(0, CASTING, light_kind::SPOT, pos, dir);
            // SAFETY: one column at a time.
            unsafe {
                t.lights.column_mut(Light::spot_angles)[0] = [f(w[7]), 0.0];
            }
        } else {
            size_log2 = w[4].parse().unwrap();
            t.light(0, CASTING, light_kind::POINT, pos, [0.0, 0.0, 1.0]);
        }
        // SAFETY: as above.
        unsafe {
            t.lights.column_mut(Light::shadow_size_log2)[0] = size_log2;
        }
        let mut p = planner(&t);
        let out = run(&mut p, &t, &s, 0);
        assert_eq!(out.cascades, faces, "{line}");
        for face in 0..faces as usize {
            let w: Vec<&str> = lines.next().unwrap().split(' ').skip(2).collect();
            let transform: [f32; 16] = floats(&w[..16]);
            let row = t.view_row(face);
            let e = matrix_error(&row.transform, &transform);
            worst = worst.max(e);
            assert!(
                e <= MATRIX_TOLERANCE,
                "{line} face {face}: error {e:e}\n got {:?}\nwant {transform:?}",
                row.transform
            );
            let size = 1u32 << size_log2;
            assert_eq!(
                row.map_size as u32,
                if spot {
                    (size / 2).max(256)
                } else {
                    (size / 4).max(256)
                }
            );
            assert_eq!(row.layer as usize, face);
            let flag = if spot {
                cascade_flags::LOCAL_SPOT
            } else {
                cascade_flags::LOCAL_POINT
            };
            assert_ne!(row.flags & flag, 0);
        }
        cases += 1;
    }
    assert!(cases >= 10, "{cases} cases");
    println!("local views: {cases} cases, worst matrix error {worst:e}");
}

// --- The contract's rules ---------------------------------------------------------------------------------------

#[test]
fn off_a_core_frame_or_with_shadows_off_no_shadow_row_is_written() {
    let t = tables(4, 32, 16);
    t.main_camera(0.0);
    t.sun(0, light_flags::MAIN, [0.3, -1.0, 0.2]);
    let mut p = planner(&t);
    let mut s = settings();
    s.flags = 0;
    assert_eq!(run(&mut p, &t, &s, 3), ShadowOut::default());
    let mut s = settings();
    s.shadow_quality = 0;
    let out = run(&mut p, &t, &s, 3);
    assert_eq!((out.cascades, out.passes), (0, 1), "only the casters' row");
    assert_eq!(t.pass_rows(3, 1)[0].0, pass_kind::CASTERS);
}

#[test]
fn a_sun_that_is_not_cascaded_takes_a_plain_map_after_the_cascades_layers() {
    let t = tables(4, 32, 16);
    t.main_camera(0.0);
    // a sun that casts but is not cascaded (a plain map), and one that does not cast (no map)
    t.light(
        0,
        CASTING,
        light_kind::DIRECTIONAL,
        [0.0; 4],
        [0.0, -1.0, 0.0],
    );
    t.light(
        1,
        light_flags::LIVE | light_flags::ENABLED | light_flags::CASCADED,
        light_kind::DIRECTIONAL,
        [0.0; 4],
        [0.0, -1.0, 0.0],
    );
    let mut p = planner(&t);
    let out = run(&mut p, &t, &settings(), 2);
    assert_eq!((out.cascades, out.passes, out.left_out), (1, 2, 0));
    // its layer is the first after the tier's cascades (4 lights × 4 cascades), drawn whole
    assert_eq!(
        t.pass_rows(2, 2),
        vec![
            (pass_kind::CASTERS, 0, 0, shadow_target::IMPORT, 0, 0, 0),
            (
                pass_kind::CASCADE,
                pass_which::ALL,
                0,
                shadow_target::CASCADES,
                16,
                0,
                0
            )
        ]
    );
    let r = t.view_row(0);
    assert_eq!((r.light, r.layer, r.map_size), (0, 16, 2048));
    // a plain generator: no depth clamp, never kept, six planes (the near one opened), no split
    assert_eq!(r.flags, cascade_flags::FLIP_Y);
    assert_eq!(r.plane_count, 6);
    assert_eq!(&r.planes[..4], &[0.0, 0.0, 0.0, 1.0]);
    assert_eq!(r.split, [0.0, 0.0]);
    assert_eq!(r.caster_size, [0.0, 2.0, -10.0, 0.02]);
    // drawn whole again the next frame: Babylon keeps no cache for it
    let out = run(&mut p, &t, &settings(), 2);
    assert_eq!(out.passes, 2);
    assert_eq!(t.pass_rows(3, 1)[0].1, pass_which::ALL);
    assert_eq!(t.view_row(0).flags & cascade_flags::CACHED, 0);
}

#[test]
fn the_plain_map_is_fitted_to_the_view_as_lighting_ts_fits_it() {
    let t = tables(2, 32, 16);
    t.main_camera(0.0);
    t.light(
        0,
        CASTING | light_flags::MAIN,
        light_kind::DIRECTIONAL,
        [0.0; 4],
        [0.9945, -0.1045, 0.0],
    );
    // SAFETY: one column at a time.
    unsafe {
        t.lights.column_mut(Light::shadow_params)[0] = [0.001, 0.02, 0.3, 250.0];
        t.lights.column_mut(Light::shadow_size_log2)[0] = 10;
    }
    let mut s = settings();
    s.shadow_cascades = 1;
    s.shadow_distance = 30.0;
    let mut p = planner(&t);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(out.cascades, 1);
    let r = t.view_row(0);
    // a tier of one cascade cascades nothing: the plain map is layer 0
    assert_eq!((r.layer, r.map_size), (0, 1024));
    // Babylon's `ShadowGenerator.getTransformMatrix` for `fitShadowArea` with this camera (eye (0, 2, -10) along
    // +Z, 60° at 16:9, distance 30, area 250, map 1024): the box centred on the view's sphere, 35.33 m half wide
    // (`render-plan/src/shadows/views.rs`' reference cases give the same fit to the bit for an eye at (0, 2, 0))
    let half = r.transform[1].abs();
    assert!(half > 0.0);
    // the light's view of the camera's eye is inside the box
    let e = [0.0f32, 2.0, -10.0];
    let x = e[0] * r.transform[0] + e[1] * r.transform[4] + e[2] * r.transform[8] + r.transform[12];
    let y = e[0] * r.transform[1] + e[1] * r.transform[5] + e[2] * r.transform[9] + r.transform[13];
    assert!(x.abs() < 1.0 && y.abs() < 1.0, "{x} {y}");
    // `cascadeNormalBias(normalBias, 1 / half, size, kernel)`: kernel 1.5 for softness 0.3
    let fit_half = 35.329140212410323f64;
    let want = 0.02f32 as f64 + 1.5 * 2.0 / ((1.0 / fit_half) * 1024.0);
    assert!(
        (r.normal_bias as f64 - want).abs() < 1e-4,
        "{} against {want}",
        r.normal_bias
    );
}

/// A plan of one plain sun map (a tier of one cascade) for a camera at `eye` looking along +Z, the sun along
/// `direction` with `softness`: the map's view row.
fn plain_row(eye: [f32; 3], direction: [f32; 3], softness: f32) -> ViewOut {
    let t = tables(2, 32, 16);
    let sy = 1.0 / (30f32.to_radians()).tan();
    let view = [
        1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, -eye[0], -eye[1], -eye[2], 1.0,
    ];
    t.camera(0, view_flags::MAIN, view, sy / (16.0 / 9.0), sy, 0.1, 1000.0);
    t.light(0, CASTING | light_flags::MAIN, light_kind::DIRECTIONAL, [0.0; 4], direction);
    // SAFETY: one column at a time.
    unsafe {
        t.lights.column_mut(Light::shadow_params)[0] = [0.001, 0.02, softness, 250.0];
        t.lights.column_mut(Light::shadow_size_log2)[0] = 10;
    }
    let mut s = settings();
    s.shadow_cascades = 1;
    s.shadow_distance = 30.0;
    let mut p = planner(&t);
    assert_eq!(run(&mut p, &t, &s, 0).cascades, 1);
    t.view_row(0)
}

#[test]
fn a_plain_map_narrower_than_the_view_covers_the_view_from_the_camera_out() {
    // Task C23: the light's `shadowArea` (20 m, the default) caps a map whose view out to the shadow distance is wider
    // (120 m at High, 30 m at Low); the capped box covers the view from the camera out to the distance it can hold,
    // never only its far end (where it was centred, 120 m or 30 m ahead, so nothing near the camera cast or received)
    for distance in [120.0f64, 30.0] {
        let t = tables(2, 32, 16);
        let sy = 1.0 / (30f32.to_radians()).tan();
        let view = [
            1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, -2.0, 10.0, 1.0,
        ];
        t.camera(0, view_flags::MAIN, view, sy / (16.0 / 9.0), sy, 0.1, 1000.0);
        t.light(0, CASTING | light_flags::MAIN, light_kind::DIRECTIONAL, [0.0; 4], [0.3, -0.9, 0.316]);
        // SAFETY: one column at a time.
        unsafe {
            t.lights.column_mut(Light::shadow_params)[0] = [0.001, 0.02, 0.3, 20.0];
            t.lights.column_mut(Light::shadow_size_log2)[0] = 10;
        }
        let mut s = settings();
        s.shadow_cascades = 1;
        s.shadow_distance = distance;
        let mut p = planner(&t);
        assert_eq!(run(&mut p, &t, &s, 0).cascades, 1);
        let r = t.view_row(0);
        // the box is the area wide: 20 m
        assert!((drawn_texel(&r) * r.map_size as f64 - 20.0).abs() < 1e-3, "{distance}: {}", drawn_texel(&r) * r.map_size as f64);
        // the camera (0, 2, -10) and the ground 1, 4 and 8 m ahead of it, on and off the view's axis, are in the map
        for p in [[0.0, 2.0, -10.0], [0.0, 0.0, -9.0], [1.5, 0.0, -6.0], [-3.0, 0.0, -2.0]] {
            let [x, y] = texel_of(&r.transform, p, 2.0);
            assert!(x.abs() < 1.0 && y.abs() < 1.0, "{distance}: {p:?} at {x} {y}, off the map");
        }
    }
}

#[test]
fn a_plain_maps_reach_is_the_shadow_distance_until_its_sphere_is_wider_than_the_area() {
    use render_plan::shadows::plain_reach;
    let tan_v = (30f64).to_radians().tan();
    let aspect = 16.0 / 9.0;
    // wide enough: the tier's distance (`the_plain_map_is_fitted_to_the_view_as_lighting_ts_fits_it`'s 30 m and 250 m)
    assert_eq!(plain_reach(tan_v, aspect, 30.0, 250.0), 30.0);
    // capped: the distance whose sphere is 20 m wide, `10 / √k` (k ≥ 1 at 60° and 16:9)
    let k = (tan_v * aspect).powi(2) + tan_v * tan_v;
    assert!((plain_reach(tan_v, aspect, 120.0, 20.0) - 10.0 / k.sqrt()).abs() < 1e-12);
    // a narrow lens (k < 1): the sphere's centre stops short of the distance, its radius `d (1 + k) / 2`
    let (tv, a) = (0.2, 1.0);
    let k = 2.0 * tv * tv;
    assert!((plain_reach(tv, a, 120.0, 20.0) - 10.0 / ((1.0 + k) / 2.0)).abs() < 1e-12);
}

/// A world point's place in a map of `size` texels a side, in texels from its centre (x, y).
fn texel_of(m: &[f32; 16], p: [f64; 3], size: f64) -> [f64; 2] {
    let m = m.map(|v| v as f64);
    let x = p[0] * m[0] + p[1] * m[4] + p[2] * m[8] + m[12];
    let y = p[0] * m[1] + p[1] * m[5] + p[2] * m[9] + m[13];
    [x * size / 2.0, y * size / 2.0]
}

/// The width of one texel of the drawn map, metres: the map's x row is one over its half-width.
fn drawn_texel(r: &ViewOut) -> f64 {
    let m = r.transform.map(|v| v as f64);
    2.0 / ((m[0] * m[0] + m[4] * m[4] + m[8] * m[8]).sqrt() * r.map_size as f64)
}

#[test]
fn a_camera_moved_by_fractions_of_a_texel_moves_the_plain_map_by_whole_texels() {
    // ADR 0719 line 37: the centre snapped to whole texels of the map, so the map's content moves by whole texels as
    // the camera moves and does not shimmer (task C22: the snap was on 0.833 of a drawn texel). Two suns: one at a
    // slant, one within 2.6° of vertical (where the snap's axes were not the map's).
    for direction in [[0.3, -0.9, 0.316], [0.02, -0.9998, 0.01]] {
        let first = plain_row([0.0, 2.0, -10.0], direction, 0.3);
        let texel = drawn_texel(&first);
        let size = first.map_size as f64;
        let points = [[1.0, 0.0, 3.0], [-7.0, 2.0, 15.0], [4.5, 0.25, -2.0]];
        let mut moved = 0;
        for k in 1..24 {
            // steps of 0.37, 0.11 and 0.53 texels along the world's axes
            let f = k as f64 * texel;
            let eye = [
                (0.37 * f) as f32,
                (2.0 + 0.11 * f) as f32,
                (-10.0 + 0.53 * f) as f32,
            ];
            let r = plain_row(eye, direction, 0.3);
            assert!(
                (drawn_texel(&r) / texel - 1.0).abs() < 1e-6,
                "the box's size follows the camera's lens, not its place"
            );
            for p in points {
                let (a, b) = (texel_of(&first.transform, p, size), texel_of(&r.transform, p, size));
                for axis in 0..2 {
                    let d = b[axis] - a[axis];
                    assert!(
                        (d - d.round()).abs() < 2e-3,
                        "{direction:?} step {k}: a point moved {d} texels on axis {axis}"
                    );
                    if d.round() != 0.0 {
                        moved += 1;
                    }
                }
            }
        }
        assert!(moved > 0, "{direction:?}: the map never moved");
    }
}

#[test]
fn the_plain_maps_normal_bias_is_the_kernels_texels_of_the_drawn_map() {
    // ADR 0719 line 42 and ADR 0688 lines 58 and 75 to 80: the Light's normal bias plus 1, 1.5 or 2 texels of the
    // map's own texel, by softness: below 0.15 low, up to 0.6 medium (0.6 itself), above high
    for (softness, texels) in [
        (0.0, 1.0),
        (0.149, 1.0),
        (0.15, 1.5),
        (0.3, 1.5),
        (0.6, 1.5),
        (0.6001, 2.0),
        (1.0, 2.0),
    ] {
        let r = plain_row([0.0, 2.0, -10.0], [0.9945, -0.1045, 0.0], softness);
        let got = (r.normal_bias as f64 - 0.02f32 as f64) / drawn_texel(&r);
        assert!(
            (got - texels).abs() < 1e-4,
            "softness {softness}: {got} drawn texels, the record says {texels}"
        );
    }
}

#[test]
fn without_a_main_view_every_casting_sun_takes_a_plain_map_around_its_node_at_most_four() {
    let t = tables(8, 64, 32);
    for row in 0..6 {
        t.sun(row, 0, [0.3, -1.0, 0.2]);
    }
    // SAFETY: as above.
    unsafe {
        t.lights.column_mut(Light::position_range)[2] = [10.0, 0.0, 20.0, 0.0];
        t.views.column_mut(View::flags)[0] = 0;
    }
    let mut p = planner(&t);
    let out = run(&mut p, &t, &settings(), 0);
    // `PLAIN_MAPS_MOST`: the fifth and sixth are left out
    assert_eq!((out.cascades, out.left_out), (4, 2));
    let lights: Vec<u32> = (0..4).map(|i| t.view_row(i).light).collect();
    assert_eq!(lights, [0, 1, 2, 3]);
    let layers: Vec<u8> = (0..4).map(|i| t.view_row(i).layer).collect();
    assert_eq!(layers, [16, 17, 18, 19]);
    // around the light's node (its position), `shadowArea` (100) wide: the node maps to the box's middle
    let r = t.view_row(2);
    let (px, pz) = (10.0f32, 20.0f32);
    let x = px * r.transform[0] + pz * r.transform[8] + r.transform[12];
    let y = px * r.transform[1] + pz * r.transform[9] + r.transform[13];
    assert!(x.abs() < 1e-4 && y.abs() < 1e-4, "{x} {y}");
    assert_eq!(r.caster_size, [0.0; 4], "no camera, no small-caster test");
}

#[test]
fn a_spot_light_without_a_range_takes_the_cameras_depth_and_babylons_depth_values() {
    let t = tables(2, 32, 8);
    // a camera whose far plane is infinite (`maxZ` 0)
    let sy = 1.0 / (30f32.to_radians()).tan();
    t.camera(
        0,
        view_flags::MAIN,
        [
            1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, -2.0, 10.0, 1.0,
        ],
        sy / (16.0 / 9.0),
        sy,
        0.1,
        0.0,
    );
    t.light(
        0,
        CASTING,
        light_kind::SPOT,
        [0.0, 5.0, 0.0, 0.0],
        [0.0, -1.0, 0.1],
    );
    let mut s = settings();
    s.shadow_cascades = 1;
    let mut p = planner(&t);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(out.cascades, 1);
    // SAFETY: read only.
    let (min_z, max_z) = unsafe {
        (
            t.cascades.column(CascadeView::min_z)[0],
            t.cascades.column(CascadeView::max_z)[0],
        )
    };
    // `getDepthMinZ` and `getDepthMaxZ`: `minZ || 0`, `maxZ || 10000` (never the far of 0 the camera has)
    assert_eq!((min_z, max_z), (0.1, 10_000.0));
    // the projection is `SpotLight`'s with the camera's far as it is: `PerspectiveFovLH`'s infinite one, whose
    // depth tends to 1 far away and is finite
    let r = t.view_row(0);
    assert!(
        r.transform.iter().all(|v| v.is_finite()),
        "{:?}",
        r.transform
    );
    let ahead = [0.0f32, -995.0, 100.0];
    let w = ahead[0] * r.transform[3]
        + ahead[1] * r.transform[7]
        + ahead[2] * r.transform[11]
        + r.transform[15];
    let z = ahead[0] * r.transform[2]
        + ahead[1] * r.transform[6]
        + ahead[2] * r.transform[10]
        + r.transform[14];
    assert!(w > 0.0 && z / w < 1.0 && z / w > 0.99, "{}", z / w);
    // and without a camera, Babylon sets no spot projection: no map
    // SAFETY: as above.
    unsafe {
        t.views.column_mut(View::flags)[0] = 0;
    }
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(out.cascades, 0);
}

#[test]
fn four_suns_take_their_rows_main_first_then_in_light_order_with_their_layers() {
    let t = tables(8, 64, 32);
    t.main_camera(0.0);
    t.sun(1, 0, [0.3, -1.0, 0.2]);
    t.sun(3, 0, [-0.3, -1.0, 0.2]);
    t.sun(4, light_flags::MAIN, [0.1, -1.0, -0.4]);
    t.sun(6, 0, [0.0, -1.0, 0.5]);
    t.sun(7, 0, [0.5, -1.0, 0.0]);
    let mut s = settings();
    s.shadow_cascades = 3;
    let mut p = planner(&t);
    let out = run(&mut p, &t, &s, 0);
    // at most `cascaded_lights` (4): the fifth sun has no cascades but a plain map, after them (task C18)
    assert_eq!(out.cascades, 13);
    let plain = t.view_row(12);
    assert_eq!((plain.light, plain.layer), (7, 12));
    assert_eq!(plain.flags, cascade_flags::FLIP_Y);
    let lights: Vec<u32> = (0..12).map(|i| t.view_row(i).light).collect();
    assert_eq!(lights, [4, 4, 4, 1, 1, 1, 3, 3, 3, 6, 6, 6]);
    let layers: Vec<u8> = (0..12).map(|i| t.view_row(i).layer).collect();
    assert_eq!(
        layers,
        (0..12).collect::<Vec<u8>>(),
        "slot × tier cascades + cascade"
    );
    // the splits run nearest first over the main view's near to the shadow distance
    let s0 = t.view_row(0).split;
    let s2 = t.view_row(2).split;
    assert!(
        (s0[0] - 0.1).abs() < 1e-6 && (s2[1] - 150.0).abs() < 1e-3,
        "{s0:?} {s2:?}"
    );
    // the first frame: the casters' row, then each cascade's still pass, in cascade view row order
    let rows = t.pass_rows(0, out.passes as usize);
    assert_eq!(rows[0].0, pass_kind::CASTERS);
    assert_eq!(rows.len(), 14);
    assert_eq!(
        rows[13],
        (
            pass_kind::CASCADE,
            pass_which::ALL,
            12,
            shadow_target::CASCADES,
            12,
            0,
            0
        ),
        "the plain map, drawn whole"
    );
    for (i, r) in rows[1..13].iter().enumerate() {
        assert_eq!(
            *r,
            (
                pass_kind::CASCADE,
                pass_which::STILL,
                i as u16,
                shadow_target::CASCADES,
                i as u16,
                0,
                0
            )
        );
    }
    // each row is Babylon's: six planes (the near one opened), then the camera's sides the light does not shine in
    // through (`shadowedSides`: for light 1, shining down and to +X, the view's right and bottom sides), the camera's
    // position and the threshold
    let r = t.view_row(5);
    assert_eq!(r.plane_count, 8);
    assert_eq!(&r.planes[..4], &[0.0, 0.0, 0.0, 1.0]);
    let (right, bottom) = (&r.planes[24..28], &r.planes[28..32]);
    assert!(
        right[0] < 0.0 && right[1] == 0.0 && right[2] > 0.0,
        "{right:?}"
    );
    assert!(
        bottom[0] == 0.0 && bottom[1] > 0.0 && bottom[2] > 0.0,
        "{bottom:?}"
    );
    // moved out by `VIEW_MARGIN` (2 m) past the eye: the eye (0, 2, -10) is 2 m inside each
    for side in [right, bottom] {
        let d = side[0] * 0.0 + side[1] * 2.0 + side[2] * -10.0 + side[3];
        assert!((d - 2.0).abs() < 1e-4, "{side:?}: {d}");
    }
    assert_eq!(r.caster_size, [0.0, 2.0, -10.0, 0.02]);
    assert_ne!(r.flags & cascade_flags::DEPTH_CLAMP, 0);
    assert_eq!(r.flags & cascade_flags::CACHED, 0, "drawn this frame");
}

/// Whether a box (centre, half size) is kept by a row's first `n` planes: its corner furthest along each plane's
/// normal within a millimetre of it (`vis-cull`'s rule, as the casters stage runs it).
fn kept_by(r: &ViewOut, n: usize, centre: [f32; 3], half: f32) -> bool {
    (0..n).all(|i| {
        let p = &r.planes[i * 4..i * 4 + 4];
        let reach = half * (p[0].abs() + p[1].abs() + p[2].abs());
        p[0] * centre[0] + p[1] * centre[1] + p[2] * centre[2] + p[3] + reach >= -0.001
    })
}

#[test]
fn a_cascades_shadowed_sides_leave_out_a_caster_behind_the_camera_and_keep_one_whose_shadow_falls_in(
) {
    // Babylon's `shadowedSides` (task C18): the camera's sides the light does not shine in through, 2 m out
    let t = tables(8, 64, 32);
    t.main_camera(0.0);
    t.sun(1, light_flags::MAIN, [0.3, -1.0, 0.2]);
    let s = settings();
    let mut p = planner(&t);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(out.cascades, 4);
    let rows: Vec<ViewOut> = (0..4).map(|i| t.view_row(i)).collect();
    for r in &rows {
        assert_eq!(r.plane_count, 8, "the right and bottom sides");
    }
    // a caster behind the camera: whichever cascade's box reaches it, its sides leave it out, and some box reaches it
    let mut boxed = false;
    for k in 6..14 {
        let behind = [0.0, 2.0, -10.0 - k as f32];
        for r in &rows {
            boxed |= kept_by(r, 6, behind, 0.5);
            assert!(!kept_by(r, 8, behind, 0.5), "{k} m behind");
        }
    }
    assert!(
        boxed,
        "a box reaches a caster behind the camera: the sides do the leaving out"
    );
    // a caster beside the view (left of it and above it, the sides the light shines in through) whose shadow falls in
    let beside = [-40.0, 60.0, 20.0];
    let mut reached = false;
    for r in &rows {
        if kept_by(r, 6, beside, 0.5) {
            reached = true;
            assert!(kept_by(r, 8, beside, 0.5), "beside, kept");
        }
    }
    assert!(
        reached,
        "a cascade's box reaches the caster beside the view"
    );
    // a caster inside the view
    let inside = [0.0, 1.0, 10.0];
    let mut reached = false;
    for r in &rows {
        if kept_by(r, 6, inside, 0.5) {
            reached = true;
            assert!(kept_by(r, 8, inside, 0.5), "inside, kept");
        }
    }
    assert!(reached);
}

#[test]
fn a_lights_own_cascade_count_and_map_size_replace_the_tiers() {
    let t = tables(4, 64, 32);
    t.main_camera(0.0);
    t.sun(0, light_flags::MAIN, [0.3, -1.0, 0.2]);
    t.sun(1, 0, [-0.3, -1.0, 0.2]);
    // SAFETY: one column at a time.
    unsafe {
        t.lights.column_mut(Light::cascade_count)[0] = 2;
        t.lights.column_mut(Light::shadow_size_log2)[0] = 12;
        t.lights.column_mut(Light::shadow_size_log2)[1] = 9;
    }
    let mut p = planner(&t);
    let out = run(&mut p, &t, &settings(), 0);
    assert_eq!(out.cascades, 2 + 4);
    let rows: Vec<(u32, u8, u16)> = (0..6)
        .map(|i| {
            let r = t.view_row(i);
            (r.light, r.layer, r.map_size)
        })
        .collect();
    // light 1 keeps its slot's layers (slot × the tier's 4); a 512 map is raised to the directional 1024
    assert_eq!(
        rows,
        [
            (0, 0, 4096),
            (0, 1, 4096),
            (1, 4, 1024),
            (1, 5, 1024),
            (1, 6, 1024),
            (1, 7, 1024)
        ]
    );
}

#[test]
fn local_lights_follow_the_cascades_with_their_places_and_faces() {
    let t = tables(8, 64, 32);
    t.main_camera(0.0);
    t.sun(0, light_flags::MAIN, [0.3, -1.0, 0.2]);
    t.light(
        1,
        CASTING,
        light_kind::POINT,
        [1.0, 2.0, 3.0, 10.0],
        [0.0, 0.0, 1.0],
    );
    t.light(
        2,
        CASTING,
        light_kind::SPOT,
        [0.0, 5.0, 0.0, 20.0],
        [0.0, -1.0, 0.0],
    );
    t.light(
        3,
        CASTING | light_flags::SHADOW_LEFT,
        light_kind::SPOT,
        [0.0, 5.0, 0.0, 20.0],
        [0.0, -1.0, 0.0],
    );
    t.light(
        4,
        CASTING,
        light_kind::SPOT,
        [4.0, 5.0, 0.0, 20.0],
        [0.0, -1.0, 0.0],
    );
    t.light(
        5,
        CASTING,
        light_kind::POINT,
        [1.0, 2.0, 3.0, 10.0],
        [0.0, 0.0, 1.0],
    );
    let mut s = settings();
    s.shadow_cascades = 2;
    let mut p = planner(&t);
    let out = run(&mut p, &t, &s, 1);
    assert_eq!(out.cascades, 2 + 6 + 1 + 1 + 6);
    let rows: Vec<(u32, u8, u16)> = (0..16)
        .map(|i| {
            let r = t.view_row(i);
            (r.light, r.layer, r.map_size)
        })
        .collect();
    assert_eq!(&rows[..3], &[(0, 0, 2048), (0, 1, 2048), (1, 0, 512)]);
    assert_eq!(rows[7], (1, 5, 512));
    assert_eq!(rows[8], (2, 0, 1024));
    assert_eq!(rows[9], (4, 1, 1024));
    assert_eq!(rows[10], (5, 6, 512));
    assert_eq!(rows[15], (5, 11, 512));
    // the pass rows: the casters', the cascades', then each local view's draw into its target and layer
    let passes = t.pass_rows(1, out.passes as usize);
    assert_eq!(passes.len(), 1 + 2 + 6 + 1 + 1 + 6);
    assert_eq!(
        passes[3],
        (
            pass_kind::LOCAL_POINT_FACE,
            pass_which::STILL,
            2,
            shadow_target::POINT,
            0,
            0,
            0
        )
    );
    assert_eq!(
        passes[9],
        (
            pass_kind::LOCAL_SPOT,
            pass_which::ALL,
            8,
            shadow_target::SPOT,
            0,
            0,
            0
        )
    );
    assert_eq!(
        passes[10],
        (
            pass_kind::LOCAL_SPOT,
            pass_which::ALL,
            9,
            shadow_target::SPOT,
            1,
            0,
            0
        )
    );
    assert_eq!(
        passes[16],
        (
            pass_kind::LOCAL_POINT_FACE,
            pass_which::STILL,
            15,
            shadow_target::POINT,
            11,
            0,
            0
        )
    );
}

#[test]
fn a_light_whose_rows_do_not_fit_is_left_out_whole() {
    // 6 cascade view rows: the main sun's 4 fit, the second sun's 4 do not, a spot light's 1 does
    let t = tables(4, 64, 6);
    t.main_camera(0.0);
    t.sun(0, light_flags::MAIN, [0.3, -1.0, 0.2]);
    t.sun(1, 0, [-0.3, -1.0, 0.2]);
    t.light(
        2,
        CASTING,
        light_kind::SPOT,
        [0.0, 5.0, 0.0, 20.0],
        [0.0, -1.0, 0.0],
    );
    let mut p = planner(&t);
    let out = run(&mut p, &t, &settings(), 0);
    assert_eq!((out.cascades, out.left_out), (5, 1));
    assert_eq!(t.view_row(4).light, 2);
    // and a pass table too small for the casters' row and one layer's rows
    let t = tables(4, 3, 16);
    t.main_camera(0.0);
    t.sun(0, light_flags::MAIN, [0.3, -1.0, 0.2]);
    let mut p = planner(&t);
    let out = run(&mut p, &t, &settings(), 1);
    assert_eq!((out.cascades, out.passes, out.left_out), (0, 1, 1));
}

// --- The cascade cache over frames -----------------------------------------------------------------------------

/// One frame's shadow pass rows after the casters' (kind, which, target_layer, load) for the main sun's first cascade
/// (the tier has one cascaded light with two cascades: layer 0 is the near cascade).
fn layer0(t: &Tables, out: &ShadowOut) -> Vec<(u8, u8, u16, u8)> {
    t.pass_rows(0, out.passes as usize)
        .into_iter()
        .skip(1)
        .filter(|r| r.4 == 0)
        .map(|r| (r.0, r.1, r.4, r.6))
        .collect()
}

#[test]
fn the_cache_draws_keeps_saves_restores_and_redraws_as_babylons_does() {
    let t = tables(4, 32, 8);
    t.main_camera(0.0);
    t.sun(0, light_flags::MAIN, [0.3, -1.0, 0.2]);
    let mut s = settings();
    s.shadow_cascades = 2;
    s.cascaded_lights = 1;
    let mut p = planner(&t);
    let still = (pass_kind::CASCADE, pass_which::STILL, 0, 0);
    let moving = (pass_kind::CASCADE, pass_which::MOVING, 0, 1);
    let save = (pass_kind::CACHE_SAVE, pass_which::ALL, 0, 0);
    let restore = (pass_kind::CACHE_RESTORE, pass_which::ALL, 0, 0);

    // the first frame draws the still casters
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![still]);
    // a still frame keeps the layer: no row, and the cascade view row says it is cached
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![]);
    assert_ne!(t.view_row(0).flags & cascade_flags::CACHED, 0);
    // a caster starts moving: the layer is saved, the mover drawn over it
    let mover = [0.0, 0.0, 5.0, 1.0, 2.0, 6.0];
    p.feed().clear();
    p.feed().mover(mover);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![save, moving]);
    // it moves on: the save is restored, the mover drawn over it
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![restore, moving]);
    // the restore's source is the layer's cache layer
    let rows = t.pass_rows(0, out.passes as usize);
    let r = rows
        .iter()
        .find(|r| r.0 == pass_kind::CACHE_RESTORE)
        .unwrap();
    assert_eq!((r.3, r.4, r.5), (shadow_target::CASCADES, 0, 0));
    // it stops (and settles, a changed still caster): the still casters are drawn again
    p.feed().clear();
    p.feed().changed(mover);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![still]);
    p.feed().clear();
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![]);
    // a mover far from the cascade draws nothing into it
    p.feed().mover([900.0, 0.0, 900.0, 901.0, 1.0, 901.0]);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![]);
    p.feed().clear();
}

#[test]
fn a_mover_too_small_for_the_cascade_gives_it_no_movers_pass() {
    // the moving list leaves out a caster too small for the tier's threshold as its other lists do (R113a: by the
    // layer's rule, `layer_big_enough`, the one rule of every pass of a cascade), and notes only the boxes it lists: a
    // cascade whose only mover is too small has no movers, so nothing is saved, restored or drawn over it
    let t = tables(4, 32, 8);
    t.main_camera(0.0);
    t.sun(0, light_flags::MAIN, [0.3, -1.0, 0.2]);
    let mut s = settings();
    s.shadow_cascades = 2;
    s.cascaded_lights = 1;
    let mut p = planner(&t);
    run(&mut p, &t, &s, 0);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![], "kept");
    // 1 mm across (a radius of 0.87 mm): under 0.02 × cascade 0's near split (the camera's near, 0.1 m: 2 mm)
    let small = [0.0, 0.0, 5.0, 0.001, 0.001, 5.001];
    p.feed().clear();
    p.feed().mover(small);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![], "a small mover: kept");
    // a mover big enough to see is drawn over the layer
    p.feed().clear();
    p.feed().mover([0.0, 0.0, 5.0, 1.0, 2.0, 6.0]);
    let out = run(&mut p, &t, &s, 0);
    let save = (pass_kind::CACHE_SAVE, pass_which::ALL, 0, 0);
    let moving = (pass_kind::CASCADE, pass_which::MOVING, 0, 1);
    assert_eq!(layer0(&t, &out), vec![save, moving]);
    // with no threshold every mover is listed, the small one too
    s.shadow_caster_threshold = 0.0;
    let mut p = planner(&t);
    run(&mut p, &t, &s, 0);
    run(&mut p, &t, &s, 0);
    p.feed().clear();
    p.feed().mover(small);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![save, moving]);
    p.feed().clear();
}

#[test]
fn a_layer_the_pass_could_not_draw_whole_is_drawn_again_alone() {
    let t = tables(4, 32, 8);
    t.main_camera(0.0);
    t.sun(0, light_flags::MAIN, [0.3, -1.0, 0.2]);
    let mut s = settings();
    s.shadow_cascades = 2;
    s.cascaded_lights = 1;
    let mut p = planner(&t);
    let layer1 = |out: &ShadowOut| -> usize {
        t.pass_rows(0, out.passes as usize)
            .into_iter()
            .skip(1)
            .filter(|r| r.4 == 1)
            .count()
    };
    run(&mut p, &t, &s, 0);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!((layer0(&t, &out), layer1(&out)), (vec![], 0), "both kept");
    // the cascade pass skipped a caster in layer 0 (Babylon's `drew(false)`): that layer alone is drawn again, once
    p.forget_layers(1);
    let out = run(&mut p, &t, &s, 0);
    let still = (pass_kind::CASCADE, pass_which::STILL, 0, 0);
    assert_eq!(layer0(&t, &out), vec![still]);
    assert_eq!(layer1(&out), 0, "layer 1 kept");
    assert_eq!(t.view_row(0).flags & cascade_flags::CACHED, 0);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![], "kept again once drawn whole");
}

#[test]
fn a_moved_camera_or_light_redraws_and_a_settings_change_forgets() {
    let t = tables(4, 32, 8);
    t.main_camera(0.0);
    t.sun(0, light_flags::MAIN, [0.3, -1.0, 0.2]);
    let mut s = settings();
    s.shadow_cascades = 2;
    s.cascaded_lights = 1;
    let mut p = planner(&t);
    let still = (pass_kind::CASCADE, pass_which::STILL, 0, 0);
    let all = (pass_kind::CASCADE, pass_which::ALL, 0, 0);
    run(&mut p, &t, &s, 0);
    for _ in 0..4 {
        run(&mut p, &t, &s, 0);
    }
    // the camera moves a little: the guard keeps the cascade
    t.main_camera(0.01);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![]);
    // far: the cascade is drawn again, still first (it held more than three frames)
    t.main_camera(40.0);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![still]);
    // and again at once: drawn whole
    t.main_camera(80.0);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![all]);
    for _ in 0..4 {
        run(&mut p, &t, &s, 0);
    }
    // the light turns: drawn again
    t.sun(0, light_flags::MAIN, [-0.3, -1.0, 0.2]);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![still]);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![]);
    // its normal bias changes: everything kept is forgotten
    // SAFETY: one column at a time.
    unsafe {
        t.lights.column_mut(Light::shadow_params)[0][1] = 0.05;
    }
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![still]);
    // the tier changes (the map's size): everything is new
    run(&mut p, &t, &s, 0);
    s.shadow_map_log2 = 12;
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(layer0(&t, &out), vec![still]);
}

#[test]
fn a_point_face_keeps_its_casters_until_one_within_reach_changes() {
    let t = tables(4, 64, 16);
    t.main_camera(0.0);
    t.light(
        0,
        CASTING,
        light_kind::POINT,
        [0.0, 2.0, 0.0, 10.0],
        [0.0, 0.0, 1.0],
    );
    let mut s = settings();
    s.cascaded_lights = 1;
    let mut p = planner(&t);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(out.passes, 1 + 6, "every face drawn the first frame");
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(out.passes, 1, "kept");
    // the cascades' changes and movers are not a point face's: kept
    p.feed().changed([4.0, 1.0, -0.5, 5.0, 3.0, 0.5]);
    p.feed().mover([4.0, 1.0, -0.5, 5.0, 3.0, 0.5]);
    p.feed().touched([4.0, 1.0, -0.5, 5.0, 3.0, 0.5]);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(out.passes, 1, "kept");
    // a still caster changes on the +X side (the local maps' rule): face 0 alone draws again
    p.feed().clear();
    p.feed().local_changed([4.0, 1.0, -0.5, 5.0, 3.0, 0.5]);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(
        t.pass_rows(1, out.passes as usize - 1),
        vec![(
            pass_kind::LOCAL_POINT_FACE,
            pass_which::STILL,
            0,
            shadow_target::POINT,
            0,
            0,
            0
        )]
    );
    // out of reach: nothing
    p.feed().clear();
    p.feed().local_changed([40.0, 1.0, -0.5, 41.0, 3.0, 0.5]);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(out.passes, 1);
    // the light moves: every face draws again
    p.feed().clear();
    t.light(
        0,
        CASTING,
        light_kind::POINT,
        [0.0, 3.0, 0.0, 10.0],
        [0.0, 0.0, 1.0],
    );
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(out.passes, 1 + 6);
}

#[test]
fn a_local_light_without_a_range_draws_its_kept_map_again_when_the_cameras_near_or_far_changes() {
    // R113: a kept map is a function of its view. Without a range a spot map's projection and a point face's depth
    // values are the camera's near and far (`a_spot_light_without_a_range_takes_the_cameras_depth...`): a face kept
    // from another camera's would be read through this one's
    let t = tables(4, 64, 16);
    t.main_camera(0.0);
    t.light(
        0,
        CASTING,
        light_kind::SPOT,
        [0.0, 5.0, 0.0, 0.0],
        [0.0, -1.0, 0.1],
    );
    t.light(
        1,
        CASTING,
        light_kind::POINT,
        [4.0, 2.0, 0.0, 0.0],
        [0.0, 0.0, 1.0],
    );
    let mut s = settings();
    s.cascaded_lights = 1;
    s.shadow_cascades = 1;
    let mut p = planner(&t);
    let local = |t: &Tables, out: &ShadowOut| {
        t.pass_rows(0, out.passes as usize)
            .iter()
            .filter(|r| r.0 == pass_kind::LOCAL_SPOT || r.0 == pass_kind::LOCAL_POINT_FACE)
            .count()
    };
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(local(&t, &out), 1 + 6, "the spot map and every face drawn the first frame");
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(local(&t, &out), 0, "kept");
    // the camera moves along: its near and far are the same, the maps kept
    t.main_camera(3.0);
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(local(&t, &out), 0, "kept while the camera's depth is the same");
    // the camera's far changes: both lights' maps drawn again with it
    // SAFETY: one slice of a column at a time, nothing else holds the tables.
    unsafe {
        t.views.column_mut(View::far)[0] = 500.0;
    }
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(local(&t, &out), 1 + 6, "the far changed");
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(local(&t, &out), 0, "kept again");
    // and its near
    unsafe {
        t.views.column_mut(View::near)[0] = 0.5;
    }
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(local(&t, &out), 1 + 6, "the near changed");
    // a light with a range takes none of the camera's depth: kept whatever the camera's
    t.light(
        1,
        CASTING,
        light_kind::POINT,
        [4.0, 2.0, 0.0, 10.0],
        [0.0, 0.0, 1.0],
    );
    run(&mut p, &t, &s, 0);
    unsafe {
        t.views.column_mut(View::far)[0] = 800.0;
    }
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(local(&t, &out), 1, "the spot map alone (no range), the faces kept");
}

#[test]
fn the_plan_allocates_nothing_after_its_reserve() {
    // the feed refuses boxes past its reserve, and an overflow redraws everything rather than growing
    let t = tables(4, 32, 8);
    t.main_camera(0.0);
    t.sun(0, light_flags::MAIN, [0.3, -1.0, 0.2]);
    let mut s = settings();
    s.shadow_cascades = 2;
    s.cascaded_lights = 1;
    let mut p = planner(&t);
    run(&mut p, &t, &s, 0);
    run(&mut p, &t, &s, 0);
    for _ in 0..65 {
        p.feed().changed([900.0, 0.0, 900.0, 901.0, 1.0, 901.0]);
    }
    let out = run(&mut p, &t, &s, 0);
    assert_eq!(
        layer0(&t, &out),
        vec![(pass_kind::CASCADE, pass_which::STILL, 0, 0)]
    );
}
