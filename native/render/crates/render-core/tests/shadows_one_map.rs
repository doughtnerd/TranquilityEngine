//! R113, one scene, one shadow map (task C21), end to end on the null device: the plan (`render_plan::shadows`: the
//! cascade cache, the camera's shadowed sides) and the casters stage (`casters/cascades.rs`) run by `frame::plan`, the
//! pass by `execute_frame`, over `gbuffer_host`'s World-less scene as `shadows_pass.rs` writes it.
//!
//! A cascade's layer is drawn by its still list (new, stale, the refresh) or by its list of every caster (its box
//! moved again within the cache's `BRIEF` frames). The camera's shadowed sides, which the plan writes after the box's
//! six planes on a frame of one view, must change neither: a caster behind the camera that a cascade's box holds is
//! outside the sides, and before R113 the list of every caster left it out while the still list drew it (the harness's
//! `shadows3d`, cascade 3: 2 texels off the scene one way, 1,147 the other). Here the same scene reaches one camera
//! by both histories and each layer holds the same casters; and the layer drawn whole is then kept, not drawn again.

mod gbuffer_host;

use std::collections::BTreeSet;

use gbuffer_host::{common, Host, ViewRow, Watched, FAR};
use render_abi::tables::{
    frame_flags, light_flags, light_kind, material_flags, material_surface, pass_kind, pass_which,
    shadow_filter, shadow_quality, view_flags,
};
use render_abi::{drawable_flags, CascadeView, Drawable, Instance, Light, Pass, View};
use render_core::{frame, passes, FrameSettings, Status};
use render_device::Device;

const DRAWABLE: u32 = 1;
const VIEWS: u32 = 7;
const PASSES: u32 = 8;
const CASCADES: u32 = 9;
const INSTANCES: u32 = Instance::DESC.id;
const LIGHTS: u32 = 14;
const ALL: u8 = 1;
const LABEL: &str = "shadows/casters/cascades";
/// The most frames a wait runs.
const PATIENCE: usize = 12;

/// A cube `size` metres wide centred at `at`.
fn cube_at(at: [f32; 3], size: f32) -> [f32; 16] {
    let mut m = [0.0; 16];
    m[0] = size;
    m[5] = size;
    m[10] = size;
    m[15] = 1.0;
    m[12] = at[0];
    m[13] = at[1];
    m[14] = at[2];
    m
}

/// Babylon's view matrix of a camera at `(x, 2, -10)` looking along +Z.
fn camera_view(x: f32) -> [f32; 16] {
    [
        1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, -x, -2.0, 10.0, 1.0,
    ]
}

/// 60° vertical at 16:9.
fn camera_projection() -> [f32; 16] {
    let sy = 1.0 / 30f32.to_radians().tan();
    let mut p = [0.0; 16];
    p[0] = sy / (16.0 / 9.0);
    p[5] = sy;
    p
}

/// What one cascade layer drew in a frame: the drawable rows of each pass of it, by `which`.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
struct Layer {
    all: Option<BTreeSet<u32>>,
    still: Option<BTreeSet<u32>>,
    moving: Option<BTreeSet<u32>>,
    /// The planes its view row holds (six, then the camera's shadowed sides).
    planes: u8,
    view_projection: [u32; 16],
}

impl Layer {
    /// The casters the layer holds after its first pass (every caster's or the still ones').
    fn first(&self) -> Option<&BTreeSet<u32>> {
        self.all.as_ref().or(self.still.as_ref())
    }
}

struct Scene {
    host: Host,
    device: Watched,
    surface: u32,
    number: u32,
    camera: f32,
    /// The drawable rows of the casters behind the camera.
    behind: [u32; 2],
    /// The tier's small-caster threshold (`FrameSettings.shadow_caster_threshold`).
    threshold: f32,
    /// The handles of the casters `with` added, in order.
    extra: Vec<u32>,
}

impl Scene {
    fn new(camera: f32) -> Scene {
        Scene::with(camera, 0.0, &[])
    }

