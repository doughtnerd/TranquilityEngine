//! The core frame's local shadow maps end to end on the null device (task C7a's pass, `render-core/src/passes/
//! local_shadows.rs`, over task F8's plan, `render_plan::shadows`), on `gbuffer_host`'s World-less scene written the
//! way the host writes a World: the camera's view row, a geometry pass row, the tier's shadow settings, spot and point
//! light rows that cast shadows (and a sun where a test needs one), and casting cubes. The plan writes the local view
//! rows and the pass rows (a point face's cache: still and moving passes, saves and restores); the casters stage builds
//! each view's ranges; the pass draws them into `shadow.spot` and `shadow.point`. Nothing here writes a shadow row by
//! hand: a cache state is reached by driving frames (a still caster, then a mover). What the pass did is read from the
//! null device's log.
//!
//! The scene: a spot light 10 m up pointing down, a point light 3 m up; a cube at the origin below both (inside the
//! spot's cone and the point light's -Y face only), and, where a test moves one, a cube beside the point light on +X
//! (its +X face only).

mod gbuffer_host;
mod kernel_cases;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use gbuffer_host::{common, Host, ViewRow, Watched, BATCH, FAR, IN_DEVICE, SUBMESH};
use render_abi::tables::{
    batch_flags, cascade_flags, frame_flags, light_flags, light_kind, material_flags, material_surface,
    pass_name, shadow_filter, shadow_quality, tier_flags, view_flags,
};
use render_abi::{drawable_flags, Batch, CascadeView, Drawable, Light, Submesh, View};
use render_core::graph::names;
use render_core::results::short;
use render_core::{frame, passes, FrameSettings, Status};
use render_device::{
    BindingResource, CompareFunction, CullMode, DepthLoad, Device, FrontFace, PassCommand, TextureFormat, TextureId,
    TextureViewDimension,
};
use render_null::{MadeKind, PassRecord};
use render_shader::lighting::{bind, LIGHT_WORDS};

const DRAWABLE: u32 = 1;
const VIEWS: u32 = 7;
const PASSES: u32 = 8;
const CASCADES: u32 = 9;
const LIGHTS: u32 = 14;
/// The render passes the local shadow pass records.
const SPOT: &str = "localShadows/casters/spot";
const POINT: &str = "localShadows/casters/point";
/// The light table's one dirty group.
const ALL: u8 = 1;
/// `FrameSettings.settle_frames`.
const SETTLE: u16 = 2;
/// The most frames a wait runs before it gives up.
const PATIENCE: usize = 12;
/// The arrays, an array a kind.
const SPOT_MAP: &str = names::SHADOW_SPOT;
const POINT_MAP: &str = names::SHADOW_POINT;
const POINT_SAVED: &str = names::SHADOW_POINT_SAVED;
/// The point light's place, and the spot light's.
const POINT_AT: [f32; 3] = [0.0, 3.0, 0.0];
const SPOT_AT: [f32; 3] = [0.0, 10.0, 0.0];

thread_local! {
    static ALLOCATIONS: Cell<u64> = const { Cell::new(0) };
}

struct Counting;

fn count() {
    if !IN_DEVICE.try_with(Cell::get).unwrap_or(true) {
        let _ = ALLOCATIONS.try_with(|n| n.set(n.get() + 1));
    }
}

// SAFETY: every call goes to the system allocator unchanged.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count();
        System.alloc(layout)
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        count();
        System.alloc_zeroed(layout)
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        count();
        System.realloc(ptr, layout, new_size)
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout)
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// A cube `size` metres wide centred at `at` (a world matrix).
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

/// Babylon's view matrix of a camera at `(0, 2, -10)` looking along +Z.
fn camera_view() -> [f32; 16] {
    [
        1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, -2.0, 10.0, 1.0,
    ]
}

fn camera_projection() -> [f32; 16] {
    let sy = 1.0 / 30f32.to_radians().tan();
    let mut p = [0.0; 16];
    p[0] = sy / (16.0 / 9.0);
    p[5] = sy;
    p
}

struct Scene {
    host: Host,
    device: Watched,
    surface: u32,
    number: u32,
    /// The tier's `shadow_map_log2`.
    map_log2: u8,
    /// The number of the frame whose log [`Scene::settle`] returned.
    drawn: u32,
    /// The tier's `shadow_cascades` and `cascaded_lights`.
    tier: (u8, u8),
    /// `FrameSettings.tier_flags`.
    tier_flags: u16,
}

impl Scene {
    fn new() -> Scene {
        Scene::with(|_| {})
    }

    /// [`Scene::new`] with `tune` given the capacities before the first frame.
    fn with(tune: impl FnOnce(&mut render_core::Capacities)) -> Scene {
        let mut host = Host::new();
        host.capacities.passes = 48;
        host.capacities.cascades = 32;
        host.capacities.lights = 8;
        tune(&mut host.capacities);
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
            map_log2: 10,
            drawn: 0,
            tier: (1, 1),
            tier_flags: 0,
        };
        scene.begin();
        scene
    }

    fn put<T>(&mut self, table: u32, column: usize, row: usize, value: T) {
        // SAFETY: `cell` checked the row; each column is written with its own row type.
        unsafe { common::cell::<T>(&mut self.host.core, table, column, row).write(value) };
    }

    fn begin(&mut self) {
        self.number += 1;
        let cameras = self.host.views.len() as u16;
        let settings = FrameSettings {
            frame: self.number,
            flags: frame_flags::CORE_FRAME | frame_flags::LIGHTS,
            view_count: cameras,
            pass_count: cameras,
            cascade_count: 0,
            settle_frames: SETTLE,
            shadow_quality: shadow_quality::HIGH,
            shadow_map_log2: self.map_log2,
            shadow_cascades: self.tier.0,
            cascaded_lights: self.tier.1,
            cascade_lambda: 0.8,
            tier_flags: self.tier_flags,
            shadow_distance: 50.0,
            ..FrameSettings::default()
        };
        assert_eq!(
            frame::frame_begin(&mut self.host.core, &self.host.capacities, &settings),
            Status::Ok
        );
        let identity = gbuffer_host::at_x(0.0);
        // the first camera is the main one; any after it (`Scene::worst`) draws over part of it
        for (row, camera) in self.host.views.clone().into_iter().enumerate() {
            let flags = if row == 0 { view_flags::MAIN } else { 0 };
            self.put(VIEWS, View::kind.index(), row, 0u8);
            self.put(VIEWS, View::flags.index(), row, flags);
            self.put(VIEWS, View::rect.index(), row, camera.rect);
            self.put(VIEWS, View::view_projection.index(), row, identity);
            self.put(VIEWS, View::prev_view_projection.index(), row, identity);
            self.put(VIEWS, View::view_matrix.index(), row, camera_view());
            self.put(VIEWS, View::projection.index(), row, camera_projection());
            self.put(VIEWS, View::planes.index(), row, camera.planes);
            self.put(VIEWS, View::geometry_targets.index(), row, camera.targets);
            self.put(VIEWS, View::near.index(), row, 0.1f32);
            self.put(VIEWS, View::far.index(), row, FAR);
            use render_abi::tables::pass_kind;
            use render_abi::Pass;
            self.put(PASSES, Pass::kind.index(), row, pass_kind::GEOMETRY);
            self.put(PASSES, Pass::which.index(), row, 0u8);
            self.put(PASSES, Pass::flags.index(), row, 0u16);
            self.put(PASSES, Pass::view.index(), row, row as u16);
            self.put(PASSES, Pass::layer_mask_lo.index(), row, u16::MAX);
            self.put(PASSES, Pass::layer_mask_hi.index(), row, u16::MAX);
        }
    }

    fn light_write<T>(&mut self, row: usize, column: usize, value: T) {
        let log_rows = self.host.capacities.log_rows;
        common::write(
            &mut self.host.core,
            LIGHTS,
            column,
            row,
            value,
            ALL,
            log_rows,
        );
    }

    fn light(&mut self) -> usize {
        let handle = render_core::scene::try_alloc(&mut self.host.core.scene, LIGHTS);
        assert_ne!(handle, 0);
        common::row(handle)
    }

    /// Whether light row `row` casts shadows (a spot or point light, as `lightRows.ts` writes it).
    fn light_casts(&mut self, row: u32, casts: bool) {
        let mut flags = light_flags::LIVE | light_flags::ENABLED;
        if casts {
            flags |= light_flags::CASTS_SHADOWS;
        }
        self.light_write(row as usize, Light::flags.index(), flags);
    }

    /// A spot light at `at` pointing down, its whole cone 1.2 radians, 30 m of range, that casts shadows: its row.
    fn spot(&mut self, at: [f32; 3]) -> u32 {
        let row = self.light();
        self.light_write(row, Light::kind.index(), light_kind::SPOT);
        self.light_write(
            row,
            Light::position_range.index(),
            [at[0], at[1], at[2], 30.0],
        );
        self.light_write(row, Light::direction.index(), [0.0f32, -1.0, 0.0, 0.0]);
        self.light_write(row, Light::spot_angles.index(), [1.2f32, 1.0]);
        self.light_write(row, Light::shadow_filter.index(), shadow_filter::PCF);
        self.light_write(
            row,
            Light::shadow_params.index(),
            [0.00005f32, 0.01, 0.0, 0.0],
        );
        self.light_casts(row as u32, true);
        row as u32
    }

    /// A point light at `at`, 20 m of range, that casts shadows: its row.
    fn point(&mut self, at: [f32; 3]) -> u32 {
        let row = self.light();
        self.light_write(row, Light::kind.index(), light_kind::POINT);
        self.light_write(
            row,
            Light::position_range.index(),
            [at[0], at[1], at[2], 20.0],
        );
        self.light_write(row, Light::shadow_filter.index(), shadow_filter::PCF);
        self.light_write(
            row,
            Light::shadow_params.index(),
            [0.00005f32, 0.01, 0.0, 0.0],
        );
        self.light_casts(row as u32, true);
        row as u32
    }

    /// Asks for a map size of its own for light row `row`, `1 << log2` (`Light.shadow_size_log2`, 0 the tier's): its row.
    fn sized(&mut self, row: u32, log2: u8) -> u32 {
        self.light_write(row as usize, Light::shadow_size_log2.index(), log2);
        row
    }

    /// A directional light that casts cascaded shadows: its row.
    fn sun(&mut self) -> u32 {
        let row = self.light();
        let flags = light_flags::LIVE
            | light_flags::ENABLED
            | light_flags::CASTS_SHADOWS
            | light_flags::CASCADED
            | light_flags::MAIN;
        self.light_write(row, Light::flags.index(), flags);
        self.light_write(row, Light::kind.index(), light_kind::DIRECTIONAL);
        self.light_write(row, Light::direction.index(), [0.3f32, -1.0, 0.2, 0.0]);
        self.light_write(row, Light::shadow_filter.index(), shadow_filter::PCF);
        self.light_write(
            row,
            Light::shadow_params.index(),
            [0.001f32, 0.02, 0.3, 100.0],
        );
        row as u32
    }

    fn opaque(&mut self) -> u32 {
        self.host
            .material(material_surface::OPAQUE, material_flags::CASTS)
    }

    /// A casting cube of `material`, `size` metres wide at `at`.
    fn caster(&mut self, material: u32, at: [f32; 3], size: f32) -> u32 {
        let mesh = self.host.cube(&mut self.device);
        let batch = self.host.batch(mesh, material);
        let drawable = self.host.drawable(batch, cube_at(at, size));
        self.casts(drawable, true);
        drawable
    }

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

    fn end(&mut self) -> render_null::DrawLog {
        self.host.plan();
        let status = frame::execute_frame(&mut self.host.core, &mut self.device, self.surface);
        assert_eq!(status, Status::Ok);
        self.device.inner.take_log()
    }

    fn frame(&mut self) -> render_null::DrawLog {
        self.begin();
        self.end()
    }

    /// Ends the frame begun and runs frames until the local maps are kept (the layouts, then the keys, then the draws;
    /// a face drawn without some caster is drawn again the next frame, a face with nothing to draw is kept): the log
    /// of the first frame that drew them (every map and face, cleared; its number is `drawn`) and of the last (each
    /// face with all its casters drawn last then). The frame after it, which drew nothing, has run.
    fn settle(&mut self) -> (render_null::DrawLog, render_null::DrawLog) {
        let mut log = self.end();
        let mut first = None;
        let mut last = None;
        for _ in 0..PATIENCE {
            if !ours(&log).is_empty() {
                if first.is_none() {
                    self.drawn = self.number;
                    first = Some(log);
                } else {
                    last = Some(log);
                }
            } else if log.copies.is_empty() {
                if let Some(first) = first {
                    let last = last.unwrap_or_else(|| first.clone());
                    return (first, last);
                }
            }
            log = self.frame();
        }
        panic!("the local maps were not kept in {PATIENCE} frames");
    }

    /// A face's casters as the last frame that drew each face drew them: the instances of layer `layer` of `label`'s
    /// map in the latest of `logs` that drew it.
    fn last_drawn(
        logs: &(render_null::DrawLog, render_null::DrawLog),
        label: &str,
        layer: u32,
    ) -> u32 {
        for log in [&logs.1, &logs.0] {
            if let Some(pass) = labelled(log, label).into_iter().rev().find(|pass| {
                target(pass).1 == layer
            }) {
                return instances(pass);
            }
        }
        panic!("layer {layer} of {label} never drawn")
    }

    /// Cascade view row `row` as the plan wrote it this frame: (light, layer, flags).
    fn view_row(&mut self, row: usize) -> (u32, u8, u16) {
        let core = &mut self.host.core;
        (
            common::read(core, CASCADES, CascadeView::light.index(), row),
            common::read(core, CASCADES, CascadeView::layer.index(), row),
            common::read(core, CASCADES, CascadeView::flags.index(), row),
        )
    }

    fn array(&self, name: &str) -> Option<TextureId> {
        self.host.core.graph.texture(name).map(|t| t.texture)
    }
}

