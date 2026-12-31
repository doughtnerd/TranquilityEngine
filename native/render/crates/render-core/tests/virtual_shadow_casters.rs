//! The virtual shadow maps' casters and page raster in a frame (CM4, task D8b3a; `passes/virtual_shadows/casters.rs`,
//! `raster.rs`), on the null device through the engine's own table of kinds: the rows, bins and boxes a World's casters
//! make of `vsm.casters`, `vsm.bins`, `vsm.mover_ids` and `vsm.dirty`; what a still frame, a mover, a still caster that
//! moved, a moved render origin and a lost device send; and the two render passes, their quads and their bins.

mod gbuffer_host;
mod kinds_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::collections::HashMap;

use gbuffer_host::{common, ViewRow, IN_DEVICE};
use kinds_host::{cube_at, Scene, CUBE_INDICES};
use render_abi::tables::{
    frame_flags, material_flags, material_surface, shading_model, surface_flags, texture_format, tier_flags,
};
use render_abi::{drawable_flags, Drawable, VirtualShadows as Record, WireRecord};
use render_core::kernels::vsm::layout::{bin, caster, caster_flags, dirty, dirty_kind};
use render_core::passes::kinds::{BuiltIn, Kind, Kinds, Shaders, VirtualShadows};
use render_device::{BufferId, CullMode, DepthLoad};
use render_shader::context::ShadingModel;
use render_shader::fill::Contribution;
use render_shader::frame::{Code, Shader};
use render_null::{DrawLog, MadeKind, PassRecord};

const STILL: &str = "virtualShadows/raster/still";
const MOVING: &str = "virtualShadows/raster/moving";
const PAGES: &str = "virtualShadows/compute/pages";
const DRAWABLE: u32 = 1;
const ROW: usize = caster::WORDS as usize;
const BIN: usize = bin::WORDS as usize;
const BOX: usize = dirty::WORDS as usize;
/// The most frames until every pipeline is made.
const WARM: usize = 60;

const WHOLE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];
const QUARTERS: [[f32; 4]; 4] =
    [[0.0, 0.0, 0.5, 0.5], [0.5, 0.0, 0.5, 0.5], [0.0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]];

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

// --- A material's own code -------------------------------------------------------------------------------------------