    /// The scene with the camera at `camera`, the small-caster rule at `threshold`, and `extra` casters (a centre and
    /// a width each).
    fn with(camera: f32, threshold: f32, extra: &[([f32; 3], f32)]) -> Scene {
        let mut host = Host::new();
        host.capacities.passes = 48;
        host.capacities.cascades = 16;
        host.capacities.lights = 8;
        host.views = vec![ViewRow::camera([0.0, 0.0, 1.0, 1.0])];
        let mut device = Watched::new();
        let surface =
            passes::present_surface_attach(&mut host.core.passes, &mut device, Box::new(()));
        assert_ne!(surface, 0);
        let configured = passes::present_surface_configure(
            &mut host.core.passes,
            &mut host.core.graph,
            Some(&mut device),
            surface,
            640,
            360,
        );
        assert_eq!(configured, Status::Ok);
        frame::device_attached(&mut host.core, device.epoch());
        let mut scene = Scene {
            host,
            device,
            surface,
            number: 0,
            camera,
            behind: [0; 2],
            threshold,
            extra: Vec::new(),
        };
        scene.begin();
        scene.sun();
        let material = scene
            .host
            .material(material_surface::OPAQUE, material_flags::CASTS);
        // the ground: a block 400 m wide below everything, so the casters' box covers every cascade's depth and a
        // cascade's box holds while the camera stands (`CachedCascade::place`)
        scene.caster(material, [0.0, -250.0, 0.0], 400.0);
        // in view: a block ahead, one further out
        scene.caster(material, [0.0, 0.0, 6.0], 3.0);
        scene.caster(material, [4.0, 0.0, 25.0], 4.0);
        // behind the camera, under the light's way into the view: outside the camera's shadowed sides (right and
        // bottom for this sun) but inside the boxes of the cascades that reach back
        let behind = [
            scene.caster(material, [0.0, 1.0, -18.0], 2.0),
            scene.caster(material, [30.0, 1.0, -18.0], 2.0),
        ];
        scene.behind = behind.map(|h| common::row(h) as u32);
        for &(at, size) in extra {
            let handle = scene.caster(material, at, size);
            scene.extra.push(handle);
        }
        scene
    }

    /// Whether `drawable` casts (after this frame's `begin`).
    fn casts(&mut self, drawable: u32, casts: bool) {
        let mut flags = drawable_flags::LIVE | drawable_flags::VISIBLE;
        if casts {
            flags |= drawable_flags::CAST_SHADOW;
        }
        let log_rows = self.host.capacities.log_rows;
        common::write(
            &mut self.host.core,
            DRAWABLE,
            Drawable::flags.index(),
            common::row(drawable),
            flags,
            common::group("FLAGS"),
            log_rows,
        );
    }

    /// `drawable` moved to `world` (after this frame's `begin`).
    fn place(&mut self, drawable: u32, world: [f32; 16]) {
        let log_rows = self.host.capacities.log_rows;
        common::write(
            &mut self.host.core,
            DRAWABLE,
            Drawable::world.index(),
            common::row(drawable),
            world,
            common::group("TRANSFORM"),
            log_rows,
        );
    }

    fn put<T>(&mut self, table: u32, column: usize, row: usize, value: T) {
        // SAFETY: `cell` checked the row; each column is written with its own row type.
        unsafe { common::cell::<T>(&mut self.host.core, table, column, row).write(value) };
    }

    fn begin(&mut self) {
        self.number += 1;
        let settings = FrameSettings {
            frame: self.number,
            flags: frame_flags::CORE_FRAME,
            view_count: 1,
            pass_count: 1,
            cascade_count: 0,
            settle_frames: 2,
            shadow_quality: shadow_quality::HIGH,
            shadow_map_log2: 10,
            shadow_cascades: 4,
            cascaded_lights: 1,
            cascade_lambda: 0.8,
            shadow_distance: 50.0,
            shadow_caster_threshold: self.threshold,
            ..FrameSettings::default()
        };
        assert_eq!(
            frame::frame_begin(&mut self.host.core, &self.host.capacities, &settings),
            Status::Ok
        );
        let identity = gbuffer_host::at_x(0.0);
        let camera = self.host.views[0];
        self.put(VIEWS, View::kind.index(), 0, 0u8);
        self.put(VIEWS, View::flags.index(), 0, view_flags::MAIN);
        self.put(VIEWS, View::rect.index(), 0, camera.rect);
        self.put(VIEWS, View::view_projection.index(), 0, identity);
        self.put(VIEWS, View::prev_view_projection.index(), 0, identity);
        self.put(VIEWS, View::view_matrix.index(), 0, camera_view(self.camera));
        self.put(VIEWS, View::projection.index(), 0, camera_projection());
        self.put(VIEWS, View::planes.index(), 0, camera.planes);
        self.put(VIEWS, View::geometry_targets.index(), 0, camera.targets);
        self.put(VIEWS, View::near.index(), 0, 0.1f32);
        self.put(VIEWS, View::far.index(), 0, FAR);
        self.put(PASSES, Pass::kind.index(), 0, pass_kind::GEOMETRY);
        self.put(PASSES, Pass::which.index(), 0, 0u8);
        self.put(PASSES, Pass::flags.index(), 0, 0u16);
        self.put(PASSES, Pass::view.index(), 0, 0u16);
        self.put(PASSES, Pass::layer_mask_lo.index(), 0, u16::MAX);
        self.put(PASSES, Pass::layer_mask_hi.index(), 0, u16::MAX);
    }

