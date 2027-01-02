//! The null device's whole draw log for the first frames of one mixed core-frame scene, pinned as a golden digest
//! (seam S0c of milestone CM3): the null device's draw log for existing fixtures' frames is identical before and after
//! the pass files were converted to draw records. A refactor of the pass files that changes nothing a device sees
//! leaves this test green; one that moves a draw, a bind, a write, a copy or the order objects are made in turns it
//! red, and the counts beside the digest say roughly what moved.
//!
//! The scene, on `gbuffer_host`'s World-less host, driven through the interface `render-wasm` uses
//! (`frame::frame_begin`, `frame::plan`, `frame::execute_frame`) on `render_null::NullDevice` with a present surface:
//!
//! - two camera views side by side, and a third over part of the first (its own target set);
//! - a cascaded sun (two cascades), a shadowed spot light and a shadowed point light;
//! - a still 400 m floor under everything (the casters' box the cascades are fitted to: over 1 m casters alone the
//!   cascade cache keeps nothing, and every frame would draw every cascade again);
//! - a per-object opaque drawable (the one that moves), an instanced batch (`batch_flags::THIN`) of four instances
//!   with one mirrored among them, a mirrored per-object drawable, a cutout with a bound base colour texture, a
//!   two-sided drawable and a mesh drawn as two submeshes; every one casts.
//!
//! 26 frames from the very first (the log is never cleared, so the order pipelines, layouts, buffers and bind groups
//! are made in is pinned too): the pipelines become ready over the first frames and every map is kept whole by frame
//! 19; the per-object drawable moves on frames 20 and 21 (the cascade layers and the point faces it touches saved,
//! then restored, the spot map drawn again), then stays still until every map is kept again (frame 26).
//!
//! On a mismatch the test writes the full text to a file under the temporary directory and prints its path, so two
//! runs (before and after a change) can be diffed.

mod gbuffer_host;

use gbuffer_host::{common, Host, ViewRow, FAR, PASS_LABEL};
use render_abi::tables::{
    batch_flags, frame_flags, light_flags, light_kind, material_flags, material_surface,
    pass_kind, shadow_filter, shadow_quality, view_flags,
};
use render_abi::{drawable_flags, Batch, Drawable, Light, Pass, Submesh, View};
use render_core::gpu::texture_format;
use render_core::pipeline::keys;
use render_core::{frame, passes, FrameSettings, Status};
use render_device::{CullMode, Device, PipelineId};
use render_null::{DrawLog, MadeKind, NullDevice};
use render_shader::geometry::GeometryVariant;

// --- The pinned values -------------------------------------------------------------------------------------------