/// The local shadow pass's render passes in `log`.
fn ours(log: &render_null::DrawLog) -> Vec<&PassRecord> {
    log.passes
        .iter()
        .filter(|pass| pass.label == SPOT || pass.label == POINT)
        .collect()
}

fn labelled<'a>(log: &'a render_null::DrawLog, label: &str) -> Vec<&'a PassRecord> {
    log.passes
        .iter()
        .filter(|pass| pass.label == label)
        .collect()
}

/// The texture and layer a pass draws into (its depth target, all it has).
fn target(pass: &PassRecord) -> (TextureId, u32, u32) {
    let view = pass.depth_view.expect("a depth target");
    // a one-layer array's attachment is its whole view (0: every layer, the one)
    (view.texture, view.base_layer, view.layer_count.max(1))
}

fn tag(frame: u32, name: u32) -> u32 {
    (frame << 8) | (name & 0xFF)
}

fn instances(pass: &PassRecord) -> u32 {
    pass.draws.iter().map(|d| d.instance_count).sum()
}

/// The layers of `name`'s array that `log`'s clears of a new array cleared (`localShadows/clear/<target>`).
fn cleared(log: &render_null::DrawLog, kind: &str) -> Vec<u32> {
    labelled(log, &format!("localShadows/clear/{kind}"))
        .iter()
        .map(|pass| {
            assert_eq!(pass.depth_load, Some(DepthLoad::Clear(1.0)));
            target(pass).1
        })
        .collect()
}

#[test]
fn a_frame_whose_faces_exceed_the_graphs_room_clears_every_layer_it_does_not_draw() {
    // a layer never drawn reads as lit (task C18): a spot, 42 point lights (as many as the array holds)
    // and a spot want more rows on their arrays' first frame than the graph's 256 passes hold (whole faces in row
    // order, as many as fit: the last spot's map and the last point faces are left out); every layer the frame does
    // not draw is cleared to the far depth, and the plan draws it
    // on a later frame
    let mut scene = Scene::with(|c| {
        c.lights = 64;
        c.passes = 400;
        c.cascades = 320;
        c.instances = 2048;
        c.ranges = 2048;
    });
    scene.spot(SPOT_AT);
    for i in 0..42 {
        scene.point([i as f32 * 0.5, 3.0, 0.0]);
    }
    scene.spot([5.0, 10.0, 0.0]);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    let log = scene.end();
    let points = scene.array(POINT_MAP).expect("the point array");
    let spots = scene.array(SPOT_MAP).expect("the spot array");
    let drawn = |label: &str| -> Vec<u32> {
        labelled(&log, label)
            .iter()
            .map(|pass| {
                assert_eq!(target(pass).0, if label == SPOT { spots } else { points });
                target(pass).1
            })
            .collect()
    };
    let (point_drawn, spot_drawn) = (drawn(POINT), drawn(SPOT));
    assert!(
        point_drawn.len() + spot_drawn.len() < 254,
        "the graph had no room for every face"
    );
    for (mut layers, done, count) in [
        (cleared(&log, "point"), &point_drawn, 252u32),
        (cleared(&log, "spot"), &spot_drawn, 2),
    ] {
        layers.extend(done);
        layers.sort_unstable();
        assert_eq!(
            layers,
            (0..count).collect::<Vec<u32>>(),
            "each layer drawn or cleared, once"
        );
    }
    assert!(!cleared(&log, "point").is_empty(), "some face cleared");
    assert_eq!(cleared(&log, "spot"), [1], "the last spot's map cleared");
    // nothing is cleared on a later frame of the same arrays, and the faces left out are drawn
    let mut later = point_drawn.clone();
    let mut later_spots = spot_drawn.clone();
    for _ in 0..PATIENCE {
        let log = scene.frame();
        assert!(cleared(&log, "point").is_empty() && cleared(&log, "spot").is_empty());
        later.extend(labelled(&log, POINT).iter().map(|pass| target(pass).1));
        later_spots.extend(labelled(&log, SPOT).iter().map(|pass| target(pass).1));
    }
    for layer in 0..252 {
        assert!(later.contains(&layer), "face {layer} drawn");
    }
    assert!(later_spots.contains(&1), "the last spot's map drawn");
}

#[test]
fn a_spot_light_draws_its_map_into_one_layer_depth_only_cleared_and_timed() {
    let mut scene = Scene::new();
    let spot = scene.spot(SPOT_AT);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    let (log, last) = scene.settle();
    let passes = labelled(&log, SPOT);
    assert_eq!(passes.len(), 1, "one render pass, the spot light's map");
    let pass = passes[0];
    let (texture, layer, layers) = target(pass);
    assert_eq!((layer, layers), (0, 1));
    let made = scene.device.inner.texture(texture).unwrap();
    assert_eq!(
        (made.width, made.height, made.depth_or_layers, made.format),
        (512, 512, 1, TextureFormat::Depth32Float),
        "half the tier's 1,024 (`localShadowMapSize`), a layer the frame's one spot light"
    );
    assert_eq!(scene.array(SPOT_MAP), Some(texture));
    assert!(
        pass.color.is_empty(),
        "PCF turns colour writes off: depth only"
    );
    assert_eq!(pass.depth_load, Some(DepthLoad::Clear(1.0)));
    assert_eq!(pass.depth_store, Some(true));
    assert_eq!(
        pass.timestamp,
        Some(tag(scene.drawn, pass_name::SHADOW_FIRST))
    );
    // drawn again with the cube once its pipeline is ready
    let pass = labelled(&last, SPOT)[0];
    assert_eq!(pass.draws.len(), 1, "the cube, once");
    let drawn = &pass.draws[0];
    assert_eq!((drawn.first, drawn.count, drawn.instance_count), (0, 36, 1));
    let pipeline = scene.device.inner.pipeline(drawn.pipeline).unwrap();
    assert_eq!(pipeline.vertex_entry, "vertex_all");
    assert_eq!(
        pipeline.fragment_entry, None,
        "a solid caster has no fragment stage"
    );
    assert_eq!(pipeline.color_targets, 0);
    // drawn upside down (the plan's `FLIP_Y`, Babylon's on WebGPU): the winding turns; back faces culled
    assert_eq!(
        (pipeline.cull, pipeline.front_face),
        (CullMode::Back, FrontFace::Cw)
    );
    let depth = pipeline.depth.unwrap();
    assert_eq!(depth.format, TextureFormat::Depth32Float);
    assert_eq!(
        (depth.bias, depth.bias_slope_scale),
        (0, 0.0),
        "the bias is the shader's"
    );
    // the plan's row for it
    let (light, layer, flags) = scene.view_row(0);
    assert_eq!((light, layer), (spot, 0));
    assert_ne!(flags & cascade_flags::LOCAL_SPOT, 0);
    assert_ne!(flags & cascade_flags::FLIP_Y, 0);

    // kept: the next frame draws and copies nothing, and keeps the array
    let log = scene.frame();
    assert!(ours(&log).is_empty() && log.copies.is_empty());
    assert_eq!(scene.array(SPOT_MAP), Some(texture));
    assert_eq!(scene.host.core.graph.culled_count(), 0);
}

#[test]
fn a_spot_map_draws_only_the_casters_inside_its_cone_and_range() {
    let mut scene = Scene::new();
    scene.spot(SPOT_AT);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    // beside the cone (60 m out at the cube's height), and below the range (30 m down the cone's axis)
    scene.caster(material, [60.0, 0.0, 0.0], 2.0);
    scene.caster(material, [0.0, -40.0, 0.0], 2.0);
    let logs = scene.settle();
    assert_eq!(labelled(&logs.1, SPOT).len(), 1);
    assert_eq!(
        Scene::last_drawn(&logs, SPOT, 0),
        1,
        "the cube under the light alone"
    );
}

#[test]
fn a_point_light_draws_its_six_faces_in_the_rows_order_into_their_layers() {
    let mut scene = Scene::new();
    let point = scene.point(POINT_AT);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    let logs = scene.settle();
    let passes = labelled(&logs.0, POINT);
    assert_eq!(passes.len(), 6, "a render pass a face");
    let texture = target(passes[0]).0;
    let made = scene.device.inner.texture(texture).unwrap();
    assert_eq!(
        (made.width, made.height, made.depth_or_layers, made.format),
        (256, 256, 6, TextureFormat::Depth32Float),
        "a quarter of the tier's 1,024; six layers a point light; the depth a spot map holds"
    );
    for (face, pass) in passes.iter().enumerate() {
        assert_eq!(target(pass), (texture, face as u32, 1), "face {face}");
        assert!(pass.color.is_empty(), "depth only");
        assert_eq!(pass.depth_load, Some(DepthLoad::Clear(1.0)));
        assert_eq!(pass.depth_store, Some(true));
        assert_eq!(
            pass.timestamp,
            Some(tag(scene.drawn, pass_name::SHADOW_FIRST))
        );
        // the plan's rows: face `face` of the light, in the order of a cube's layers, upright
        let (light, layer, flags) = scene.view_row(face);
        assert_eq!((light, layer as usize), (point, face));
        assert_ne!(flags & cascade_flags::LOCAL_POINT, 0);
        assert_eq!(flags & cascade_flags::FLIP_Y, 0);
    }
    // the cube below the light is in the -Y face alone (face 3: +X, -X, +Y, -Y, +Z, -Z)
    let drawn: Vec<u32> = (0..6)
        .map(|face| Scene::last_drawn(&logs, POINT, face))
        .collect();
    assert_eq!(drawn, vec![0, 0, 0, 1, 0, 0]);
    let face = labelled(&logs.1, POINT)
        .into_iter()
        .find(|pass| target(pass).1 == 3)
        .unwrap();
    let pipeline = scene.device.inner.pipeline(face.draws[0].pipeline).unwrap();
    assert_eq!(pipeline.fragment_entry, None, "a solid caster has no fragment stage");
    assert_eq!(pipeline.color_targets, 0);
    assert_eq!(
        (pipeline.cull, pipeline.front_face),
        (CullMode::Back, FrontFace::Ccw)
    );
    assert_eq!(pipeline.layouts.len(), 3);

    let log = scene.frame();
    assert!(ours(&log).is_empty() && log.copies.is_empty(), "kept");
    assert_eq!(scene.array(POINT_MAP), Some(texture));
}

#[test]
fn two_spots_and_a_point_beside_a_sun_take_their_layers_and_their_names_by_light_row() {
    let mut scene = Scene::new();
    let first = scene.spot([-2.0, 10.0, 0.0]);
    scene.sun();
    let point = scene.point(POINT_AT);
    let second = scene.spot([2.0, 10.0, 0.0]);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    let (log, _) = scene.settle();
    let spots = labelled(&log, SPOT);
    let points = labelled(&log, POINT);
    assert_eq!((spots.len(), points.len()), (2, 6));
    // light rows in order: the first spot (name 16), the sun (17), the point light (18), the second spot (19)
    let name = |place| Some(tag(scene.drawn, pass_name::SHADOW_FIRST + place));
    let spot_texture = target(spots[0]).0;
    assert_eq!(target(spots[0]), (spot_texture, 0, 1));
    assert_eq!(target(spots[1]), (spot_texture, 1, 1));
    assert_eq!(spots[0].timestamp, name(0));
    assert_eq!(spots[1].timestamp, name(3));
    assert_eq!(
        scene
            .device
            .inner
            .texture(spot_texture)
            .unwrap()
            .depth_or_layers,
        2,
        "a layer a spot light"
    );
    for (face, pass) in points.iter().enumerate() {
        assert_eq!(target(pass).1, face as u32);
        assert_eq!(pass.timestamp, name(2));
    }
    // the rows' lights: the cascade first, then the local lights in light row order
    let lights: Vec<u32> = (1..9).map(|row| scene.view_row(row).0).collect();
    let mut want = vec![first];
    want.extend([point; 6]);
    want.push(second);
    assert_eq!(lights, want);
    // in the frame's order: the cascade pass's, then the local maps' in row order
    let order: Vec<&str> = log
        .passes
        .iter()
        .filter(|p| p.label.contains("casters"))
        .map(|p| p.label.as_str())
        .collect();
    assert_eq!(order[0], "shadows/casters/cascades");
    assert_eq!(order[1], SPOT);
    assert_eq!(&order[2..8], &[POINT; 6]);
    assert_eq!(order[8], SPOT);
}