    fn light_write<T>(&mut self, row: usize, column: usize, value: T) {
        let log_rows = self.host.capacities.log_rows;
        common::write(&mut self.host.core, LIGHTS, column, row, value, ALL, log_rows);
    }

    /// The cascaded main sun, shining down, to +X and away from the camera (`shadows_pass.rs`' sun).
    fn sun(&mut self) {
        let handle = render_core::scene::try_alloc(&mut self.host.core.scene, LIGHTS);
        assert_ne!(handle, 0);
        let row = common::row(handle);
        let flags = light_flags::LIVE
            | light_flags::ENABLED
            | light_flags::CASTS_SHADOWS
            | light_flags::CASCADED
            | light_flags::MAIN;
        self.light_write(row, Light::flags.index(), flags);
        self.light_write(row, Light::kind.index(), light_kind::DIRECTIONAL);
        self.light_write(row, Light::direction.index(), [0.3f32, -1.0, 0.2, 0.0]);
        self.light_write(row, Light::shadow_filter.index(), shadow_filter::PCF);
        self.light_write(row, Light::source_size.index(), 0.53f32.to_radians());
        let params = [0.001f32, 0.02, 0.3, 100.0];
        self.light_write(row, Light::shadow_params.index(), params);
    }

    fn caster(&mut self, material: u32, at: [f32; 3], size: f32) -> u32 {
        let mesh = self.host.cube(&mut self.device);
        let batch = self.host.batch(mesh, material);
        let drawable = self.host.drawable(batch, cube_at(at, size));
        let log_rows = self.host.capacities.log_rows;
        common::write(
            &mut self.host.core,
            DRAWABLE,
            Drawable::flags.index(),
            common::row(drawable),
            drawable_flags::LIVE | drawable_flags::VISIBLE | drawable_flags::CAST_SHADOW,
            common::group("FLAGS"),
            log_rows,
        );
        drawable
    }

    /// Ends the frame begun: plan, then execute; each cascade layer's passes (by layer) and the render passes the
    /// cascade pass recorded.
    fn end(&mut self) -> (Vec<Layer>, usize) {
        self.host.plan();
        let layers = self.layers();
        let status = frame::execute_frame(&mut self.host.core, &mut self.device, self.surface);
        assert_eq!(status, Status::Ok);
        let log = self.device.inner.take_log();
        let recorded = log.passes.iter().filter(|p| p.label == LABEL).count();
        (layers, recorded)
    }

    /// A whole frame with the camera at `camera`.
    fn frame_at(&mut self, camera: f32) -> (Vec<Layer>, usize) {
        self.camera = camera;
        self.begin();
        self.end()
    }

    /// What each cascade layer's pass rows listed this frame (the casters stage's spans, read back from the instance
    /// streams as drawable rows).
    fn layers(&mut self) -> Vec<Layer> {
        let spans = self.host.core.frame.casters.spans().to_vec();
        let mut out = vec![Layer::default(); 4];
        let core = &mut self.host.core;
        for (pass, span) in spans.iter().enumerate() {
            let kind: u8 = common::read(core, PASSES, Pass::kind.index(), pass);
            if kind != pass_kind::CASCADE {
                continue;
            }
            let which: u8 = common::read(core, PASSES, Pass::which.index(), pass);
            let view: u16 = common::read(core, PASSES, Pass::view.index(), pass);
            let layer: u8 = common::read(core, CASCADES, CascadeView::layer.index(), view as usize);
            let planes: u8 =
                common::read(core, CASCADES, CascadeView::plane_count.index(), view as usize);
            let matrix: [f32; 16] = common::read(
                core,
                CASCADES,
                CascadeView::view_projection.index(),
                view as usize,
            );
            let rows: BTreeSet<u32> = (span.first_instance..span.first_instance + span.instances)
                .map(|at| common::read(core, INSTANCES, Instance::inst_row.index(), at as usize))
                .collect();
            let l = &mut out[layer as usize];
            l.planes = planes;
            l.view_projection = matrix.map(f32::to_bits);
            match which {
                pass_which::ALL => l.all = Some(rows),
                pass_which::STILL => l.still = Some(rows),
                _ => l.moving = Some(rows),
            }
        }
        out
    }
}

