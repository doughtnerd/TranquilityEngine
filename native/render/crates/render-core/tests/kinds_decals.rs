//! The decals in a frame (task D15a; `passes/kinds/decals/`), on the null device through the engine's own table of
//! kinds: which decals a view draws, in which order, with what uploads, blends and bindings; that a frame with none in
//! view declares nothing; where the passes stand; the names later passes read; a target set of its own; a device made
//! again; and that a steady frame makes and allocates nothing. The shaders are `render-shader/tests/kernels_decals.rs`'.
//!
//! The patched targets are made for a pass that reads them, so most frames here end with [`Reader`], as a later pass
//! would; the packed texel's reader is the colour pass.

mod gbuffer_host;
mod kinds_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::mem::offset_of;

use gbuffer_host::{common, ViewRow, IN_DEVICE, PASSES, VIEWS as VIEW_ROWS};
use kinds_host::{Scene, COLOUR, GEOMETRY};
use render_abi::tables::{decal_blend, decal_flags, material_surface, pass_name, surface_flags};
use render_abi::{Batch, Decal, Material, Pass as PassRow, View};
use render_core::graph::spec::Given;
use render_core::graph::{names, PassId, PassWork};
use render_core::passes::kinds::{decals, BuiltIn, HostBuffer, Kind, Kinds, Run, Setup, Shaders};
use render_core::passes::CoreFrame;
use render_core::pipeline::keys::Pass;
use render_core::{scene, Status};
use render_device::{
    buffer_usage, BindingResource, Blend, BlendFactor, BufferDesc, BufferId, ColorLoad, CullMode, Device, FrontFace, PassCommand, TextureFormat,
    TextureId,
};
use render_null::{DrawLog, MadeKind, PassRecord};
use render_shader::context::ShadingModel;
use render_shader::fill::Contribution;
use render_shader::frame::{Code, Shader};
use render_shader::geometry::bind as material_bind;
use render_shader::lighting::{bind, LightingRow};
use render_shader::own::{Field, Own, OwnTexture, ValueType};

const DECALS: u32 = 32;
const DBUFFER: &str = "decals/draw/dbuffer";
const PACK: &str = "decals/draw/pack";
const PATCH: &str = "decals/draw/patch";
/// Frames until every pipeline of the scene and the kind's are made.
const WARM: usize = 12;

const ALPHA: u16 = decal_flags::LIVE
    | decal_flags::ENABLED
    | decal_flags::AFFECTS_ALBEDO
    | decal_flags::AFFECTS_NORMAL
    | decal_flags::AFFECTS_MASK;

// --- What the heap is asked for ------------------------------------------------------------------------------------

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

// --- The scene -----------------------------------------------------------------------------------------------------

