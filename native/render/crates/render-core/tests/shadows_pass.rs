//! The core frame's cascade pass (task C17, `render-core/src/passes/shadows.rs`) on the null device, over
//! `gbuffer_host`'s World-less scene: the pass rows (kinds 2, 5 and 6 into `shadow.cascades`) and cascade view rows
//! task F8 will write are written here by hand, as its contract says (`shadows.rs`' header), with the casters pass row
//! (kind 1) the casters stage builds each cascade's ranges from. What the pass did is read from the null device's log
//! (render passes, their depth views, loads, timestamps and draws; copies; textures; pipelines; buffer writes).

mod gbuffer_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use gbuffer_host::{at_x, common, Host, ViewRow, Watched, IN_DEVICE};
use render_abi::tables::{
    cascade_flags, frame_flags, light_flags, light_kind, material_flags, material_sampler,
    material_surface, mesh_vertex_layout, pass_kind, pass_name, pass_which, shadow_filter,
    shadow_quality, shadow_target, tier_flags,
};
use render_abi::{drawable_flags, CascadeView, Drawable, Light, Pass, View};
use render_core::gpu::texture_format;
use render_core::graph::names;
use render_core::{frame, passes, FrameSettings, Status};
use render_device::{
    BindingResource, CullMode, DepthLoad, FrontFace, TextureFormat, TextureId, TextureViewId,
};
use render_null::{MadeKind, PassRecord};
use render_shader::colour::{pack_shadows, ShadowLightInputs, ShadowsInputs, SHADOWS_BYTES};

const DRAWABLE: u32 = 1;
const VIEWS: u32 = 7;
const PASSES: u32 = 8;
const CASCADES: u32 = 9;
const LIGHTS: u32 = 14;
/// The render pass the cascade pass records.
const LABEL: &str = "shadows/casters/cascades";
/// The light table's one dirty group.
const ALL: u8 = 1;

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

/// A cascade view row, as F8 writes it.
#[derive(Clone, Copy, Debug)]
struct Cascade {
    light: u32,
    layer: u8,
    flags: u16,
    map_size: u16,
    view_projection: [f32; 16],
    split: [f32; 2],
    min_z: f32,
    max_z: f32,
}

/// A shadow pass row, as F8 writes it.
#[derive(Clone, Copy, Debug)]
struct Row {
    kind: u8,
    which: u8,
    view: u16,
    target: u16,
    source: u16,
    load: u8,
}

fn draw(view: u16, layer: u16) -> Row {
    Row {
        kind: pass_kind::CASCADE,
        which: pass_which::ALL,
        view,
        target: layer,
        source: 0,
        load: 0,
    }
}

fn save(layer: u16, cache: u16) -> Row {
    Row {
        kind: pass_kind::CACHE_SAVE,
        which: 0,
        view: 0,
        target: layer,
        source: cache,
        load: 0,
    }
}

fn restore(cache: u16, layer: u16) -> Row {
    Row {
        kind: pass_kind::CACHE_RESTORE,
        which: 0,
        view: 0,
        target: layer,
        source: cache,
        load: 0,
    }
}

/// A scale matrix (an orthographic cascade `2 / extent` wide).
fn scale(x: f32, z: f32) -> [f32; 16] {
    let mut m = at_x(0.0);
    m[0] = x;
    m[5] = x;
    m[10] = z;
    m
}

/// The tier and the frame's shadow rows.
#[derive(Clone, Debug)]
struct Shadows {
    lights: u8,
    cascades: u8,
    map_log2: u8,
    tier: u8,
    blend: f32,
    views: Vec<Cascade>,
    rows: Vec<Row>,
}

impl Shadows {
    fn tier(lights: u8, cascades: u8, map_log2: u8) -> Shadows {
        Shadows {
            lights,
            cascades,
            map_log2,
            tier: 0,
            blend: 0.0,
            views: Vec::new(),
            rows: Vec::new(),
        }
    }

