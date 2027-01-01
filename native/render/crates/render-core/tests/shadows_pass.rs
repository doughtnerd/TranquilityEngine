//! The core frame's cascades end to end on the null device (task C17's pass, `render-core/src/passes/shadows.rs`,
//! joined to task F8's plan, `render_plan::shadows`, by task J1), over `gbuffer_host`'s World-less scene written the
//! way the host writes a World: the camera's view row (`view_flags::MAIN`), a geometry pass row, the tier's shadow
//! settings in `FrameSettings`, light rows (`light_flags::CASCADED`, the main light flagged `MAIN`) and casting
//! drawables. The plan writes the casters' row, the cascade view rows and the shadow pass rows (the cascade cache's
//! draws, saves and restores); the casters stage classifies the casters and builds each cascade's ranges; the pass
//! draws them into `shadow.cascades` and fills the receiver's block. Nothing here writes a shadow row by hand: a row
//! state the plan makes only in a sequence (a save, a restore, a moving pass over a restore) is reached by driving the
//! sequence (frames with a still caster, then a mover). What the pass did is read from the null device's log (render
//! passes, their depth views, loads, timestamps and draws; copies; textures; pipelines; buffer writes).
//!
//! The casters are cubes 300 to 400 metres wide around the camera, so each cascade (a slice of the camera's view, with
//! its depth range) holds every one of them.

mod gbuffer_host;
mod kernel_cases;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use gbuffer_host::{common, Host, ViewRow, Watched, FAR, IN_DEVICE};
use render_abi::tables::{
    cascade_flags, frame_flags, light_flags, light_kind, material_flags, material_sampler,
    material_surface, mesh_vertex_layout, pass_name, shadow_filter, shadow_quality, tier_flags,
    view_flags,
};
use render_abi::{drawable_flags, CascadeView, Drawable, Light, View};
use render_core::gpu::texture_format;
use render_core::graph::names;
use render_core::{frame, passes, FrameSettings, Status};
use render_device::{
    BindingResource, CullMode, DepthLoad, Device, FrontFace, TextureFormat, TextureId,
    TextureViewId,
};
use render_null::{MadeKind, PassRecord};
use render_shader::lighting::{
    pack_shadows, shadows_offset, ShadowLightInputs, ShadowsInputs, SHADOWS_BYTES,
};

const DRAWABLE: u32 = 1;
const VIEWS: u32 = 7;
const PASSES: u32 = 8;
const CASCADES: u32 = 9;
const LIGHTS: u32 = 14;
/// The render pass the cascade pass records.
const LABEL: &str = "shadows/casters/cascades";
/// The light table's one dirty group.
const ALL: u8 = 1;
/// The frames a caster stays a mover after it last moved (`FrameSettings.settle_frames`; doubled the first time a
/// still caster moves, as `casterMotion.ts`' `settleAgain`).
const SETTLE: u16 = 2;
/// The most frames [`Scene::until`] runs before it gives up.
const PATIENCE: usize = 12;

// The test thread's own allocations, outside the device's calls (the null device's log allocates for what it records,
// which a GPU device does not), as `gbuffer_allocations.rs` counts them.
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

/// A cube `size` metres wide at `x` (a world matrix).
fn big(x: f32, size: f32) -> [f32; 16] {
    let mut m = [0.0; 16];
    m[0] = size;
    m[5] = size;
    m[10] = size;
    m[15] = 1.0;
    m[12] = x;
    m
}

/// Babylon's view matrix of a camera at `(x, 2, -10)` looking along +Z (rows right, up, forward; the translation
/// minus each axis' dot with the eye).
fn camera_view(x: f32) -> [f32; 16] {
    [
        1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, -x, -2.0, 10.0, 1.0,
    ]
}

/// The camera's projection scales: 60Â° vertical at 16:9.
fn camera_projection() -> [f32; 16] {
    let sy = 1.0 / 30f32.to_radians().tan();
    let mut p = [0.0; 16];
    p[0] = sy / (16.0 / 9.0);
    p[5] = sy;
    p
}

/// The tier's shadow settings, as `CoreHost.ts` writes them into `FrameSettings`.
#[derive(Clone, Copy, Debug)]
struct Tier {
    lights: u8,
    cascades: u8,
    map_log2: u8,
    flags: u16,
    blend: f32,
}

impl Tier {
    fn of(lights: u8, cascades: u8, map_log2: u8) -> Tier {
        Tier {
            lights,
            cascades,
            map_log2,
            flags: 0,
            blend: 0.0,
        }
    }
}

/// The test's host: `gbuffer_host`'s scene, one whole-canvas camera that the cascades follow, and the frame's number.
struct Scene {
    host: Host,
    device: Watched,
    surface: u32,
    number: u32,
    tier: Tier,
    /// The camera's place along X.
    camera: f32,
    /// The number of the frame whose log [`Scene::settle`] returned.
    drawn: u32,
}

