//! The colour pass receives the sun's cascades (task D7′; `render-core/src/passes/colour.rs`), end to end on the null
//! device over `gbuffer_host`'s World-less scene, written as `shadows_pass.rs` writes it (the camera's view row, its
//! geometry pass row, the tier's shadow settings, a cascaded sun, a casting cube): the plan writes the shadow rows, the
//! cascade pass draws `shadow.cascades`, and the colour pass
//!
//! - declares its read of the array, so the graph runs every cascade pass before it;
//! - binds the array, every layer through one `D2Array` view, at group 3's binding 4 where the frame has it, and its
//!   1×1 fallback where it has not;
//! - names the sun's cascaded light in its `Lighting` block (`ambient_direction.w`: the slot plus one, 0 for none);
//! - makes no pipeline, bind group, view or buffer on a steady frame after the first.
//!
//! What the pass did is read from the null device's log (passes in order, objects made with their labels, a bind
//! group's entries, a view's texture and layers) and the buffer writes `Watched` keeps.

mod gbuffer_host;

use gbuffer_host::{common, Host, ViewRow, Watched, FAR};
use render_abi::tables::{
    frame_flags, light_flags, light_kind, material_flags, material_surface, pass_kind,
    shadow_filter, shadow_quality, view_flags,
};
use render_abi::{drawable_flags, Drawable, Light, Pass, View};
use render_core::graph::names;
use render_core::{frame, passes, FrameSettings, Status};
use render_device::{
    BindGroupId, BindingResource, BufferId, Device, TextureFormat, TextureViewDimension,
    TextureViewId,
};
use render_null::MadeKind;
use render_shader::lighting::{bind, lighting_offset, LIGHTING_BYTES};

const VIEWS: u32 = 7;
const PASSES: u32 = 8;
const LIGHTS: u32 = 14;
const DRAWABLE: u32 = 1;
/// The cascade pass's render passes, and the colour pass's.
const CASCADES_LABEL: &str = "shadows/casters/cascades";
const COLOUR_LABEL: &str = "colour/draw/scene";
/// The colour pass's group 3, as the device labels it.
const LIGHTING_GROUP: &str = "colour/lighting/scene";
/// The light table's one dirty group.
const ALL: u8 = 1;
/// The most frames a wait runs before it gives up.
const PATIENCE: usize = 12;

/// A cube `size` metres wide at `x`.
fn big(x: f32, size: f32) -> [f32; 16] {
    let mut m = [0.0; 16];
    m[0] = size;
    m[5] = size;
    m[10] = size;
    m[15] = 1.0;
    m[12] = x;
    m
}

/// Babylon's view matrix of a camera at `(0, 2, -10)` looking along +Z.
fn camera_view() -> [f32; 16] {
    [
        1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, -2.0, 10.0, 1.0,
    ]
}

/// The camera's projection scales: 60° vertical at 16:9.
fn camera_projection() -> [f32; 16] {
    let sy = 1.0 / 30f32.to_radians().tan();
    let mut p = [0.0; 16];
    p[0] = sy / (16.0 / 9.0);
    p[5] = sy;
    p
}

/// The test's host: one whole-canvas camera that the cascades follow, a presenting surface, and the tier's shadow
/// quality (off: the plan writes no shadow row).
struct Scene {
    host: Host,
    device: Watched,
    surface: u32,
    number: u32,
    quality: u8,
}