    /// Light `light`'s cascades at layers from `first`, each drawn whole (cleared) this frame.
    fn light(&mut self, light: u32, first: u8, count: u8) {
        for cascade in 0..count {
            let view = self.views.len() as u16;
            let near = 2.0 + 10.0 * f32::from(cascade);
            self.views.push(Cascade {
                light,
                layer: first + cascade,
                flags: 0,
                map_size: 0,
                view_projection: scale(1.0 / (1.0 + f32::from(cascade)), 0.01),
                split: [near - 2.0, near + 8.0],
                min_z: -10.0,
                max_z: 90.0,
            });
            self.rows.push(draw(view, u16::from(first + cascade)));
        }
    }
}

/// The test's host: `gbuffer_host`'s scene, one whole-canvas camera, and the frame's number.
struct Scene {
    host: Host,
    device: Watched,
    surface: u32,
    number: u32,
    shadows: Shadows,
}

impl Scene {
    fn new(shadows: Shadows) -> Scene {
        let mut host = Host::new();
        host.capacities.passes = 32;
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
        let mut scene = Scene {
            host,
            device,
            surface,
            number: 0,
            shadows,
        };
        scene.begin();
        scene
    }

    fn put<T>(&mut self, table: u32, column: usize, row: usize, value: T) {
        // SAFETY: `cell` checked the row; each column is written with its own row type.
        unsafe { common::cell::<T>(&mut self.host.core, table, column, row).write(value) };
    }

    /// `frame_begin` on a core frame with the tier's shadow settings, then the rows the host and F8 write: the camera
    /// and its geometry pass row, the casters pass row, the shadow rows, the cascade view rows.
    fn begin(&mut self) {
        self.number += 1;
        let s = self.shadows.clone();
        let settings = FrameSettings {
            frame: self.number,
            flags: frame_flags::CORE_FRAME,
            view_count: 1,
            pass_count: 2 + s.rows.len() as u16,
            cascade_count: s.views.len() as u16,
            shadow_quality: shadow_quality::HIGH,
            shadow_map_log2: s.map_log2,
            shadow_cascades: s.cascades,
            cascaded_lights: s.lights,
            tier_flags: s.tier,
            cascade_blend: s.blend,
            ..FrameSettings::default()
        };
        assert_eq!(
            frame::frame_begin(&mut self.host.core, &self.host.capacities, &settings),
            Status::Ok
        );
        let identity = at_x(0.0);
        let camera = self.host.views[0];
        self.put(VIEWS, View::kind.index(), 0, 0u8);
        self.put(VIEWS, View::rect.index(), 0, camera.rect);
        self.put(VIEWS, View::view_projection.index(), 0, identity);
        self.put(VIEWS, View::prev_view_projection.index(), 0, identity);
        self.put(VIEWS, View::view_matrix.index(), 0, identity);
        self.put(VIEWS, View::projection.index(), 0, identity);
        self.put(VIEWS, View::planes.index(), 0, camera.planes);
        self.put(VIEWS, View::geometry_targets.index(), 0, camera.targets);
        self.put(VIEWS, View::far.index(), 0, camera.far);
        let host_rows = [
            Row {
                kind: pass_kind::GEOMETRY,
                which: 0,
                view: 0,
                target: 0,
                source: 0,
                load: 0,
            },
            Row {
                kind: 1, // the casters pass
                which: 0,
                view: 0,
                target: 0,
                source: 0,
                load: 0,
            },
        ];
        for (at, row) in host_rows.iter().chain(&s.rows).enumerate() {
            let shadow = at >= 2;
            self.put(PASSES, Pass::kind.index(), at, row.kind);
            self.put(PASSES, Pass::which.index(), at, row.which);
            self.put(PASSES, Pass::flags.index(), at, 0u16);
            self.put(PASSES, Pass::view.index(), at, row.view);
            self.put(PASSES, Pass::layer_mask_lo.index(), at, u16::MAX);
            self.put(PASSES, Pass::layer_mask_hi.index(), at, u16::MAX);
            let target = if shadow { shadow_target::CASCADES } else { 0 };
            self.put(PASSES, Pass::graph_target.index(), at, target);
            self.put(PASSES, Pass::target_layer.index(), at, row.target);
            self.put(PASSES, Pass::source_layer.index(), at, row.source);
            self.put(PASSES, Pass::load_mask.index(), at, row.load);
        }
        for (at, view) in s.views.iter().enumerate() {
            self.put(CASCADES, CascadeView::light.index(), at, view.light);
            self.put(CASCADES, CascadeView::layer.index(), at, view.layer);
            self.put(CASCADES, CascadeView::flags.index(), at, view.flags);
            self.put(CASCADES, CascadeView::map_size.index(), at, view.map_size);
            self.put(CASCADES, CascadeView::plane_count.index(), at, 0u8);
            self.put(CASCADES, CascadeView::caster_size.index(), at, [0.0f32; 4]);
            let m = view.view_projection;
            self.put(CASCADES, CascadeView::view_projection.index(), at, m);
            self.put(CASCADES, CascadeView::depth_bias.index(), at, 0.001f32);
            self.put(CASCADES, CascadeView::normal_bias.index(), at, 0.02f32);
            self.put(CASCADES, CascadeView::min_z.index(), at, view.min_z);
            self.put(CASCADES, CascadeView::max_z.index(), at, view.max_z);
            let dir = [0.0f32, -1.0, 0.0, 0.0];
            self.put(CASCADES, CascadeView::light_dir.index(), at, dir);
            self.put(CASCADES, CascadeView::split.index(), at, view.split);
        }
    }