/// Runs frames at `camera` until every cascade's first pass drew in a frame (the pipelines made; a layer drawn without
/// all its casters is drawn again), then until one draws nothing: the layers of the last frame that drew.
fn settle(scene: &mut Scene, camera: f32) -> Vec<Layer> {
    let mut drawn = None;
    for _ in 0..PATIENCE {
        let (layers, recorded) = scene.frame_at(camera);
        if recorded > 0 {
            drawn = Some(layers);
        } else if let Some(layers) = drawn {
            return layers;
        }
    }
    panic!("the cascades were not kept in {PATIENCE} frames");
}

#[test]
fn the_same_scene_gives_each_cascade_the_same_casters_by_either_history_and_a_whole_draw_is_kept() {
    const THERE: f32 = 30.0;
    // history 1: the camera stands at THERE from the start; every cascade is drawn by its still list, then kept
    let mut by_still = Scene::new(THERE);
    let still = settle(&mut by_still, THERE);
    assert!(
        still.iter().all(|l| l.still.is_some() && l.all.is_none()),
        "{still:?}"
    );

    // history 2: kept at 0, the camera moves twice within the cache's brief frames: the second move draws each
    // cascade whose box moved by its list of every caster
    let mut by_all = Scene::new(0.0);
    settle(&mut by_all, 0.0);
    by_all.frame_at(15.0);
    let (whole, recorded) = by_all.frame_at(THERE);
    assert!(recorded > 0);
    let drawn_whole: Vec<usize> = (0..4).filter(|&i| whole[i].all.is_some()).collect();
    assert!(!drawn_whole.is_empty(), "some cascade drawn whole: {whole:?}");

    let mut behind_seen = false;
    for &i in &drawn_whole {
        let (a, b) = (&still[i], &whole[i]);
        // the same box, by both histories
        assert_eq!(a.view_projection, b.view_projection, "cascade {i}'s box");
        assert!(b.planes > 6, "cascade {i}: the camera's shadowed sides are written");
        // the casters behind the camera, which the sides leave out, are the ones the two lists differed by
        let (a, b) = (a.first().unwrap(), b.first().unwrap());
        assert_eq!(a, b, "cascade {i}: one scene, one map (by the still list, by every caster's)");
        behind_seen |= by_still.behind.iter().any(|r| a.contains(r));
    }
    assert!(behind_seen, "a box that holds a caster behind the camera");

    // drawn whole with no mover in it, the layer is kept: the next frame at THERE draws no cascade again (before
    // R113 each drawn-whole cascade was let go and its still casters drawn again)
    let (next, again) = by_all.frame_at(THERE);
    assert_eq!(again, 0, "no cascade pass recorded");
    for &i in &drawn_whole {
        assert!(
            next[i].first().is_none() && next[i].moving.is_none(),
            "cascade {i} redrawn after its whole draw: {:?}",
            next[i]
        );
    }
}

/// Each cascade layer's box and the casters its last first pass drew, over the frames run.
type Held = [Option<([u32; 16], BTreeSet<u32>)>; 4];

/// Frames with the camera at `camera` (the first after `before` ran on it) until one draws no cascade: what each
/// layer holds after them.
fn run(scene: &mut Scene, camera: f32, held: &mut Held, before: impl FnOnce(&mut Scene)) {
    scene.camera = camera;
    scene.begin();
    before(scene);
    let (mut layers, mut recorded) = scene.end();
    for _ in 0..PATIENCE {
        for (h, l) in held.iter_mut().zip(&layers) {
            if let Some(first) = l.first() {
                *h = Some((l.view_projection, first.clone()));
            }
        }
        if recorded == 0 {
            return;
        }
        (layers, recorded) = scene.frame_at(camera);
    }
    panic!("the cascades were not kept in {PATIENCE} frames");
}