/// FNV-1a 64 of `format!("{:#?}", log)` of the whole log after the last frame.
///
/// Task C20 moved it from `0x931f_5908_f903_c188` by the local maps' texture labels alone (the arrays a size class:
/// `shadow.spot` → `shadow.spot.512`, `shadow.point` → `shadow.point.256`, its `.depth` and `.saved` likewise): the
/// new log with those four labels put back hashes to the old digest, so nothing a device does moved.
///
/// Task S0f pinned it again for the null device, not for a pass: the vertex buffer slots a draw's record keeps went
/// from four to eight (`render_null::VERTEX_SLOTS`), so each of the log's draws prints four more null slots. The
/// text was compared before and after: the same but for those slots (the digest with four was C20's
/// `0x3143_e602_087b_c6eb`).
///
/// Task D8b′ pinned it again for three layouts, not for a draw: the clusters' kind states data (four read-only
/// storage buffers at group 2), so the frame makes the kinds' group 2 layout of the geometry pass, the cascades and
/// the local maps (`gbuffer/layout/kind`, `shadows/layout/kind`, `localShadows/layout/kind`) where it made none.
/// The text was compared before and after: those three records more (15 lines), and the ids of the objects made
/// after them one, two or three higher; every count below is the same (the digest before was S0f's
/// `0x7425_79a0_e0d6_9a0b`; with this alone it was `0x3e80_c067_489f_25ce`).
///
/// Seam S0h moved it from S0f's `0x7425_79a0_e0d6_9a0b` (to `0x7f36_264d_036e_def7` with this alone), with the
/// buffers made (20 to 23) and the buffer writes (310 to
/// 313): each of the three states that bind a material (the scene passes', the cascade pass's, the local maps')
/// makes one buffer of 1,024 zero bytes on a device and writes it once, what a material that names no block of its
/// own binds at group 1's binding 9 (`passes/kinds/registry.rs`). Passes, draws, instances, pipelines, bind groups,
/// textures, shaders and submits are the same. The text was compared before and after: 36 lines more (the three
/// buffers' `MadeRecord`s, labelled `frame/material/zeroes`, and their three `WriteRecord`s), and every other line
/// that differs is an id made after one of them.
///
/// The two together (S0h merged with D8b′'s first part) hash to the digest below: the counts are those each task
/// pinned (D8b′ moved none; S0h the buffers and the writes), and the text holds both tasks' records, each compared
/// on its own branch as said above.
///
/// Task D8c′ pinned it again for three layouts, not for a draw: the crowds' vertex-animated tier and cards state three
/// data buffers, which no kind did, so each of the three `*/layout/kind` families above has one layout more (the
/// skinned tiers' four are the clusters' layout). Shown by stating no data for those two kinds: the digest was then
/// the one before (`0xdfb5_67f5_2cff_0b68`).
///
/// Task D17a pinned it again for six layouts, not for a draw: the terrain's kind states one data buffer both stages
/// read, which no kind did (one more layout in each of the three `*/layout/kind` families), and is the first kind to
/// state its draws' two own textures as arrays (the group 1 layout with slots 10 and 11 as arrays, once a family:
/// `gbuffer/layout/material-arrays`, `shadows/layout/material-arrays`, `localShadows/layout/material-arrays`). The
/// text was compared before and after: those six `MadeRecord`s more (30 lines), every count below the same. Shown
/// too by stating neither for the kind: the digest was then the one before (`0x225a_4237_7add_fb78`).
///
/// Task D17a part 2 pinned it again for three layouts, not for a draw: the details' kind states two data buffers
/// the vertex stage reads (the frame's records and the instances), which no kind did, so each of the three
/// `*/layout/kind` families has one layout more. The text was compared before and after: those three `MadeRecord`s
/// more (15 lines), and the ids of the objects made after them higher; every count below is the same (the digest
/// before was `0x3f9b_0bb2_d022_ab79`).
///
/// Seam S3 of milestone CM4 pinned it again, not for a draw. In order, each text compared with the one before it:
///
/// - a material's group holds what its key declares: the scene passes' two group 1 layouts were made at the first
///   attach (`gbuffer/layout/material`, `gbuffer/layout/material-arrays`) and are made for a shape a frame has (here
///   two), so two records moved and the ids after them (from `0x7fdb_abc1_aad3_ed23` to `0x1f66_7c4f_b44e_0c12`);
/// - the frame's lighting group holds twenty bindings: four stand-in textures more (27 to 31) with five views, their
///   writes (the far one's 12 bytes, for its six layers, where it was 4), the buffer of zeros its absent records bind
///   (23 to 24), a sampler of its own name; and the rows of the frame are a buffer apart from the background's
///   (`colour/lighting/scene` and `colour/fill/scene`: here none fills), so its 26 writes are 768 bytes where they
///   were 1,024 (to `0x9734_528f_f602_b2ab`);
/// - a view's row holds every lighting input (640 bytes, three times 256 apart, where it was 64): those 26 writes are
///   2,304 bytes, three views' rows (to `0xe048_6f24_0fb2_de67`);
/// - an instance's record is 160 bytes where it was 144: the 26 writes of 30 records are 4,800 bytes, not 4,320.
///
/// Task D9s of milestone CM4 pinned it again (from `0x0b58_78ed_bc9b_cceb`) for the local lights' maps, one depth array
/// a kind with the true projected depth in both. The text was compared before and after: the same 317 passes in the
/// same order with as many draws and copies, and
///
/// - `shadow.spot`, `shadow.point` and `shadow.point.saved` where four textures of a size class were (a point face
///   had a colour target and a depth of its own: 31 textures to 30), and the views the lit pass reads them by;
/// - the spot's, the face's and the kept face's casters are one shader and one pipeline a state (18 pipelines to 12,
///   6 shaders to 2), and the kept layer a mover compared itself with is no longer bound (a layout and a group fewer);
/// - the records the lit pass reads the maps by: a buffer, written once in the 26 frames.
///
/// Task D12b of milestone CM4 pinned it again (from `0x2004_3f2f_a99c_a645`) for one number of the text: the BRDF table is
/// written to level 1 of the lighting's tables, whose level 0 is the shadow of the sky's clouds.
/// Task D9b pinned it again (from `0x3a60_e89d_5a60_ce5a`) for one write more, compared as above: the area lights'
/// tables, 65,536 bytes into level 2 of the texture that has the BRDF table, which has three levels.
/// Pinned again for the tone map's values, which hold the sharpening and the view's rectangle: 32 bytes of 16.
const GOLDEN: u64 = 0xaa41_43c4_634b_a013;
/// Render passes recorded.
const PASSES_RECORDED: usize = 317;
/// Draws over every pass (`DrawLog::draw_count`).
const DRAWS: usize = 1266;
/// Instances over every draw (`DrawLog::instance_count`).
const INSTANCES: u64 = 2030;
/// Objects made, by kind.
const PIPELINES_MADE: usize = 33;
const BUFFERS_MADE: usize = 25;
const BIND_GROUPS_MADE: usize = 22;
const TEXTURES_MADE: usize = 30;
const SHADERS_MADE: usize = 12;
/// Encoders submitted.
const SUBMITS: u32 = 138;
/// Buffer writes.
const BUFFER_WRITES: usize = 314;