    /// A directional light that casts cascaded shadows, filtering with `filter` at `softness`: its row.
    fn sun(&mut self, filter: u8, softness: f32) -> u32 {
        let handle = render_core::scene::try_alloc(&mut self.host.core.scene, LIGHTS);
        assert_ne!(handle, 0);
        let log_rows = self.host.capacities.log_rows;
        let row = common::row(handle);
        let core = &mut self.host.core;
        let flags = light_flags::LIVE
            | light_flags::ENABLED
            | light_flags::CASTS_SHADOWS
            | light_flags::CASCADED;
        common::write(
            core,
            LIGHTS,
            Light::flags.index(),
            row,
            flags,
            ALL,
            log_rows,
        );
        let kind = light_kind::DIRECTIONAL;
        common::write(core, LIGHTS, Light::kind.index(), row, kind, ALL, log_rows);
        let dir = [0.0f32, -1.0, 0.0, 0.0];
        common::write(
            core,
            LIGHTS,
            Light::direction.index(),
            row,
            dir,
            ALL,
            log_rows,
        );
        common::write(
            core,
            LIGHTS,
            Light::shadow_filter.index(),
            row,
            filter,
            ALL,
            log_rows,
        );
        let size = 0.53f32.to_radians();
        common::write(
            core,
            LIGHTS,
            Light::source_size.index(),
            row,
            size,
            ALL,
            log_rows,
        );
        let params = [0.001f32, 0.02, softness, 100.0];
        common::write(
            core,
            LIGHTS,
            Light::shadow_params.index(),
            row,
            params,
            ALL,
            log_rows,
        );
        row as u32
    }

    /// A cube of `material` that casts, at `x`.
    fn caster(&mut self, material: u32, x: f32) -> u32 {
        let mesh = self.host.cube(&mut self.device);
        self.caster_of(mesh, material, x)
    }

    /// A batch of `mesh` and `material` with one caster at `x`.
    fn caster_of(&mut self, mesh: u32, material: u32, x: f32) -> u32 {
        let batch = self.host.batch(mesh, material);
        self.cast(batch, at_x(x))
    }

    /// A drawable of `batch` at `world` that casts.
    fn cast(&mut self, batch: u32, world: [f32; 16]) -> u32 {
        let drawable = self.host.drawable(batch, world);
        let flags = drawable_flags::LIVE | drawable_flags::VISIBLE | drawable_flags::CAST_SHADOW;
        let log_rows = self.host.capacities.log_rows;
        let group = common::group("FLAGS");
        let row = common::row(drawable);
        common::write(
            &mut self.host.core,
            DRAWABLE,
            Drawable::flags.index(),
            row,
            flags,
            group,
            log_rows,
        );
        drawable
    }