#[test]
fn a_face_drawn_before_its_casters_pipelines_are_ready_is_drawn_again_until_they_are() {
    let mut scene = Scene::new();
    scene.point(POINT_AT);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    // the first frame makes the layouts (no key yet), the next asks for the keys: the -Y face is drawn without its
    // cube, and drawn again each frame until the cube is in it
    let mut log = scene.end();
    let mut frames = vec![];
    for _ in 0..PATIENCE {
        let face = labelled(&log, POINT)
            .iter()
            .find(|pass| target(pass).1 == 3)
            .map(|pass| instances(pass));
        frames.push(face);
        if face == Some(1) {
            break;
        }
        log = scene.frame();
    }
    assert_eq!(
        frames.first(),
        Some(&Some(0)),
        "drawn on the first frame, without the cube"
    );
    assert_eq!(
        frames.last(),
        Some(&Some(1)),
        "drawn with it in the end: {frames:?}"
    );
    assert!(
        frames.iter().all(|f| f.is_some()),
        "drawn every frame until then: {frames:?}"
    );
    let log = scene.frame();
    assert!(ours(&log).is_empty(), "then kept");
}

#[test]
fn a_mover_redraws_only_the_face_it_touches_and_moves_on_over_its_restored_layer() {
    let mut scene = Scene::new();
    // a light beside it, far off, whose faces (layers 0 to 5) stay kept throughout; the light's own are 6 to 11
    scene.point([0.0, 3.0, 60.0]);
    scene.point(POINT_AT);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    // beside the light on +X: face 0 alone
    let mover = scene.caster(material, [6.0, 3.0, 0.0], 2.0);
    let settled = scene.settle();
    let map = scene.array(POINT_MAP).unwrap();
    let still = labelled(&settled.1, POINT).last().unwrap().draws[0].pipeline;

    // it starts moving: face 0's still casters drawn again without it (none), the face saved, the mover drawn over it
    scene.begin();
    scene.place(mover, cube_at([6.5, 3.0, 0.0], 2.0));
    let log = scene.end();
    let passes = labelled(&log, POINT);
    let layers: Vec<u32> = passes.iter().map(|p| target(p).1).collect();
    assert_eq!(
        layers,
        vec![6, 6],
        "face 0 alone: a still pass and a moving pass"
    );
    assert_eq!(passes[0].depth_load, Some(DepthLoad::Clear(1.0)));
    assert_eq!(instances(passes[0]), 0, "no still caster on +X");
    assert_eq!(
        passes[1].depth_load,
        Some(DepthLoad::Load),
        "drawn over the still pass"
    );
    assert_eq!(log.copies.len(), 1, "face 0 saved");
    let save = log.copies[0].copy;
    assert_eq!(
        (
            save.source,
            save.source_layer,
            save.destination_layer,
            save.layers
        ),
        (map, 6, 6, 1)
    );
    let saved = save.destination;
    assert_eq!(scene.array(POINT_SAVED), Some(saved));
    let made = scene.device.inner.texture(saved).unwrap();
    assert_eq!(
        (made.width, made.depth_or_layers, made.format),
        (256, 12, TextureFormat::Depth32Float)
    );
    let first_point = log.passes.iter().position(|p| p.label == POINT).unwrap();
    assert_eq!(
        log.copies[0].passes,
        first_point + 1,
        "between the still pass and the moving one"
    );

    // it moves on: face 0 restored from its save, then the mover drawn over it
    scene.begin();
    scene.place(mover, cube_at([7.0, 3.0, 0.0], 2.0));
    let log = scene.end();
    let passes = labelled(&log, POINT);
    assert_eq!(passes.len(), 1, "the moving pass of face 0");
    assert_eq!(target(passes[0]), (map, 6, 1));
    assert_eq!(
        passes[0].depth_load,
        Some(DepthLoad::Load),
        "over the restore"
    );
    assert_eq!(passes[0].draws.len(), 1, "the mover alone");
    assert_eq!(log.copies.len(), 1);
    let restore = log.copies[0].copy;
    assert_eq!(
        (
            restore.source,
            restore.source_layer,
            restore.destination,
            restore.destination_layer
        ),
        (saved, 6, map, 6)
    );
    let at = log.passes.iter().position(|p| p.label == POINT).unwrap();
    assert_eq!(
        log.copies[0].passes, at,
        "recorded just before the moving pass"
    );
    // the restored depth is what the depth test keeps the nearer of: the mover's pipeline is a still caster's, tests
    // less-or-equal, writes depth, reads no cache layer and has no fragment stage to discard in
    let moving = passes[0].draws[0].pipeline;
    assert_eq!(moving, still);
    let pipeline = scene.device.inner.pipeline(moving).unwrap();
    assert_eq!(pipeline.layouts.len(), 3);
    assert_eq!((pipeline.color_targets, pipeline.fragment_entry.as_deref()), (0, None));
    let depth = pipeline.depth.unwrap();
    assert_eq!((depth.compare, depth.write), (CompareFunction::LessEqual, true));
}

/// Face `face`'s passes in `log`: (whether it loads, instances drawn), in the order recorded.
fn face_passes(log: &render_null::DrawLog, face: u32) -> Vec<(bool, u32)> {
    labelled(log, POINT)
        .into_iter()
        .filter(|pass| target(pass).1 == face)
        .map(|pass| (pass.depth_load == Some(DepthLoad::Load), instances(pass)))
        .collect()
}

#[test]
fn a_mover_is_in_its_face_from_the_frame_it_first_moves_until_it_stops_and_the_face_keeps_it() {
    let mut scene = Scene::new();
    scene.point(POINT_AT);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    // beside the light on +X: face 0 alone, settled before it moves
    let mover = scene.caster(material, [6.0, 3.0, 0.0], 2.0);
    scene.settle();

    // frames N, N + 1 and N + 2: it moves, and face 0's moving pass draws it each frame (the pass over the still
    // casters' layer has the mover's pipeline ready from its first frame, as Babylon's warm-up draws make its own)
    for (step, x) in [6.5f32, 7.0, 7.5].into_iter().enumerate() {
        scene.begin();
        scene.place(mover, cube_at([x, 3.0, 0.0], 2.0));
        let log = scene.end();
        let face = face_passes(&log, 0);
        assert_eq!(
            face.last(),
            Some(&(true, 1)),
            "frame N + {step}: the moving pass draws the mover over the still layer: {face:?}"
        );
        let draws: usize = labelled(&log, POINT)
            .iter()
            .filter(|pass| target(pass).1 == 0 && pass.depth_load == Some(DepthLoad::Load))
            .map(|pass| pass.draws.len())
            .sum();
        assert_eq!(draws, 1, "frame N + {step}: one draw, of the mover");
        let map = scene.array(POINT_MAP);
        assert!(labelled(&log, POINT)
            .iter()
            .all(|pass| Some(target(pass).0) == map));
    }

    // it stops: once its settle frames are over the face is drawn whole with it, then kept
    let mut last = None;
    for _ in 0..PATIENCE {
        let log = scene.frame();
        let face = face_passes(&log, 0);
        if face.is_empty() && log.copies.is_empty() {
            break;
        }
        last = Some(face);
    }
    assert_eq!(
        last,
        Some(vec![(false, 1)]),
        "the face's last draw: the still pass, the mover among its casters"
    );
    let log = scene.frame();
    assert!(ours(&log).is_empty(), "then kept");
}

// --- The worst frame (task C19 item 4) --------------------------------------------------------------------------

/// The cameras of the worst frame: the main one, then six over part of it, each with its own target set.
const WORST_CAMERAS: usize = 7;
const WORST_POINTS: usize = 8;
/// As many spots as the frame of movers everywhere still draws whole beside the rest; more defer to the next frames.
const WORST_SPOTS: usize = 32;

/// The frame's declared passes and their accesses (attachments, resolve targets, reads, storage and copy uses), and
/// the passes that run, from the graph's interface.
fn declared(scene: &Scene) -> (usize, usize, usize) {
    let graph = &scene.host.core.graph;
    let mut accesses = 0;
    let mut running = 0;
    for (pass, _) in graph.order() {
        let t = graph.targets(pass).expect("a running pass's targets");
        running += 1;
        accesses += t.colour.len()
            + usize::from(t.depth.is_some())
            + t.resolve.iter().filter(|view| !view.is_null()).count()
            + t.reads.len()
            + t.bound.len();
    }
    (usize::from(graph.mark()), running, accesses)
}

/// Ultra's shadows (4 cascaded suns of 4 cascades, 4 plain maps, `WORST_POINTS` point lights and `WORST_SPOTS` spots,
/// 4096 maps), seven cameras, a huge still caster every map holds and a huge one beside it that moves later, all from
/// the frame after `Scene::with`'s first.
fn worst() -> (Scene, u32) {
    let mut scene = Scene::with(|c| {
        c.lights = 64;
        c.views = 8;
        c.cascades = 128;
        c.passes = 512;
        c.instances = 1024;
        c.ranges = 1024;
        c.log_rows = 512;
    });
    scene.end();
    scene.tier = (4, 4);
    scene.map_log2 = 12;
    scene.host.views = (0..WORST_CAMERAS)
        .map(|k| {
            let at = 0.05 * k as f32;
            if k == 0 {
                ViewRow::camera([0.0, 0.0, 1.0, 1.0])
            } else {
                ViewRow::camera([at, at, 0.5, 0.5])
            }
        })
        .collect();
    scene.begin();
    for k in 0..8 {
        let row = scene.sun() as usize;
        let mut flags = light_flags::LIVE | light_flags::ENABLED | light_flags::CASTS_SHADOWS;
        if k < 4 {
            flags |= light_flags::CASCADED;
        }
        if k == 0 {
            flags |= light_flags::MAIN;
        }
        scene.light_write(row, Light::flags.index(), flags);
        let turn = k as f32 * 0.1;
        scene.light_write(row, Light::direction.index(), [0.3 + turn, -1.0, 0.2, 0.0]);
    }
    for k in 0..WORST_POINTS {
        scene.point([k as f32 * 3.0 - 12.0, 3.0, 5.0]);
    }
    for k in 0..WORST_SPOTS {
        scene.spot([(k % 8) as f32 * 3.0 - 12.0, 10.0, (k / 8) as f32 * 3.0]);
    }
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 400.0);
    let mover = scene.caster(material, [1.0, 0.0, 0.0], 300.0);
    (scene, mover)
}

#[test]
fn ultras_worst_frames_compile_with_every_layer_drawn_and_its_save_inside_the_graphs_room() {
    let (mut scene, mover) = worst();
    // the first frame: every cascade and plain layer, every point face and spot map drawn whole
    let log = scene.end();
    let (passes, running, accesses) = declared(&scene);
    eprintln!("first frame: {passes} passes declared, {running} run, {accesses} accesses");
    let cascades: Vec<u32> = labelled(&log, CASCADE)
        .iter()
        .map(|pass| pass.depth_view.unwrap().base_layer)
        .collect();
    assert_eq!(
        cascades,
        (0..20).collect::<Vec<u32>>(),
        "16 cascade layers, then 4 plain maps"
    );
    let points: Vec<u32> = labelled(&log, POINT)
        .iter()
        .map(|p| target(p).1)
        .collect();
    assert_eq!(points, (0..6 * WORST_POINTS as u32).collect::<Vec<u32>>());
    let spots: Vec<u32> = labelled(&log, SPOT)
        .iter()
        .map(|p| target(p).1)
        .collect();
    assert_eq!(spots, (0..WORST_SPOTS as u32).collect::<Vec<u32>>());
    assert!(passes <= render_core::graph::MAX_PASSES);
    assert!(accesses <= render_core::graph::MAX_ACCESSES);
    // what the scene's modules declared after the shadow passes: what the shadow passes leave them room for
    let scene_passes = scene
        .host
        .core
        .graph
        .order()
        .filter(|(_, name)| !name.starts_with("shadows") && !name.starts_with("localShadows"))
        .count();
    assert_eq!(
        scene_passes,
        4 + 3 * (WORST_CAMERAS - 1),
        "the passes after the shadows"
    );

    // keep everything, then the huge mover moves: every cascade layer and every point face is drawn still, saved and
    // drawn over with its mover, every spot map and plain map drawn whole, all in one frame
    for _ in 0..PATIENCE {
        if ours(&scene.frame()).is_empty() {
            break;
        }
    }
    scene.begin();
    scene.place(mover, cube_at([1.5, 0.0, 0.0], 300.0));
    let log = scene.end();
    let (passes, running, accesses) = declared(&scene);
    eprintln!("movers everywhere: {passes} passes declared, {running} run, {accesses} accesses");
    assert_eq!(
        log.copies.len(),
        16 + 6 * WORST_POINTS,
        "every cascade layer and point face saved"
    );
    let over = labelled(&log, POINT)
        .iter()
        .filter(|pass| pass.depth_load == Some(DepthLoad::Load))
        .count();
    assert_eq!(over, 6 * WORST_POINTS, "every face's mover drawn over it");
    assert_eq!(labelled(&log, SPOT).len(), WORST_SPOTS);
    assert_eq!(labelled(&log, CASCADE).len(), 16 * 2 + 4);
    assert!(passes <= render_core::graph::MAX_PASSES);
    assert!(accesses <= render_core::graph::MAX_ACCESSES);
}