impl Scene {
    fn new(quality: u8) -> Scene {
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
            quality,
        };
        scene.begin();
        scene
    }

    fn put<T>(&mut self, table: u32, column: usize, row: usize, value: T) {
        // SAFETY: `cell` checked the row; each column is written with its own row type.
        unsafe { common::cell::<T>(&mut self.host.core, table, column, row).write(value) };
    }

    /// `frame_begin` on a core frame with one cascaded light of two cascades on a 1,024 map, then the camera's view row
    /// and its geometry pass row.
    fn begin(&mut self) {
        self.number += 1;
        let settings = FrameSettings {
            frame: self.number,
            flags: frame_flags::CORE_FRAME,
            view_count: 1,
            pass_count: 1,
            cascade_count: 0,
            settle_frames: 2,
            shadow_quality: self.quality,
            shadow_map_log2: 10,
            shadow_cascades: 2,
            cascaded_lights: 1,
            cascade_lambda: 0.8,
            shadow_distance: 50.0,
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
        self.put(VIEWS, View::view_matrix.index(), 0, camera_view());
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

    /// The frame's main directional light, cascaded, filtering with PCF: its row.
    fn sun(&mut self) -> u32 {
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
        self.light_write(row, Light::color.index(), [1.0f32, 1.0, 1.0]);
        self.light_write(row, Light::intensity.index(), 1.0f32);
        self.light_write(row, Light::layer_mask.index(), u32::MAX);
        self.light_write(row, Light::direction.index(), [0.3f32, -1.0, 0.2, 0.0]);
        self.light_write(row, Light::shadow_filter.index(), shadow_filter::PCF);
        self.light_write(row, Light::source_size.index(), 0.53f32.to_radians());
        self.light_write(
            row,
            Light::shadow_params.index(),
            [0.001f32, 0.02, 0.3, 100.0],
        );
        row as u32
    }

    /// An opaque cube that casts, 400 metres wide around the camera, so each cascade holds it.
    fn caster(&mut self) {
        let material = self
            .host
            .material(material_surface::OPAQUE, material_flags::CASTS);
        let mesh = self.host.cube(&mut self.device);
        let batch = self.host.batch(mesh, material);
        let drawable = self.host.drawable(batch, big(0.0, 400.0));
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
    }

    /// Ends the frame begun; the device's log.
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

    /// Ends the frame begun, then whole frames until one's log satisfies `wanted`: that log.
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

    /// The view group 3's binding `binding` holds, in the group the colour pass made last in `log`.
    fn group_entry(&self, log: &render_null::DrawLog, binding: u32) -> BindingResource {
        let made = log
            .made_of(MadeKind::BindGroup)
            .filter(|made| made.label == LIGHTING_GROUP)
            .last()
            .expect("the colour pass made its group 3");
        self.device
            .inner
            .bind_group(BindGroupId(made.id))
            .expect("a live group")
            .iter()
            .find(|entry| entry.binding == binding)
            .expect("the binding")
            .resource
    }

    /// The view group 3 binds at `shadow_cascades`.
    fn cascades_view(&self, log: &render_null::DrawLog) -> TextureViewId {
        match self.group_entry(log, bind::SHADOW_CASCADES) {
            BindingResource::TextureView(view) => view,
            other => panic!("binding 4 holds {other:?}"),
        }
    }

    /// The buffer group 3's `Lighting` block is in.
    fn lighting_buffer(&self, log: &render_null::DrawLog) -> BufferId {
        match self.group_entry(log, bind::LIGHTING) {
            BindingResource::Buffer { buffer, .. } => buffer,
            other => panic!("binding 0 holds {other:?}"),
        }
    }
}

/// Whether the frame made the colour pass's group 3 and drew the cascades.
fn grouped_with_cascades(log: &render_null::DrawLog) -> bool {
    log.passes.iter().any(|pass| pass.label == CASCADES_LABEL)
        && log
            .made_of(MadeKind::BindGroup)
            .any(|made| made.label == LIGHTING_GROUP)
}

/// The sun's shadow slot plus one, as the last write of the `Lighting` block into `buffer` holds it.
fn sun_shadow_written(writes: &[(BufferId, u64, Vec<u8>)], buffer: BufferId) -> f32 {
    let (_, _, data) = writes
        .iter()
        .rev()
        .find(|(to, offset, data)| *to == buffer && *offset == 0 && data.len() >= LIGHTING_BYTES)
        .expect("the Lighting block was written");
    let at = lighting_offset::SUN_SHADOW;
    f32::from_le_bytes(data[at..at + 4].try_into().unwrap())
}

#[test]
fn with_cascades_the_colour_pass_binds_the_array_after_the_cascade_passes() {
    let mut scene = Scene::new(shadow_quality::HIGH);
    scene.sun();
    scene.caster();
    scene.device.take_writes();
    let log = scene.until(
        "drawing the cascades with group 3 made",
        grouped_with_cascades,
    );

    // the array, every layer, through one D2Array view
    let array = scene
        .host
        .core
        .graph
        .texture(names::SHADOW_CASCADES)
        .expect("the frame's cascades");
    let view = scene
        .device
        .inner
        .view(scene.cascades_view(&log))
        .expect("a live view");
    assert_eq!(view.texture, array.texture, "group 3 binds shadow.cascades");
    assert_eq!(view.dimension, TextureViewDimension::D2Array);
    assert_eq!(view.base_layer, 0);
    let layers = scene
        .device
        .inner
        .texture(array.texture)
        .expect("the array")
        .depth_or_layers;
    assert!(
        view.layer_count == 0 || view.layer_count == layers,
        "every layer: {view:?} of {layers}"
    );

    // the graph runs every cascade pass before the colour pass that reads them; the device saw them in that order
    let order: Vec<&str> = scene
        .host
        .core
        .graph
        .order()
        .map(|(_, name)| name)
        .collect();
    let colour = order
        .iter()
        .position(|&name| name == "colour")
        .expect("the colour pass runs");
    assert!(order[..colour].contains(&"shadows"), "{order:?}");
    assert!(!order[colour..].contains(&"shadows"), "{order:?}");
    let recorded: Vec<&str> = log.passes.iter().map(|pass| pass.label.as_str()).collect();
    let last_cascade = recorded
        .iter()
        .rposition(|&label| label == CASCADES_LABEL)
        .unwrap();
    let first_colour = recorded
        .iter()
        .position(|&label| label == COLOUR_LABEL)
        .expect("the colour pass recorded");
    assert!(last_cascade < first_colour, "{recorded:?}");

    // the Lighting block names the sun's cascaded light: slot 0, written as 1
    let writes = scene.device.take_writes();
    let buffer = scene.lighting_buffer(&log);
    assert_eq!(sun_shadow_written(&writes, buffer), 1.0);
}

#[test]
fn without_cascades_the_colour_pass_binds_its_fallback_and_names_no_light() {
    // shadows off on the tier: the plan writes no shadow row, the cascade pass declares nothing
    let mut scene = Scene::new(shadow_quality::OFF);
    scene.sun();
    scene.caster();
    scene.device.take_writes();
    let log = scene.until("with group 3 made", |log| {
        log.made_of(MadeKind::BindGroup)
            .any(|made| made.label == LIGHTING_GROUP)
    });
    assert!(scene
        .host
        .core
        .graph
        .texture(names::SHADOW_CASCADES)
        .is_none());
    assert!(!log.passes.iter().any(|pass| pass.label == CASCADES_LABEL));
    let view = scene
        .device
        .inner
        .view(scene.cascades_view(&log))
        .expect("a live view");
    let fallback = scene
        .device
        .inner
        .texture(view.texture)
        .expect("the fallback");
    assert_eq!(
        (fallback.width, fallback.height, fallback.format),
        (1, 1, TextureFormat::Depth16Unorm),
        "the 1×1 far-plane array"
    );
    assert_eq!(view.dimension, TextureViewDimension::D2Array);
    let writes = scene.device.take_writes();
    let buffer = scene.lighting_buffer(&log);
    assert_eq!(sun_shadow_written(&writes, buffer), 0.0, "no light named");
}

#[test]
fn a_steady_frame_with_cascades_makes_no_pipeline_group_view_or_buffer() {
    let mut scene = Scene::new(shadow_quality::HIGH);
    scene.sun();
    scene.caster();
    scene.until(
        "drawing the cascades with group 3 made",
        grouped_with_cascades,
    );
    // the pipelines come in over the next frames (the layouts, then the keys): let them land
    for _ in 0..PATIENCE {
        let log = scene.frame();
        if log.made.is_empty() {
            break;
        }
    }
    for _ in 0..3 {
        let log = scene.frame();
        assert!(
            log.passes.iter().any(|pass| pass.label == COLOUR_LABEL),
            "the colour pass draws"
        );
        for kind in [
            MadeKind::Pipeline,
            MadeKind::BindGroup,
            MadeKind::View,
            MadeKind::Buffer,
            MadeKind::Texture,
        ] {
            let made: Vec<_> = log.made_of(kind).map(|made| made.label.clone()).collect();
            assert!(made.is_empty(), "a steady frame made {kind:?}: {made:?}");
        }
        assert!(scene
            .host
            .core
            .graph
            .texture(names::SHADOW_CASCADES)
            .is_some());
    }
}