    fn opaque(&mut self) -> u32 {
        self.host
            .material(material_surface::OPAQUE, material_flags::CASTS)
    }

    /// Ends the frame begun (plan, execute).
    fn end(&mut self) {
        self.host.plan();
        let status = frame::execute_frame(&mut self.host.core, &mut self.device, self.surface);
        assert_eq!(status, Status::Ok);
    }

    /// Ends the first frame and runs two more: the layouts, then the keys, then the draws.
    fn settle(&mut self) {
        self.end();
        for _ in 0..8 {
            self.frame();
        }
        self.device.inner.take_log();
        self.device.take_writes();
    }

    /// A whole frame with the rows of `self.shadows`; the log.
    fn frame(&mut self) -> render_null::DrawLog {
        self.begin();
        self.end();
        self.device.inner.take_log()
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

#[test]
fn one_sun_draws_each_cascade_into_its_layer_cleared_and_timed_under_the_first_name() {
    let mut scene = Scene::new(Shadows::tier(1, 4, 10));
    let sun = scene.sun(shadow_filter::PCF, 0.3);
    scene.shadows.light(sun, 0, 4);
    let material = scene.opaque();
    scene.caster(material, 0.0);
    scene.settle();
    let log = scene.frame();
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
            Some(tag(scene.number, pass_name::SHADOW_FIRST))
        );
        assert_eq!(pass.draws.len(), 1, "the cube, once");
        let drawn = &pass.draws[0];
        assert_eq!((drawn.first, drawn.count, drawn.instance_count), (0, 36, 1));
        let pipeline = scene.device.inner.pipeline(drawn.pipeline).unwrap();
        assert_eq!(pipeline.vertex_entry, "vertex_all");
        assert_eq!(
            pipeline.fragment_entry, None,
            "a solid caster writes depth only"
        );
        assert_eq!(
            (pipeline.cull, pipeline.front_face),
            (CullMode::Back, FrontFace::Ccw)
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
}

#[test]
fn four_suns_draw_their_layers_in_row_order_each_timed_by_its_place_in_light_row_order() {
    let mut scene = Scene::new(Shadows::tier(4, 2, 11));
    let lights: Vec<u32> = (0..4).map(|_| scene.sun(shadow_filter::PCF, 0.0)).collect();
    // F8's order: the main light first (the third made), then the rest in light row order
    let order = [lights[2], lights[0], lights[1], lights[3]];
    for (slot, &light) in order.iter().enumerate() {
        scene.shadows.light(light, 2 * slot as u8, 2);
    }
    let material = scene.opaque();
    scene.caster(material, 0.0);
    scene.caster(material, 3.0);
    scene.settle();
    let log = scene.frame();
    let passes = ours(&log);
    assert_eq!(passes.len(), 8);
    let texture = layer_of(passes[0]).0;
    let made = scene.device.inner.texture(texture).unwrap();
    assert_eq!((made.width, made.depth_or_layers), (2048, 8));
    // light rows in order: lights[0] is first (name 16), lights[1] 17, lights[2] 18, lights[3] 19
    let names = [2, 0, 1, 3];
    for (at, pass) in passes.iter().enumerate() {
        assert_eq!(layer_of(pass), (texture, at as u32, 1));
        let name = pass_name::SHADOW_FIRST + names[at / 2];
        assert_eq!(pass.timestamp, Some(tag(scene.number, name)), "pass {at}");
        let instances: u32 = pass.draws.iter().map(|d| d.instance_count).sum();
        assert_eq!(instances, 2, "both cubes, pass {at}");
    }
}

#[test]
fn a_cutout_caster_tests_its_base_textures_alpha_through_its_turned_uv_set() {
    let mut scene = Scene::new(Shadows::tier(1, 1, 10));
    let sun = scene.sun(shadow_filter::PCF, 0.3);
    scene.shadows.light(sun, 0, 1);
    let solid = scene.opaque();
    scene.caster(solid, 0.0);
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
    scene.caster(cut, 3.0);
    scene.settle();

    // the texture not written yet: the cutout waits (never a solid card), the solid cube draws
    let log = scene.frame();
    let passes = ours(&log);
    assert_eq!(passes[0].draws.len(), 1, "only the solid caster");
    let solid_group = passes[0].draws[0].bind_groups[1];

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
    let mut shadows = Shadows::tier(1, 4, 10);
    let mut scene = Scene::new(shadows.clone());
    let sun = scene.sun(shadow_filter::PCF, 0.3);
    shadows.light(sun, 0, 1);
    shadows.rows.push(save(0, 2));
    scene.shadows = shadows.clone();
    let material = scene.opaque();
    scene.caster(material, 0.0);
    scene.settle();
    let log = scene.frame();
    let passes = ours(&log);
    assert_eq!(passes.len(), 1);
    let cascades = layer_of(passes[0]).0;
    assert_eq!(log.copies.len(), 1, "the save");
    let saved = log.copies[0].copy;
    assert_eq!(
        (
            saved.source,
            saved.source_layer,
            saved.destination_layer,
            saved.layers
        ),
        (cascades, 0, 2, 1)
    );
    assert_ne!(saved.destination, cascades);
    assert_eq!(
        log.copies[0].passes,
        1 + log.passes.iter().position(|p| p.label == LABEL).unwrap()
    );
    let cache = saved.destination;
    let made = scene.device.inner.texture(cache).unwrap();
    assert_eq!((made.width, made.depth_or_layers), (1024, 4));

    // frames that keep the cascade whole (no row of the pass at all): the arrays stay declared, what the cache holds
    // stays valid, nothing is drawn or copied
    shadows.rows = Vec::new();
    shadows.views[0].flags = cascade_flags::CACHED;
    scene.shadows = shadows.clone();
    for _ in 0..3 {
        let log = scene.frame();
        assert!(ours(&log).is_empty() && log.copies.is_empty());
        assert!(scene
            .host
            .core
            .graph
            .history_valid(names::SHADOW_CASCADES_SAVED));
        assert_eq!(scene.host.core.graph.culled_count(), 0);
    }

    // a later frame: its layer restored from the cache, nothing drawn
    shadows.rows = vec![restore(2, 0)];
    scene.shadows = shadows;
    let log = scene.frame();
    assert!(scene
        .host
        .core
        .graph
        .history_valid(names::SHADOW_CASCADES_SAVED));
    assert!(ours(&log).is_empty(), "nothing drawn");
    assert_eq!(log.copies.len(), 1, "the restore");
    let restored = log.copies[0].copy;
    assert_eq!(
        (
            restored.source,
            restored.source_layer,
            restored.destination,
            restored.destination_layer
        ),
        (cache, 2, cascades, 0)
    );
}

#[test]
fn a_moving_pass_after_a_restore_loads_the_restored_layer() {
    let mut shadows = Shadows::tier(1, 2, 10);
    let mut scene = Scene::new(shadows.clone());
    let sun = scene.sun(shadow_filter::PCF, 0.3);
    shadows.light(sun, 0, 2);
    // cascade 1: restored from cache layer 1, then its moving casters drawn over it
    shadows.rows[1] = restore(1, 1);
    shadows.rows.push(Row {
        which: pass_which::MOVING,
        load: 1,
        ..draw(1, 1)
    });
    scene.shadows = shadows;
    let material = scene.opaque();
    scene.caster(material, 0.0);
    scene.settle();
    let log = scene.frame();
    let passes = ours(&log);
    assert_eq!(passes.len(), 2);
    assert_eq!(passes[0].depth_load, Some(DepthLoad::Clear(1.0)));
    assert_eq!(layer_of(passes[1]).1, 1);
    assert_eq!(
        passes[1].depth_load,
        Some(DepthLoad::Load),
        "drawn over the restore"
    );
    assert_eq!(log.copies.len(), 1);
    // the copy is recorded after cascade 0's pass and before cascade 1's
    let first = log.passes.iter().position(|p| p.label == LABEL).unwrap();
    assert_eq!(log.copies[0].passes, first + 1);
    assert_eq!(log.copies[0].copy.destination_layer, 1);
}

#[test]
fn a_tier_change_remakes_the_array_at_the_new_size_and_layers() {
    let mut shadows = Shadows::tier(1, 2, 10);
    let mut scene = Scene::new(shadows.clone());
    let sun = scene.sun(shadow_filter::PCF, 0.3);
    shadows.light(sun, 0, 2);
    scene.shadows = shadows.clone();
    let material = scene.opaque();
    scene.caster(material, 0.0);
    scene.settle();
    let log = scene.frame();
    let before = layer_of(ours(&log)[0]).0;
    let again = scene.frame();
    assert_eq!(
        layer_of(ours(&again)[0]).0,
        before,
        "a steady tier keeps its array"
    );

    shadows.map_log2 = 11;
    shadows.cascades = 3;
    scene.shadows = shadows;
    let log = scene.frame();
    let after = layer_of(ours(&log)[0]).0;
    assert_ne!(after, before);
    let made = scene.device.inner.texture(after).unwrap();
    assert_eq!((made.width, made.depth_or_layers), (2048, 3));
}

#[test]
fn a_frame_without_shadow_rows_declares_and_draws_nothing() {
    let mut scene = Scene::new(Shadows::tier(1, 4, 10));
    let material = scene.opaque();
    scene.caster(material, 0.0);
    // every frame from the first, the device's whole log: no array is ever made, nothing drawn or copied
    scene.end();
    let mut logs = vec![scene.device.inner.take_log()];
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

#[test]
fn the_receiver_block_holds_babylons_values_for_the_frames_cascaded_light() {
    let mut shadows = Shadows::tier(1, 2, 11);
    shadows.tier = tier_flags::SOFT_SHADOWS;
    shadows.blend = 0.25;
    let mut scene = Scene::new(shadows.clone());
    let sun = scene.sun(shadow_filter::PCSS, 0.6);
    shadows.light(sun, 0, 2);
    scene.shadows = shadows.clone();
    let material = scene.opaque();
    scene.caster(material, 0.0);
    scene.settle();
    scene.frame();
    // the block is written when it changes: change the blend so it is written again. The dispatcher hands the
    // receiver to the colour pass after the colour pass's setup packed its block (`passes/mod.rs`), so the values of
    // a frame reach the buffer the frame after: two frames, the last write
    shadows.blend = 0.2;
    scene.shadows = shadows.clone();
    scene.device.take_writes();
    scene.frame();
    scene.frame();
    let writes = scene.device.take_writes();
    let block = writes
        .iter()
        .rev()
        .find(|(_, _, data)| data.len() == SHADOWS_BYTES)
        .expect("the colour pass wrote its Shadows block");

    // Babylon's values, worked out here: cascade 0 is 2 wide (scale 1), cascade 1 4 wide (scale 1/2), both of the
    // same depth range
    let ratio = 4.0 * (0.265f64.to_radians()).tan() as f32 * (0.6 / 0.3);
    let mut light = ShadowLightInputs {
        cascade_count: 2,
        first_layer: 0,
        filter: 1,
        kernel: 1,
        light: sun,
        penumbra_darkness: 1.0,
        cascade_blend_factor: 1.0 / 0.2,
        depth_values: [-10.0, 80.0],
        info: [0.0, 1.0 / 2048.0, ratio * 2048.0, 0.0],
        ..ShadowLightInputs::default()
    };
    for cascade in 0..2 {
        let view = shadows.views[cascade];
        light.matrices[cascade] = view.view_projection;
        light.view_frustum_z[cascade] = view.split[1];
        light.frustum_lengths[cascade] = view.split[1] - view.split[0];
    }
    light.light_size_uv_correction[0] = [1.0, 1.0];
    light.light_size_uv_correction[1] = [0.5, 0.5];
    light.depth_correction[0] = 1.0;
    light.depth_correction[1] = 1.0;
    let mut lights = [ShadowLightInputs::default(); 4];
    lights[0] = light;
    let mut want = [0u8; SHADOWS_BYTES];
    pack_shadows(&ShadowsInputs { count: 1, lights }, &mut want);
    assert!(near(&block.2, &want), "the block, word for word");
}

#[test]
fn a_steady_frame_reuses_its_pipelines_and_makes_nothing() {
    let mut scene = Scene::new(Shadows::tier(1, 2, 10));
    let sun = scene.sun(shadow_filter::PCF, 0.3);
    scene.shadows.light(sun, 0, 2);
    let material = scene.opaque();
    scene.caster(material, 0.0);
    let mirrored = scene.host.cube_with(
        &mut scene.device,
        mesh_vertex_layout::POSITION_NORMAL_UV_COLOR,
    );
    scene.caster_of(mirrored, material, 4.0);
    scene.settle();
    let first = scene.frame();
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
        let log = scene.frame();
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
    let mut shadows = Shadows::tier(1, 2, 10);
    let mut scene = Scene::new(shadows.clone());
    let sun = scene.sun(shadow_filter::PCF, 0.3);
    shadows.light(sun, 0, 2);
    // cascade 1 is drawn upside down (WebGPU's flip)
    shadows.views[1].flags = cascade_flags::FLIP_Y;
    scene.shadows = shadows;
    let material = scene.opaque();
    let mesh = scene.host.cube(&mut scene.device);
    // one batch, a plain and a mirrored instance: split into two draws by handedness
    let mut mirror = at_x(3.0);
    mirror[0] = -1.0;
    let batch = scene.host.batch(mesh, material);
    scene.cast(batch, at_x(0.0));
    scene.cast(batch, mirror);
    let two_sided = scene.host.material(
        material_surface::OPAQUE,
        material_flags::CASTS | material_flags::DOUBLE_SIDED,
    );
    scene.caster(two_sided, -3.0);
    scene.settle();
    let log = scene.frame();
    let passes = ours(&log);
    assert_eq!(passes.len(), 2);
    for (cascade, pass) in passes.iter().enumerate() {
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
        let (plain, flipped) = if cascade == 0 {
            (FrontFace::Ccw, FrontFace::Cw)
        } else {
            (FrontFace::Cw, FrontFace::Ccw)
        };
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
    let mut shadows = Shadows::tier(2, 2, 10);
    let mut scene = Scene::new(shadows.clone());
    let suns = [
        scene.sun(shadow_filter::PCF, 0.3),
        scene.sun(shadow_filter::PCSS, 0.6),
    ];
    shadows.light(suns[0], 0, 2);
    shadows.light(suns[1], 2, 2);
    // the second light's far cascade kept: restored, then its moving casters drawn over it, and saved
    shadows.rows[3] = restore(3, 3);
    shadows.rows.push(Row {
        which: pass_which::MOVING,
        load: 1,
        ..draw(3, 3)
    });
    shadows.rows.push(save(0, 0));
    scene.shadows = shadows;
    let material = scene.opaque();
    scene.caster(material, 0.0);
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
    scene.caster(cut, 3.0);
    scene.settle();
    for _ in 0..3 {
        scene.begin();
        scene.host.plan();
        let (core, device, surface) = (&mut scene.host.core, &mut scene.device, scene.surface);
        let before = ALLOCATIONS.with(Cell::get);
        let status = frame::execute_frame(core, device, surface);
        let made = ALLOCATIONS.with(Cell::get) - before;
        assert_eq!(status, Status::Ok);
        assert_eq!(made, 0, "allocations in a steady frame");
        let log = scene.device.inner.take_log();
        let passes = ours(&log);
        assert_eq!(
            passes.len(),
            4,
            "three cascades drawn whole and the moving pass"
        );
        assert_eq!(log.copies.len(), 2, "the restore and the save");
        for pass in &passes[..3] {
            assert_eq!(pass.draws.len(), 2, "the solid caster and the cutout");
        }
        assert_eq!(passes[3].depth_load, Some(DepthLoad::Load));
    }
}