#[test]
fn a_device_handed_over_unannounced_restores_no_face_from_its_new_saved_array_and_draws_it_again() {
    // `frame::execute_frame`: a device handed over without `device_attached` is read by the next plan, so this frame's
    // plan still restores face 0 and draws its mover over it, onto arrays the new device has just made
    let mut scene = Scene::new();
    scene.point(POINT_AT);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    let mover = scene.caster(material, [6.0, 3.0, 0.0], 2.0);
    scene.settle();
    for x in [6.5, 7.0] {
        scene.begin();
        scene.place(mover, cube_at([x, 3.0, 0.0], 2.0));
        scene.end();
    }
    scene.device = Watched::new();
    scene.surface = 0;
    scene.begin();
    scene.place(mover, cube_at([7.5, 3.0, 0.0], 2.0));
    let log = scene.end();
    let saved = scene.array(POINT_SAVED).unwrap();
    assert!(
        log.copies.iter().all(|copy| copy.copy.source != saved),
        "no restore from the new saved array: {:?}",
        log.copies
    );
    // forgotten: drawn whole again (the still casters cleared and drawn) the next frame, with the mover over it
    scene.begin();
    scene.place(mover, cube_at([8.0, 3.0, 0.0], 2.0));
    let face = face_passes(&scene.end(), 0);
    assert_eq!(
        face.first(),
        Some(&(false, 0)),
        "face 0 drawn again: {face:?}"
    );
}

#[test]
fn a_point_faces_mover_settles_after_the_settle_frames_never_doubled_as_babylons_local_maps() {
    // `localShadows.ts`: a caster is a mover of a local map while it moved within `SETTLE_FRAMES` map frames, a fixed
    // count; the cascades' rule doubles a settle time (a first move after first sight among them), the local maps' never
    let mut scene = Scene::new();
    scene.point(POINT_AT);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    let mover = scene.caster(material, [6.0, 3.0, 0.0], 2.0);
    scene.settle();
    scene.begin();
    scene.place(mover, cube_at([6.5, 3.0, 0.0], 2.0));
    let log = scene.end();
    assert_eq!(face_passes(&log, 0), vec![(false, 0), (true, 1)], "frame N");
    let mut frames = vec![];
    for _ in 1..2 * usize::from(SETTLE) + 1 {
        frames.push(face_passes(&scene.frame(), 0));
    }
    let mut want = vec![vec![(true, 1)]; usize::from(SETTLE) - 1];
    // settled `SETTLE` frames after its move: the face drawn whole with it, then kept
    want.push(vec![(false, 1)]);
    want.resize(2 * usize::from(SETTLE), vec![]);
    assert_eq!(frames, want, "frames N + 1 to N + {}", 2 * SETTLE);
}

#[test]
fn a_spot_map_draws_its_mover_from_the_frame_it_first_moves_and_keeps_it_once_it_stops() {
    let mut scene = Scene::new();
    scene.spot(SPOT_AT);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    let mover = scene.caster(material, [3.0, 0.0, 0.0], 2.0);
    scene.settle();

    // a spot map is never split: each frame the mover moves the map is drawn whole, the mover in it from frame N
    for (step, x) in [3.5f32, 4.0, 4.5].into_iter().enumerate() {
        scene.begin();
        scene.place(mover, cube_at([x, 0.0, 0.0], 2.0));
        let log = scene.end();
        let map: Vec<u32> = labelled(&log, SPOT).iter().map(|p| instances(p)).collect();
        assert_eq!(
            map,
            vec![2],
            "frame N + {step}: both casters, the mover too"
        );
        let texture = target(labelled(&log, SPOT)[0]).0;
        assert_eq!(scene.array(SPOT_MAP), Some(texture));
    }
    // Babylon's spot map keeps no still casters apart and has no movers: its key (each caster in reach, with its
    // matrix's version) is the same the frame after the last move, so it is kept from then, the mover still settling
    for frame in 1..2 * u32::from(SETTLE) + 2 {
        assert!(
            ours(&scene.frame()).is_empty(),
            "frame {frame} after its last move: kept"
        );
    }
}

// --- One array a kind (task D9s) --------------------------------------------------------------------------------------

/// The render passes of `label` in `log` timed under the light whose place among the frame's shadowed lights is
/// `place` (`pass_name::SHADOW_FIRST + place`), in frame `frame`.
fn of_light<'a>(
    log: &'a render_null::DrawLog,
    label: &str,
    frame: u32,
    place: usize,
) -> Vec<&'a PassRecord> {
    labelled(log, label)
        .into_iter()
        .filter(|pass| pass.timestamp == Some(tag(frame, pass_name::SHADOW_FIRST + place as u32)))
        .collect()
}

/// The error ring's reports of limited local lights (`passes/local_shadows.rs`, "Limits"): (`text_id`, light row), 1 a
/// light that asks for a size of its own, 2 a light left without a map.
fn limited(host: &mut Host) -> Vec<(u32, u32)> {
    errors(host)
        .into_iter()
        .filter(|error| error.code == Status::MemoryRefused as u16)
        .map(|error| (error.text_id, error.arg))
        .collect()
}

#[test]
fn every_light_of_a_kind_has_its_layers_of_one_array_at_the_tiers_size_and_one_that_asks_for_another_is_said() {
    let mut scene = Scene::with(|c| {
        c.lights = 16;
        c.cascades = 64;
        c.passes = 96;
    });
    // (a spot light, the size it asks for: 0 the tier's), in light row order
    let lights = [(true, 0), (false, 0), (true, 12), (false, 9), (false, 0), (true, 0)];
    let mut rows = vec![];
    for (at, &(spot, log2)) in lights.iter().enumerate() {
        let x = at as f32 * 2.0 - 9.0;
        let row = if spot {
            scene.spot([x, 10.0, 0.0])
        } else {
            scene.point([x, 3.0, 0.0])
        };
        rows.push(scene.sized(row, log2));
    }
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    let (log, _) = scene.settle();
    // a light's passes by their timing name: its place among the frame's shadowed lights, its row order here
    let mut taken = [0u32; 2];
    for (place, &(spot, _)) in lights.iter().enumerate() {
        let (label, kind, array, faces) = if spot {
            (SPOT, 0, SPOT_MAP, 1)
        } else {
            (POINT, 1, POINT_MAP, 6)
        };
        let passes = of_light(&log, label, scene.drawn, place);
        assert_eq!(passes.len(), faces, "light {place}: a pass a face");
        for (face, pass) in passes.iter().enumerate() {
            let layer = taken[kind] + face as u32;
            let texture = scene.array(array).expect(array);
            assert_eq!(target(pass), (texture, layer, 1), "light {place}: the next layers, in light row order");
        }
        taken[kind] += faces as u32;
    }
    for (array, width, layers) in [(SPOT_MAP, 512, 3), (POINT_MAP, 256, 18)] {
        let made = scene.device.inner.texture(scene.array(array).expect(array)).unwrap();
        assert_eq!((made.width, made.height, made.depth_or_layers), (width, width, layers), "{array}");
    }
    // the two that asked for a size of their own are said once each, by their rows
    let two = [(1, rows[2]), (1, rows[3])];
    assert_eq!(limited(&mut scene.host), two);
    let log = scene.frame();
    assert!(ours(&log).is_empty(), "then kept");
    scene.frame();
    assert_eq!(
        limited(&mut scene.host).len(),
        2,
        "said once, not a frame"
    );
    // the host's World went (V7): the next one's two are said again, once
    scene.host.core.frame.results.forget_said();
    scene.frame();
    scene.frame();
    assert_eq!(limited(&mut scene.host), [two, two].concat());
}

// --- The records the lit passes read the maps by (task D9s) -----------------------------------------------------------

/// The words of a record, `LocalMap` of `shaders/lighting/local_shadows.wgsl`.
const RECORD: usize = 20;

/// The lights' records as the frame's buffer holds them (`names::LIGHT_SHADOWS`).
fn records(scene: &Scene) -> Vec<[u32; RECORD]> {
    let buffer = scene.host.core.graph.buffer(names::LIGHT_SHADOWS).expect("the records");
    let written = scene.device.writes.iter().rev().find(|(to, _, _)| *to == buffer.id);
    let (_, offset, bytes) = written.expect("written whole");
    assert_eq!(*offset, 0);
    let words: Vec<u32> = bytes.chunks_exact(4).map(|w| u32::from_le_bytes(w.try_into().unwrap())).collect();
    words.chunks_exact(RECORD).map(|r| r.try_into().unwrap()).collect()
}

/// The writes of the records' buffer in `log`.
fn record_writes(scene: &Scene, log: &render_null::DrawLog) -> usize {
    let buffer = scene.host.core.graph.buffer(names::LIGHT_SHADOWS).expect("the records");
    log.writes.iter().filter(|write| write.buffer == buffer.id).count()
}

/// The lights of the reference harness's `localshadows3d`: `Bulb`, and a spot light where `Hard` is, that looks
/// straight down in none of the world's axes. The softness (each of PCF's kernels) and the filter are the caller's.
fn a_light_of_localshadows3d(scene: &mut Scene, spot: bool, filter: u8, softness: f32) -> u32 {
    let row = if spot { scene.spot([3.1, 3.8, 0.6]) } else { scene.point([-1.0, 1.6, 2.0]) };
    let at = row as usize;
    let (position, range) = if spot { ([3.1f32, 3.8, 0.6], 6.0f32) } else { ([-1.0, 1.6, 2.0], 5.5) };
    let [x, y, z] = position;
    scene.light_write(at, Light::position_range.index(), [x, y, z, range]);
    let direction = [0.05f32, -1.0, 0.1].map(|v| v / 1.0125f32.sqrt());
    scene.light_write(at, Light::direction.index(), [direction[0], direction[1], direction[2], 0.0]);
    let whole = 62f32.to_radians();
    scene.light_write(at, Light::spot_angles.index(), [whole, whole * 0.7]);
    scene.light_write(at, Light::shadow_filter.index(), filter);
    // the engine's defaults of the two biases (`Light.shadowBias`, `shadowNormalBias`)
    scene.light_write(at, Light::shadow_params.index(), [0.0005f32, 0.02, softness, 0.0]);
    scene.light_write(at, Light::source_size.index(), 0.12f32);
    row
}

/// The records and the matrices the maps are drawn with, for render-shader's `local_shadows.rs`: it runs the receiver's
/// WGSL on them against a ray cast through the same matrices (`kernel_cases/mod.rs` says how the file is written).
#[test]
fn the_records_of_localshadows3ds_lights_are_what_the_receivers_oracle_reads() {
    let mut out = kernel_cases::Vectors::new("local_shadows");
    for size in [256u32, 2048] {
        for (spot, name) in [(true, "spot"), (false, "point")] {
            for (kernel, filter, softness) in [
                ("pcf1", shadow_filter::PCF, 0.0),
                ("pcf3", shadow_filter::PCF, 0.3),
                ("pcf5", shadow_filter::PCF, 1.0),
                ("pcss", shadow_filter::PCSS, 0.3),
            ] {
                let mut scene = Scene::new();
                scene.end();
                // a spot map is half the tier's size, a point face a quarter
                scene.map_log2 = (size.ilog2() + if spot { 1 } else { 2 }) as u8;
                scene.tier_flags = tier_flags::SOFT_SHADOWS;
                scene.begin();
                // a light before it, so that the light's is not the first layer or cube
                if spot {
                    scene.spot([80.0, 10.0, 0.0]);
                } else {
                    scene.point([80.0, 3.0, 0.0]);
                }
                let light = a_light_of_localshadows3d(&mut scene, spot, filter, softness);
                scene.end();
                let made = scene.device.inner.texture(scene.array(if spot { SPOT_MAP } else { POINT_MAP }).unwrap());
                assert_eq!(made.unwrap().width, size);
                let faces = if spot { 1 } else { 6 };
                let mut matrices = vec![];
                for row in faces..2 * faces {
                    assert_eq!(scene.view_row(row).0, light);
                    let core = &mut scene.host.core;
                    let matrix: [f32; 16] = common::read(core, CASCADES, CascadeView::view_projection.index(), row);
                    matrices.extend(matrix.map(f32::to_bits));
                }
                let flip = scene.view_row(faces).2 & cascade_flags::FLIP_Y != 0;
                out.case(&format!("{name} {size} {kernel}"));
                out.bind("map", &[size, u32::from(flip)]);
                out.bind("matrices", &matrices);
                out.bind("light_shadows", &records(&scene)[..2].concat());
            }
        }
    }
    out.hold("local_shadows.txt");
}