// --- The scene ---------------------------------------------------------------------------------------------------

const DRAWABLE: u32 = 1;
const BATCH: u32 = 2;
const SUBMESH: u32 = 4;
const VIEWS: u32 = 7;
const PASSES: u32 = 8;
const LIGHTS: u32 = 14;
/// The one dirty group of the batch, submesh and light tables.
const ALL: u8 = 1;
/// The render passes asserted on.
const CASCADE: &str = "shadows/casters/cascades";
const SPOT: &str = "localShadows/casters/spot";
const POINT: &str = "localShadows/casters/point";
const COLOUR: &str = "colour/draw/scene";
/// Frames run, and the frames the per-object drawable moves on (counted from 1).
const FRAMES: u32 = 26;
const MOVES: [u32; 2] = [20, 21];
/// Instances of the instanced batch (the last one mirrored).
const THIN_INSTANCES: usize = 4;

/// A cube `size` metres wide at `at`; `mirror`: its X scale negative.
fn cube_at(at: [f32; 3], size: f32, mirror: bool) -> [f32; 16] {
    let mut m = [0.0; 16];
    m[0] = if mirror { -size } else { size };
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
    device: NullDevice,
    surface: u32,
    number: u32,
}

impl Scene {
    fn new() -> Scene {
        let mut host = Host::new();
        host.capacities.passes = 48;
        host.capacities.cascades = 32;
        host.capacities.lights = 8;
        host.views = vec![
            ViewRow::camera([0.0, 0.0, 0.5, 1.0]),
            ViewRow::camera([0.5, 0.0, 0.5, 1.0]),
            ViewRow::camera([0.05, 0.05, 0.3, 0.3]),
        ];
        let mut device = NullDevice::new();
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
        Scene {
            host,
            device,
            surface,
            number: 0,
        }
    }

    fn put<T>(&mut self, table: u32, column: usize, row: usize, value: T) {
        // SAFETY: `cell` checked the row; each column is written with its own row type.
        unsafe { common::cell::<T>(&mut self.host.core, table, column, row).write(value) };
    }

    fn write<T>(&mut self, table: u32, column: usize, row: usize, value: T, group: u8) {
        let log_rows = self.host.capacities.log_rows;
        common::write(
            &mut self.host.core,
            table,
            column,
            row,
            value,
            group,
            log_rows,
        );
    }

    /// `frame_begin` (a core frame with the tier's shadows: two cascades of one cascaded light on 1,024 maps), then
    /// each camera's view row and geometry pass row; the first camera is the main one.
    fn begin(&mut self) {
        self.number += 1;
        let cameras = self.host.views.len() as u16;
        let settings = FrameSettings {
            frame: self.number,
            flags: frame_flags::CORE_FRAME,
            view_count: cameras,
            pass_count: cameras,
            cascade_count: 0,
            settle_frames: 2,
            shadow_quality: shadow_quality::HIGH,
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
            self.put(PASSES, Pass::kind.index(), row, pass_kind::GEOMETRY);
            self.put(PASSES, Pass::which.index(), row, 0u8);
            self.put(PASSES, Pass::flags.index(), row, 0u16);
            self.put(PASSES, Pass::view.index(), row, row as u16);
            self.put(PASSES, Pass::layer_mask_lo.index(), row, u16::MAX);
            self.put(PASSES, Pass::layer_mask_hi.index(), row, u16::MAX);
        }
    }