impl Scene {
    fn new(tier: Tier) -> Scene {
        let mut host = Host::new();
        host.capacities.passes = 48;
        host.capacities.cascades = 16;
        host.capacities.lights = 8;
        host.views = vec![ViewRow::camera([0.0, 0.0, 1.0, 1.0])];
        // the frame presents, as the product's does: present is the graph's root, and a pass whose output nothing
        // reads is culled (without a root the graph keeps every pass, which would hide a pass the arrays cull)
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
            tier,
            camera: 0.0,
            drawn: 0,
        };
        scene.begin();
        scene
    }

    fn put<T>(&mut self, table: u32, column: usize, row: usize, value: T) {
        // SAFETY: `cell` checked the row; each column is written with its own row type.
        unsafe { common::cell::<T>(&mut self.host.core, table, column, row).write(value) };
    }

    /// `frame_begin` on a core frame with the tier's shadow settings, then what the host writes every frame: the
    /// camera's view row and its geometry pass row. The shadow rows are the plan's.
    fn begin(&mut self) {
        self.number += 1;
        let t = self.tier;
        let settings = FrameSettings {
            frame: self.number,
            flags: frame_flags::CORE_FRAME,
            view_count: 1,
            pass_count: 1,
            cascade_count: 0,
            settle_frames: SETTLE,
            shadow_quality: shadow_quality::HIGH,
            shadow_map_log2: t.map_log2,
            shadow_cascades: t.cascades,
            cascaded_lights: t.lights,
            cascade_lambda: 0.8,
            shadow_distance: 50.0,
            tier_flags: t.flags,
            cascade_blend: t.blend,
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
        self.put(
            VIEWS,
            View::view_matrix.index(),
            0,
            camera_view(self.camera),
        );
        self.put(VIEWS, View::projection.index(), 0, camera_projection());
        self.put(VIEWS, View::planes.index(), 0, camera.planes);
        self.put(VIEWS, View::geometry_targets.index(), 0, camera.targets);
        self.put(VIEWS, View::near.index(), 0, 0.1f32);
        self.put(VIEWS, View::far.index(), 0, FAR);
        use render_abi::tables::pass_kind;
        use render_abi::Pass;
        self.put(PASSES, Pass::kind.index(), 0, pass_kind::GEOMETRY);
        self.put(PASSES, Pass::which.index(), 0, 0u8);
        self.put(PASSES, Pass::flags.index(), 0, 0u16);
        self.put(PASSES, Pass::view.index(), 0, 0u16);
        self.put(PASSES, Pass::layer_mask_lo.index(), 0, u16::MAX);
        self.put(PASSES, Pass::layer_mask_hi.index(), 0, u16::MAX);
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

    /// A directional light that casts cascaded shadows (the frame's main light when `main`), filtering with `filter`
    /// at `softness`, as `lightRows.ts` writes it: its row.
    fn sun(&mut self, filter: u8, softness: f32, main: bool) -> u32 {
        let handle = render_core::scene::try_alloc(&mut self.host.core.scene, LIGHTS);
        assert_ne!(handle, 0);
        let row = common::row(handle);
        let mut flags = light_flags::LIVE
            | light_flags::ENABLED
            | light_flags::CASTS_SHADOWS
            | light_flags::CASCADED;
        if main {
            flags |= light_flags::MAIN;
        }
        self.light_write(row, Light::flags.index(), flags);
        self.light_write(row, Light::kind.index(), light_kind::DIRECTIONAL);
        self.light_write(row, Light::direction.index(), [0.3f32, -1.0, 0.2, 0.0]);
        self.light_write(row, Light::shadow_filter.index(), filter);
        self.light_write(row, Light::source_size.index(), 0.53f32.to_radians());
        let params = [0.001f32, 0.02, softness, 100.0];
        self.light_write(row, Light::shadow_params.index(), params);
        row as u32
    }

    /// A cube of `material` that casts, `size` metres wide at `x`.
    fn caster(&mut self, material: u32, x: f32, size: f32) -> u32 {
        let mesh = self.host.cube(&mut self.device);
        let batch = self.host.batch(mesh, material);
        self.cast(batch, big(x, size))
    }

    /// A drawable of `batch` at `world` that casts.
    fn cast(&mut self, batch: u32, world: [f32; 16]) -> u32 {
        let drawable = self.host.drawable(batch, world);
        self.casts(drawable, true);
        drawable
    }

    /// Whether `drawable` casts (its `CAST_SHADOW` flag).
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

    /// Moves `drawable` to `world` (a write of its matrix after this frame's `begin`).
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

    fn opaque(&mut self) -> u32 {
        self.host
            .material(material_surface::OPAQUE, material_flags::CASTS)
    }

    /// Ends the frame begun (plan, execute) and returns the device's log.
    fn end(&mut self) -> render_null::DrawLog {
        self.host.plan();
        let status = frame::execute_frame(&mut self.host.core, &mut self.device, self.surface);
        assert_eq!(status, Status::Ok);
        self.device.inner.take_log()
    }

    /// Ends the frame begun, then whole frames until one's log satisfies `wanted` (at most [`PATIENCE`]): that log.
    fn until(
        &mut self,
        what: &str,
        wanted: impl Fn(&render_null::DrawLog) -> bool,
    ) -> render_null::DrawLog {
        let mut log = self.end();
        for _ in 0..PATIENCE {
            if wanted(&log) {
                return log;
            }
            log = self.frame();
        }
        panic!("no frame {what} in {PATIENCE} frames");
    }

    /// Ends the frame begun and runs frames until the cascades are kept (the layouts, then the keys, then the draws:
    /// until every caster is drawn, a layer drawn without some caster is drawn again the next frame): the log of the
    /// last frame that drew them, every caster drawn, whose number is `drawn`. The frame after it has run.
    fn settle(&mut self) -> render_null::DrawLog {
        let mut log = self.end();
        let mut drawn = None;
        for _ in 0..PATIENCE {
            if !ours(&log).is_empty() {
                drawn = Some((log, self.number));
            } else if log.copies.is_empty() {
                if let Some((log, number)) = drawn {
                    self.drawn = number;
                    self.device.take_writes();
                    return log;
                }
            }
            log = self.frame();
        }
        panic!("the cascades were not kept in {PATIENCE} frames");
    }

    /// A whole frame; the log.
    fn frame(&mut self) -> render_null::DrawLog {
        self.begin();
        self.end()
    }

    /// The cascade view row `row` the plan wrote this frame: (light, layer, flags, view_projection, split, min_z,
    /// max_z).
    fn cascade_row(&mut self, row: usize) -> ([f32; 16], [f32; 2], f32, f32, u16) {
        let core = &mut self.host.core;
        (
            common::read(core, CASCADES, CascadeView::view_projection.index(), row),
            common::read(core, CASCADES, CascadeView::split.index(), row),
            common::read(core, CASCADES, CascadeView::min_z.index(), row),
            common::read(core, CASCADES, CascadeView::max_z.index(), row),
            common::read(core, CASCADES, CascadeView::flags.index(), row),
        )
    }
}

/// The cascade pass's render passes in `log`.
fn ours(log: &render_null::DrawLog) -> Vec<&PassRecord> {
    log.passes
        .iter()
        .filter(|pass| pass.label == LABEL)
        .collect()
}

/// The texture and layer a pass draws into.
fn layer_of(pass: &PassRecord) -> (TextureId, u32, u32) {
    let view = pass.depth_view.expect("a depth target");
    (view.texture, view.base_layer, view.layer_count)
}

fn tag(frame: u32, name: u32) -> u32 {
    (frame << 8) | (name & 0xFF)
}

/// The array the frame's cascades are in.
fn cascades_texture(scene: &Scene) -> TextureId {
    scene
        .host
        .core
        .graph
        .texture(names::SHADOW_CASCADES)
        .expect("the cascades' array")
        .texture
}

#[test]
fn one_sun_draws_each_cascade_into_its_layer_cleared_and_timed_under_the_first_name() {
    let mut scene = Scene::new(Tier::of(1, 4, 10));
    scene.sun(shadow_filter::PCF, 0.3, true);
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    let log = scene.settle();
    let passes = ours(&log);
    assert_eq!(passes.len(), 4, "a render pass a cascade");
    let texture = layer_of(passes[0]).0;
    let made = scene.device.inner.texture(texture).unwrap();
    assert_eq!(
        (made.width, made.height, made.depth_or_layers, made.format),
        (1024, 1024, 4, TextureFormat::Depth32Float),
        "one layer a cascade of the tier's one light, at the tier's 1,024"
    );
    for (cascade, pass) in passes.iter().enumerate() {
        assert_eq!(layer_of(pass), (texture, cascade as u32, 1));
        assert_eq!(pass.depth_load, Some(DepthLoad::Clear(1.0)));
        assert_eq!(pass.depth_store, Some(true));
        assert_eq!(
            pass.timestamp,
            Some(tag(scene.drawn, pass_name::SHADOW_FIRST))
        );
        assert_eq!(pass.draws.len(), 1, "the cube, once");
        let drawn = &pass.draws[0];
        assert_eq!((drawn.first, drawn.count, drawn.instance_count), (0, 36, 1));
        // a cascade clamps its casters' depth (the plan's `DEPTH_CLAMP`, Babylon's cascaded `depthClamp`): a solid
        // caster writes its clamped depth in the fragment stage, with no colour
        assert_ne!(scene.cascade_row(cascade).4 & cascade_flags::DEPTH_CLAMP, 0);
        let pipeline = scene.device.inner.pipeline(drawn.pipeline).unwrap();
        assert_eq!(pipeline.vertex_entry, "vertex_all");
        assert_eq!(pipeline.fragment_entry.as_deref(), Some("fragment"));
        // Babylon draws every render target upside down on WebGPU (the plan's `FLIP_Y`): the winding turns
        assert_eq!(
            (pipeline.cull, pipeline.front_face),
            (CullMode::Back, FrontFace::Cw)
        );
        assert_eq!(pipeline.vertex_strides, vec![32]);
        assert_eq!(pipeline.color_targets, 0);
    }
    assert!(log.copies.is_empty(), "nothing saved or restored");
    // the arrays are persistent roots, and the rest of the frame still runs beside them
    assert_eq!(scene.host.core.graph.culled_count(), 0);
    assert!(log
        .passes
        .iter()
        .any(|pass| pass.label == "gbuffer/draw/scene"));

    // drawn whole, the cascades are kept: the next frame draws and copies nothing, and keeps the array
    let log = scene.frame();
    assert!(ours(&log).is_empty() && log.copies.is_empty());
    assert_eq!(cascades_texture(&scene), texture);
}

#[test]
fn the_summary_counts_the_cascade_draws_with_the_scene_passes() {
    // task S1: `PlanSummary.draw_calls` and `.triangles` after `execute_frame`, read as the host reads them (the
    // record's bytes), are the draws every pass issued, the cascades' added
    use render_abi::{PlanSummary, WireRecord};
    let mut scene = Scene::new(Tier::of(1, 4, 10));
    scene.sun(shadow_filter::PCF, 0.3, true);
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    // the first frame whose cascades drew (the layouts, then the keys, then the draws): the cascade cache keeps them
    // after it, so it is the frame that draws them
    let log = scene.until("drawing the cascades", |log| {
        ours(log).iter().any(|pass| !pass.draws.is_empty())
    });
    let summary = PlanSummary::decode(scene.host.core.frame.summary_bytes()).unwrap();
    let mut drawn: Vec<(&str, usize, u32)> = Vec::new();
    for pass in log.passes.iter().filter(|pass| !pass.draws.is_empty()) {
        let triangles = pass
            .draws
            .iter()
            .map(|draw| draw.count / 3 * draw.instance_count)
            .sum();
        drawn.push((pass.label.as_str(), pass.draws.len(), triangles));
    }
    // the cube (12 triangles) once in each of the four cascades and once in the geometry pass, and the tone map's
    // fullscreen triangle. The colour pass's pipeline is ready a frame later (its cube skipped, not counted), and the
    // view is shown on no surface (present draws nothing).
    assert_eq!(
        drawn,
        [
            (LABEL, 1, 12),
            (LABEL, 1, 12),
            (LABEL, 1, 12),
            (LABEL, 1, 12),
            ("gbuffer/draw/scene", 1, 12),
            ("tonemap/draw/finish", 1, 1),
        ]
    );
    // 4 cascade draws + geometry + tone map = 6 draws; 5 × 12 + 1 = 61 triangles
    assert_eq!((summary.draw_calls, summary.triangles), (6, 61));

    // the next frame: the cascades kept (nothing drawn into them), the colour pass drawing: 3 draws, 2 × 12 + 1
    let log = scene.frame();
    assert!(ours(&log).is_empty());
    let summary = PlanSummary::decode(scene.host.core.frame.summary_bytes()).unwrap();
    assert_eq!((summary.draw_calls, summary.triangles), (3, 25));
}

#[test]
fn the_cascade_passes_run_though_no_pass_reads_the_array_yet() {
    // the colour pass does not sample `shadow.cascades` yet (the receiver's sampling is a later task): the passes that
    // write it are kept by the graph because the array is persistent (a later frame reads it), not because a pass
    // after them reads it
    let mut scene = Scene::new(Tier::of(1, 2, 10));
    scene.sun(shadow_filter::PCF, 0.3, true);
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    let log = scene.until("draws both cascades", |log| ours(log).len() == 2);
    let graph = &scene.host.core.graph;
    assert_eq!(graph.culled_count(), 0, "no pass culled");
    assert_eq!(
        graph.order().filter(|&(_, name)| name == "shadows").count(),
        2,
        "both cascades' passes run"
    );
    assert!(
        log.passes
            .iter()
            .any(|pass| pass.label.starts_with("present")),
        "the frame has its root, present"
    );
}

#[test]
fn four_suns_draw_their_layers_in_row_order_each_timed_by_its_place_in_light_row_order() {
    let mut scene = Scene::new(Tier::of(4, 2, 11));
    // the third made is the main light: the plan gives it the first slot, then the rest in light row order
    let lights: Vec<u32> = (0..4)
        .map(|at| scene.sun(shadow_filter::PCF, 0.0, at == 2))
        .collect();
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    scene.caster(material, 3.0, 380.0);
    let log = scene.settle();
    let passes = ours(&log);
    assert_eq!(passes.len(), 8);
    let texture = layer_of(passes[0]).0;
    let made = scene.device.inner.texture(texture).unwrap();
    assert_eq!((made.width, made.depth_or_layers), (2048, 8));
    // light rows in order: lights[0] is first (name 16), lights[1] 17, lights[2] 18, lights[3] 19; slots in the
    // plan's order, main first
    let names = [2, 0, 1, 3];
    for (at, pass) in passes.iter().enumerate() {
        assert_eq!(layer_of(pass), (texture, at as u32, 1));
        let name = pass_name::SHADOW_FIRST + names[at / 2];
        assert_eq!(pass.timestamp, Some(tag(scene.drawn, name)), "pass {at}");
        let instances: u32 = pass.draws.iter().map(|d| d.instance_count).sum();
        assert_eq!(instances, 2, "both cubes, pass {at}");
    }
    let light_of = |scene: &mut Scene, row| -> u32 {
        common::read(
            &mut scene.host.core,
            CASCADES,
            CascadeView::light.index(),
            row,
        )
    };
    let order: Vec<u32> = (0..8).map(|row| light_of(&mut scene, row)).collect();
    let want: Vec<u32> = [lights[2], lights[0], lights[1], lights[3]]
        .iter()
        .flat_map(|&light| [light, light])
        .collect();
    assert_eq!(order, want);
}

#[test]
fn a_cutout_caster_tests_its_base_textures_alpha_through_its_turned_uv_set() {
    // a tier of one cascade: the sun has a plain map (task C18)
    let mut scene = Scene::new(Tier::of(1, 1, 10));
    scene.sun(shadow_filter::PCF, 0.3, true);
    let solid = scene.opaque();
    scene.caster(solid, 0.0, 400.0);
    let cut = scene
        .host
        .material(material_surface::CUTOUT, material_flags::CASTS);
    scene
        .host
        .material_uv_rotation(cut, core::f32::consts::FRAC_PI_2);
    scene.host.material_sampler(
        cut,
        (material_sampler::CLAMP_U | material_sampler::NEAREST) as u16,
    );
    let texture = scene.host.core.gpu.context.texture_alloc(
        Some(&mut scene.device),
        [4, 4, 1],
        texture_format::RGBA8_SRGB,
        1,
    );
    assert_ne!(texture, 0);
    scene.host.material_texture(cut, 0, texture);
    scene.caster(cut, 3.0, 380.0);

    // the texture not written yet: the cutout waits (never a solid card), the solid cube draws
    let log = scene.until("draws the solid caster", |log| {
        ours(log).first().is_some_and(|pass| pass.draws.len() == 1)
    });
    let solid_group = ours(&log)[0].draws[0].bind_groups[1];
    // and the layer is drawn again each frame while its cutout waits (Babylon's `drew(false)`), so it is never kept
    // without it
    let log = scene.frame();
    assert_eq!(ours(&log).len(), 1, "drawn again");
    assert_eq!(ours(&log)[0].draws.len(), 1);

    let bytes = vec![200u8; 4 * 4 * 4];
    assert_eq!(
        scene
            .host
            .core
            .gpu
            .context
            .texture_write(&mut scene.device, texture, 0, &bytes),
        Status::Ok
    );
    scene.device.take_writes();
    let log = scene.frame();
    let writes = scene.device.take_writes();
    let passes = ours(&log);
    assert_eq!(passes[0].draws.len(), 2, "the solid caster and the cutout");
    let cutout = passes[0]
        .draws
        .iter()
        .find(|d| d.bind_groups[1] != solid_group)
        .expect("the cutout binds its own material group");
    let pipeline = scene.device.inner.pipeline(cutout.pipeline).unwrap();
    assert_eq!(pipeline.fragment_entry.as_deref(), Some("fragment"));
    assert_eq!(pipeline.vertex_attributes, vec![3], "position, normal, UV");
    let view_of = |group, binding| {
        scene
            .device
            .inner
            .bind_group(group)
            .unwrap()
            .iter()
            .find(|entry| entry.binding == binding)
            .map(|entry| entry.resource)
    };
    let (Some(BindingResource::TextureView(cut_view)), Some(BindingResource::TextureView(white))) =
        (view_of(cutout.bind_groups[1], 1), view_of(solid_group, 1))
    else {
        panic!("both groups bind a texture view");
    };
    assert_ne!(
        cut_view, white,
        "the cutout binds its own texture, not the white fallback"
    );
    assert_ne!(cut_view, TextureViewId::NULL);
    // its record: the cutoff, the quarter turn's cosine and sine, the UV set's scale and offset
    let mut want = Vec::new();
    for value in [
        0.5f32,
        0.0,
        core::f64::consts::FRAC_PI_2.cos() as f32,
        1.0,
        1.0,
        1.0,
        0.0,
        0.0,
    ] {
        want.extend_from_slice(&value.to_le_bytes());
    }
    let found = writes.iter().any(|(_, _, data)| {
        data.windows(32)
            .step_by(4)
            .any(|window| near(window, &want))
    });
    assert!(found, "the cutout's material record was written");
    // a plain map is drawn whole every frame (Babylon's `ShadowGenerator` keeps no cache), both casters each time
    let log = scene.frame();
    let passes = ours(&log);
    assert_eq!(passes.len(), 1);
    assert_eq!(passes[0].draws.len(), 2);
}

/// Whether two runs of little-endian `f32`s agree within a millionth (of the larger of 1 and the value wanted).
fn near(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len()
        && a.chunks(4).zip(b.chunks(4)).all(|(x, y)| {
            let x = f32::from_le_bytes(x.try_into().unwrap());
            let y = f32::from_le_bytes(y.try_into().unwrap());
            (x - y).abs() <= 1e-6 * y.abs().max(1.0)
        })
}

#[test]
fn a_saved_layer_is_restored_in_a_later_frame_with_nothing_drawn() {
    let mut scene = Scene::new(Tier::of(1, 4, 10));
    scene.sun(shadow_filter::PCF, 0.3, true);
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    let mover = scene.caster(material, 0.0, 300.0);
    scene.settle();
    let cascades = cascades_texture(&scene);

    // the mover starts moving: each layer's still casters drawn again without it, the layer saved, the mover drawn
    // over it
    scene.begin();
    scene.place(mover, big(0.5, 300.0));
    let log = scene.end();
    let passes = ours(&log);
    assert_eq!(passes.len(), 8, "a still and a moving pass a cascade");
    assert_eq!(log.copies.len(), 4, "a save a cascade");
    let saved = log.copies[0].copy;
    assert_eq!(
        (
            saved.source,
            saved.source_layer,
            saved.destination_layer,
            saved.layers
        ),
        (cascades, 0, 0, 1),
        "layer 0 into its cache layer"
    );
    assert_ne!(saved.destination, cascades);
    // recorded after cascade 0's still pass and before its moving pass
    assert_eq!(
        log.copies[0].passes,
        1 + log.passes.iter().position(|p| p.label == LABEL).unwrap()
    );
    let cache = saved.destination;
    let made = scene.device.inner.texture(cache).unwrap();
    assert_eq!((made.width, made.depth_or_layers), (1024, 4));

    // it stops casting (gone from the casters' list): each layer restored from its cache, nothing drawn
    scene.begin();
    scene.casts(mover, false);
    let log = scene.end();
    assert!(scene
        .host
        .core
        .graph
        .history_valid(names::SHADOW_CASCADES_SAVED));
    assert!(ours(&log).is_empty(), "nothing drawn");
    assert_eq!(log.copies.len(), 4, "a restore a cascade");
    let restored = log.copies[0].copy;
    assert_eq!(
        (
            restored.source,
            restored.source_layer,
            restored.destination,
            restored.destination_layer
        ),
        (cache, 0, cascades, 0)
    );

    // frames that keep every cascade whole (no row of the pass at all): the arrays stay declared, what the cache
    // holds stays valid, nothing is drawn or copied
    for _ in 0..3 {
        let log = scene.frame();
        assert!(ours(&log).is_empty() && log.copies.is_empty());
        assert!(scene
            .host
            .core
            .graph
            .history_valid(names::SHADOW_CASCADES_SAVED));
        assert_eq!(scene.host.core.graph.culled_count(), 0);
        assert_eq!(cascades_texture(&scene), cascades);
    }
}

/// A sun's two cascades kept over a 400 m ground and a car whose first surface is glass that casts nothing and whose
/// second is paint: the scene, the car's drawable and the paint.
fn glass_and_paint() -> (Scene, u32, u32) {
    let mut scene = Scene::new(Tier::of(1, 2, 10));
    scene.sun(shadow_filter::PCF, 0.3, true);
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    let glass = scene.host.material(material_surface::OPAQUE, 0);
    let paint = scene.opaque();
    let mesh = scene.host.cube(&mut scene.device);
    let batch = scene.host.two_slot_batch(mesh, [glass, paint]);
    let car = scene.cast(batch, big(2.0, 350.0));
    scene.settle();
    assert!(ours(&scene.frame()).is_empty(), "kept");
    (scene, car, paint)
}

/// Task FX4 (finding S1), with the two tests after it: the caches are told of a caster by every material its batch
/// draws with, not by its first alone.
#[test]
fn a_caster_whose_first_material_does_not_cast_starts_moving_by_its_second() {
    let (mut scene, car, _) = glass_and_paint();
    let cascades = cascades_texture(&scene);
    scene.begin();
    scene.place(car, big(2.5, 350.0));
    assert_eq!(
        rows_of(&scene.end(), cascades),
        (
            vec![(0, true, 1), (0, false, 1), (1, true, 1), (1, false, 1)],
            vec![(true, 0), (true, 1)]
        ),
        "the still casters without it, saved, and the paint drawn over them"
    );
}

#[test]
fn an_edit_of_a_casters_second_material_draws_the_still_casters_again() {
    let (mut scene, _, paint) = glass_and_paint();
    let cascades = cascades_texture(&scene);
    scene.begin();
    scene.host.material_uv_rotation(paint, 0.5);
    assert_eq!(
        rows_of(&scene.end(), cascades),
        (vec![(0, true, 2), (1, true, 2)], vec![]),
        "the ground and the paint"
    );
    assert!(ours(&scene.frame()).is_empty(), "then kept");
}

#[test]
fn a_caster_whose_second_material_always_moves_is_a_mover() {
    let (mut scene, _, paint) = glass_and_paint();
    let cascades = cascades_texture(&scene);
    scene.begin();
    scene.host.material_flags(paint, material_flags::CASTS | material_flags::SHADOW_MOVES);
    scene.end();
    for _ in 0..4 {
        let (_, copies) = rows_of(&scene.frame(), cascades);
        assert_eq!(copies, [(false, 0), (false, 1)], "its layers restored each frame");
    }
}

/// Task FX4 (finding S8): a frame the device refuses saved nothing, so the next one restores nothing from that save.
#[test]
fn a_save_the_device_refused_is_not_restored_and_the_layer_is_drawn_again() {
    let mut scene = Scene::new(Tier::of(1, 2, 10));
    scene.sun(shadow_filter::PCF, 0.3, true);
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    scene.settle();
    let cascades = cascades_texture(&scene);
    assert!(ours(&scene.frame()).is_empty(), "kept");

    // a caster that always moves (a crossfade's batch) appears over the kept layers: they are saved as they are, with
    // no still pass before the save, and the device refuses the frame's writes
    scene.begin();
    let mesh = scene.host.cube(&mut scene.device);
    let batch = scene.host.fade_batch(mesh, material);
    scene.cast(batch, big(2.0, 350.0));
    scene.host.plan();
    scene.device.refuse_writes = true;
    let status = frame::execute_frame(&mut scene.host.core, &mut scene.device, scene.surface);
    scene.device.refuse_writes = false;
    assert_eq!(status, Status::Device);
    assert!(
        scene.device.inner.take_log().copies.is_empty(),
        "nothing was saved"
    );

    // the next frame draws each layer's still casters, saves them and draws the mover over them
    let (passes, copies) = rows_of(&scene.frame(), cascades);
    let drawn: Vec<_> = passes.iter().map(|&(layer, clear, _)| (layer, clear)).collect();
    assert_eq!(drawn, [(0, true), (0, false), (1, true), (1, false)]);
    assert_eq!(copies, [(true, 0), (true, 1)], "saves, and no restore");
}

#[test]
fn a_moving_pass_after_a_restore_loads_the_restored_layer() {
    let mut scene = Scene::new(Tier::of(1, 2, 10));
    scene.sun(shadow_filter::PCF, 0.3, true);
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    let mover = scene.caster(material, 0.0, 300.0);
    scene.settle();
    scene.begin();
    scene.place(mover, big(0.5, 300.0));
    scene.end();
    // it moves on: each layer restored from its save, then the mover drawn over it
    scene.begin();
    scene.place(mover, big(1.0, 300.0));
    let log = scene.end();
    let passes = ours(&log);
    assert_eq!(passes.len(), 2, "a moving pass a cascade");
    for (cascade, pass) in passes.iter().enumerate() {
        assert_eq!(layer_of(pass).1, cascade as u32);
        assert_eq!(
            pass.depth_load,
            Some(DepthLoad::Load),
            "drawn over the restore"
        );
        assert_eq!(pass.draws.len(), 1, "the mover alone");
    }
    assert_eq!(log.copies.len(), 2);
    // each restore is recorded just before its cascade's moving pass
    let at: Vec<usize> = log
        .passes
        .iter()
        .enumerate()
        .filter(|(_, p)| p.label == LABEL)
        .map(|(at, _)| at)
        .collect();
    for cascade in 0..2 {
        assert_eq!(log.copies[cascade].passes, at[cascade]);
        assert_eq!(log.copies[cascade].copy.destination_layer, cascade as u32);
    }
}

#[test]
fn a_tier_change_remakes_the_array_at_the_new_size_and_layers() {
    let mut scene = Scene::new(Tier::of(1, 2, 10));
    scene.sun(shadow_filter::PCF, 0.3, true);
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    let log = scene.settle();
    let before = layer_of(ours(&log)[0]).0;
    scene.frame();
    assert_eq!(
        cascades_texture(&scene),
        before,
        "a steady tier keeps its array"
    );

    scene.tier.map_log2 = 11;
    scene.tier.cascades = 3;
    let log = scene.frame();
    let passes = ours(&log);
    assert_eq!(passes.len(), 3, "every cascade drawn on the new array");
    let after = layer_of(passes[0]).0;
    assert_ne!(after, before);
    let made = scene.device.inner.texture(after).unwrap();
    assert_eq!((made.width, made.depth_or_layers), (2048, 3));
}

#[test]
fn a_frame_without_shadow_rows_declares_and_draws_nothing() {
    let mut scene = Scene::new(Tier::of(1, 4, 10));
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    // no light casts: every frame from the first, the device's whole log: no array is ever made, nothing drawn or
    // copied
    let mut logs = vec![scene.end()];
    for _ in 0..4 {
        logs.push(scene.frame());
    }
    for log in &logs {
        assert!(ours(log).is_empty());
        assert!(log.copies.is_empty());
        assert!(
            log.made_of(MadeKind::Texture)
                .all(|made| !made.label.contains("shadow.cascades")),
            "no cascade array made"
        );
        assert!(log
            .passes
            .iter()
            .any(|pass| pass.label == "gbuffer/draw/scene"));
    }
    let graph = &scene.host.core.graph;
    assert!(
        graph.order().all(|(_, name)| name != "shadows"),
        "no graph pass declared"
    );
    assert!(graph.texture(names::SHADOW_CASCADES).is_none());
}

/// The lengths of a column-major matrix's x, y and z rows.
fn axis_scale(m: &[f32; 16]) -> [f32; 3] {
    let length = |a: f32, b: f32, c: f32| (a * a + b * b + c * c).sqrt();
    [
        length(m[0], m[4], m[8]),
        length(m[1], m[5], m[9]),
        length(m[2], m[6], m[10]),
    ]
}

#[test]
fn the_receiver_block_holds_babylons_values_for_the_frames_cascaded_light() {
    let mut tier = Tier::of(1, 2, 11);
    tier.flags = tier_flags::SOFT_SHADOWS;
    tier.blend = 0.25;
    let mut scene = Scene::new(tier);
    let sun = scene.sun(shadow_filter::PCSS, 0.6, true);
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    scene.settle();
    scene.frame();
    // the block is written when it changes: change the blend so it is written again
    scene.tier.blend = 0.2;
    scene.device.take_writes();
    scene.frame();
    scene.frame();
    let writes = scene.device.take_writes();
    let block = writes
        .iter()
        .rev()
        .find(|(_, _, data)| data.len() == SHADOWS_BYTES)
        .expect("the colour pass wrote its Shadows block");

    // Babylon's values (`bindShadowLight`), worked out here from the cascade view rows the plan wrote this frame
    let rows = [scene.cascade_row(0), scene.cascade_row(1)];
    let ratio = 4.0 * (0.265f64.to_radians()).tan() as f32 * (0.6 / 0.3);
    let mut light = ShadowLightInputs {
        cascade_count: 2,
        first_layer: 0,
        filter: 1,
        kernel: 1,
        light: sun,
        normal_bias: 0.02,
        penumbra_darkness: 1.0,
        cascade_blend_factor: 1.0 / 0.2,
        depth_values: [rows[0].2, rows[0].2 + rows[0].3],
        info: [0.0, 1.0 / 2048.0, ratio * 2048.0, 0.0],
        ..ShadowLightInputs::default()
    };
    // WebGPU's half-Z directional light: depth 0 to 1
    assert_eq!(light.depth_values, [0.0, 1.0]);
    let near_scale = axis_scale(&rows[0].0);
    for (cascade, row) in rows.iter().enumerate() {
        light.matrices[cascade] = row.0;
        light.view_frustum_z[cascade] = row.1[1];
        light.frustum_lengths[cascade] = row.1[1] - row.1[0];
        let scale = axis_scale(&row.0);
        light.light_size_uv_correction[cascade] =
            [scale[0] / near_scale[0], scale[1] / near_scale[1]];
        light.depth_correction[cascade] = near_scale[2] / scale[2];
    }
    light.light_size_uv_correction[0] = [1.0, 1.0];
    light.depth_correction[0] = 1.0;
    let mut lights = [ShadowLightInputs::default(); 4];
    lights[0] = light;
    let mut want = [0u8; SHADOWS_BYTES];
    pack_shadows(&ShadowsInputs { count: 1, lights }, &mut want);
    assert!(near(&block.2, &want), "the block, word for word");
}

#[test]
fn a_sun_on_a_tier_of_one_cascade_draws_its_plain_map_every_frame_and_the_receiver_reads_it_plain()
{
    // task C18: Babylon's `ShadowGenerator` for a sun that is not cascaded (`shadowCascades` 1): one map, layer 0 of
    // `shadow.cascades` (no cascade layer before it), drawn whole every frame (no cache), no saved array
    let mut scene = Scene::new(Tier::of(1, 1, 10));
    let sun = scene.sun(shadow_filter::PCF, 0.3, true);
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    let log = scene.until("draws the plain map", |log| {
        ours(log).len() == 1 && ours(log)[0].draws.len() == 1
    });
    let (texture, layer, _) = layer_of(ours(&log)[0]);
    assert_eq!(layer, 0);
    let made = scene.device.inner.texture(texture).unwrap();
    assert_eq!((made.width, made.depth_or_layers), (1024, 1));
    assert!(scene
        .host
        .core
        .graph
        .texture(names::SHADOW_CASCADES_SAVED)
        .is_none());
    // casters nearer the sun than the box clamped to it (S5 of CM3's reviews: right, not as Babylon, whose plain
    // generator clips them), drawn upside down as every target
    let (_, split, min_z, max_z, flags) = scene.cascade_row(0);
    assert_eq!(flags, cascade_flags::FLIP_Y | cascade_flags::DEPTH_CLAMP);
    assert_eq!((split, min_z, max_z), ([0.0, 0.0], 0.0, 1.0));
    for _ in 0..3 {
        let log = scene.frame();
        assert_eq!(ours(&log).len(), 1, "drawn again");
        assert!(log.copies.is_empty());
    }
    // the receiver: the sun's slot is plain (`light.y` 1), its one matrix the plain view's
    scene.device.take_writes();
    scene.tier.blend = 0.3;
    scene.frame();
    let writes = scene.device.take_writes();
    let block = writes
        .iter()
        .rev()
        .find(|(_, _, data)| data.len() == SHADOWS_BYTES)
        .expect("the colour pass wrote its Shadows block");
    let row = scene.cascade_row(0);
    let mut light = ShadowLightInputs {
        cascade_count: 1,
        first_layer: 0,
        filter: 0,
        kernel: 1,
        light: sun,
        normal_bias: 0.02,
        plain: 1,
        penumbra_darkness: 1.0,
        cascade_blend_factor: 1.0 / 0.3,
        depth_values: [0.0, 1.0],
        info: [0.0, 1024.0, 1.0 / 1024.0, 0.0],
        ..ShadowLightInputs::default()
    };
    light.matrices[0] = row.0;
    light.view_frustum_z[0] = row.1[1];
    light.frustum_lengths[0] = row.1[1] - row.1[0];
    light.light_size_uv_correction[0] = [1.0, 1.0];
    light.depth_correction[0] = 1.0;
    let mut lights = [ShadowLightInputs::default(); 4];
    lights[0] = light;
    let mut want = [0u8; SHADOWS_BYTES];
    pack_shadows(&ShadowsInputs { count: 1, lights }, &mut want);
    assert!(near(&block.2, &want), "the block, word for word");
    // the integer words exactly (`near` reads every word as a float): the light's row and the plain flag
    let at = shadows_offset::LIGHTS + shadows_offset::LIGHT;
    let word = |k: usize| u32::from_le_bytes(block.2[at + k..at + k + 4].try_into().unwrap());
    assert_eq!([word(0), word(4)], [sun, 1], "slot 0: the sun's row, plain");
}

#[test]
fn a_sun_past_the_tiers_cascaded_lights_takes_a_plain_layer_after_the_cascades() {
    // task C18: a tier of one cascaded light and two cascades: the second sun's plain map is layer 2, the array grows
    // to three layers; every layer of the new array drawn, none cleared
    let mut scene = Scene::new(Tier::of(1, 2, 10));
    scene.sun(shadow_filter::PCF, 0.3, true);
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    scene.settle();
    let before = cascades_texture(&scene);
    scene.begin();
    scene.sun(shadow_filter::PCF, 0.3, false);
    let log = scene.end();
    let texture = cascades_texture(&scene);
    assert_ne!(
        texture, before,
        "the array is made again with the plain layer"
    );
    let made = scene.device.inner.texture(texture).unwrap();
    assert_eq!(made.depth_or_layers, 3);
    let mut layers: Vec<u32> = ours(&log).iter().map(|pass| layer_of(pass).1).collect();
    layers.sort_unstable();
    assert_eq!(layers, [0, 1, 2]);
    assert!(log
        .passes
        .iter()
        .all(|pass| pass.label != "shadows/clear/cascades"));
    // the plain layer is drawn again each frame, the cascades kept
    let log = scene.frame();
    let layers: Vec<u32> = ours(&log).iter().map(|pass| layer_of(pass).1).collect();
    assert_eq!(layers, [2]);
}

#[test]
fn a_steady_frame_reuses_its_pipelines_and_makes_nothing() {
    let mut scene = Scene::new(Tier::of(1, 2, 10));
    scene.sun(shadow_filter::PCF, 0.3, true);
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    let coloured = scene.host.cube_with(
        &mut scene.device,
        mesh_vertex_layout::POSITION_NORMAL_UV_COLOR,
    );
    let batch = scene.host.batch(coloured, material);
    scene.cast(batch, big(4.0, 380.0));
    scene.settle();
    // a camera that jumps every frame: no cascade holds, each is drawn whole every frame (Babylon's cache does the
    // same: a box that held fewer than three frames is drawn whole)
    let jump = |scene: &mut Scene| {
        scene.camera = if scene.camera == 0.0 { 50.0 } else { 0.0 };
        scene.frame()
    };
    jump(&mut scene);
    let first = jump(&mut scene);
    let pipelines: Vec<_> = ours(&first)
        .iter()
        .flat_map(|pass| pass.draws.iter().map(|d| d.pipeline))
        .collect();
    assert_eq!(pipelines.len(), 4, "two cubes in two cascades");
    let strides: Vec<_> = pipelines
        .iter()
        .map(|&p| {
            scene
                .device
                .inner
                .pipeline(p)
                .unwrap()
                .vertex_strides
                .clone()
        })
        .collect();
    assert!(
        strides.contains(&vec![32]) && strides.contains(&vec![48]),
        "the colour layout's stride counts its colour"
    );
    for _ in 0..3 {
        let log = jump(&mut scene);
        let again: Vec<_> = ours(&log)
            .iter()
            .flat_map(|pass| pass.draws.iter().map(|d| d.pipeline))
            .collect();
        assert_eq!(again, pipelines);
        assert_eq!(log.made_of(MadeKind::Pipeline).count(), 0);
        assert_eq!(log.made_of(MadeKind::BindGroup).count(), 0);
        assert_eq!(log.made_of(MadeKind::Buffer).count(), 0);
    }
}

#[test]
fn mirrored_two_sided_and_flipped_casters_get_their_winding_and_culling() {
    let mut scene = Scene::new(Tier::of(1, 2, 10));
    scene.sun(shadow_filter::PCF, 0.3, true);
    let material = scene.opaque();
    let mesh = scene.host.cube(&mut scene.device);
    // one batch, a plain and a mirrored instance: split into two draws by handedness
    let mut mirror = big(3.0, 380.0);
    mirror[0] = -380.0;
    let batch = scene.host.batch(mesh, material);
    scene.cast(batch, big(0.0, 400.0));
    scene.cast(batch, mirror);
    let two_sided = scene.host.material(
        material_surface::OPAQUE,
        material_flags::CASTS | material_flags::DOUBLE_SIDED,
    );
    scene.caster(two_sided, -3.0, 390.0);
    let log = scene.settle();
    let passes = ours(&log);
    assert_eq!(passes.len(), 2);
    for (cascade, pass) in passes.iter().enumerate() {
        // every cascade is drawn upside down (WebGPU's flip, the plan's `FLIP_Y`)
        let flags = scene.cascade_row(cascade).4;
        assert_ne!(flags & cascade_flags::FLIP_Y, 0);
        let mut seen: Vec<_> = pass
            .draws
            .iter()
            .map(|d| {
                let p = scene.device.inner.pipeline(d.pipeline).unwrap();
                (
                    p.vertex_entry.clone(),
                    p.cull,
                    p.front_face,
                    d.instance_count,
                )
            })
            .collect();
        seen.sort_by_key(|s| format!("{s:?}"));
        let (plain, flipped) = (FrontFace::Cw, FrontFace::Ccw);
        let mut want = vec![
            ("vertex_all".to_string(), CullMode::None, plain, 1),
            // a split range is drawn whole twice: each entry point drops the other handedness's instances
            ("vertex_plain".to_string(), CullMode::Back, plain, 2),
            ("vertex_mirrored".to_string(), CullMode::Back, flipped, 2),
        ];
        want.sort_by_key(|s| format!("{s:?}"));
        assert_eq!(seen, want, "cascade {cascade}");
    }
}

#[test]
fn a_steady_frame_of_cascades_saves_and_restores_allocates_nothing() {
    let mut scene = Scene::new(Tier::of(2, 2, 10));
    scene.sun(shadow_filter::PCF, 0.3, true);
    scene.sun(shadow_filter::PCSS, 0.6, false);
    let solid = scene.opaque();
    let cut = scene
        .host
        .material(material_surface::CUTOUT, material_flags::CASTS);
    scene.host.material_uv_rotation(cut, 0.5);
    let texture = scene.host.core.gpu.context.texture_alloc(
        Some(&mut scene.device),
        [4, 4, 1],
        texture_format::RGBA8_SRGB,
        1,
    );
    let bytes = vec![200u8; 4 * 4 * 4];
    assert_eq!(
        scene
            .host
            .core
            .gpu
            .context
            .texture_write(&mut scene.device, texture, 0, &bytes),
        Status::Ok
    );
    scene.host.material_texture(cut, 0, texture);
    // still: a solid cube and a cutout; moving: a solid cube and a cutout
    scene.caster(solid, 0.0, 400.0);
    scene.caster(cut, 3.0, 380.0);
    let movers = [
        scene.caster(solid, 0.0, 300.0),
        scene.caster(cut, 1.0, 290.0),
    ];
    let settled = scene.settle();
    for pass in ours(&settled) {
        assert_eq!(pass.draws.len(), 4, "every caster drawn whole");
    }
    for step in 0..4 {
        scene.begin();
        for (at, &mover) in movers.iter().enumerate() {
            let x = at as f32 + 0.1 * (step + 1) as f32;
            scene.place(mover, big(x, 300.0 - 10.0 * at as f32));
        }
        scene.host.plan();
        let (core, device, surface) = (&mut scene.host.core, &mut scene.device, scene.surface);
        let before = ALLOCATIONS.with(Cell::get);
        let status = frame::execute_frame(core, device, surface);
        let made = ALLOCATIONS.with(Cell::get) - before;
        assert_eq!(status, Status::Ok);
        // the first frame of the movers makes the saved array (a new texture's view and the pool's slot); every frame
        // after it is steady
        if step > 0 {
            assert_eq!(made, 0, "allocations in frame {step} of the movers");
        }
        let log = scene.device.inner.take_log();
        let passes = ours(&log);
        if step == 0 {
            // they start moving: the still casters drawn again without them, saved, the movers drawn over
            assert_eq!(passes.len(), 8, "a still and a moving pass a cascade");
            assert_eq!(log.copies.len(), 4, "a save a cascade");
            for pair in passes.chunks(2) {
                assert_eq!(pair[0].depth_load, Some(DepthLoad::Clear(1.0)));
                assert_eq!(pair[0].draws.len(), 2, "the still solid caster and cutout");
                assert_eq!(pair[1].depth_load, Some(DepthLoad::Load));
                assert_eq!(pair[1].draws.len(), 2, "the moving solid caster and cutout");
            }
        } else {
            // steady: each layer restored, the movers drawn over it
            assert_eq!(passes.len(), 4, "a moving pass a cascade");
            assert_eq!(log.copies.len(), 4, "a restore a cascade");
            for pass in &passes {
                assert_eq!(pass.depth_load, Some(DepthLoad::Load));
                assert_eq!(pass.draws.len(), 2, "the moving solid caster and cutout");
            }
        }
    }
}

// --- The plan's timing against Babylon's (task J1) --------------------------------------------------------------

/// Each cascade pass of `log` as (layer, cleared, draws) and its copies as (source is the cascades' array, layer).
fn rows_of(
    log: &render_null::DrawLog,
    cascades: TextureId,
) -> (Vec<(u32, bool, usize)>, Vec<(bool, u32)>) {
    let passes = ours(log)
        .iter()
        .map(|pass| {
            (
                layer_of(pass).1,
                pass.depth_load == Some(DepthLoad::Clear(1.0)),
                pass.draws.len(),
            )
        })
        .collect();
    let copies = log
        .copies
        .iter()
        .map(|copy| {
            let saved = copy.copy.source == cascades;
            let layer = if saved {
                copy.copy.source_layer
            } else {
                copy.copy.destination_layer
            };
            (saved, layer)
        })
        .collect();
    (passes, copies)
}

#[test]
fn the_cache_redraws_on_the_frame_a_caster_appears_starts_moving_and_stops_as_babylons_does() {
    let mut scene = Scene::new(Tier::of(1, 2, 10));
    scene.sun(shadow_filter::PCF, 0.3, true);
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    scene.settle();
    let cascades = cascades_texture(&scene);
    assert!(ours(&scene.frame()).is_empty(), "kept");

    // a caster appears (Babylon: a first sight counts as settled, its box a changed one): the still casters are drawn
    // again with it on that frame
    scene.begin();
    let other = scene.caster(material, 2.0, 350.0);
    let log = scene.end();
    assert_eq!(
        rows_of(&log, cascades),
        (vec![(0, true, 2), (1, true, 2)], vec![]),
        "drawn again with it, the frame it appears"
    );
    assert!(ours(&scene.frame()).is_empty(), "kept");

    // it starts moving: on that frame the still casters are drawn again without it (the box it stood in is a changed
    // one), the layer saved, and the mover drawn over it
    scene.begin();
    scene.place(other, big(2.5, 350.0));
    let log = scene.end();
    assert_eq!(
        rows_of(&log, cascades),
        (
            vec![(0, true, 1), (0, false, 1), (1, true, 1), (1, false, 1)],
            vec![(true, 0), (true, 1)]
        ),
        "the frame it starts moving"
    );

    // it moves on, then stands: a mover until its settle time (doubled: it moved after it had settled) is up, each
    // frame its layers restored and it drawn over them
    scene.begin();
    scene.place(other, big(3.0, 350.0));
    let moved = scene.end();
    let steady = (
        vec![(0, false, 1), (1, false, 1)],
        vec![(false, 0), (false, 1)],
    );
    assert_eq!(rows_of(&moved, cascades), steady);
    for frame in 1..u32::from(SETTLE) * 2 {
        assert_eq!(
            rows_of(&scene.frame(), cascades),
            steady,
            "frame {frame} after its last move"
        );
    }
    // its settle time is up (`stepCasterMotion`: still once `frame - movedAt >= settle`): the still casters are drawn
    // again with it where it stands, on that frame, and nothing is restored
    let log = scene.frame();
    assert_eq!(
        rows_of(&log, cascades),
        (vec![(0, true, 2), (1, true, 2)], vec![]),
        "the frame it stops"
    );
    assert!(ours(&scene.frame()).is_empty(), "kept");

    // it goes (no longer casts): the still casters are drawn again without it on that frame
    scene.begin();
    scene.casts(other, false);
    let log = scene.end();
    assert_eq!(
        rows_of(&log, cascades),
        (vec![(0, true, 1), (1, true, 1)], vec![]),
        "the frame it goes"
    );
}

#[test]
fn a_cascades_mover_is_drawn_from_the_frame_it_first_moves_until_it_stops_and_kept_with_it() {
    let mut scene = Scene::new(Tier::of(1, 2, 10));
    scene.sun(shadow_filter::PCF, 0.3, true);
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    let mover = scene.caster(material, 2.0, 350.0);
    scene.settle();
    assert!(ours(&scene.frame()).is_empty(), "kept");

    // frames N, N + 1 and N + 2: each layer's moving pass draws the mover (one instance) over the still casters
    for (step, x) in [2.5f32, 3.0, 3.5].into_iter().enumerate() {
        scene.begin();
        scene.place(mover, big(x, 350.0));
        let log = scene.end();
        let moving: Vec<(u32, u32)> = ours(&log)
            .iter()
            .filter(|pass| pass.depth_load == Some(DepthLoad::Load))
            .map(|pass| {
                (
                    layer_of(pass).1,
                    pass.draws.iter().map(|d| d.instance_count).sum(),
                )
            })
            .collect();
        assert_eq!(moving, vec![(0, 1), (1, 1)], "frame N + {step}");
    }
    // it stops: the layers are drawn whole with it once, then kept
    let mut last = None;
    for _ in 0..PATIENCE {
        let log = scene.frame();
        if ours(&log).is_empty() && log.copies.is_empty() {
            break;
        }
        last = Some(rows_of(&log, cascades_texture(&scene)));
    }
    assert_eq!(last, Some((vec![(0, true, 2), (1, true, 2)], vec![])));
    assert!(ours(&scene.frame()).is_empty(), "then kept");
}

#[test]
fn a_device_handed_over_unannounced_restores_nothing_from_its_new_saved_array_and_clears_what_it_does_not_draw(
) {
    // `frame::execute_frame`: a device handed over without `device_attached` is read by the next plan, so this frame's
    // plan still restores each layer and draws its mover over it, onto arrays the new device has just made
    let mut scene = Scene::new(Tier::of(1, 2, 10));
    scene.sun(shadow_filter::PCF, 0.3, true);
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    let mover = scene.caster(material, 0.0, 300.0);
    scene.settle();
    for x in [0.5, 1.0] {
        scene.begin();
        scene.place(mover, big(x, 300.0));
        scene.end();
    }
    scene.device = Watched::new();
    scene.surface = 0;
    scene.begin();
    scene.place(mover, big(1.5, 300.0));
    let log = scene.end();
    let cascades = cascades_texture(&scene);
    let (passes, copies) = rows_of(&log, cascades);
    // the restores are skipped: the new saved array is zeroed, and copied it would read as shadow everywhere
    assert!(
        copies.iter().all(|&(saved, _)| saved),
        "no restore from the new saved array: {copies:?}"
    );
    assert!(
        passes.iter().all(|&(_, cleared, _)| !cleared),
        "the plan drew no layer whole: {passes:?}"
    );
    // a layer never drawn reads as lit: on the array's first frame each layer the frame does not clear by drawing it is
    // cleared to the far depth (before the movers are drawn over it), and forgotten
    let clears: Vec<u32> = log
        .passes
        .iter()
        .filter(|pass| pass.label == "shadows/clear/cascades")
        .map(|pass| {
            assert_eq!(pass.depth_load, Some(DepthLoad::Clear(1.0)));
            layer_of(pass).1
        })
        .collect();
    assert_eq!(clears, vec![0, 1], "both layers cleared");
    let first_clear = log
        .passes
        .iter()
        .position(|pass| pass.label == "shadows/clear/cascades")
        .unwrap();
    let first_mover = log
        .passes
        .iter()
        .position(|pass| pass.label == LABEL)
        .unwrap();
    assert!(
        first_clear < first_mover,
        "cleared before the movers are drawn"
    );
    // the next frame draws every layer whole again
    scene.begin();
    scene.place(mover, big(2.0, 300.0));
    let (passes, _) = rows_of(&scene.end(), cascades_texture(&scene));
    let redrawn: Vec<u32> = passes
        .iter()
        .filter(|&&(_, cleared, _)| cleared)
        .map(|&(layer, _, _)| layer)
        .collect();
    assert_eq!(redrawn, vec![0, 1], "drawn again: {passes:?}");
}

#[test]
fn a_new_device_restores_nothing_it_never_held_and_draws_every_cascade() {
    let mut scene = Scene::new(Tier::of(1, 2, 10));
    scene.sun(shadow_filter::PCF, 0.3, true);
    let material = scene.opaque();
    scene.caster(material, 0.0, 400.0);
    let mover = scene.caster(material, 0.0, 300.0);
    scene.settle();
    scene.begin();
    scene.place(mover, big(0.5, 300.0));
    scene.end();
    scene.begin();
    scene.place(mover, big(1.0, 300.0));
    let log = scene.end();
    assert_eq!(
        log.copies.len(),
        2,
        "the layers restored each frame the mover moves"
    );

    // the device is lost and the host attaches its replacement (`device_attach_web`); the mover moves on
    scene.device = Watched::new();
    frame::device_attached(&mut scene.host.core, scene.device.epoch());
    scene.surface = 0;
    scene.begin();
    scene.place(mover, big(1.5, 300.0));
    let log = scene.end();
    let cascades = cascades_texture(&scene);
    let (passes, copies) = rows_of(&log, cascades);
    assert!(
        copies.iter().all(|&(saved, _)| saved),
        "no restore from a saved layer the new device never had: {copies:?}"
    );
    let cleared: Vec<u32> = passes
        .iter()
        .filter(|&&(_, cleared, _)| cleared)
        .map(|&(layer, _, _)| layer)
        .collect();
    assert_eq!(cleared, vec![0, 1], "every cascade drawn again: {passes:?}");
}

// --- What the suns' receiver's oracle reads (task K126) ---------------------------------------------------------------

/// The words of a cascade's uniform record (`caster.wgsl`'s `Cascade`).
const CASTER_RECORD: usize = 24;

/// The records the cascade pass wrote for the first `rows` cascade view rows, and the `Shadows` block the colour pass
/// wrote: what the caster shader and the receiver read, as the last writes of `scene`'s device hold them.
fn sun_words(scene: &mut Scene, rows: usize) -> (Vec<u32>, Vec<u32>) {
    let words = |bytes: &[u8]| -> Vec<u32> {
        bytes.chunks_exact(4).map(|w| u32::from_le_bytes(w.try_into().unwrap())).collect()
    };
    let mut records = Vec::new();
    for row in 0..rows {
        let matrix = scene.cascade_row(row).0.map(f32::to_bits);
        let found = scene.device.writes.iter().rev().find_map(|(_, _, bytes)| {
            let written = words(bytes);
            let mut starts = (0..written.len().saturating_sub(CASTER_RECORD - 1)).step_by(4);
            starts.find(|&at| written[at..at + 16] == matrix).map(|at| written[at..at + CASTER_RECORD].to_vec())
        });
        records.extend(found.expect("the row's record was written"));
    }
    let block = scene.device.writes.iter().rev().find(|(_, _, bytes)| bytes.len() == SHADOWS_BYTES);
    (records, words(&block.expect("the Shadows block was written").2))
}

/// The suns' maps as they are drawn and as they are read, for render-shader's `sun_shadows.rs`: it draws a scene through
/// the caster shader with these records and reads it through the receiver with these blocks, against rays
/// (`kernel_cases/mod.rs` says how the file is written). Two cascades and a plain map, each of PCF's kernels and PCSS,
/// and the light's normal bias off and twice its default.
#[test]
fn the_suns_records_are_what_the_receivers_oracle_reads() {
    let mut out = kernel_cases::Vectors::new("sun_shadows");
    let pcf = shadow_filter::PCF;
    for (map, cascades) in [("cascades", 2u8), ("plain", 1)] {
        for (name, filter, softness, normal_bias) in [
            ("pcf1", pcf, 0.0, 0.02),
            ("pcf3", pcf, 0.3, 0.02),
            ("pcf5", pcf, 1.0, 0.02),
            ("pcss", shadow_filter::PCSS, 0.3, 0.02),
            ("pcf3 none", pcf, 0.3, 0.0),
            ("pcf3 twice", pcf, 0.3, 0.04),
        ] {
            let mut tier = Tier::of(1, cascades, 11);
            tier.flags = tier_flags::SOFT_SHADOWS;
            let mut scene = Scene::new(tier);
            let sun = scene.sun(filter, softness, true);
            // the engine's default depth bias (`Light.shadowBias`)
            scene.light_write(sun as usize, Light::shadow_params.index(), [0.0005f32, normal_bias, softness, 100.0]);
            let material = scene.opaque();
            scene.caster(material, 0.0, 20.0);
            scene.end();
            for _ in 0..PATIENCE {
                scene.frame();
            }
            let rows = usize::from(cascades);
            let (records, block) = sun_words(&mut scene, rows);
            let flags: Vec<u32> = (0..rows).map(|row| u32::from(scene.cascade_row(row).4)).collect();
            let clamped = flags.iter().all(|flags| flags & u32::from(cascade_flags::DEPTH_CLAMP) != 0);
            // a plain map's PCSS reads how far off a caster is: its depths are as they are
            assert_eq!(clamped, filter == pcf, "{map} {name}");
            out.case(&format!("{map} {name}"));
            out.bind("map", &[1 << 11, u32::from(clamped), rows as u32]);
            out.bind("cascade", &records);
            out.bind("shadows", &block);
        }
    }
    out.hold("sun_shadows.txt");
}