/// The registered shaders: two of one owner's code each, the first with a keyword, a value and two textures of its own.
const STAIN: u32 = 0x7374_6169;
const MOSS: u32 = 0x6d6f_7373;
static STAIN_CODE: [Code<'static>; 2] = [
    Code::new(Contribution::new("stain", "vertex.position", "vertex.pos_local = vertex.pos_local * 2.0;", &[])),
    Code::new(Contribution::new(
        "stain",
        "albedoBlock",
        "surface.albedo = textureSample(stain_map, stain_map_sampler, surface.uv).rgb * plugin.stain.tint;
#ifdef KW_WET
surface.roughness = 0.1;
#endif
surface.alpha = 0.5 + 0.5 * sin(view.time);",
        &[],
    ))
    .bringing(Own {
        offset: 0,
        fields: &[Field { name: "tint", ty: ValueType::Vec3f }],
        textures: &[OwnTexture { name: "map", slot: 4 }, OwnTexture { name: "dirt", slot: 6 }],
    }),
];
static MOSS_CODE: [Code<'static>; 1] =
    [Code::new(Contribution::new("moss", "albedoBlock", "surface.albedo = vec3f(0.1, 0.4, 0.1);", &[]))];
static SHADERS: [Shader<'static>; 2] = [
    Shader { id: STAIN, name: "shaders/stain", model: ShadingModel::Default, keywords: &["KW_WET"], code: &STAIN_CODE },
    Shader { id: MOSS, name: "shaders/moss", model: ShadingModel::Default, keywords: &[], code: &MOSS_CODE },
];

/// A later pass: in graph view 0 and view 1 it reads the packed texel where there is one, and the geometry pass's
/// targets under the names [`decals::patched`] gives.
#[derive(Default)]
struct Reader {
    /// The names read this frame, by graph view; `None` where the packed texel is not there.
    read: [Option<[&'static str; 4]>; 2],
    passes: [PassId; 2],
    /// The host's buffers, as the registry gives them for a frame.
    given: Vec<HostBuffer>,
}

const OF: [&str; 3] = [names::GBUFFER_NORMAL, names::GBUFFER_REFLECTIVITY, names::GBUFFER_ALBEDO];

impl Kind for Reader {
    const NAME: &'static str = "reader";

    fn shaders(&self) -> Option<Shaders<'_>> {
        Some(Shaders { shaders: &SHADERS, features: &[], plugins: &[] })
    }

    fn host_buffers(&self) -> Option<&[HostBuffer]> {
        Some(&self.given)
    }

    fn passes_wanted(
        &self,
        before: Pass,
        _graph: &render_core::graph::GraphState,
        _frame: &render_core::FrameContext,
    ) -> usize {
        if before == Pass::Tonemap {
            2
        } else {
            0
        }
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Pass::Tonemap {
            return;
        }
        self.read = [None; 2];
        for view in 0..2u16 {
            let at = usize::from(view);
            if !setup.graph.created_in(decals::PACKED, view) {
                continue;
            }
            let [normal, reflectivity, albedo] = OF.map(|name| decals::patched(setup.graph, name, view));
            let read = [decals::PACKED, normal, reflectivity, albedo];
            let mut pass = setup.graph.add_pass("reader");
            pass.view(view).work(PassWork::Compute);
            for name in read {
                pass.sample(name);
            }
            self.passes[at] = pass.id();
            self.read[at] = Some(read);
        }
    }

    fn execute<D: Device>(&mut self, _run: &Run<'_>, _frame: &mut CoreFrame<'_, D>) -> Status {
        Status::Ok
    }
}

type Table = render_core::kinds![Reader; BuiltIn];

struct World {
    scene: Scene,
    kinds: Table,
}

/// A decal's row, as a host writes it.
#[derive(Clone, Copy)]
struct Row {
    flags: u16,
    blend: u8,
    world: [f32; 16],
    order: f32,
    material: u32,
    alpha: f32,
    draw_distance: f32,
    fade_range: f32,
}

/// A box a metre wide at `x`, that shows everywhere.
fn at(x: f32) -> Row {
    Row {
        flags: ALPHA,
        blend: decal_blend::ALPHA,
        world: gbuffer_host::at_x(x),
        order: 0.0,
        material: 0,
        alpha: 1.0,
        draw_distance: 0.0,
        fade_range: 0.0,
    }
}

/// What a frame did on the device.
struct Frame {
    log: DrawLog,
    writes: Vec<(BufferId, u64, Vec<u8>)>,
}

impl Frame {
    fn passes(&self, label: &str) -> Vec<&PassRecord> {
        self.log.passes.iter().filter(|pass| pass.label == label).collect()
    }

    /// The one pass labelled `label`.
    fn pass(&self, label: &str) -> &PassRecord {
        let passes = self.passes(label);
        assert_eq!(passes.len(), 1, "{label}");
        passes[0]
    }

    /// The boxes' draws: the first instance and the instances of each, every one of a whole box.
    fn boxes(&self) -> Vec<(u32, u32)> {
        self.passes(DBUFFER)
            .iter()
            .flat_map(|pass| &pass.draws)
            .map(|draw| {
                assert_eq!((draw.first, draw.count, draw.index_format), (0, 36, None));
                (draw.first_instance, draw.instance_count)
            })
            .collect()
    }
}

impl World {
    /// The kinds' scene seen by `views`, the decals `rows` in it, drawn until every pipeline is made.
    fn of(views: Vec<ViewRow>, rows: &[Row]) -> World {
        let mut world = World::bare(views);
        for row in rows {
            world.decal(row);
        }
        world.warm();
        world
    }

    /// The scene with its first frame begun and no decal, not drawn yet.
    fn bare(views: Vec<ViewRow>) -> World {
        let mut scene = Scene::new();
        scene.host.capacities.decals = 8;
        scene.host.views = views;
        scene.begin();
        let mut kinds = Table::default();
        assert!(kinds.reserve(&scene.host.capacities));
        World { scene, kinds }
    }

    fn warm(&mut self) {
        self.scene.end(&mut self.kinds);
        for _ in 0..WARM {
            self.frame();
        }
    }

    fn write<T>(&mut self, column: usize, handle: u32, value: T) {
        let log_rows = self.scene.host.capacities.log_rows;
        common::write(&mut self.scene.host.core, DECALS, column, common::row(handle), value, 1, log_rows);
    }

    /// A row of the decal table; its handle.
    fn decal(&mut self, row: &Row) -> u32 {
        let handle = scene::try_alloc(&mut self.scene.host.core.scene, DECALS);
        assert_ne!(handle, 0, "a decal row");
        self.write(Decal::flags.index(), handle, row.flags);
        self.write(Decal::blend.index(), handle, row.blend);
        self.write(Decal::world.index(), handle, row.world);
        self.write(Decal::order.index(), handle, row.order);
        self.write(Decal::material.index(), handle, row.material);
        self.write(Decal::draw_distance.index(), handle, row.draw_distance);
        self.write(Decal::fade_range.index(), handle, row.fade_range);
        self.write(Decal::color.index(), handle, [1.0f32, 1.0, 1.0, row.alpha]);
        self.write(Decal::uv.index(), handle, [1.0f32, 1.0, 0.0, 0.0]);
        self.write(Decal::angle_fade.index(), handle, [0.5f32, 0.1]);
        self.write(Decal::normal_blend.index(), handle, 1.0f32);
        handle
    }

    /// One frame, with `between` run after its begin.
    fn frame_with(&mut self, between: impl FnOnce(&mut Scene)) -> Frame {
        self.scene.device.inner.take_log();
        self.scene.device.take_writes();
        self.scene.device.take();
        self.scene.begin();
        between(&mut self.scene);
        self.scene.host.plan();
        let status = self.scene.execute(&mut self.kinds);
        assert_eq!(status, Status::Ok, "{:?}", self.scene.host.core.graph.error());
        assert_eq!(self.scene.device.inner.refusals(), [], "the device refused nothing");
        Frame {
            log: self.scene.device.inner.take_log(),
            writes: self.scene.device.take_writes(),
        }
    }

    fn frame(&mut self) -> Frame {
        self.frame_with(|_| {})
    }

    /// The words the frame wrote into graph buffer `name`.
    fn upload(&self, frame: &Frame, name: &str) -> Vec<u32> {
        let id = self.scene.host.core.graph.buffer(name).expect("the buffer").id;
        let mut written = frame.writes.iter().filter(|(buffer, ..)| *buffer == id);
        let (_, offset, bytes) = written.next().expect("a write");
        assert!(*offset == 0 && written.next().is_none(), "{name} is written once, from its start");
        bytes.as_chunks::<4>().0.iter().map(|word| u32::from_le_bytes(*word)).collect()
    }

    /// The decals the frame drew, in its order: each one's box's x and its fade.
    fn shown(&self, frame: &Frame) -> Vec<(f32, f32)> {
        let records = self.upload(frame, "decals.records");
        let shown = self.upload(frame, "decals.shown");
        let of = |&(first, count): &(u32, u32)| (first as usize)..((first + count) as usize);
        frame
            .boxes()
            .iter()
            .flat_map(of)
            .map(|at| {
                let (record, fade) = (shown[at * 2] as usize, f32::from_bits(shown[at * 2 + 1]));
                (f32::from_bits(records[record * 48 + 12]), fade)
            })
            .collect()
    }

    fn xs(&self, frame: &Frame) -> Vec<f32> {
        self.shown(frame).into_iter().map(|(x, _)| x).collect()
    }
}

const WHOLE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];
const LEFT: [f32; 4] = [0.0, 0.0, 0.5, 1.0];
const RIGHT: [f32; 4] = [0.5, 0.0, 0.5, 1.0];

/// The plane of a view that shows the scene, and no decal 50 metres to the left.
const NOT_FAR_LEFT: [f32; 4] = [1.0, 0.0, 0.0, 20.0];

fn whole() -> Vec<ViewRow> {
    vec![ViewRow::camera(WHOLE)]
}

/// Asserts that `frame` has no pass and no upload of the kind's.
fn assert_none(world: &World, frame: &Frame, what: &str) {
    assert!(frame.log.passes.iter().all(|pass| !pass.label.starts_with("decals/")), "{what}: no pass");
    assert_eq!(world.kinds.0.read, [None; 2], "{what}: no packed texel to read");
    assert!(frame.passes(COLOUR).len() == 1, "{what}: the scene is drawn");
}

// --- Which decals are drawn ----------------------------------------------------------------------------------------

#[test]
fn a_frame_with_no_decal_to_show_declares_nothing() {
    let mut world = World::of(whole(), &[]);
    let frame = world.frame();
    assert_none(&world, &frame, "no row");

    let blended = |world: &mut World| {
        let shader = world.scene.host.material(material_surface::OPAQUE, 0);
        world.scene.material_shader(common::row(shader) as usize, 7, [0, 0], 0);
        let unfilled = world.scene.host.material(material_surface::OPAQUE, 0);
        world.scene.host.material_surface_flags(unfilled, 0);
        [shader, unfilled]
    };
    let mut world = World::bare(whole());
    let [shader, unfilled] = blended(&mut world);
    let mut flat = at(1.0);
    flat.world[5] = 0.0;
    let off = |flags| Row { flags, ..at(0.0) };
    for row in [
        off(ALPHA & !decal_flags::ENABLED),
        off(ALPHA & !decal_flags::LIVE),
        Row { blend: decal_blend::ADDITIVE, ..at(0.0) },
        Row { alpha: 0.0, ..at(0.0) },
        Row { material: shader, ..at(0.0) },
        Row { material: unfilled, ..at(0.0) },
        flat,
    ] {
        world.decal(&row);
    }
    world.warm();
    let frame = world.frame();
    assert_none(&world, &frame, "rows that show nothing");
}

#[test]
fn the_decals_of_a_view_are_drawn_in_the_worlds_order_a_draw_a_run_of_one_material() {
    let mut world = World::bare(whole());
    let red = world.scene.host.material(material_surface::OPAQUE, 0);
    let (column, log_rows) = (Material::roughness.index(), world.scene.host.capacities.log_rows);
    common::write(&mut world.scene.host.core, 5, column, common::row(red), 0.25f32, 1, log_rows);
    let row = |x: f32, order: f32, material: u32| Row { order, material, ..at(x) };
    for of in [
        row(0.1, 5.0, 0),
        row(0.2, -1.5, red),
        row(0.3, 0.0, 0),
        row(0.4, 0.0, 0),
        row(0.5, 0.5, 0),
    ] {
        world.decal(&of);
    }
    world.warm();
    let frame = world.frame();
    assert_eq!(world.xs(&frame), [0.2, 0.3, 0.4, 0.5, 0.1], "by order, then by row");
    assert_eq!(frame.boxes(), [(0, 1), (1, 4)], "the red one, then the four of the default material");
    // each draw binds its own material's record: the red one's roughness is the first's
    let words = world.upload(&frame, "decals.materials");
    let seen = world.scene.device.take();
    let boxes = seen.iter().find(|pass| pass.label == DBUFFER).expect("the boxes");
    let roughness: Vec<f32> = boxes
        .commands
        .iter()
        .filter_map(|command| match *command {
            PassCommand::SetBindGroup { index: 1, offset_first, offset_count: 1, .. } => {
                Some(f32::from_bits(words[boxes.offsets[offset_first as usize] as usize / 4 + 9]))
            }
            _ => None,
        })
        .collect();
    assert_eq!(roughness, [0.25, 1.0]);
}

#[test]
fn a_view_draws_the_decals_inside_its_planes_on_its_layers_and_within_their_distance() {
    // the left view keeps what is left of x = 0, a box that reaches over it with it
    let mut left = ViewRow::camera(LEFT);
    left.planes[..4].copy_from_slice(&[-1.0, 0.0, 0.0, 0.0]);
    let views = vec![left, ViewRow::camera(RIGHT)];
    let mut world = World::of(views, &[at(-3.0), at(0.4), at(0.6)]);
    let frame = world.frame();
    assert_eq!(world.xs(&frame), [-3.0, 0.4, -3.0, 0.4, 0.6]);
    assert_eq!(frame.boxes(), [(0, 2), (2, 3)]);
    let records = world.upload(&frame, "decals.records");
    assert_eq!(records.len(), 3 * 48, "a decal two views show has one record");

    // a view on no layer a decal is on draws none of them
    let layers = |low: u16, high: u16| {
        move |scene: &mut Scene| {
            // SAFETY: `cell` checks the row; each column is written with its own cell type.
            unsafe {
                common::cell::<u16>(&mut scene.host.core, PASSES, PassRow::layer_mask_lo.index(), 1).write(low);
                common::cell::<u16>(&mut scene.host.core, PASSES, PassRow::layer_mask_hi.index(), 1).write(high);
            }
        }
    };
    let frame = world.frame_with(layers(0, 0xf000));
    assert_eq!(frame.boxes(), [(0, 2)], "the engine's own layers alone");
    let frame = world.frame_with(layers(0, 0x0800));
    assert_eq!(frame.boxes(), [(0, 2), (2, 3)], "one of the World's");
}

#[test]
fn a_decal_fades_out_over_its_range_and_is_not_drawn_past_its_distance() {
    // the camera is at (0, 2, -10): a box at the origin is √104 metres away
    let away = 104f32.sqrt();
    let of = |x: f32, draw_distance: f32, fade_range: f32| Row { draw_distance, fade_range, ..at(x) };
    let near = 1e-3; // boxes a hair apart, to tell them by
    let mut world = World::of(
        whole(),
        &[
            of(near, 0.0, 0.0),
            of(near * 2.0, away - 0.1, 1.0),
            of(near * 3.0, away + 1.0, 4.0),
            of(near * 4.0, away + 1.0, 0.0),
        ],
    );
    let frame = world.frame();
    let shown = world.shown(&frame);
    assert_eq!(shown.len(), 3, "{shown:?}");
    for ((x, fade), (want_x, want)) in shown.into_iter().zip([(1.0, 1.0), (3.0, 0.25), (4.0, 1.0)]) {
        assert_eq!(x, near * want_x);
        assert!((fade - want).abs() < 1e-4, "{fade}, not {want}");
    }
}

// --- The passes ----------------------------------------------------------------------------------------------------

#[test]
fn the_dbuffer_is_drawn_after_the_geometry_and_resolved_before_the_colour() {
    let mut world = World::of(whole(), &[at(0.0)]);
    let frame = world.frame();
    let order: Vec<&str> = frame
        .log
        .passes
        .iter()
        .map(|pass| pass.label.as_str())
        .filter(|label| [GEOMETRY, DBUFFER, PACK, PATCH, COLOUR].contains(label))
        .collect();
    assert_eq!(order, [GEOMETRY, DBUFFER, PACK, PATCH, COLOUR]);
    for label in [DBUFFER, PACK, PATCH] {
        let pass = frame.pass(label);
        assert!(pass.submitted, "{label}");
        assert_eq!(pass.depth, None, "{label} has no depth attachment");
        let tag = render_core::passes::timing_tag(world.scene.host.core.frame.settings.frame, pass_name::DECALS);
        assert_eq!(pass.timestamp, Some(tag), "{label}");
    }
    let clear = ColorLoad::Clear([0.0, 0.0, 0.0, 1.0]);
    assert_eq!(frame.pass(DBUFFER).color_load, [clear, clear, clear, ColorLoad::Clear([1.0; 4])]);
    let neutral = decals::NEUTRAL.map(f64::from);
    assert_eq!(frame.pass(PACK).color_load, [ColorLoad::Clear(neutral)]);
    assert_eq!(frame.pass(PATCH).color_load, [ColorLoad::Clear([0.0; 4]); 3]);
    assert_eq!(frame.pass(PACK).draws.len(), 1);
    assert_eq!(frame.pass(PATCH).draws.len(), 1);
}

#[test]
fn the_boxes_far_faces_are_blended_into_the_four_planes() {
    let mut world = World::of(whole(), &[at(0.0)]);
    let frame = world.frame();
    let made = |label: &str| world.scene.device.inner.pipeline(frame.pass(label).draws[0].pipeline).unwrap();
    let boxes = made(DBUFFER);
    assert_eq!((boxes.vertex_entry.as_str(), boxes.fragment_entry.as_deref()), ("vertex_decal", Some("fragment_decal")));
    assert_eq!((boxes.cull, boxes.front_face), (CullMode::Front, FrontFace::Cw), "the camera may be inside");
    assert_eq!(boxes.depth, None);
    assert!(boxes.vertex_strides.is_empty());
    let unorm = TextureFormat::Rgba8Unorm;
    assert_eq!(boxes.color_formats, [TextureFormat::Rgba8UnormSrgb, unorm, unorm, unorm]);
    // Babylon's `dbufferDecals.ts`: premultiplied over with the surface's share kept in alpha; and a product
    let over = Blend {
        color_src: BlendFactor::One,
        color_dst: BlendFactor::OneMinusSrcAlpha,
        alpha_src: BlendFactor::Zero,
        alpha_dst: BlendFactor::OneMinusSrcAlpha,
    };
    let product = Blend {
        color_src: BlendFactor::Dst,
        color_dst: BlendFactor::Zero,
        alpha_src: BlendFactor::Zero,
        alpha_dst: BlendFactor::One,
    };
    assert_eq!(boxes.color_blends, [Some(over), Some(over), Some(over), Some(product)]);

    let pack = made(PACK);
    assert_eq!((pack.vertex_entry.as_str(), pack.fragment_entry.as_deref()), ("vertex_screen", Some("fragment_pack")));
    assert_eq!((&pack.color_formats[..], &pack.color_blends[..]), (&[TextureFormat::Rgba32Uint][..], &[None][..]));
    let patch = made(PATCH);
    assert_eq!((patch.vertex_entry.as_str(), patch.fragment_entry.as_deref()), ("vertex_screen", Some("fragment_patch")));
    // the formats of the targets they stand for
    let formats = OF.map(|name| names::format(name).unwrap());
    assert_eq!(patch.color_formats, formats);
    assert_eq!(patch.color_blends, [None; 3]);
}

#[test]
fn a_later_pass_reads_the_patched_targets_where_decals_were_drawn_and_the_geometrys_elsewhere() {
    let mut world = World::of(whole(), &[at(0.0)]);
    world.frame();
    assert_eq!(
        world.kinds.0.read,
        [Some([decals::PACKED, decals::NORMAL, decals::REFLECTIVITY, decals::ALBEDO]), None]
    );
    // the passes sample the geometry pass's own, not themselves
    let graph = &world.scene.host.core.graph;
    assert!(graph.texture(decals::NORMAL).is_some());
    assert_ne!(graph.texture(decals::NORMAL).unwrap().texture, graph.texture(names::GBUFFER_NORMAL).unwrap().texture);
}

/// The colour pass's group 3 in `pass`: the texture its packed texels' binding holds, and the layer of it each view of
/// the frame reads its decals from (the `Lighting` rows', by the views' order).
fn colour_reads(scene: &Scene, frame: &Frame, pass: &PassRecord, views: usize) -> (TextureId, Vec<i32>) {
    let bound = scene.device.inner.bind_group(pass.draws[0].bind_groups[3]).unwrap();
    let resource = |binding| bound.iter().find(|entry| entry.binding == binding).unwrap().resource;
    let (BindingResource::TextureView(view), BindingResource::Buffer { buffer, size, .. }) =
        (resource(bind::SCREEN_BITS), resource(bind::LIGHTING))
    else {
        panic!("a texture and a uniform");
    };
    let (_, _, rows) = frame.writes.iter().find(|(id, ..)| *id == buffer).expect("the rows are written a frame");
    let stride = size.next_multiple_of(256) as usize;
    let at = offset_of!(LightingRow, screen_other) + 4;
    let layer = |row: &[u8]| i32::from_le_bytes(row[at..at + 4].try_into().unwrap());
    let layers = rows.chunks_exact(stride).take(views).map(layer).collect();
    (scene.device.inner.view(view).unwrap().texture, layers)
}

/// The scene drawn by the engine's own table, with the decals `rows`; the frame after it has settled.
fn drawn_by_the_engine(views: Vec<ViewRow>, rows: &[Row]) -> (World, BuiltIn, Frame) {
    let mut world = World::bare(views);
    for row in rows {
        world.decal(row);
    }
    let mut kinds = BuiltIn::default();
    assert!(kinds.reserve(&world.scene.host.capacities));
    world.scene.end(&mut kinds);
    for _ in 0..WARM {
        world.scene.frame(&mut kinds);
    }
    let frame = engine_frame(&mut world, &mut kinds);
    (world, kinds, frame)
}

fn engine_frame(world: &mut World, kinds: &mut BuiltIn) -> Frame {
    world.scene.device.inner.take_log();
    world.scene.device.take_writes();
    world.scene.frame(kinds);
    assert_eq!(world.scene.device.inner.refusals(), [], "the device refused nothing");
    Frame {
        log: world.scene.device.inner.take_log(),
        writes: world.scene.device.take_writes(),
    }
}

#[test]
fn the_colour_pass_reads_the_packed_texel_so_the_engines_frame_draws_the_decals_a_view_shows() {
    let (mut world, mut kinds, frame) = drawn_by_the_engine(whole(), &[at(-50.0)]);
    let texture = frame.pass(PACK).color_views[0].unwrap().texture;
    assert_eq!(frame.boxes(), [(0, 1)]);
    assert_eq!(colour_reads(&world.scene, &frame, frame.pass(COLOUR), 1), (texture, vec![0]));
    // nothing reads the patched targets yet
    assert!(frame.passes(PATCH).is_empty());

    // no decal shows: no pass of theirs, the stand-in bound, and the row says so
    world.scene.host.views[0].planes[..4].copy_from_slice(&NOT_FAR_LEFT);
    engine_frame(&mut world, &mut kinds);
    let frame = engine_frame(&mut world, &mut kinds);
    assert!(frame.log.passes.iter().all(|pass| !pass.label.starts_with("decals/")));
    let (stand_in, layers) = colour_reads(&world.scene, &frame, frame.pass(COLOUR), 1);
    let size = world.scene.device.inner.texture(stand_in).unwrap();
    assert_eq!((size.width, size.height, layers), (1, 1, vec![-1]));

    // a frame that never had one
    let (_, _, frame) = drawn_by_the_engine(whole(), &[]);
    assert!(frame.log.passes.iter().all(|pass| !pass.label.starts_with("decals/")));
}

#[test]
fn a_target_set_with_no_decal_does_not_read_the_one_beside_it() {
    let mut inset = ViewRow::camera([0.75, 0.75, 0.25, 0.25]);
    inset.planes[..4].copy_from_slice(&NOT_FAR_LEFT);
    let (world, _, frame) = drawn_by_the_engine(vec![ViewRow::camera(WHOLE), inset], &[at(-50.0)]);
    let texture = frame.pass(PACK).color_views[0].unwrap().texture;
    let colour = frame.passes(COLOUR);
    assert_eq!(colour.len(), 2);
    let read = |at: usize| colour_reads(&world.scene, &frame, colour[at], 2);
    assert_eq!(read(0), (texture, vec![0, -1]));
    let (other, _) = read(1);
    assert_eq!(world.scene.device.inner.texture(other).unwrap().width, 1, "the stand-in");
}

// --- Views and target sets -----------------------------------------------------------------------------------------

#[test]
fn views_side_by_side_draw_in_their_own_rectangles_with_their_own_records() {
    let mut world = World::of(vec![ViewRow::camera(LEFT), ViewRow::camera(RIGHT)], &[at(0.0)]);
    let frame = world.frame();
    let halves = [
        (Some([0.0, 0.0, 320.0, 360.0, 0.0, 1.0]), Some([0, 0, 320, 360])),
        (Some([320.0, 0.0, 320.0, 360.0, 0.0, 1.0]), Some([320, 0, 320, 360])),
    ];
    for label in [DBUFFER, PATCH] {
        let at: Vec<_> = frame.pass(label).draws.iter().map(|draw| (draw.viewport, draw.scissor)).collect();
        assert_eq!(at, halves, "{label}");
    }
    assert_eq!(frame.pass(PACK).draws.len(), 1, "the texel is packed over the whole target");
    let views = world.upload(&frame, "decals.views");
    assert_eq!(views.len(), 2 * 64, "a record a view, 256 bytes apart");

    // no decal in the right one: it is patched all the same, since a reader reads the target whole
    let mut right = ViewRow::camera(RIGHT);
    right.planes[..4].copy_from_slice(&[0.0, 0.0, 0.0, -1.0]);
    world.scene.host.views[1] = right;
    let frame = world.frame();
    assert_eq!(frame.boxes().len(), 1);
    assert_eq!(frame.pass(PATCH).draws.len(), 2);
}

#[test]
fn a_view_with_targets_of_its_own_has_its_own_dbuffer_and_only_with_a_decal_in_it() {
    // an inset over the whole canvas: its own set, 160 by 90
    let inset = ViewRow::camera([0.75, 0.75, 0.25, 0.25]);
    let mut world = World::of(vec![ViewRow::camera(WHOLE), inset], &[at(0.0)]);
    let frame = world.frame();
    assert_eq!(frame.passes(DBUFFER).len(), 2);
    assert_eq!(frame.passes(PATCH).len(), 2);
    let own = frame.passes(DBUFFER)[1].draws[0];
    assert_eq!(own.scissor, Some([0, 0, 160, 90]), "from its own target's corner");
    let texture = frame.passes(DBUFFER)[1].color_views[0].unwrap().texture;
    let size = world.scene.device.inner.texture(texture).unwrap();
    assert_eq!((size.width, size.height), (160, 90));
    assert!(world.kinds.0.read[1].is_some(), "read in the set's own graph view");

    // the decal out of the whole canvas's view alone: the shared set has nothing
    world.scene.host.views[0].planes[..4].copy_from_slice(&[0.0, 0.0, 0.0, -1.0]);
    let frame = world.frame();
    assert_eq!(frame.passes(DBUFFER).len(), 1);
    assert!(world.kinds.0.read[0].is_none() && world.kinds.0.read[1].is_some());
}

#[test]
fn a_view_the_geometry_pass_does_not_draw_has_no_decals() {
    let mut world = World::of(whole(), &[at(0.0)]);
    let frame = world.frame_with(|scene| {
        // SAFETY: `cell` checks the row; the column is written with its own cell type.
        unsafe {
            common::cell::<u16>(&mut scene.host.core, VIEW_ROWS, View::geometry_targets.index(), 0).write(0);
        }
    });
    assert!(frame.passes(DBUFFER).is_empty());
}

// --- Materials -----------------------------------------------------------------------------------------------------

#[test]
fn a_decal_waits_for_its_base_texture_and_draws_with_it() {
    let mut world = World::bare(whole());
    let material = world.scene.host.material(material_surface::OPAQUE, 0);
    let texture = world.scene.host.core.gpu.context.texture_alloc(
        Some(&mut world.scene.device),
        [4, 4, 1],
        render_core::gpu::texture_format::RGBA8_SRGB,
        1,
    );
    world.scene.host.material_texture(material, 0, texture);
    let green_down = surface_flags::CORE_COMPOSES | surface_flags::NORMAL_MAP_GREEN_DOWN;
    world.scene.host.material_surface_flags(material, green_down);
    world.decal(&Row { material, ..at(0.0) });
    world.warm();
    let frame = world.frame();
    assert_eq!(frame.boxes(), [], "no white box while it loads");

    let context = &mut world.scene.host.core.gpu.context;
    assert_eq!(context.texture_write(&mut world.scene.device, texture, 0, &[200; 64]), Status::Ok);
    world.frame();
    let frame = world.frame();
    assert_eq!(frame.boxes(), [(0, 1)]);
    let group = frame.pass(DBUFFER).draws[0].bind_groups[1];
    let bound = world.scene.device.inner.bind_group(group).unwrap();
    let BindingResource::TextureView(view) = bound.iter().find(|entry| entry.binding == 1).unwrap().resource else {
        panic!("a texture at binding 1");
    };
    let shows = world.scene.device.inner.view(view).unwrap().texture;
    assert_eq!(world.scene.device.inner.texture(shows).unwrap().width, 4, "the material's own");
    // the record: the factors, then no normal map bound, its green down, and an opaque material's alpha unread
    let words = world.upload(&frame, "decals.materials");
    assert_eq!(words[..4], [1.0f32.to_bits(); 4]);
    let one = 1.0f32.to_bits();
    assert_eq!(words[20..23], [0, one, one]);
    let (column, log_rows) = (Material::surface.index(), world.scene.host.capacities.log_rows);
    let frame = world.frame_with(|scene| {
        common::write(&mut scene.host.core, 5, column, common::row(material), material_surface::TRANSPARENT, 1, log_rows);
    });
    assert_eq!(world.upload(&frame, "decals.materials")[20..23], [0, one, 0], "read from a blended one's texture");
}

// --- Registered shaders: a shader graph's and a shader asset's decals -----------------------------------------------

/// The handle of the host's buffer of values.
const VALUES: u32 = (3 << 16) | 5;

impl World {
    /// A material row of the registered shader `shader` with the keywords `keywords`; its handle.
    fn shaded(&mut self, shader: u32, keywords: u32) -> u32 {
        let material = self.scene.host.material(material_surface::OPAQUE, 0);
        self.scene.material_shader(common::row(material) as usize, shader, [keywords, 0], 0);
        material
    }

    /// What material row `material` names of its own, written in the frame begun.
    fn own(scene: &mut Scene, material: u32, values: [u32; 4], textures: [u32; 8]) {
        scene.material_own(common::row(material) as usize, values, textures, 0, [0, 0]);
    }

    /// The host's buffer of values, of two blocks, made on the device and given to the frames after.
    fn give(&mut self) -> BufferId {
        let usage = buffer_usage::UNIFORM | buffer_usage::COPY_DST;
        let desc = BufferDesc { label: "host/buffer/values", size: 512, usage };
        let buffer = self.scene.device.buffer_create(&desc).expect("a buffer");
        self.kinds.0.given = vec![HostBuffer { handle: VALUES, given: Given { buffer, generation: 1, size: 512 } }];
        buffer
    }

    fn texture(&mut self) -> u32 {
        self.scene.host.core.gpu.context.texture_alloc(
            Some(&mut self.scene.device),
            [4, 4, 1],
            render_core::gpu::texture_format::RGBA8_SRGB,
            1,
        )
    }

    fn fill(&mut self, texture: u32) {
        let context = &mut self.scene.host.core.gpu.context;
        assert_eq!(context.texture_write(&mut self.scene.device, texture, 0, &[200; 64]), Status::Ok);
    }

    /// The boxes' draws of `frame`: what each one's fragment stage is, and how many decals it draws.
    fn stages(&self, frame: &Frame) -> Vec<(&'static str, u32)> {
        let draws = frame.pass(DBUFFER).draws.iter();
        draws
            .map(|draw| {
                let made = self.scene.device.inner.pipeline(draw.pipeline).unwrap();
                let text = self.scene.device.module_text(draw.pipeline);
                let stage = match made.fragment_entry.as_deref() {
                    Some("fragment_decal") => "built in",
                    Some("fragment_graph") if text.contains("fn stain__albedoBlock(") => {
                        if text.contains("surface.roughness = 0.1;") { "wet stain" } else { "stain" }
                    }
                    Some("fragment_graph") if text.contains("fn moss__albedoBlock(") => "moss",
                    other => panic!("{other:?}"),
                };
                (stage, draw.instance_count)
            })
            .collect()
    }

    /// What group 1 of the draw `at` of the boxes binds at `binding`.
    fn bound(&self, frame: &Frame, at: usize, binding: u32) -> Option<BindingResource> {
        let group = frame.pass(DBUFFER).draws[at].bind_groups[1];
        let bound = self.scene.device.inner.bind_group(group).expect("the group");
        bound.iter().find(|entry| entry.binding == binding).map(|entry| entry.resource)
    }

    /// The words of every error said so far.
    fn said(&mut self) -> Vec<String> {
        let results = &mut self.scene.host.core.frame.results;
        let errors = gbuffer_host::errors(results);
        errors.iter().filter_map(|error| results.refused(error.text_id).map(str::to_owned)).collect()
    }
}

#[test]
fn a_registered_shaders_decal_draws_with_its_own_pipeline_block_and_textures() {
    let mut world = World::bare(whole());
    let stain = world.shaded(STAIN, 0);
    let buffer = world.give();
    let map = world.texture();
    world.fill(map);
    World::own(&mut world.scene, stain, [VALUES, 256, 16, 0], [map, 0, 0, 0, 0, 0, 0, 0]);
    world.decal(&Row { material: stain, ..at(0.0) });
    world.warm();
    let frame = world.frame();
    assert_eq!(world.stages(&frame), [("stain", 1)]);

    // the built-in decals' pipeline, but for the fragment stage and the material's group
    let pipeline = frame.pass(DBUFFER).draws[0].pipeline;
    let made = world.scene.device.inner.pipeline(pipeline).unwrap();
    assert_eq!(made.label, "decals/graph/shaders/stain");
    assert_eq!(made.vertex_entry, "vertex_decal");
    assert_eq!((made.cull, made.front_face, made.depth), (CullMode::Front, FrontFace::Cw, None));
    let formats: Vec<_> = decals::PLANES.iter().map(|plane| plane.1).collect();
    let blends: Vec<_> = decals::PLANES.iter().map(|plane| Some(plane.3)).collect();
    assert_eq!((&made.color_formats, &made.color_blends), (&formats, &blends));
    assert_eq!(made.layouts.len(), 2);
    assert_eq!(world.scene.device.layout(made.layouts[0]).0, "decals/layout/frame");
    // its text: the box is not moved by the shader's vertex code, and the time is the view's
    let text = world.scene.device.module_text(pipeline);
    assert!(text.contains("var<uniform> plugin") && !text.contains("stain__vertex_position"));

    // the block the row names, and its texture in the slot its code reads; the white one where it names none
    assert_eq!(
        world.bound(&frame, 0, material_bind::MATERIAL_VALUES),
        Some(BindingResource::Buffer { buffer, offset: 256, size: 16 })
    );
    let view = |slot: u32| match world.bound(&frame, 0, material_bind::own_texture(slot)) {
        Some(BindingResource::TextureView(view)) => world.scene.device.inner.view(view).unwrap().texture,
        other => panic!("slot {slot}: {other:?}"),
    };
    assert_eq!(world.scene.device.inner.texture(view(4)).unwrap().width, 4);
    assert_ne!(view(6), view(4));
    assert_eq!(world.bound(&frame, 0, 0), None, "nothing of the built-in decal's material");

    // the frame's time and the target's size, which the shader reads of its view
    world.scene.host.settings.time = 2.5;
    let frame = world.frame();
    let words = world.upload(&frame, "decals.views");
    assert_eq!([49, 50, 51].map(|at| f32::from_bits(words[at])), [2.5, 640.0, 360.0]);
}

#[test]
fn registered_and_built_in_decals_are_drawn_together_in_the_worlds_order() {
    let mut world = World::bare(whole());
    let (stain, moss, wet) = (world.shaded(STAIN, 0), world.shaded(MOSS, 0), world.shaded(STAIN, 1));
    let row = |x: f32, order: f32, material: u32| Row { order, material, ..at(x) };
    for of in [
        row(0.1, 3.0, stain),
        row(0.2, 1.0, 0),
        row(0.3, 2.0, moss),
        row(0.4, 2.0, moss),
        row(0.5, 4.0, 0),
        row(0.6, 5.0, wet),
        row(0.7, 0.0, stain),
    ] {
        world.decal(&of);
    }
    world.warm();
    let frame = world.frame();
    assert_eq!(world.xs(&frame), [0.7, 0.2, 0.3, 0.4, 0.1, 0.5, 0.6]);
    assert_eq!(
        world.stages(&frame),
        [("stain", 1), ("built in", 1), ("moss", 2), ("stain", 1), ("built in", 1), ("wet stain", 1)]
    );
    assert_eq!(world.scene.host.core.frame.pipeline.skipped_draws, 0);
}

#[test]
fn a_registered_shaders_values_change_with_no_new_pipeline_and_two_materials_share_one() {
    let mut world = World::bare(whole());
    let (first, second) = (world.shaded(STAIN, 0), world.shaded(STAIN, 0));
    world.give();
    World::own(&mut world.scene, first, [VALUES, 0, 16, 0], [0; 8]);
    World::own(&mut world.scene, second, [VALUES, 256, 16, 0], [0; 8]);
    world.decal(&Row { material: first, ..at(0.0) });
    world.decal(&Row { material: second, ..at(1.0) });
    world.warm();
    let offsets = |world: &World, frame: &Frame| {
        [0, 1].map(|at| match world.bound(frame, at, material_bind::MATERIAL_VALUES) {
            Some(BindingResource::Buffer { offset, .. }) => offset,
            other => panic!("{other:?}"),
        })
    };
    let frame = world.frame();
    let draws = &frame.pass(DBUFFER).draws;
    assert_eq!(draws[0].pipeline, draws[1].pipeline);
    assert_eq!(offsets(&world, &frame), [0, 256]);

    let frame = world.frame_with(|scene| World::own(scene, first, [VALUES, 256, 32, 0], [0; 8]));
    assert_eq!(offsets(&world, &frame), [256, 256], "the very frame the row says so");
    assert_eq!(frame.log.made_of(MadeKind::Pipeline).count(), 0);
}

#[test]
fn a_registered_shaders_decal_waits_for_what_its_row_names_and_the_others_draw() {
    let mut world = World::bare(whole());
    let stain = world.shaded(STAIN, 0);
    let map = world.texture();
    World::own(&mut world.scene, stain, [VALUES, 0, 16, 0], [map, 0, 0, 0, 0, 0, 0, 0]);
    world.decal(&Row { material: stain, ..at(0.0) });
    world.decal(&at(1.0));
    world.warm();
    let frame = world.frame();
    assert_eq!(world.stages(&frame), [("built in", 1)], "no block of values, no whole texture");
    world.give();
    let frame = world.frame();
    assert_eq!(world.stages(&frame), [("built in", 1)], "its texture is not whole");
    assert_eq!(world.scene.host.core.frame.pipeline.skipped_draws, 1, "and the frame says it lacks a draw");
    world.fill(map);
    world.frame();
    let frame = world.frame();
    assert_eq!(world.stages(&frame), [("stain", 1), ("built in", 1)]);
    assert_eq!(world.said(), [""; 0], "waiting is no error");
}

#[test]
fn a_shader_nobody_registered_draws_no_decal_and_is_said_once_by_its_pipeline() {
    let mut world = World::bare(whole());
    let (none, moss) = (world.shaded(0x6e6f_6e65, 0), world.shaded(MOSS, 0));
    world.decal(&Row { material: none, ..at(0.0) });
    world.decal(&Row { material: moss, ..at(1.0) });
    world.warm();
    let frame = world.frame();
    assert_eq!(world.stages(&frame), [("moss", 1)]);
    let said = world.said();
    assert_eq!(said.len(), 1, "{said:?}");
    assert!(said[0].starts_with("the pipeline decals/graph/none was not made"), "{said:?}");
}

#[test]
fn a_group_the_device_refuses_leaves_out_that_shaders_decals_and_names_the_row() {
    let mut world = World::bare(whole());
    let moss = world.shaded(MOSS, 0);
    world.decal(&Row { material: moss, ..at(0.0) });
    world.decal(&at(1.0));
    world.scene.device.refuse_group = Some("decals/group/graph");
    world.scene.end(&mut world.kinds);
    for _ in 0..WARM {
        world.scene.begin();
        world.scene.end(&mut world.kinds);
    }
    let log = world.scene.device.inner.take_log();
    let drawn: Vec<usize> = log.passes.iter().filter(|pass| pass.label == DBUFFER).map(|pass| pass.draws.len()).collect();
    assert_eq!(drawn.last(), Some(&1), "the built-in decal alone: {drawn:?}");
    let said = world.said();
    assert_eq!(said.len(), 1, "{said:?}");
    assert!(said[0].starts_with(&format!("material row {} draws no decal: ", common::row(moss))), "{said:?}");
}

#[test]
fn a_new_device_draws_the_registered_shaders_decals_again() {
    let mut world = World::bare(whole());
    let stain = world.shaded(STAIN, 0);
    world.give();
    World::own(&mut world.scene, stain, [VALUES, 0, 16, 0], [0; 8]);
    world.decal(&Row { material: stain, ..at(0.0) });
    world.warm();
    for _ in 0..2 {
        let frame = world.frame();
        assert_eq!(world.stages(&frame), [("stain", 1)]);
        world.scene.restore();
        world.scene.commit_meshes();
        world.frame();
        world.give();
        for _ in 0..WARM {
            world.frame();
        }
    }
    assert_eq!(world.said(), [""; 0]);
}

// --- A renderer that refuses decals --------------------------------------------------------------------------------

/// K76: the "takes decals" bit of the geometry pass's flags, in the instance records.
#[test]
fn a_batch_that_refuses_decals_draws_without_the_materials_takes_decals_bit() {
    use render_abi::tables::batch_flags;
    use render_shader::geometry::INSTANCE_STRIDE;
    let mut world = World::bare(whole());
    let material = world.scene.host.material(material_surface::OPAQUE, 0);
    let log_rows = world.scene.host.capacities.log_rows;
    let column = Material::geometry_flags.index();
    // takes decals, and the planar receiver's bit
    common::write(&mut world.scene.host.core, 5, column, common::row(material), 3u8, 1, log_rows);
    let mesh = world.scene.made.first.1;
    let batches = [0, batch_flags::REFUSES_DECALS].map(|more| {
        let batch = world.scene.host.batch(mesh, material);
        let flags = batch_flags::LIVE | more;
        common::write(&mut world.scene.host.core, 2, Batch::flags.index(), common::row(batch), flags, 1, log_rows);
        batch
    });
    for (batch, x) in batches.into_iter().zip([41.0, 43.0]) {
        world.scene.host.drawable(batch, gbuffer_host::at_x(x));
    }
    world.warm();
    let frame = world.frame();
    let flags_at = |x: f32| {
        let mut found: Vec<u32> = frame
            .writes
            .iter()
            .filter(|(_, _, bytes)| bytes.len() % (INSTANCE_STRIDE) == 0)
            .flat_map(|(_, _, bytes)| bytes.chunks_exact(INSTANCE_STRIDE))
            .map(|record| record.as_chunks::<4>().0.iter().map(|w| u32::from_le_bytes(*w)).collect::<Vec<u32>>())
            .filter(|record| record[12] == x.to_bits())
            .map(|record| record[32])
            .collect();
        found.dedup();
        found
    };
    assert_eq!(flags_at(41.0), [3]);
    assert_eq!(flags_at(43.0), [2], "the other bits stay");
}

// --- Frames --------------------------------------------------------------------------------------------------------

#[test]
fn the_first_frames_draw_the_scene_without_its_decals_and_say_so() {
    let mut world = World::bare(whole());
    world.decal(&at(0.0));
    world.scene.end(&mut world.kinds);
    let mut without = 0;
    for _ in 0..WARM {
        let frame = world.frame();
        let drawn = !frame.passes(DBUFFER).is_empty();
        assert_eq!(world.kinds.0.read[0].is_some(), drawn, "nothing to read before it is drawn");
        assert!(drawn || without < WARM, "never drawn");
        without += usize::from(!drawn);
    }
    assert!((1..WARM).contains(&without), "{without}");
}

#[test]
fn a_new_device_draws_the_decals_again() {
    let mut world = World::of(whole(), &[at(0.0)]);
    assert_eq!(world.frame().boxes(), [(0, 1)]);
    world.scene.restore();
    world.scene.commit_meshes();
    let first = world.frame();
    assert_eq!(first.boxes(), [], "no pipeline of the device that is gone");
    for _ in 0..WARM {
        world.frame();
    }
    assert_eq!(world.frame().boxes(), [(0, 1)]);
}

#[test]
fn a_steady_frame_makes_nothing_and_allocates_nothing() {
    let mut world = World::bare(vec![ViewRow::camera(LEFT), ViewRow::camera(RIGHT)]);
    // the built-in decals, and two registered shaders' after them
    let (stain, moss) = (world.shaded(STAIN, 0), world.shaded(MOSS, 0));
    world.give();
    World::own(&mut world.scene, stain, [VALUES, 0, 16, 0], [0; 8]);
    for row in [at(0.0), at(1.0), at(2.0), Row { material: stain, ..at(3.0) }, Row { material: moss, ..at(4.0) }] {
        world.decal(&row);
    }
    world.warm();
    let frame = world.frame();
    assert_eq!(frame.boxes(), [(0, 3), (3, 1), (4, 1), (5, 3), (8, 1), (9, 1)]);
    for kind in [MadeKind::Pipeline, MadeKind::Buffer, MadeKind::Texture, MadeKind::BindGroup] {
        let made: Vec<_> = frame.log.made_of(kind).filter(|made| made.label.contains("decals")).collect();
        assert!(made.is_empty(), "{made:?}");
    }
    world.scene.begin();
    world.scene.host.plan();
    let before = ALLOCATIONS.with(Cell::get);
    let status = world.scene.execute(&mut world.kinds);
    let counted = ALLOCATIONS.with(Cell::get) - before;
    assert_eq!((status, counted), (Status::Ok, 0));
    assert!(world.scene.device.inner.log().passes.iter().any(|pass| pass.label == DBUFFER), "it drew them");
}