/// A registered shader that moves its vertices, as a material graph's does, and one that cuts its own alpha.
const WAVES: u32 = 0x7761_7665;
const HOLES: u32 = 0x686f_6c65;
const WAVE: &str = "vertex.pos_local.x += 0.125;";
const HOLE: &str = "if surface.uv.x < 0.25 { discard; }";
static WAVES_CODE: [Code<'static>; 1] =
    [Code::new(Contribution::new("waves", "vertex.position", WAVE, &[]))];
static HOLES_CODE: [Code<'static>; 1] =
    [Code::new(Contribution::new("holes", "fragment.alpha", HOLE, &[]))];

const fn shader(id: u32, name: &'static str, code: &'static [Code<'static>]) -> Shader<'static> {
    Shader { id, name, model: ShadingModel::Default, keywords: &[], code }
}

static SHADERS: [Shader<'static>; 2] =
    [shader(WAVES, "shaders/waves", &WAVES_CODE), shader(HOLES, "shaders/holes", &HOLES_CODE)];

/// The kind that holds them. It draws nothing.
#[derive(Default)]
struct Registered;

impl Kind for Registered {
    const NAME: &'static str = "registered";

    fn shaders(&self) -> Option<Shaders<'_>> {
        Some(Shaders { shaders: &SHADERS, features: &[], plugins: &[] })
    }
}

type Table = render_core::kinds![Registered; BuiltIn];

// --- The World -----------------------------------------------------------------------------------------------------

struct World {
    scene: Scene,
    kinds: Table,
    /// The maps' buffers by name, and what the device holds of those the casters are written to.
    buffers: HashMap<String, BufferId>,
    held: HashMap<String, Vec<u32>>,
}

/// A frame: what the device recorded, and what was written to the casters' buffers (name, first word, words).
struct Frame {
    log: DrawLog,
    sent: Vec<(String, usize, Vec<u32>)>,
}

const FED: [&str; 4] = ["casters", "bins", "mover_ids", "dirty"];

fn high() -> Record {
    Record {
        static_pages: 1024,
        static_pool_width: 4096,
        static_pool_height: 4096,
        composite_pages: 256,
        composite_pool_width: 2048,
        composite_pool_height: 2048,
        pages_per_frame: 256,
        mark_stride: 2,
        slots: 16,
        first_level: 2,
        last_level: 15,
        pairs: 65536,
        ..Record::default()
    }
}

impl World {
    /// The kinds' scene seen by `rects`' cameras, which asks for the maps of the high tier: its first frame begun.
    fn bare(rects: &[[f32; 4]]) -> World {
        let mut scene = Scene::new();
        scene.host.views = rects.iter().map(|&rect| ViewRow::camera(rect)).collect();
        scene.host.settings.flags |= frame_flags::LIGHTS | frame_flags::CASTER_FEED;
        scene.host.settings.tier_flags |= tier_flags::VIRTUAL_SHADOWS;
        scene.host.records = high().encode().to_vec();
        scene.begin();
        let mut kinds = Table::default();
        assert!(kinds.reserve(&scene.host.capacities));
        World { scene, kinds, buffers: HashMap::new(), held: HashMap::new() }
    }

    fn settled(rects: &[[f32; 4]]) -> World {
        let mut world = World::bare(rects);
        world.end();
        world.settle();
        world
    }

    /// Frames until the pages are drawn and nothing is sent any more.
    fn settle(&mut self) {
        for _ in 0..WARM {
            let frame = self.frame();
            if frame.passes(STILL).len() == 1 && frame.sent.is_empty() {
                return;
            }
        }
        panic!("{WARM} frames, and not yet still");
    }

    fn end(&mut self) -> Frame {
        self.scene.device.inner.take_log();
        self.scene.device.take_writes();
        self.scene.end(&mut VirtualShadows::paged(&mut self.kinds));
        assert_eq!(self.scene.device.inner.refusals(), [], "the device refused nothing");
        let log = self.scene.device.inner.take_log();
        for made in log.made_of(MadeKind::Buffer) {
            if let Some((_, name)) = made.label.split_once("/vsm.") {
                self.buffers.insert(name.to_string(), BufferId(made.id));
                self.held.insert(name.to_string(), Vec::new());
            }
        }
        let mut sent = Vec::new();
        for (id, at, bytes) in self.scene.device.take_writes() {
            let Some(name) = FED.into_iter().find(|name| self.buffers.get(*name) == Some(&id)) else { continue };
            let words: Vec<u32> = bytes.as_chunks::<4>().0.iter().map(|word| u32::from_le_bytes(*word)).collect();
            let first = at as usize / 4;
            let held = self.held.get_mut(name).unwrap();
            held.resize(held.len().max(first + words.len()), 0);
            held[first..first + words.len()].copy_from_slice(&words);
            sent.push((name.to_string(), first, words));
        }
        Frame { log, sent }
    }

    fn frame_with(&mut self, between: impl FnOnce(&mut World)) -> Frame {
        self.scene.begin();
        between(self);
        self.end()
    }

    fn frame(&mut self) -> Frame {
        self.frame_with(|_| {})
    }

    fn place(&mut self, drawable: u32, world: [f32; 16]) {
        let log_rows = self.scene.host.capacities.log_rows;
        let (row, group) = (common::row(drawable), common::group("TRANSFORM"));
        common::write(&mut self.scene.host.core, DRAWABLE, Drawable::world.index(), row, world, group, log_rows);
    }

    /// Writes every drawable's matrix from the new render origin, as the host does.
    fn rebase(&mut self) {
        let origin = self.scene.host.settings.render_origin;
        for row in 1..self.scene.host.capacities.drawables as usize {
            let core = &mut self.scene.host.core;
            if common::read::<u16>(core, DRAWABLE, Drawable::flags.index(), row) & drawable_flags::LIVE == 0 {
                continue;
            }
            let mut matrix: [f32; 16] = common::read(core, DRAWABLE, Drawable::world.index(), row);
            for axis in 0..3 {
                matrix[12 + axis] -= origin[axis] as f32;
            }
            self.place(row as u32, matrix);
        }
    }

    fn flags(&mut self, drawable: u32, flags: u16) {
        let log_rows = self.scene.host.capacities.log_rows;
        let (row, group) = (common::row(drawable), common::group("FLAGS"));
        common::write(&mut self.scene.host.core, DRAWABLE, Drawable::flags.index(), row, flags, group, log_rows);
    }

    /// The rows the device holds that cast, by their place.
    fn rows(&self) -> Vec<(usize, Caster)> {
        let rows = self.held["casters"].chunks_exact(ROW).enumerate();
        rows.filter(|(_, row)| row[caster::FLAGS as usize] != 0).map(|(at, row)| (at, Caster::of(row))).collect()
    }

    /// The one row whose caster is at `at`.
    fn row_at(&self, at: [f32; 3]) -> (usize, Caster) {
        let near = |row: &Caster| (0..3).all(|axis| (row.at[axis] - at[axis]).abs() < 1e-3);
        let rows: Vec<_> = self.rows().into_iter().filter(|(_, row)| near(row)).collect();
        assert_eq!(rows.len(), 1, "at {at:?}: {rows:?}");
        rows[0]
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Caster {
    at: [f32; 3],
    bounds: [f32; 6],
    bin: usize,
    flags: u32,
    fade: f32,
    level: u32,
}

fn floats<const N: usize>(words: &[u32], first: u32) -> [f32; N] {
    core::array::from_fn(|at| f32::from_bits(words[first as usize + at]))
}

impl Caster {
    fn of(row: &[u32]) -> Caster {
        let [a, b, c] = floats(row, caster::BOX_MIN);
        let [d, e, f] = floats(row, caster::BOX_MAX);
        Caster {
            at: floats(row, caster::WORLD + 12),
            bounds: [a, b, c, d, e, f],
            bin: row[caster::BIN as usize] as usize,
            flags: row[caster::FLAGS as usize],
            fade: f32::from_bits(row[caster::MATERIAL as usize]),
            level: row[caster::MIN_LEVEL as usize],
        }
    }

    fn moves(&self) -> bool {
        self.flags & caster_flags::MOVER != 0
    }
}

impl Frame {
    fn passes(&self, label: &str) -> Vec<&PassRecord> {
        self.log.passes.iter().filter(|pass| pass.label == label).collect()
    }

    fn pass(&self, label: &str) -> &PassRecord {
        let passes = self.passes(label);
        assert_eq!(passes.len(), 1, "{label}");
        passes[0]
    }

    /// The boxes sent, each with its kind.
    fn boxes(&self) -> Vec<(u32, [f32; 6])> {
        let of = |(name, _, words): &(String, usize, Vec<u32>)| (name == "dirty").then(|| words.clone());
        let words: Vec<u32> = self.sent.iter().filter_map(of).flatten().collect();
        let read = |row: &[u32]| {
            let ([a, b, c], [d, e, f]) = (floats(row, dirty::BOX_MIN), floats(row, dirty::BOX_MAX));
            (row[dirty::KIND as usize], [a, b, c, d, e, f])
        };
        words.chunks_exact(BOX).map(read).collect()
    }

    fn boxes_of(&self, kind: u32) -> Vec<[f32; 6]> {
        self.boxes().into_iter().filter(|(of, _)| *of == kind).map(|(_, bounds)| bounds).collect()
    }

    fn sent_to(&self, name: &str) -> Vec<(usize, usize)> {
        let of = |(to, first, words): &(String, usize, Vec<u32>)| (to == name).then_some((*first, words.len()));
        self.sent.iter().filter_map(of).collect()
    }
}

// --- The rows ------------------------------------------------------------------------------------------------------

/// The kinds' scene has a floor, two cubes of a batch and a mover, still when it is settled: the four casters, by the
/// size of their cube and its place.
const STANDING: [(f32, [f32; 3]); 4] =
    [(1.0, [0.0, 0.0, 0.0]), (400.0, [0.0, -201.0, 0.0]), (1.0, [-2.0, 0.0, 1.0]), (1.0, [2.0, 0.0, 1.0])];

fn close(a: &[f32], b: &[f32]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(a, b)| (a - b).abs() < 1e-3)
}

fn around(at: [f32; 3], size: f32) -> [f32; 6] {
    std::array::from_fn(|side| at[side % 3] + if side < 3 { -size / 2.0 } else { size / 2.0 })
}

#[test]
fn every_caster_has_its_row() {
    let world = World::settled(&[WHOLE]);
    let rows = world.rows();
    assert_eq!(rows.len(), STANDING.len());
    for (size, at) in STANDING {
        let (_, row) = world.row_at(at);
        assert!(close(&row.bounds, &around(at, size)), "{row:?}");
        assert_eq!(row.flags, caster_flags::LIVE | caster_flags::CASTS, "it stands and is drawn");
        assert_eq!((row.fade, row.level), (0.0, 0), "no crossfade, and no proxy");
        let indices = world.held["bins"][row.bin * BIN + bin::INDEX_COUNT as usize];
        assert_eq!(indices, CUBE_INDICES, "its bin draws its mesh");
    }
    let bins: std::collections::BTreeSet<_> = rows.iter().map(|(_, row)| row.bin).collect();
    assert_eq!(bins.len(), 1, "one mesh, one pipeline: one draw");
}

#[test]
fn a_still_frame_sends_nothing_and_asks_the_heap_for_nothing() {
    for rects in [&[WHOLE][..], &QUARTERS] {
        let mut world = World::settled(rects);
        for _ in 0..4 {
            world.scene.begin();
            world.scene.device.inner.take_log();
            world.scene.device.take_writes();
            let before = ALLOCATIONS.with(Cell::get);
            world.scene.end(&mut VirtualShadows::paged(&mut world.kinds));
            assert_eq!(ALLOCATIONS.with(Cell::get) - before, 0, "allocations of a frame of {} views", rects.len());
        }
        assert!(world.frame().sent.is_empty());
    }
}

/// A moved render origin moves every drawable's matrix and draws nothing again.
#[test]
fn a_moved_origin_moves_the_rows_and_draws_no_page_again() {
    let mut world = World::settled(&[WHOLE]);
    let origin = [512.0, 0.0, -256.0];
    world.scene.host.settings.render_origin = origin;
    let frame = world.frame_with(World::rebase);
    assert_eq!(frame.boxes(), [], "no page is drawn again");
    for (size, at) in STANDING {
        let at = std::array::from_fn(|axis| at[axis] - origin[axis] as f32);
        assert!(close(&world.row_at(at).1.bounds, &around(at, size)));
    }
    assert!(world.frame().sent.is_empty(), "and the frame after is still");
}

// --- Still and moving ----------------------------------------------------------------------------------------------

/// A still caster that moves: the page it stood on is drawn again without it, the pages it is over are composed while
/// it moves, and when it stands again those are drawn with it. Nothing else of its batch is written.
#[test]
fn a_caster_that_moves_alone_leaves_its_batch_standing() {
    let mut world = World::settled(&[WHOLE]);
    let mover = world.scene.made.mover;
    let (id, _) = world.row_at([0.0; 3]);
    let to = [0.0, 1.0, 0.0];
    let frame = world.frame_with(|world| world.place(mover, cube_at(to, 1.0)));

    assert_eq!(frame.sent_to("casters"), [(id * ROW, ROW)], "its own row alone");
    let (at, row) = world.row_at(to);
    assert_eq!((at, row.moves()), (id, true), "it keeps its row, a mover's now");
    assert_ne!(row.bin, world.row_at([-2.0, 0.0, 1.0]).1.bin, "movers are drawn in the other pool");
    assert_eq!(world.held["mover_ids"][0], id as u32);
    let still = frame.boxes_of(dirty_kind::STILL);
    assert!(still.len() == 1 && close(&still[0], &around([0.0; 3], 1.0)), "where it was: {still:?}");
    let moving = frame.boxes_of(dirty_kind::MOVER);
    assert!(moving.len() == 1 && close(&moving[0], &around(to, 1.0)), "where it is: {moving:?}");

    // it stands: a mover until it has settled, then a still caster whose pages are drawn
    for n in 0.. {
        let frame = world.frame();
        assert!(n < 8, "it settles");
        if !world.row_at(to).1.moves() {
            let boxes = frame.boxes();
            assert!(boxes.len() == 1 && boxes[0].0 == dirty_kind::STILL && close(&boxes[0].1, &around(to, 1.0)));
            break;
        }
        assert_eq!(frame.sent_to("casters"), [], "a mover that stands has no new row");
        assert_eq!(frame.boxes_of(dirty_kind::MOVER).len(), 1, "but its pages are composed each frame");
        assert!(frame.boxes_of(dirty_kind::STILL).is_empty());
    }
    assert!(world.frame().sent.is_empty());
}

#[test]
fn a_caster_that_goes_has_its_pages_drawn_again() {
    let mut world = World::settled(&[WHOLE]);
    let mover = world.scene.made.mover;
    let (id, _) = world.row_at([0.0; 3]);
    let frame = world.frame_with(|world| world.flags(mover, drawable_flags::LIVE | drawable_flags::VISIBLE));
    let boxes = frame.boxes();
    assert!(boxes.len() == 1 && boxes[0].0 == dirty_kind::STILL && close(&boxes[0].1, &around([0.0; 3], 1.0)));
    assert!(world.held["casters"][id * ROW..][..ROW].iter().all(|word| *word == 0), "its row is empty");
    assert!(world.frame().sent.is_empty());
}

/// A material edited in place: the casters it draws have moved nowhere, and look another way in a shadow.
#[test]
fn an_edited_material_draws_its_casters_pages_again() {
    let mut world = World::settled(&[WHOLE]);
    let material = common::row(world.scene.made.material_handle);
    let frame = world.frame_with(|world| world.scene.material_flags(material, material_flags::CASTS));
    let still = frame.boxes_of(dirty_kind::STILL);
    for (size, at) in STANDING {
        assert!(still.iter().any(|bounds| close(bounds, &around(at, size))), "of {at:?}: {still:?}");
    }
    assert!(world.frame().sent.is_empty());
}

// --- What is drawn -------------------------------------------------------------------------------------------------

/// Two render passes whatever the views, each a quad draw and a draw a bin, all of them indirect.
#[test]
fn two_passes_draw_the_pages_of_every_view() {
    for rects in [&[WHOLE][..], &QUARTERS] {
        let mut world = World::settled(rects);
        let mover = world.scene.made.mover;
        let frame = world.frame_with(|world| world.place(mover, cube_at([0.0, 1.0, 0.0], 1.0)));
        let [still, moving] = [STILL, MOVING].map(|label| frame.pass(label));
        let quads = world.buffers["quad_args"];
        let args = world.buffers["draw_args"];
        let bins: Vec<usize> = [[0.0, -201.0, 0.0], [0.0, 1.0, 0.0]].map(|at| world.row_at(at).1.bin).to_vec();
        for (pass, quad, bin) in [(still, 0, bins[0]), (moving, 16, bins[1])] {
            assert_eq!(pass.depth_load, Some(DepthLoad::Load), "a page not drawn keeps what it holds");
            assert_eq!(pass.depth_store, Some(true));
            let draws: Vec<_> = pass.draws.iter().map(|draw| draw.indirect).collect();
            assert_eq!(draws, [Some((quads, quad)), Some((args, bin as u64 * 20))], "{}", pass.label);
        }
        let texture = |pass: &PassRecord| pass.depth_view.unwrap().texture;
        assert_ne!(texture(still), texture(moving), "a pool each");
        let at = |label: &str| frame.log.passes.iter().position(|pass| pass.label == label);
        assert!(at(STILL) < at(MOVING), "the movers are drawn over what the still casters left");
        let encoders: Vec<_> = frame.log.computes.iter().filter(|pass| pass.label == PAGES).collect();
        assert_eq!(encoders.len(), 1, "the pages are of the frame, not of a view");
    }
}

/// A camera cut sends no caster: the pages of another place are of the same rows.
#[test]
fn a_cut_sends_no_caster() {
    let mut world = World::settled(&[WHOLE]);
    let frame = world.frame_with(|world| world.scene.host.views[0] = ViewRow::camera([0.0, 0.0, 0.5, 0.5]));
    assert!(frame.sent.is_empty(), "{:?}", frame.sent);
    assert_eq!((frame.passes(STILL).len(), frame.passes(MOVING).len()), (1, 1));
}

/// Another device has none of it: the rows are sent whole, and the pages drawn when its pipelines are there.
#[test]
fn a_lost_device_is_given_everything_again() {
    let mut world = World::settled(&[WHOLE]);
    world.scene.restore();
    world.scene.begin();
    world.scene.commit_meshes();
    world.end();
    world.settle();
    assert_eq!(world.rows().len(), STANDING.len());
    world.row_at([2.0, 0.0, 1.0]);
}

/// Until what a caster is drawn with is there it is no caster of the pages' cull; the frame it is there its pages are
/// drawn again.
#[test]
fn a_caster_that_cannot_be_drawn_yet_is_hidden_from_the_cull() {
    let mut world = World::settled(&[WHOLE]);
    let at = [0.0, 5.0, 0.0];
    let mut last = world.frame_with(|world| {
        // a pipeline of its own, which the device has not made
        let flags = material_flags::CASTS | material_flags::DOUBLE_SIDED;
        let material = world.scene.host.material(material_surface::OPAQUE, flags);
        let batch = world.scene.host.batch(world.scene.made.first.1, material);
        world.scene.cast(batch, cube_at(at, 1.0));
    });
    let mut hidden = 0;
    while world.row_at(at).1.flags & caster_flags::HIDDEN != 0 {
        hidden += 1;
        assert!(hidden < WARM, "it is shown");
        last = world.frame();
    }
    assert!(hidden > 0, "the first frame cannot draw it");
    let boxes = last.boxes();
    assert!(boxes.iter().any(|(_, bounds)| close(bounds, &around(at, 1.0))), "its pages are drawn: {boxes:?}");
}

// --- Every variant -------------------------------------------------------------------------------------------------

/// Adds a caster of each thing a material or a batch does to a shadow, a place each along x from 10 on, and draws until
/// all are shown. The device composes every pipeline and refuses what naga does not take.
#[test]
fn every_variant_of_a_caster_is_drawn_into_the_pages() {
    let mut world = World::settled(&[WHOLE]);
    let place = |n: usize| [10.0 + 2.0 * n as f32, 0.0, 0.0];
    const CUTS: u32 = caster_flags::CUTOUT;
    // what each is, whether it always moves, its flags beside, and the words its module holds
    let mut made: Vec<(&str, bool, u32, Vec<&str>)> = Vec::new();
    world.scene.begin();
    let texture = {
        let scene = &mut world.scene;
        let device = &mut scene.device;
        let gpu = &mut scene.host.core.gpu.context;
        let texture = gpu.texture_alloc(Some(device), [4, 4, 1], texture_format::RGBA8_SRGB, 1);
        assert_eq!(gpu.texture_write(device, texture, 0, &[200; 64]), render_core::Status::Ok);
        texture
    };
    let mesh = world.scene.made.first.1;
    let mut add = |world: &mut World, what, batch: u32, moves, flags, words: &[&'static str]| {
        world.scene.cast(batch, cube_at(place(made.len()), 1.0));
        made.push((what, moves, flags, words.to_vec()));
    };
    for (what, surface, surface_flags_, turn, words) in [
        ("a cutout", material_surface::CUTOUT, 0, 0.0, &["textureSample", "discard"][..]),
        ("a cutout whose UV set turns", material_surface::CUTOUT, 0, 0.5, &["material.alpha.z"]),
        ("a hashed cutout", material_surface::CUTOUT, surface_flags::HASHED_ALPHA, 0.0, &["hashed_position"]),
    ] {
        let material = world.scene.host.material(surface, material_flags::CASTS);
        world.scene.host.material_texture(material, 0, texture);
        world.scene.host.material_uv_rotation(material, turn);
        world.scene.host.material_surface_flags(material, surface_flags_ | surface_flags::CORE_COMPOSES);
        let batch = world.scene.host.batch(mesh, material);
        add(&mut world, what, batch, false, CUTS, words);
    }
    for (what, surface, id, flags, words) in [
        ("a graph that moves its vertices", material_surface::OPAQUE, WAVES, 0, [WAVE]),
        ("a graph that cuts itself", material_surface::CUTOUT, HOLES, CUTS, [HOLE]),
    ] {
        let material = world.scene.host.material(surface, material_flags::CASTS);
        world.scene.material_shader(common::row(material), id, [0; 2], shading_model::DEFAULT);
        let batch = world.scene.host.batch(mesh, material);
        add(&mut world, what, batch, false, flags, &words);
    }
    let two_sided = world.scene.host.material(material_surface::OPAQUE, material_flags::CASTS | material_flags::DOUBLE_SIDED);
    let batch = world.scene.host.batch(mesh, two_sided);
    add(&mut world, "two-sided", batch, false, 0, &[]);
    let plain = world.scene.made.material_handle;
    let batch = world.scene.host.fade_batch(mesh, plain);
    add(&mut world, "a crossfade", batch, true, 0, &["fade"]);

    let mut frame = world.end();
    for n in 0.. {
        let rows = world.rows();
        if n > 12 && rows.iter().all(|(_, row)| row.flags & caster_flags::HIDDEN == 0) {
            break;
        }
        assert!(n < WARM, "shown: {rows:?}");
        frame = world.frame();
    }
    let mut pipelines = std::collections::BTreeSet::new();
    for (n, (what, moves, flags, words)) in made.iter().enumerate() {
        let (_, row) = world.row_at(place(n));
        assert_eq!(row.moves(), *moves, "{what}");
        assert_eq!(row.flags & CUTS, *flags, "{what}");
        let args = Some((world.buffers["draw_args"], row.bin as u64 * 20));
        let pass = frame.pass(if *moves { MOVING } else { STILL });
        let draws: Vec<_> = pass.draws.iter().filter(|draw| draw.indirect == args).collect();
        assert_eq!(draws.len(), 1, "{what}: a draw");
        pipelines.insert(draws[0].pipeline.0);
        let text = world.scene.device.module_text(draws[0].pipeline);
        assert!(text.contains("page_begin(") && text.contains("page_pairs"), "{what}: into pages");
        for word in words {
            assert!(text.contains(word), "{what}: {word}");
        }
        let pipeline = world.scene.device.inner.pipeline(draws[0].pipeline).unwrap();
        assert_eq!(pipeline.fragment_entry.as_deref(), Some("fragment"), "{what}: held to its page");
        let cull = if *what == "two-sided" { CullMode::None } else { CullMode::Back };
        assert_eq!(pipeline.cull, cull, "{what}");
    }
    assert_eq!(pipelines.len(), made.len(), "a pipeline each");
}