#[test]
fn the_records_are_written_when_a_light_or_the_tier_changes_and_never_in_a_steady_frame() {
    let mut scene = Scene::new();
    let spot = scene.spot(SPOT_AT);
    let point = scene.point(POINT_AT);
    let material = scene.opaque();
    let cube = scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    let log = scene.end();
    assert_eq!(record_writes(&scene, &log), 1);
    let first = records(&scene);
    // (`place`: the layer of the spot lights' array, the cube of the point lights')
    assert_eq!((first.len(), first[0][3], first[1][3]), (2, 0, 0));

    // still frames, and one whose maps are drawn again: the records are the same, and are not written
    for step in 0..PATIENCE {
        scene.begin();
        if step > 6 {
            scene.place(cube, cube_at([0.1 * step as f32, 0.0, 0.0], 2.0));
        }
        let log = scene.end();
        assert_eq!(record_writes(&scene, &log), 0, "frame {step}");
    }
    assert_eq!(records(&scene), first);

    // a light's bias, its softness and its place are its record's alone; another light is another record
    for column in 0..3 {
        scene.begin();
        match column {
            0 => scene.light_write(spot as usize, Light::shadow_params.index(), [0.001f32, 0.01, 0.0, 0.0]),
            1 => scene.light_write(spot as usize, Light::shadow_params.index(), [0.001f32, 0.01, 1.0, 0.0]),
            _ => scene.light_write(spot as usize, Light::position_range.index(), [1.0f32, 10.0, 0.0, 25.0]),
        }
        let before = records(&scene);
        let log = scene.end();
        assert_eq!(record_writes(&scene, &log), 1, "column {column}");
        let after = records(&scene);
        assert_ne!(after[0], before[0], "column {column}");
        assert_eq!(after[1], before[1], "column {column}");
    }
    scene.begin();
    scene.light_casts(spot, false);
    let log = scene.end();
    assert_eq!(record_writes(&scene, &log), 1);
    assert_eq!(records(&scene)[0], first[1], "the point light's record is the first now");

    // the last light goes: no record is asked for
    scene.begin();
    scene.light_casts(point, false);
    scene.end();
    scene.frame();
    assert!(scene.host.core.graph.buffer(names::LIGHT_SHADOWS).is_none());
}

/// What the lit pass's lighting group binds at `binding`: a buffer's id, or a texture view's texture, dimension and
/// format.
fn bound_in_the_lit_pass(scene: &Scene, binding: u32) -> (u32, Option<(TextureViewDimension, TextureFormat)>) {
    let lit = scene.device.lit.last().expect("a colour pass");
    let group = lit.commands.iter().find_map(|command| match *command {
        PassCommand::SetBindGroup { index: 3, group, .. } => Some(group),
        _ => None,
    });
    let entries = scene.device.inner.bind_group(group.expect("the lighting group")).unwrap();
    match entries.iter().find(|entry| entry.binding == binding).expect("bound").resource {
        BindingResource::Buffer { buffer, .. } => (buffer.0, None),
        BindingResource::TextureView(view) => {
            let view = scene.device.inner.view(view).unwrap();
            let format = scene.device.inner.texture(view.texture).unwrap().format;
            (view.texture.0, Some((view.dimension, format)))
        }
        _ => panic!("binding {binding}"),
    }
}

#[test]
fn the_lit_pass_reads_the_frames_maps_and_records_and_the_stand_ins_without_them() {
    let mut scene = Scene::new();
    let lights = [scene.spot(SPOT_AT), scene.point(POINT_AT)];
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    scene.settle();
    scene.frame();
    let depth = |dimension| Some((dimension, TextureFormat::Depth32Float));
    let map = |scene: &Scene, name| scene.array(name).unwrap().0;
    let flat = (map(&scene, SPOT_MAP), depth(TextureViewDimension::D2Array));
    let cube = (map(&scene, POINT_MAP), depth(TextureViewDimension::CubeArray));
    assert_eq!(bound_in_the_lit_pass(&scene, bind::SPOT_SHADOWS), flat);
    assert_eq!(bound_in_the_lit_pass(&scene, bind::POINT_SHADOWS), cube);
    let held = scene.host.core.graph.buffer(names::LIGHT_SHADOWS).unwrap().id;
    assert_eq!(bound_in_the_lit_pass(&scene, bind::LIGHT_SHADOWS), (held.0, None));

    // no light casts: the frame has neither maps nor records
    scene.begin();
    for light in lights {
        scene.light_casts(light, false);
    }
    scene.end();
    scene.frame();
    for (binding, was) in [(bind::SPOT_SHADOWS, flat.0), (bind::POINT_SHADOWS, cube.0)] {
        let (texture, seen) = bound_in_the_lit_pass(&scene, binding);
        assert_ne!(texture, was);
        assert_eq!(seen.unwrap().1, TextureFormat::Depth16Unorm, "the stand-in");
    }
    assert_ne!(bound_in_the_lit_pass(&scene, bind::LIGHT_SHADOWS).0, held.0);
}

/// What the lit pass reads of each local light, in the lights' order: its row, and its map's record plus one.
fn maps_of_the_lights(scene: &Scene) -> Vec<(u32, u32)> {
    let buffer = scene.host.core.graph.buffer(names::LIGHT_RECORDS).expect("the lights");
    let mut held = vec![];
    for (_, offset, bytes) in scene.device.writes.iter().filter(|(to, _, _)| *to == buffer.id) {
        let end = *offset as usize + bytes.len();
        held.resize(end.max(held.len()), 0);
        held[*offset as usize..end].copy_from_slice(bytes);
    }
    let words: Vec<u32> = held.chunks_exact(4).map(|w| u32::from_le_bytes(w.try_into().unwrap())).collect();
    // (`LightRecord`: the row from bit 8 of word 15, the map in the lower half of word 18)
    words.chunks_exact(LIGHT_WORDS).map(|r| (r[15] >> 8, r[18] & 0xffff)).collect()
}

/// A light's record names its own map's record, one past it, whichever of the lights cast; 0 for one that casts none.
#[test]
fn each_local_light_names_its_own_map_and_one_that_casts_none_names_no_map() {
    let mut scene = Scene::new();
    let lights = [scene.spot(SPOT_AT), scene.point(POINT_AT), scene.spot(POINT_AT)];
    for light in lights {
        scene.light_write(light as usize, Light::layer_mask.index(), u32::MAX);
        scene.light_write(light as usize, Light::color.index(), [1.0f32; 4]);
        scene.light_write(light as usize, Light::intensity.index(), 1.0f32);
    }
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    scene.settle();
    assert_eq!(maps_of_the_lights(&scene), [(lights[0], 1), (lights[1], 2), (lights[2], 3)]);

    scene.begin();
    scene.light_casts(lights[1], false);
    scene.end();
    assert_eq!(maps_of_the_lights(&scene), [(lights[0], 1), (lights[1], 0), (lights[2], 2)]);
}

/// A light's biases are the receiver's: a Light that changes them draws no map again.
#[test]
fn a_change_of_a_lights_bias_draws_no_map_again() {
    let mut scene = Scene::new();
    let lights = [scene.spot(SPOT_AT), scene.point(POINT_AT)];
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    scene.settle();
    scene.begin();
    for light in lights {
        scene.light_write(light as usize, Light::shadow_params.index(), [0.002f32, 0.05, 0.0, 0.0]);
    }
    let log = scene.end();
    assert!(ours(&log).is_empty(), "every map kept");
    assert_eq!(record_writes(&scene, &log), 1);
}

/// Whether every pass and copy of `log` that touches a local map touches the six layers from `first` of the point
/// lights' arrays alone.
fn cube_alone(scene: &Scene, log: &render_null::DrawLog, first: u32) -> bool {
    let map = scene.array(POINT_MAP);
    let saved = scene.array(POINT_SAVED);
    let ours = first..first + 6;
    labelled(log, POINT)
        .iter()
        .all(|pass| Some(target(pass).0) == map && ours.contains(&target(pass).1))
        && labelled(log, SPOT).is_empty()
        && log.copies.iter().all(|copy| {
            let ends = [Some(copy.copy.source), Some(copy.copy.destination)];
            ends.contains(&map) && ends.contains(&saved) && ours.contains(&copy.copy.source_layer)
        })
}

/// Ends the frame begun (`begun`) or runs a new one, then runs frames until one draws and copies nothing; returns the
/// logs of the frames that did, the first first.
fn until_kept(scene: &mut Scene, begun: bool) -> Vec<render_null::DrawLog> {
    let mut logs = vec![];
    let mut log = if begun { scene.end() } else { scene.frame() };
    for _ in 0..PATIENCE {
        if ours(&log).is_empty() && log.copies.is_empty() {
            return logs;
        }
        logs.push(log);
        log = scene.frame();
    }
    panic!("not kept in {PATIENCE} frames");
}

#[test]
fn a_point_lights_cache_takes_the_same_steps_at_every_tier_beside_another_lights_cube() {
    // the cache sequence (the harness's steps, task C20): kept; a mover starts (the face's still casters drawn,
    // saved, the mover over them); it moves on (restored, the mover over); it stops (drawn whole, kept); a still caster
    // goes (its face drawn whole); the light moves (every face drawn whole). The same at every map size, and the cube
    // of the light before it, far off over a caster of its own, is never touched
    for (map_log2, size) in [(9, 256), (10, 256), (11, 512), (12, 1024)] {
        let mut scene = Scene::new();
        // (the first frame's settings are given: the size is the next one's)
        scene.end();
        scene.map_log2 = map_log2;
        scene.begin();
        let material = scene.opaque();
        scene.point([80.0, 3.0, 0.0]);
        scene.caster(material, [80.0, 0.0, 0.0], 2.0);
        let light = scene.point(POINT_AT);
        let still = scene.caster(material, [0.0, 0.0, 0.0], 2.0);
        let mover = scene.caster(material, [6.0, 3.0, 0.0], 2.0);
        scene.settle();
        let map = scene.array(POINT_MAP).unwrap();
        assert_eq!(
            scene.device.inner.texture(map).unwrap().width,
            size
        );

        // a mover starts: face 0's still pass, its save, the mover over it
        scene.begin();
        scene.place(mover, cube_at([6.5, 3.0, 0.0], 2.0));
        let log = scene.end();
        assert_eq!(face_passes(&log, 6), vec![(false, 0), (true, 1)], "size {size}");
        assert_eq!(log.copies.len(), 1, "size {size}: face 0 saved");
        assert_eq!(log.copies[0].copy.source, map);
        assert!(cube_alone(&scene, &log, 6), "size {size}");

        // it moves on: face 0 restored, the mover over it
        scene.begin();
        scene.place(mover, cube_at([7.0, 3.0, 0.0], 2.0));
        let log = scene.end();
        assert_eq!(face_passes(&log, 6), vec![(true, 1)], "size {size}");
        assert_eq!(log.copies.len(), 1, "size {size}: face 0 restored");
        assert_eq!(log.copies[0].copy.destination, map);
        assert!(cube_alone(&scene, &log, 6), "size {size}");

        // it stops: drawn whole with it once settled, then kept
        let logs = until_kept(&mut scene, false);
        assert_eq!(
            logs.last().map(|log| face_passes(log, 6)),
            Some(vec![(false, 1)]),
            "size {size}"
        );
        assert!(logs.iter().all(|log| cube_alone(&scene, log, 6)));

        // a still caster goes: its face (-Y, 3) drawn whole without it, then kept
        scene.begin();
        scene.casts(still, false);
        let logs = until_kept(&mut scene, true);
        let faces: Vec<u32> = logs
            .iter()
            .flat_map(|log| labelled(log, POINT).into_iter().map(|p| target(p).1))
            .collect();
        assert!(
            !faces.is_empty() && faces.iter().all(|&face| face == 9),
            "size {size}: face 3 alone: {faces:?}"
        );
        assert_eq!(face_passes(logs.last().unwrap(), 9), vec![(false, 0)]);
        assert!(logs.iter().all(|log| cube_alone(&scene, log, 6)));

        // the light moves: every face drawn whole on a clear, into the same array, then kept
        scene.begin();
        scene.light_write(
            light as usize,
            Light::position_range.index(),
            [0.0f32, 3.5, 0.0, 20.0],
        );
        let logs = until_kept(&mut scene, true);
        let mut faces: Vec<u32> = labelled(&logs[0], POINT)
            .iter()
            .filter(|pass| pass.depth_load == Some(DepthLoad::Clear(1.0)))
            .map(|pass| target(pass).1)
            .collect();
        faces.dedup();
        assert_eq!(faces, vec![6, 7, 8, 9, 10, 11], "size {size}");
        assert_eq!(scene.array(POINT_MAP), Some(map));
        assert!(logs.iter().all(|log| cube_alone(&scene, log, 6)));
    }
}

#[test]
fn a_spot_lights_map_takes_the_same_steps_at_every_tier_beside_another_lights_layer() {
    // a spot map keeps no still casters apart: drawn whole each frame a mover moves, kept once it stops, drawn whole
    // when a still caster goes and when the light moves; the same at every map size, the other light's untouched
    for (map_log2, size) in [(9, 256), (10, 512), (11, 1024), (12, 2048)] {
        let mut scene = Scene::new();
        scene.end();
        scene.map_log2 = map_log2;
        scene.begin();
        let material = scene.opaque();
        scene.spot([80.0, 10.0, 0.0]);
        scene.caster(material, [80.0, 0.0, 0.0], 2.0);
        let light = scene.spot(SPOT_AT);
        let still = scene.caster(material, [0.0, 0.0, 0.0], 2.0);
        let mover = scene.caster(material, [3.0, 0.0, 0.0], 2.0);
        scene.settle();
        let map = scene.array(SPOT_MAP).unwrap();
        assert_eq!(
            scene.device.inner.texture(map).unwrap().width,
            size
        );
        let alone = |log: &render_null::DrawLog| {
            log.copies.is_empty()
                && labelled(log, POINT).is_empty()
                && labelled(log, SPOT)
                    .iter()
                    .all(|pass| target(pass) == (map, 1, 1))
        };
        for x in [3.5f32, 4.0] {
            scene.begin();
            scene.place(mover, cube_at([x, 0.0, 0.0], 2.0));
            let log = scene.end();
            let drawn: Vec<u32> = labelled(&log, SPOT).iter().map(|p| instances(p)).collect();
            assert_eq!(drawn, vec![2], "size {size}: whole, the mover in it");
            assert!(alone(&log), "size {size}");
        }
        let logs = until_kept(&mut scene, false);
        assert!(logs.iter().all(|log| alone(log)), "size {size}");

        scene.begin();
        scene.casts(still, false);
        let logs = until_kept(&mut scene, true);
        assert_eq!(
            logs.last()
                .map(|log| labelled(log, SPOT).iter().map(|p| instances(p)).collect::<Vec<_>>()),
            Some(vec![1]),
            "size {size}: drawn whole without the still caster"
        );
        assert!(logs.iter().all(|log| alone(log)), "size {size}");

        scene.begin();
        scene.light_write(
            light as usize,
            Light::position_range.index(),
            [0.0f32, 11.0, 0.0, 30.0],
        );
        let logs = until_kept(&mut scene, true);
        assert_eq!(labelled(&logs[0], SPOT).len(), 1, "size {size}: drawn again");
        assert_eq!(
            labelled(&logs[0], SPOT)[0].depth_load,
            Some(DepthLoad::Clear(1.0))
        );
        assert!(logs.iter().all(|log| alone(log)), "size {size}");
    }
}