#[test]
fn a_caster_near_the_small_caster_threshold_is_in_a_kept_layer_by_its_box_not_by_where_the_camera_was() {
    // R113a. The eye-based rule keeps a caster while its radius over its distance from the camera is at least the
    // threshold. `near`'s radius (0.866 × 0.59 m, 0.511 m) over its distance crosses 0.02 between the camera at x 0
    // (25.0 m: 0.0204, kept) and at x 2.5 (26.6 m: 0.0192, dropped), and the 2.5 m step is within the far cascade's
    // guard, so it is kept across it. By history 1 that layer was last drawn with the camera at 0, by history 2 at
    // 2.5, with the same box. Before R113a cascade 3 held `near` one way and not the other; by the layer's rule
    // (0.511 m against 0.02 × the cascade's half-width) it holds the same casters both ways.
    const P: f32 = 0.0;
    const Q: f32 = 2.5;
    let extra = [([-15.0, 0.5, 10.0], 0.59), ([-6.0, 0.0, 14.0], 2.0)];
    let near = |s: &Scene| common::row(s.extra[0]) as u32;
    let gone = |s: &Scene| s.extra[1];

    // history 1: the toggled caster stops casting with the camera at P (its layers drawn again there), then the
    // camera steps to Q (kept)
    let mut one = Scene::with(P, 0.02, &extra);
    let mut a: Held = Default::default();
    settle(&mut one, P);
    let g = gone(&one);
    run(&mut one, P, &mut a, |s| s.casts(g, false));
    run(&mut one, Q, &mut a, |_| {});
    // history 2: the camera steps to Q first (kept), then the caster stops casting (its layers drawn again at Q)
    let mut two = Scene::with(P, 0.02, &extra);
    let mut b: Held = Default::default();
    settle(&mut two, P);
    run(&mut two, Q, &mut b, |_| {});
    let g = gone(&two);
    run(&mut two, Q, &mut b, |s| s.casts(g, false));

    let mut compared = 0;
    let mut seen = false;
    for i in 0..4 {
        let (Some((ma, sa)), Some((mb, sb))) = (&a[i], &b[i]) else { continue };
        if ma != mb {
            continue;
        }
        compared += 1;
        assert_eq!(sa, sb, "cascade {i}: one layer whatever the camera's place when it was drawn");
        seen |= sa.contains(&near(&one));
    }
    assert!(compared > 0, "a layer kept across the camera's step");
    assert!(seen, "the caster near the threshold is in a compared layer");
}

#[test]
fn a_mover_near_the_small_caster_threshold_is_in_a_cascade_layer_whichever_pass_drew_it() {
    // R113a, corrected: one small-caster rule a cascade, the layer's, for every pass of it. The mover (0.46 m wide:
    // radius 0.40 m), 24 m ahead of the camera at THERE, is under 0.02 × its distance (0.48 m: the eye's rule drops
    // it) and over 0.02 × the near split of the cascades that reach it (the layer's rule keeps it). It starts to move
    // in the frame the camera is at THERE. By history 1 the layers were kept there, so the mover is drawn over them
    // by their moving passes; by history 2 the boxes moved again within the cache's brief frames, so the layers are
    // drawn whole, the mover with the rest. Before the correction the moving pass held the eye's rule: the mover was
    // in a layer drawn whole and not in the same layer drawn over by its moving pass, a shadow that pops.
    const THERE: f32 = 30.0;
    const SIZE: f32 = 0.46;
    let at = |dx: f32| cube_at([THERE + dx, 0.5, 14.0], SIZE);
    let extra = [([THERE, 0.5, 14.0], SIZE)];
    // the casters a layer holds after a frame: its first pass's (else what it kept) and its moving pass's
    let holds = |l: &Layer, kept: &Layer| -> BTreeSet<u32> {
        let mut out = l.first().or(kept.first()).cloned().unwrap_or_default();
        out.extend(l.moving.iter().flatten().copied());
        out
    };

    let mut one = Scene::with(THERE, 0.02, &extra);
    let kept = settle(&mut one, THERE);
    let mover = one.extra[0];
    one.camera = THERE;
    one.begin();
    one.place(mover, at(0.1));
    let (by_moving, _) = one.end();

    let mut two = Scene::with(0.0, 0.02, &extra);
    settle(&mut two, 0.0);
    two.frame_at(15.0);
    two.camera = THERE;
    two.begin();
    two.place(two.extra[0], at(0.1));
    let (whole, recorded) = two.end();
    assert!(recorded > 0);

    let row = common::row(mover) as u32;
    let mut compared = 0;
    for i in 0..4 {
        let (a, b) = (&by_moving[i], &whole[i]);
        // a layer drawn whole by history 2 and not by history 1 (by its still list or kept, the mover over it)
        if b.all.is_none() || a.all.is_some() || a.view_projection != b.view_projection {
            continue;
        }
        let (a, b) = (holds(a, &kept[i]), holds(b, &kept[i]));
        if !b.contains(&row) && !a.contains(&row) {
            continue;
        }
        compared += 1;
        assert_eq!(a, b, "cascade {i}: one layer, by its moving pass or drawn whole");
    }
    assert!(compared > 0, "a cascade that holds the mover, drawn both ways: {by_moving:?} {whole:?}");
}