    /// Plans and executes the frame begun.
    fn end(&mut self) {
        self.host.plan();
        let status = frame::execute_frame(&mut self.host.core, &mut self.device, self.surface);
        assert_eq!(status, Status::Ok);
    }

    fn light(&mut self, kind: u8, flags: u16) -> usize {
        let handle = render_core::scene::try_alloc(&mut self.host.core.scene, LIGHTS);
        assert_ne!(handle, 0);
        let row = common::row(handle);
        self.write(LIGHTS, Light::flags.index(), row, flags, ALL);
        self.write(LIGHTS, Light::kind.index(), row, kind, ALL);
        self.write(LIGHTS, Light::color.index(), row, [1.0f32, 1.0, 1.0], ALL);
        self.write(LIGHTS, Light::intensity.index(), row, 1.0f32, ALL);
        self.write(LIGHTS, Light::layer_mask.index(), row, u32::MAX, ALL);
        self.write(LIGHTS, Light::shadow_filter.index(), row, shadow_filter::PCF, ALL);
        row
    }

    /// The main directional light, cascaded.
    fn sun(&mut self) {
        let flags = light_flags::LIVE
            | light_flags::ENABLED
            | light_flags::CASTS_SHADOWS
            | light_flags::CASCADED
            | light_flags::MAIN;
        let row = self.light(light_kind::DIRECTIONAL, flags);
        let direction = [0.3f32, -1.0, 0.2, 0.0];
        self.write(LIGHTS, Light::direction.index(), row, direction, ALL);
        self.write(LIGHTS, Light::source_size.index(), row, 0.53f32.to_radians(), ALL);
        let params = [0.001f32, 0.02, 0.3, 100.0];
        self.write(LIGHTS, Light::shadow_params.index(), row, params, ALL);
    }

    /// A spot light 10 m up pointing down (a 1.2 radian cone, 30 m of range) that casts.
    fn spot(&mut self) {
        let flags = light_flags::LIVE | light_flags::ENABLED | light_flags::CASTS_SHADOWS;
        let row = self.light(light_kind::SPOT, flags);
        let at = [0.0f32, 10.0, 0.0, 30.0];
        self.write(LIGHTS, Light::position_range.index(), row, at, ALL);
        let down = [0.0f32, -1.0, 0.0, 0.0];
        self.write(LIGHTS, Light::direction.index(), row, down, ALL);
        self.write(LIGHTS, Light::spot_angles.index(), row, [1.2f32, 1.0], ALL);
        let params = [0.00005f32, 0.01, 0.0, 0.0];
        self.write(LIGHTS, Light::shadow_params.index(), row, params, ALL);
    }

    /// A point light 3 m up (20 m of range) that casts.
    fn point(&mut self) {
        let flags = light_flags::LIVE | light_flags::ENABLED | light_flags::CASTS_SHADOWS;
        let row = self.light(light_kind::POINT, flags);
        let at = [0.0f32, 3.0, 0.0, 20.0];
        self.write(LIGHTS, Light::position_range.index(), row, at, ALL);
        let params = [0.00005f32, 0.01, 0.0, 0.0];
        self.write(LIGHTS, Light::shadow_params.index(), row, params, ALL);
    }

    /// A drawable of `batch` at `world` that casts.
    fn cast(&mut self, batch: u32, world: [f32; 16]) -> u32 {
        let drawable = self.host.drawable(batch, world);
        let flags = drawable_flags::LIVE | drawable_flags::VISIBLE | drawable_flags::CAST_SHADOW;
        let group = common::group("FLAGS");
        self.write(DRAWABLE, Drawable::flags.index(), common::row(drawable), flags, group);
        drawable
    }

    fn place(&mut self, drawable: u32, world: [f32; 16]) {
        let group = common::group("TRANSFORM");
        self.write(DRAWABLE, Drawable::world.index(), common::row(drawable), world, group);
    }

    /// `batch`'s flags become `LIVE | THIN`: drawn instanced.
    fn thin(&mut self, batch: u32) {
        let flags = batch_flags::LIVE | batch_flags::THIN;
        self.write(BATCH, Batch::flags.index(), common::row(batch), flags, ALL);
    }