#[test]
fn a_light_past_the_last_layer_gets_no_map_is_never_kept_and_is_said_once() {
    // 42 point lights fill the array (256 layers): the 43rd has no map
    let mut scene = Scene::with(|c| {
        c.lights = 64;
        c.cascades = 320;
        c.passes = 400;
        c.instances = 2048;
        c.ranges = 2048;
    });
    let rows: Vec<u32> = (0..43)
        .map(|light| scene.point([light as f32 * 0.5 - 11.0, 3.0, 0.0]))
        .collect();
    let material = scene.opaque();
    scene.caster(material, [0.0, -1.0, 0.0], 60.0);
    let mut log = scene.end();
    let made = scene.device.inner.texture(scene.array(POINT_MAP).unwrap()).unwrap();
    assert_eq!(made.depth_or_layers, names::LOCAL_LAYERS - names::LOCAL_LAYERS % 6);
    for frame in 0..PATIENCE * 2 {
        assert!(
            of_light(&log, POINT, scene.number, 42).is_empty(),
            "frame {frame}: the 43rd light draws nothing"
        );
        // its six view rows (after the 42 lights' 252) are never kept as drawn
        for row in 252..258 {
            let (light, _, flags) = scene.view_row(row);
            assert_eq!(light, rows[42]);
            assert_eq!(flags & cascade_flags::CACHED, 0, "frame {frame}");
        }
        log = scene.frame();
    }
    assert!(
        faces_drawn(&log).is_empty(),
        "the others drawn and kept meanwhile"
    );
    assert_eq!(limited(&mut scene.host), vec![(2, rows[42])]);
}

#[test]
fn a_light_that_leaves_frees_its_layers_and_the_last_its_arrays() {
    let mut scene = Scene::new();
    let first = scene.point(POINT_AT);
    let second = scene.point([0.0, 3.0, 10.0]);
    let spot = scene.spot(SPOT_AT);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    let (log, _) = scene.settle();
    let map = target(labelled(&log, POINT)[0]).0;
    assert_eq!(scene.device.inner.texture(map).unwrap().depth_or_layers, 12);

    // the first stops casting: the second takes its place, the array remade with its six layers, every face drawn
    scene.begin();
    scene.light_casts(first, false);
    let log = scene.end();
    let passes = labelled(&log, POINT);
    assert_eq!(passes.len(), 6);
    let remade = target(passes[0]).0;
    assert_ne!(remade, map);
    assert_eq!(
        scene.device.inner.texture(remade).unwrap().depth_or_layers,
        6
    );
    assert_eq!(scene.view_row(0).0, second);

    // the rest go: no local view, no array
    scene.begin();
    scene.light_casts(second, false);
    scene.light_casts(spot, false);
    let log = scene.end();
    assert!(ours(&log).is_empty() && log.copies.is_empty());
    scene.frame();
    for name in [SPOT_MAP, POINT_MAP, POINT_SAVED] {
        assert!(scene.array(name).is_none(), "{name}");
    }
    assert!(scene
        .host
        .core
        .graph
        .order()
        .all(|(_, name)| name != "localShadows"));
}

#[test]
fn a_tier_change_remakes_the_arrays_at_the_new_sizes_and_draws_every_map() {
    let mut scene = Scene::new();
    scene.spot(SPOT_AT);
    scene.point(POINT_AT);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    scene.settle();
    let (spot, point) = (
        scene.array(SPOT_MAP).unwrap(),
        scene.array(POINT_MAP).unwrap(),
    );
    scene.map_log2 = 12;
    let log = scene.frame();
    assert_eq!(labelled(&log, SPOT).len(), 1);
    assert_eq!(
        labelled(&log, POINT).len(),
        6,
        "every face drawn on the new array"
    );
    let (spot_after, point_after) = (
        target(labelled(&log, SPOT)[0]).0,
        target(labelled(&log, POINT)[0]).0,
    );
    assert!(spot_after != spot && point_after != point);
    assert_eq!(scene.device.inner.texture(spot_after).unwrap().width, 2048);
    assert_eq!(scene.device.inner.texture(point_after).unwrap().width, 1024);
}

#[test]
fn a_new_device_draws_every_face_again_and_restores_nothing_it_never_held() {
    let mut scene = Scene::new();
    scene.point(POINT_AT);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    let mover = scene.caster(material, [6.0, 3.0, 0.0], 2.0);
    scene.settle();
    scene.begin();
    scene.place(mover, cube_at([6.5, 3.0, 0.0], 2.0));
    scene.end();
    scene.begin();
    scene.place(mover, cube_at([7.0, 3.0, 0.0], 2.0));
    let log = scene.end();
    assert_eq!(
        log.copies.len(),
        1,
        "face 0 restored each frame the mover moves"
    );

    scene.device = Watched::new();
    frame::device_attached(&mut scene.host.core, scene.device.epoch());
    scene.surface = 0;
    scene.begin();
    scene.place(mover, cube_at([7.5, 3.0, 0.0], 2.0));
    let log = scene.end();
    let map = scene.array(POINT_MAP).unwrap();
    assert!(
        log.copies.iter().all(|c| c.copy.source == map),
        "no restore from a cache layer the new device never had"
    );
    let cleared: Vec<u32> = labelled(&log, POINT)
        .iter()
        .filter(|p| p.depth_load == Some(DepthLoad::Clear(1.0)))
        .map(|p| target(p).1)
        .collect();
    assert_eq!(cleared, vec![0, 1, 2, 3, 4, 5], "every face drawn again");
}

#[test]
fn a_steady_frame_of_restores_and_movers_makes_nothing_and_allocates_nothing() {
    let mut scene = Scene::new();
    scene.spot(SPOT_AT);
    scene.point(POINT_AT);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    let mover = scene.caster(material, [6.0, 3.0, 0.0], 2.0);
    scene.settle();
    let mut pipelines = None;
    for step in 0..5 {
        scene.begin();
        scene.place(
            mover,
            cube_at([6.0 + 0.1 * (step + 1) as f32, 3.0, 0.0], 2.0),
        );
        scene.host.plan();
        let (core, device, surface) = (&mut scene.host.core, &mut scene.device, scene.surface);
        let before = ALLOCATIONS.with(Cell::get);
        let status = frame::execute_frame(core, device, surface);
        let made = ALLOCATIONS.with(Cell::get) - before;
        assert_eq!(status, Status::Ok);
        let log = scene.device.inner.take_log();
        if step < 2 {
            // the first frames of the mover: its save, then its moving pipeline's first draw
            continue;
        }
        assert_eq!(made, 0, "allocations in frame {step} of the mover");
        let passes = labelled(&log, POINT);
        assert_eq!(passes.len(), 1, "face 0's moving pass");
        assert_eq!(log.copies.len(), 1, "face 0's restore");
        assert_eq!(passes[0].draws.len(), 1);
        let seen = passes[0].draws[0].pipeline;
        assert_eq!(*pipelines.get_or_insert(seen), seen);
        assert_eq!(log.made_of(MadeKind::Pipeline).count(), 0);
        assert_eq!(log.made_of(MadeKind::BindGroup).count(), 0);
        assert_eq!(log.made_of(MadeKind::Buffer).count(), 0);
        assert_eq!(log.made_of(MadeKind::Texture).count(), 0);
    }
}

// --- A lost device replaced under the shadow passes ------------------------------------------------------------------
//
// The cascade and local shadow passes make their layouts in `execute`, after the pipeline manager is serviced, so in
// the frame a new device is first drawn on their `setup` still asks for the keys of the generation made on the device
// before. Those keys must never be described with the dead layouts on the new device (the null device refuses a
// layout it did not make, as a real one does, and the manager then posts an error and counts a failure).

/// The cascade pass's render passes.
const CASCADE: &str = "shadows/casters/cascades";

/// The errors the core has posted since it was made (the error ring is never acknowledged here).
fn errors(host: &mut Host) -> Vec<render_abi::Error> {
    use render_abi::{RingHeader, WireRecord};
    let ring = render_core::results::errors_ptr(&mut host.core.frame.results);
    assert!(!ring.is_null());
    // SAFETY: a ring starts with its header record, and its data follows `RING_DATA` bytes after the header.
    let header = unsafe { std::slice::from_raw_parts(ring, RingHeader::STRIDE as usize) };
    let header = RingHeader::decode(header).unwrap();
    assert_eq!(header.lost, 0);
    let bytes = (header.head - header.tail) as usize;
    // SAFETY: as above; the ring holds `bytes` from its tail, which is 0 (nothing was acknowledged).
    let data = unsafe {
        std::slice::from_raw_parts(ring.add(render_core::results::RING_DATA as usize), bytes)
    };
    data.chunks(render_abi::Error::STRIDE as usize)
        .map(|record| render_abi::Error::decode(record).unwrap())
        .collect()
}

/// The pipeline manager's failed count.
fn failed(host: &Host) -> u32 {
    host.core.pipeline.pipelines.stats()[2]
}

/// Sends the cube mesh `mesh`'s bytes again and commits them on the scene's device, as the host does on a new device.
fn commit_again(scene: &mut Scene, mesh: u32) {
    let (vertices, indices) = gbuffer_host::cube();
    let vertex_bytes = vertices.len() * 4;
    let room = passes::mesh_alloc(
        &mut scene.host.core.passes,
        mesh,
        vertex_bytes as u32,
        (indices.len() * 4) as u32,
        u32::from(render_abi::tables::mesh_vertex_layout::POSITION_NORMAL_UV),
    );
    assert!(!room.is_null());
    // SAFETY: the core made room for the vertex bytes and, from the next 4-byte boundary, the index bytes.
    unsafe {
        let at = room.cast::<f32>();
        for (i, &value) in vertices.iter().enumerate() {
            at.add(i).write(value);
        }
        let at = room.add(vertex_bytes.next_multiple_of(4)).cast::<u32>();
        for (i, &index) in indices.iter().enumerate() {
            at.add(i).write(index);
        }
    }
    let core = &mut scene.host.core;
    passes::mesh_commit(&mut core.passes, &mut core.frame.results, &mut scene.device, mesh);
}

/// A scene with a casting sun, a casting spot light and a casting point light over one casting cube (its mesh shared
/// by nothing else), drawn until the cascade, the spot map and the point light's -Y face have drawn the cube. Answers
/// the cube's mesh and the frame, counted from 1, by which they all had.
fn every_light_casting(scene: &mut Scene) -> (u32, u32) {
    scene.sun();
    scene.spot(SPOT_AT);
    scene.point(POINT_AT);
    let material = scene.opaque();
    let mesh = scene.host.cube(&mut scene.device);
    let batch = scene.host.batch(mesh, material);
    let drawable = scene.host.drawable(batch, cube_at([0.0, 0.0, 0.0], 2.0));
    scene.casts(drawable, true);
    let mut log = scene.end();
    let mut seen = [false; 3];
    for number in 1..=PATIENCE as u32 {
        if maps_drawing_the_cube(&log, &mut seen) {
            return (mesh, number);
        }
        log = scene.frame();
    }
    panic!("the shadow maps never drew the cube: {seen:?}");
}

/// Marks in `seen` the maps `log` has drawing the cube (the cascade, the spot map, the point light's -Y face; each is
/// kept once drawn whole, so they need not draw it in one frame): whether every one has since `seen` was cleared.
fn maps_drawing_the_cube(log: &render_null::DrawLog, seen: &mut [bool; 3]) -> bool {
    seen[0] |= labelled(log, CASCADE)
        .iter()
        .any(|pass| instances(pass) == 1);
    seen[1] |= labelled(log, SPOT).iter().any(|pass| instances(pass) == 1);
    seen[2] |= labelled(log, POINT)
        .iter()
        .any(|pass| target(pass).1 == 3 && instances(pass) == 1);
    seen.iter().all(|&drawn| drawn)
}

/// Puts a new device under the scene (the present surface was the old device's: none on the new one).
fn replace_device(scene: &mut Scene) {
    scene.device = Watched::new();
    frame::device_attached(&mut scene.host.core, scene.device.epoch());
    scene.surface = 0;
}

