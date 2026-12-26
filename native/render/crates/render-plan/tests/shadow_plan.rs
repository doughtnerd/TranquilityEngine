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
fn zero_suns_write_the_casters_row_alone() {
    let t = tables(4, 32, 16);
    t.main_camera(0.0);
    // a sun that casts but is not cascaded (a plain map), and one that does not cast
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
    assert_eq!((out.cascades, out.passes, out.left_out), (0, 1, 0));
    assert_eq!(
        t.pass_rows(2, 1),
        vec![(pass_kind::CASTERS, 0, 0, shadow_target::IMPORT, 0, 0, 0)]
    );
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
    // at most `cascaded_lights` (4): the fifth sun has no rows
    assert_eq!(out.cascades, 12);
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
    assert_eq!(rows.len(), 13);
    for (i, r) in rows[1..].iter().enumerate() {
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
    // each row is Babylon's: six planes (the near one opened), the camera's position and the threshold
    let r = t.view_row(5);
    assert_eq!(r.plane_count, 6);
    assert_eq!(&r.planes[..4], &[0.0, 0.0, 0.0, 1.0]);
    assert_eq!(r.caster_size, [0.0, 2.0, -10.0, 0.02]);
    assert_ne!(r.flags & cascade_flags::DEPTH_CLAMP, 0);
    assert_eq!(r.flags & cascade_flags::CACHED, 0, "drawn this frame");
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
    // a still caster changes on the +X side: face 0 alone draws again
    p.feed().changed([4.0, 1.0, -0.5, 5.0, 3.0, 0.5]);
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
    p.feed().changed([40.0, 1.0, -0.5, 41.0, 3.0, 0.5]);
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