    /// `batch` (one submesh of the whole cube) drawn instead as two submeshes, the cube's first half and its second,
    /// both of its one material.
    fn two_submeshes(&mut self, batch: u32) {
        let first = render_core::scene::try_alloc(&mut self.host.core.scene, SUBMESH);
        let second = render_core::scene::try_alloc(&mut self.host.core.scene, SUBMESH);
        assert_ne!(first, 0);
        assert_eq!(common::row(second), common::row(first) + 1, "back to back");
        for (handle, start) in [(first, 0u32), (second, 18)] {
            let row = common::row(handle);
            self.write(SUBMESH, Submesh::index_start.index(), row, start, ALL);
            self.write(SUBMESH, Submesh::index_count.index(), row, 18u32, ALL);
            self.write(SUBMESH, Submesh::material_slot.index(), row, 0u16, ALL);
        }
        let row = common::row(batch);
        let at = common::row(first) as u32;
        self.write(BATCH, Batch::submesh_first.index(), row, at, ALL);
        self.write(BATCH, Batch::submesh_count.index(), row, 2u16, ALL);
    }

    /// Everything of the scene, written in the first frame begun: its lights, materials, meshes, batches and
    /// drawables. Answers the drawable that moves.
    fn build(&mut self) -> u32 {
        self.sun();
        self.spot();
        self.point();

        let opaque = self
            .host
            .material(material_surface::OPAQUE, material_flags::CASTS);
        let two_sided = self.host.material(
            material_surface::OPAQUE,
            material_flags::CASTS | material_flags::DOUBLE_SIDED,
        );
        let cutout = self
            .host
            .material(material_surface::CUTOUT, material_flags::CASTS);
        let texture = self.host.core.gpu.context.texture_alloc(
            Some(&mut self.device),
            [4, 4, 1],
            texture_format::RGBA8_SRGB,
            1,
        );
        assert_ne!(texture, 0);
        let bytes = vec![200u8; 4 * 4 * 4];
        let written =
            self.host
                .core
                .gpu
                .context
                .texture_write(&mut self.device, texture, 0, &bytes);
        assert_eq!(written, Status::Ok);
        self.host.material_texture(cutout, 0, texture);

        let solo_mesh = self.host.cube(&mut self.device);
        let thin_mesh = self.host.cube(&mut self.device);
        let split_mesh = self.host.cube(&mut self.device);

        // the per-object opaque drawable, the one that moves (under the point light, inside the spot's cone)
        let solo = self.host.batch(solo_mesh, opaque);
        let mover = self.cast(solo, cube_at([0.0, 0.0, 0.0], 1.0, false));

        // a still floor under everything, 400 m wide: the casters' box the cascades fit is its, so they are kept
        // whole once drawn (over 1 m casters alone the cascade cache keeps nothing and every frame redraws them)
        let floor = self.host.batch(solo_mesh, opaque);
        self.cast(floor, cube_at([0.0, -201.0, 0.0], 400.0, false));

        // the instanced batch: plain instances and a mirrored one in one range
        let thin = self.host.batch(thin_mesh, opaque);
        self.thin(thin);
        for k in 0..THIN_INSTANCES {
            let mirror = k + 1 == THIN_INSTANCES;
            let at = [-3.0 + 1.5 * k as f32, 0.0, 2.0];
            self.cast(thin, cube_at(at, 1.0, mirror));
        }

        // a mirrored per-object drawable
        let mirrored = self.host.batch(solo_mesh, opaque);
        self.cast(mirrored, cube_at([2.0, 0.0, -1.0], 1.0, true));

        // a cutout with its base colour texture, and a two-sided drawable
        let cut = self.host.batch(solo_mesh, cutout);
        self.cast(cut, cube_at([-2.0, 0.0, -1.0], 1.0, false));
        let double = self.host.batch(solo_mesh, two_sided);
        self.cast(double, cube_at([3.0, 0.0, 1.0], 1.0, false));

        // a mesh drawn as two submeshes
        let split = self.host.batch(split_mesh, opaque);
        self.two_submeshes(split);
        self.cast(split, cube_at([-1.0, 0.5, 3.0], 1.0, false));

        mover
    }
}