/// Draws on the scene's new device from its first frame (the mesh's bytes sent again in that frame), until every map
/// has drawn the cube again: the frame, counted from 1 on this device, by which they all had.
fn recover(scene: &mut Scene, mesh: u32) -> u32 {
    let mut seen = [false; 3];
    for number in 1..=PATIENCE as u32 {
        scene.begin();
        if number == 1 {
            commit_again(scene, mesh);
        }
        let log = scene.end();
        if maps_drawing_the_cube(&log, &mut seen) {
            return number;
        }
    }
    panic!("the shadow maps did not draw again on the new device: {seen:?}");
}

#[test]
fn on_a_replaced_device_the_shadow_passes_describe_no_key_of_the_dead_generation_and_draw_again() {
    let mut scene = Scene::new();
    let (mesh, first) = every_light_casting(&mut scene);
    assert_eq!(errors(&mut scene.host), []);

    replace_device(&mut scene);
    let frames = recover(&mut scene, mesh);
    assert_eq!(
        errors(&mut scene.host),
        [],
        "no key of the dead generation was described with its layouts"
    );
    assert_eq!(failed(&scene.host), 0);
    // as on the first device: the first frame makes the layouts, the next asks for the new generation's keys, then
    // every map draws with them
    assert_eq!(frames, first);
}

#[test]
fn two_losses_in_a_row_under_the_shadow_passes_post_nothing_and_the_last_device_draws() {
    let mut scene = Scene::new();
    let (mesh, first) = every_light_casting(&mut scene);

    // the second device draws one frame (its layouts made, nothing ready) and is lost
    replace_device(&mut scene);
    scene.begin();
    commit_again(&mut scene, mesh);
    scene.end();

    replace_device(&mut scene);
    let frames = recover(&mut scene, mesh);
    assert_eq!(errors(&mut scene.host), []);
    assert_eq!(failed(&scene.host), 0);
    assert_eq!(frames, first);
}

/// The correctness review's C13, `fade_warm.rs`' twin for the casters: while a casting batch crossfades, the shadow
/// passes ask for the key without the fade beside the fading one (a point face's with the movers' over it), so the
/// frame the batch stops fading its shadow is drawn in every map.
#[test]
fn the_frame_a_fading_caster_stops_fading_every_map_draws_it_with_a_pipeline_made_while_it_faded() {
    use render_abi::{tables::batch_flags, Batch};
    let mut scene = Scene::new();
    scene.sun();
    scene.spot(SPOT_AT);
    scene.point(POINT_AT);
    let material = scene.opaque();
    let mesh = scene.host.cube(&mut scene.device);
    let batch = scene.host.batch(mesh, material);
    let fades = |scene: &mut Scene, flags: u16| {
        let log_rows = scene.host.capacities.log_rows;
        common::write(
            &mut scene.host.core,
            gbuffer_host::BATCH,
            Batch::flags.index(),
            common::row(batch),
            flags,
            1,
            log_rows,
        );
    };
    fades(&mut scene, batch_flags::LIVE | batch_flags::FADE);
    let drawable = scene.host.drawable(batch, cube_at([0.0; 3], 2.0));
    scene.casts(drawable, true);
    let mut seen = [false; 3];
    let mut log = scene.end();
    for _ in 0..PATIENCE {
        maps_drawing_the_cube(&log, &mut seen);
        log = scene.frame();
    }
    assert_eq!(seen, [true; 3], "every map draws the fading cube");
    let [pending, ready, failed] = *scene.host.core.pipeline.pipelines.stats();
    assert_eq!((pending, failed), (0, 0));

    // the crossfade ends, in a frame that draws every map again (the cube moved)
    scene.begin();
    fades(&mut scene, batch_flags::LIVE);
    scene.place(drawable, cube_at([0.1, 0.0, 0.0], 2.0));
    let log = scene.end();
    let mut seen = [false; 3];
    maps_drawing_the_cube(&log, &mut seen);
    let stats = *scene.host.core.pipeline.pipelines.stats();
    assert_eq!(
        (seen, stats),
        ([true; 3], [0, ready, 0]),
        "the cascade, the spot map and the point face draw it at once, and no pipeline is first asked for then"
    );
}

/// The register's K60: a casting batch with a crossfade twin has the twin's pipelines made in every map it is drawn
/// into whole (a point face's with the movers' over it: a fading caster is one), so the first frame of its fade
/// draws its shadow in every one of them.
#[test]
fn the_first_frame_of_a_crossfade_every_map_draws_it_with_a_pipeline_made_while_it_was_whole() {
    let mut scene = Scene::new();
    scene.sun();
    scene.spot(SPOT_AT);
    scene.point(POINT_AT);
    let material = scene.opaque();
    let mesh = scene.host.cube(&mut scene.device);
    let batch = scene.host.batch(mesh, material);
    let twin = scene.host.twin(batch);
    let drawable = scene.host.drawable(batch, cube_at([0.0; 3], 2.0));
    scene.casts(drawable, true);
    let mut seen = [false; 3];
    let mut log = scene.end();
    for _ in 0..PATIENCE {
        maps_drawing_the_cube(&log, &mut seen);
        log = scene.frame();
    }
    assert_eq!(seen, [true; 3], "every map draws the cube whole");
    let [pending, ready, failed] = *scene.host.core.pipeline.pipelines.stats();
    assert_eq!((pending, failed), (0, 0));

    // the crossfade begins
    scene.begin();
    scene.host.relist(drawable, twin);
    let log = scene.end();
    let mut seen = [false; 3];
    maps_drawing_the_cube(&log, &mut seen);
    let stats = *scene.host.core.pipeline.pipelines.stats();
    assert_eq!(
        (seen, stats),
        ([true; 3], [0, ready, 0]),
        "the cascade, the spot map and the point face draw it at once, and no pipeline is first asked for then"
    );
}

// --- A shadow list cut short -----------------------------------------------------------------------------------------

#[test]
fn a_face_whose_list_finds_the_tables_full_is_never_kept_empty_and_the_core_says_it_once() {
    // room in the ranges and the instance streams for batching's lists (the view's and the casters') and the one
    // cascade's, none for the local faces': the cube under the point light is cut from its -Y face's list
    let mut scene = Scene::with(|c| {
        c.instances = 3;
        c.ranges = 3;
    });
    scene.sun();
    scene.point(POINT_AT);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    // the cascade's row, then the point light's six faces: face 3 (-Y) is view row 4
    const FACE: usize = 4;
    let mut log = scene.end();
    for frame in 0..PATIENCE {
        let (_, layer, flags) = scene.view_row(FACE);
        assert_eq!(layer, 3);
        assert_eq!(
            flags & cascade_flags::CACHED,
            0,
            "frame {frame}: the -Y face, drawn without its cube, is never kept as whole"
        );
        let casters = scene.host.core.frame.casters;
        assert!(
            casters.instances_left_out + casters.ranges_left_out > 0,
            "frame {frame}: the face's list was cut again"
        );
        assert!(
            labelled(&log, POINT)
                .iter()
                .any(|pass| target(pass).1 == 3),
            "frame {frame}: so it is drawn again"
        );
        log = scene.frame();
    }
    // by a name of its own, no longer the skipped frame's (text 0), with the count
    assert_eq!(said(&mut scene.host), [(short::SHADOW_INSTANCES, 1)]);
}

/// The lists the core has said were cut short since it was made: the list and the count, in order.
fn said(host: &mut Host) -> Vec<(u32, u32)> {
    errors(host)
        .into_iter()
        .filter(|error| error.code == Status::BadArgument as u16)
        .map(|error| {
            assert_eq!(error.severity, short::SEVERITY);
            assert!(error.text_id >= short::TEXT, "{error:?}");
            (error.text_id - short::TEXT, error.arg)
        })
        .collect()
}

#[test]
fn a_shadowed_light_the_plan_has_no_rows_for_is_said_once_by_a_name_of_its_own() {
    // the sun's one row fits, the point light's six do not
    let mut scene = Scene::with(|c| c.cascades = 4);
    scene.sun();
    scene.point(POINT_AT);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    scene.end();
    for _ in 0..4 {
        scene.frame();
    }
    assert_eq!(said(&mut scene.host), [(short::SHADOW_LIGHTS, 1)]);
}

/// The cube's 36 indices as twelve submeshes of a triangle each.
const PARTS: u32 = 12;
const BATCHES: u32 = 10;

/// `lights` over [`BATCHES`] casting batches that share one mesh of [`PARTS`] submeshes, each around every light, in a
/// frame with a range a batch for each of its `lists` (the count that is wrong: P1's), run for [`PATIENCE`] frames; and
/// the most draws the passes of `label` made in one of them: what the list holds.
fn many_parts(lists: u32, label: &str, lights: impl FnOnce(&mut Scene)) -> (Scene, u32) {
    let mut scene = Scene::with(|c| {
        c.ranges = BATCHES * lists;
        c.instances = 1024;
        c.submeshes = PARTS + 1;
    });
    lights(&mut scene);
    let material = scene.opaque();
    let mesh = scene.host.cube(&mut scene.device);
    let log_rows = scene.host.capacities.log_rows;
    let mut first = 0;
    for part in 0..PARTS {
        let submesh = render_core::scene::try_alloc(&mut scene.host.core.scene, SUBMESH);
        assert_ne!(submesh, 0);
        let row = common::row(submesh);
        if part == 0 {
            first = row as u32;
        }
        for (column, value) in [(Submesh::index_start.index(), part * 3), (Submesh::index_count.index(), 3)] {
            common::write(&mut scene.host.core, SUBMESH, column, row, value, ALL, log_rows);
        }
    }
    for _ in 0..BATCHES {
        let batch = render_core::scene::try_alloc(&mut scene.host.core.scene, BATCH);
        assert_ne!(batch, 0);
        let row = common::row(batch);
        let core = &mut scene.host.core;
        common::write(core, BATCH, Batch::flags.index(), row, batch_flags::LIVE, ALL, log_rows);
        common::write(core, BATCH, Batch::mesh.index(), row, mesh, ALL, log_rows);
        common::write(core, BATCH, Batch::material.index(), row, material, ALL, log_rows);
        common::write(core, BATCH, Batch::submesh_first.index(), row, first, ALL, log_rows);
        common::write(core, BATCH, Batch::submesh_count.index(), row, PARTS as u16, ALL, log_rows);
        common::write(core, BATCH, Batch::material_count.index(), row, 1u16, ALL, log_rows);
        let drawable = scene.host.drawable(batch, cube_at([0.0, 0.0, 0.0], 300.0));
        scene.casts(drawable, true);
    }
    let draws = |log: render_null::DrawLog| labelled(&log, label).iter().map(|pass| pass.draws.len() as u32).sum::<u32>();
    let mut most = draws(scene.end());
    for _ in 0..PATIENCE {
        most = most.max(draws(scene.frame()));
    }
    (scene, most)
}

#[test]
fn a_cascades_draw_list_cut_short_is_said_once_with_the_count() {
    // the camera's list, the casters' and the sun's one map
    let (mut scene, drawn) = many_parts(3, "shadows/casters/cascades", |scene| {
        scene.sun();
    });
    assert!(drawn > 0 && drawn < BATCHES * PARTS, "{drawn} draws");
    // (the camera's list, of the same size, is short of as many)
    let left_out = BATCHES * PARTS - drawn;
    assert_eq!(said(&mut scene.host), [(short::VIEW_DRAWS, left_out), (short::CASCADE_DRAWS, left_out)]);
}

#[test]
fn a_local_lights_draw_list_cut_short_is_said_once_with_the_count() {
    // the camera's list, the casters' and the point light's six faces
    let (mut scene, drawn) = many_parts(8, POINT, |scene| {
        scene.point(POINT_AT);
    });
    // (the faces the list had room for are kept whole and the others drawn after them, so each frame is short of less)
    assert!(drawn > 0 && drawn < 6 * BATCHES * PARTS, "{drawn} draws");
    assert_eq!(said(&mut scene.host), [(short::LOCAL_DRAWS, 6 * BATCHES * PARTS - drawn)]);
}

// --- More rows than the graph's passes -------------------------------------------------------------------------------

/// More point lights than the graph has passes for in one frame (`graph::MAX_PASSES`, 256, less the cascade pass's and
/// the scene's): 252 faces, as many as the array holds (`names::LOCAL_LAYERS`).
const MANY_POINTS: usize = 42;

fn many_points() -> Scene {
    let mut scene = Scene::with(|c| {
        c.lights = 64;
        c.cascades = 320;
        c.passes = 400;
        c.instances = 2048;
        c.ranges = 2048;
    });
    for light in 0..MANY_POINTS {
        scene.point([light as f32 * 0.5 - 11.0, 3.0, 0.0]);
    }
    let material = scene.opaque();
    scene.caster(material, [0.0, -1.0, 0.0], 60.0);
    scene
}

/// The point faces (place × 6 + face) whose render passes `log` holds.
fn faces_drawn(log: &render_null::DrawLog) -> Vec<u32> {
    labelled(log, POINT)
        .iter()
        .map(|pass| target(pass).1)
        .collect()
}