/// FNV-1a 64 of `bytes`.
fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for &byte in bytes {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// The draws of every pass labelled `label`.
fn draws_of<'a>(log: &'a DrawLog, label: &'a str) -> impl Iterator<Item = &'a render_null::DrawRecord> {
    log.passes
        .iter()
        .filter(move |pass| pass.label == label)
        .flat_map(|pass| pass.draws.iter())
}

/// The scene's whole log after its frames, and the scene.
fn run() -> Scene {
    let mut scene = Scene::new();
    scene.begin();
    let mover = scene.build();
    scene.end();
    for number in 2..=FRAMES {
        scene.begin();
        if let Some(step) = MOVES.iter().position(|&n| n == number) {
            let x = 0.25 * (step + 1) as f32;
            scene.place(mover, cube_at([x, 0.0, 0.0], 1.0, false));
        }
        scene.end();
    }
    scene
}

#[test]
fn the_null_devices_log_of_a_mixed_scenes_core_frames_is_pinned() {
    let scene = run();
    let log = scene.device.log();

    // the scene exercises what it claims
    assert!(draws_of(log, CASCADE).next().is_some(), "the cascades drew");
    assert!(draws_of(log, SPOT).next().is_some(), "the spot map drew");
    assert!(draws_of(log, POINT).next().is_some(), "the point faces drew");
    assert!(!log.copies.is_empty(), "the cascade cache saved and restored");
    for label in [PASS_LABEL, COLOUR] {
        assert!(
            draws_of(log, label).any(|draw| draw.instance_count > 1),
            "{label}: the instanced batch drawn as one range"
        );
    }
    let geometry: Vec<PipelineId> = draws_of(log, PASS_LABEL).map(|d| d.pipeline).collect();
    let record = |id: PipelineId| scene.device.pipeline(id).expect("a pipeline made");
    assert!(
        geometry
            .iter()
            .any(|&id| record(id).vertex_entry == "vertex_mirrored"),
        "a mirrored geometry pipeline"
    );
    assert!(
        geometry.iter().any(|&id| record(id).cull == CullMode::None),
        "a two-sided geometry pipeline"
    );
    let variant = |id: PipelineId| {
        let key = scene.host.core.pipeline.pipelines.key_of(id).expect("a key");
        GeometryVariant::new((keys::local(key) & 0x3ff) as u16)
    };
    assert!(
        geometry.iter().any(|&id| variant(id)
            .has(GeometryVariant::CUTOUT | GeometryVariant::BASE_COLOUR_MAP)),
        "a cutout geometry pipeline with its base map"
    );
    assert!(
        draws_of(log, COLOUR).any(|d| record(d.pipeline).vertex_entry == "vertex_mirrored"),
        "a mirrored colour pipeline"
    );
    assert!(
        draws_of(log, PASS_LABEL).any(|d| d.count == 18),
        "the mesh of two submeshes drawn a submesh at a time"
    );
    assert!(!log.presents.is_empty(), "the surface presented");

    // the counts, then the digest of the whole text
    let text = format!("{log:#?}");
    let hash = fnv1a64(text.as_bytes());
    let made = |kind| log.made_of(kind).count();
    let seen = (
        log.passes.len(),
        log.draw_count(),
        log.instance_count(),
        made(MadeKind::Pipeline),
        made(MadeKind::Buffer),
        made(MadeKind::BindGroup),
        made(MadeKind::Texture),
        made(MadeKind::Shader),
        log.submits,
        log.writes.len(),
        hash,
    );
    let want = (
        PASSES_RECORDED,
        DRAWS,
        INSTANCES,
        PIPELINES_MADE,
        BUFFERS_MADE,
        BIND_GROUPS_MADE,
        TEXTURES_MADE,
        SHADERS_MADE,
        SUBMITS,
        BUFFER_WRITES,
        GOLDEN,
    );
    if seen != want {
        let path = std::env::temp_dir().join(format!(
            "draw_log_pinned-{}-{hash:016x}.txt",
            std::process::id()
        ));
        std::fs::write(&path, &text).expect("the log's text written");
        panic!(
            "the null device's log moved: (passes, draws, instances, pipelines, buffers, bind groups, textures, \
             shaders, submits, buffer writes, digest) were {seen:?}, pinned {want:?} (digest {hash:#018x}); the \
             whole log is in {}",
            path.display()
        );
    }
}