#[test]
fn more_face_rows_than_the_graph_holds_draw_the_first_lights_first_and_the_rest_over_the_next_frames(
) {
    let mut scene = many_points();
    let faces = (MANY_POINTS * 6) as u32;
    // every frame compiles (`end` asserts `Ok`): no frame declares more passes than the graph holds
    let mut log = scene.end();
    let first = faces_drawn(&log);
    assert!(
        !first.is_empty() && first.len() < faces as usize,
        "{first:?}"
    );
    // the first lights' faces, in row order
    assert_eq!(first, (0..first.len() as u32).collect::<Vec<_>>());
    assert!(errors(&mut scene.host).is_empty());

    let mut drawn = vec![false; faces as usize];
    for frame in 0..PATIENCE * 2 {
        // no face is kept before a frame drew it
        for row in 0..faces as usize {
            let (_, layer, flags) = scene.view_row(row);
            assert!(flags & cascade_flags::LOCAL_POINT != 0);
            if flags & cascade_flags::CACHED != 0 {
                assert!(
                    drawn[usize::from(layer)],
                    "frame {frame}: face {layer} kept before it was drawn"
                );
            }
        }
        for face in faces_drawn(&log) {
            drawn[face as usize] = true;
        }
        if drawn.iter().all(|&d| d) && faces_drawn(&log).is_empty() {
            break;
        }
        log = scene.frame();
    }
    assert!(
        drawn.iter().all(|&d| d),
        "every face drawn over the frames: {drawn:?}"
    );
    assert!(
        faces_drawn(&log).is_empty(),
        "and then kept: {:?}",
        faces_drawn(&log)
    );
}

/// The test device that refuses every texture: a frame that makes one has its graph refused (`GraphErrorKind::Device`).
struct NoTextures<'a>(&'a mut Watched);

impl Device for NoTextures<'_> {
    fn caps(&self) -> render_device::Caps {
        self.0.caps()
    }
    fn epoch(&self) -> u32 {
        self.0.epoch()
    }
    fn poll(&mut self) {
        self.0.poll()
    }
    fn buffer_create(
        &mut self,
        desc: &render_device::BufferDesc<'_>,
    ) -> render_device::DeviceResult<render_device::BufferId> {
        self.0.buffer_create(desc)
    }
    fn buffer_write(
        &mut self,
        buffer: render_device::BufferId,
        offset: u64,
        data: &[u8],
    ) -> render_device::DeviceResult<()> {
        self.0.buffer_write(buffer, offset, data)
    }
    fn buffer_destroy(&mut self, buffer: render_device::BufferId) {
        self.0.buffer_destroy(buffer)
    }
    fn texture_create(
        &mut self,
        _: &render_device::TextureDesc<'_>,
    ) -> render_device::DeviceResult<TextureId> {
        Err(render_device::DeviceError::OutOfMemory)
    }
    fn texture_write(
        &mut self,
        texture: TextureId,
        write: &render_device::TextureWrite,
        data: &[u8],
    ) -> render_device::DeviceResult<()> {
        self.0.texture_write(texture, write, data)
    }
    fn texture_view_create(
        &mut self,
        texture: TextureId,
        desc: &render_device::TextureViewDesc<'_>,
    ) -> render_device::DeviceResult<render_device::TextureViewId> {
        self.0.texture_view_create(texture, desc)
    }
    fn texture_import(
        &mut self,
        slot: u32,
        source: &dyn std::any::Any,
        desc: Option<&render_device::TextureDesc<'_>>,
    ) -> render_device::DeviceResult<TextureId> {
        self.0.texture_import(slot, source, desc)
    }
    fn texture_imported(&self, slot: u32) -> Option<TextureId> {
        self.0.texture_imported(slot)
    }
    fn texture_view_destroy(&mut self, view: render_device::TextureViewId) {
        self.0.texture_view_destroy(view)
    }
    fn texture_destroy(&mut self, texture: TextureId) {
        self.0.texture_destroy(texture)
    }
    fn sampler_create(
        &mut self,
        desc: &render_device::SamplerDesc<'_>,
    ) -> render_device::DeviceResult<render_device::SamplerId> {
        self.0.sampler_create(desc)
    }
    fn sampler_destroy(&mut self, sampler: render_device::SamplerId) {
        self.0.sampler_destroy(sampler)
    }
    fn shader_create(
        &mut self,
        desc: &render_device::ShaderDesc<'_>,
    ) -> render_device::DeviceResult<render_device::ShaderId> {
        self.0.shader_create(desc)
    }
    fn shader_destroy(&mut self, shader: render_device::ShaderId) {
        self.0.shader_destroy(shader)
    }
    fn bind_group_layout_create(
        &mut self,
        desc: &render_device::BindGroupLayoutDesc<'_>,
    ) -> render_device::DeviceResult<render_device::BindGroupLayoutId> {
        self.0.bind_group_layout_create(desc)
    }
    fn bind_group_layout_destroy(&mut self, layout: render_device::BindGroupLayoutId) {
        self.0.bind_group_layout_destroy(layout)
    }
    fn bind_group_create(
        &mut self,
        desc: &render_device::BindGroupDesc<'_>,
    ) -> render_device::DeviceResult<render_device::BindGroupId> {
        self.0.bind_group_create(desc)
    }
    fn bind_group_destroy(&mut self, group: render_device::BindGroupId) {
        self.0.bind_group_destroy(group)
    }
    fn render_pipeline_request(
        &mut self,
        desc: &render_device::RenderPipelineDesc<'_>,
    ) -> render_device::DeviceResult<render_device::PipelineId> {
        self.0.render_pipeline_request(desc)
    }
    fn render_pipeline_state(
        &self,
        pipeline: render_device::PipelineId,
    ) -> render_device::PipelineState {
        self.0.render_pipeline_state(pipeline)
    }
    fn pipeline_error(&self, pipeline: render_device::PipelineId) -> Option<&str> {
        self.0.pipeline_error(pipeline)
    }
    fn render_pipeline_destroy(&mut self, pipeline: render_device::PipelineId) {
        self.0.render_pipeline_destroy(pipeline)
    }
    fn encoder_begin(
        &mut self,
        label: &str,
    ) -> render_device::DeviceResult<render_device::EncoderId> {
        self.0.encoder_begin(label)
    }
    fn render_pass(
        &mut self,
        encoder: render_device::EncoderId,
        desc: &render_device::RenderPassDesc<'_>,
        commands: &[render_device::PassCommand],
        dynamic_offsets: &[u32],
    ) -> render_device::DeviceResult<()> {
        self.0.render_pass(encoder, desc, commands, dynamic_offsets)
    }
    fn texture_copy(
        &mut self,
        encoder: render_device::EncoderId,
        copy: &render_device::TextureCopy,
    ) -> render_device::DeviceResult<()> {
        self.0.texture_copy(encoder, copy)
    }
    fn submit(&mut self, encoder: render_device::EncoderId) -> render_device::DeviceResult<()> {
        self.0.submit(encoder)
    }
    fn frame_end(&mut self) -> render_device::DeviceResult<()> {
        self.0.frame_end()
    }
    fn surface_create(
        &mut self,
        target: &dyn std::any::Any,
    ) -> render_device::DeviceResult<render_device::SurfaceId> {
        self.0.surface_create(target)
    }
    fn surface_format(
        &self,
        surface: render_device::SurfaceId,
    ) -> render_device::DeviceResult<TextureFormat> {
        self.0.surface_format(surface)
    }
    fn surface_configure(
        &mut self,
        surface: render_device::SurfaceId,
        desc: &render_device::SurfaceDesc,
    ) -> render_device::DeviceResult<()> {
        self.0.surface_configure(surface, desc)
    }
    fn surface_acquire(
        &mut self,
        surface: render_device::SurfaceId,
    ) -> render_device::DeviceResult<render_device::TextureViewId> {
        self.0.surface_acquire(surface)
    }
    fn surface_destroy(&mut self, surface: render_device::SurfaceId) {
        self.0.surface_destroy(surface)
    }
    fn timestamps_take(&mut self, out: &mut [render_device::Timestamp]) -> usize {
        self.0.timestamps_take(out)
    }
}

/// A scene under one point light (and a cascaded sun when `sun`) whose maps are kept, and a frame begun in which a
/// caster that always moves (a crossfade's batch) appears beside the light on +X: face 0 is saved as it is, with no
/// still pass before the save.
fn a_save_planned(sun: bool) -> Scene {
    let mut scene = Scene::new();
    if sun {
        scene.tier = (2, 1);
        scene.sun();
    }
    scene.point(POINT_AT);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    scene.settle();
    for _ in 0..PATIENCE {
        scene.frame();
    }
    scene.begin();
    let mesh = scene.host.cube(&mut scene.device);
    let batch = scene.host.fade_batch(mesh, material);
    let mover = scene.host.drawable(batch, cube_at([6.0, 3.0, 0.0], 2.0));
    scene.casts(mover, true);
    scene.host.plan();
    scene
}

/// The frame after one refused at a save: face 0's still casters are drawn again and saved, and nothing is restored
/// from the save that was never made.
fn face_0_is_drawn_again(scene: &mut Scene) {
    let log = scene.frame();
    let loads: Vec<bool> = face_passes(&log, 0).iter().map(|face| face.0).collect();
    assert_eq!(loads, [false, true], "the still casters, then the mover");
    let map = scene.array(POINT_MAP).unwrap();
    let copies: Vec<_> = log
        .copies
        .iter()
        .map(|record| record.copy)
        .filter(|copy| copy.source == map || copy.destination == map)
        .collect();
    assert_eq!(copies.len(), 1);
    assert_eq!((copies[0].source, copies[0].source_layer), (map, 0), "a save");
}

/// Task FX4 (finding S8): the local pass is refused by the device.
#[test]
fn a_faces_save_the_device_refused_is_not_restored_and_the_face_is_drawn_again() {
    let mut scene = a_save_planned(false);
    scene.device.refuse_writes = true;
    let status = frame::execute_frame(&mut scene.host.core, &mut scene.device, scene.surface);
    scene.device.refuse_writes = false;
    assert_eq!(status, Status::Device);
    assert!(scene.device.inner.take_log().copies.is_empty());
    face_0_is_drawn_again(&mut scene);
}

/// As above, with a pass before the local maps' refused (the cascades', which has the same caster to upload): the
/// local pass does not run at all.
#[test]
fn a_face_planned_in_a_frame_that_stopped_before_the_local_maps_is_drawn_again() {
    let mut scene = a_save_planned(true);
    scene.device.refuse_writes = true;
    let status = frame::execute_frame(&mut scene.host.core, &mut scene.device, scene.surface);
    scene.device.refuse_writes = false;
    assert_eq!(status, Status::Device);
    assert!(scene.device.inner.take_log().copies.is_empty());
    face_0_is_drawn_again(&mut scene);
}

/// As above, with the device lost while the frame's pipelines are asked for: no pass runs.
#[test]
fn a_face_planned_in_a_frame_whose_pipelines_could_not_be_asked_for_is_drawn_again() {
    let mut scene = a_save_planned(false);
    scene.device.lose_pipelines = true;
    let status = frame::execute_frame(&mut scene.host.core, &mut scene.device, scene.surface);
    scene.device.lose_pipelines = false;
    assert_eq!(status, Status::Device);
    let log = scene.device.inner.take_log();
    assert!(log.copies.is_empty() && log.passes.is_empty());
    face_0_is_drawn_again(&mut scene);
}

#[test]
fn a_frame_whose_graph_does_not_compile_keeps_none_of_the_faces_it_planned() {
    let mut scene = Scene::new();
    let light = scene.point(POINT_AT);
    let material = scene.opaque();
    scene.caster(material, [0.0, 0.0, 0.0], 2.0);
    let (_, last) = scene.settle();
    assert!(!ours(&last).is_empty());
    // a still frame: every face kept
    let still = scene.frame();
    assert!(ours(&still).is_empty());

    // the light moves, so the plan plans every face drawn again (and the cache counts on them), and the graph is
    // refused: the surface grows, and the device refuses the scene's larger targets
    let configured = passes::present_surface_configure(
        &mut scene.host.core.passes,
        &mut scene.host.core.graph,
        Some(&mut scene.device),
        scene.surface,
        800,
        450,
    );
    assert_eq!(configured, Status::Ok);
    scene.begin();
    scene.light_write(
        light as usize,
        Light::position_range.index(),
        [0.0f32, 3.5, 0.0, 20.0],
    );
    scene.host.plan();
    let status = frame::execute_frame(
        &mut scene.host.core,
        &mut NoTextures(&mut scene.device),
        scene.surface,
    );
    assert_ne!(status, Status::Ok, "the graph is refused");
    assert!(ours(&scene.device.inner.take_log()).is_empty());

    // the frame after, on the surface again: no face is kept (none was drawn where the light stands), each is drawn
    scene.begin();
    let log = scene.end();
    for face in 0..6 {
        let (_, layer, flags) = scene.view_row(face);
        assert_eq!(usize::from(layer), face);
        assert_eq!(
            flags & cascade_flags::CACHED,
            0,
            "face {face}, never drawn where the light stands, is not kept"
        );
    }
    let mut drawn = faces_drawn(&log);
    drawn.sort_unstable();
    assert_eq!(drawn, [0, 1, 2, 3, 4, 5]);
}
