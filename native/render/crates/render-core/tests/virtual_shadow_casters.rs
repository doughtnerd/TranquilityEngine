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
    frame_flags, material_flags, material_surface, shading_model, static_block_flags, surface_flags, texture_format,
    tier_flags,
};
use render_abi::{drawable_flags, Drawable, StaticBlock, VirtualShadows as Record, WireRecord};
use render_core::kernels::vsm::layout::{bin, caster, caster_flags, dirty, dirty_kind, map, map_flags, map_kind};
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

const FED: [&str; 5] = ["casters", "bins", "mover_ids", "dirty", "maps"];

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
        scene.host.capacities.static_blocks = 2;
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
            if name != "maps" {
                sent.push((name.to_string(), first, words));
            }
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

/// A texture whose alpha cuts nothing away.
fn cut_texture(scene: &mut Scene) -> u32 {
    let gpu = &mut scene.host.core.gpu.context;
    let texture = gpu.texture_alloc(Some(&mut scene.device), [4, 4, 1], texture_format::RGBA8_SRGB, 1);
    assert_eq!(gpu.texture_write(&mut scene.device, texture, 0, &[200; 64]), render_core::Status::Ok);
    texture
}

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

/// A block's proxy stands for it from the sun level whose texel is the proxy's own on, and in no finer one: the levels
/// of `pageMath.ts`' `sunLevelForTexel`.
#[test]
fn a_blocks_proxy_is_a_caster_of_the_coarse_levels() {
    let mut world = World::settled(&[WHOLE]);
    let mover = world.scene.made.mover;
    for (texel, level) in [(0.5f32, 12), (0.3, 12), (4.0, 15), (0.0, 0)] {
        let frame = world.frame_with(|world| {
            let host = &mut world.scene.host;
            let block = render_core::scene::try_alloc(&mut host.core.scene, StaticBlock::DESC.id);
            let log_rows = host.capacities.log_rows;
            let row = common::row(if block == 0 { 1 } else { block });
            let table = StaticBlock::DESC.id;
            let flags = static_block_flags::LIVE | static_block_flags::PROXY;
            common::write(&mut host.core, table, StaticBlock::flags.index(), row, flags, 1, log_rows);
            common::write(&mut host.core, table, StaticBlock::layer_mask.index(), row, u32::MAX, 1, log_rows);
            common::write(&mut host.core, table, StaticBlock::caster_texel.index(), row, texel, 1, log_rows);
            let (drawable, group) = (common::row(mover), common::group("IDENTITY"));
            common::write(&mut host.core, DRAWABLE, Drawable::block.index(), drawable, row as u32, group, log_rows);
        });
        assert_eq!(world.row_at([0.0; 3]).1.level, level, "of a texel of {texel} m: {:?}", frame.sent);
        assert_eq!(world.row_at([2.0, 0.0, 1.0]).1.level, 0, "of no block: every level");
    }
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

/// A tier's buffers are its own: they are sent every row and bin, though no caster changed.
#[test]
fn another_tier_is_given_every_row() {
    let mut world = World::settled(&[WHOLE]);
    let stood = world.rows();
    let table = world.buffers["casters"];
    let ultra = Record { static_pages: 2048, static_pool_height: 8192, composite_pages: 512, pairs: 131072, ..high() };
    world.scene.host.records = Record { composite_pool_height: 4096, pages_per_frame: 512, ..ultra }.encode().to_vec();
    for _ in 0..WARM {
        world.frame();
        if world.buffers["casters"] != table {
            break;
        }
    }
    assert_ne!(world.buffers["casters"], table);
    assert_eq!(world.rows(), stood);
    for (_, row) in &stood {
        assert_eq!(world.held["bins"][row.bin * bin::WORDS as usize + bin::INDEX_COUNT as usize], CUBE_INDICES);
    }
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
    let args = world.buffers["draw_args"];
    let draws = |world: &World, frame: &Frame| {
        let bin = world.row_at(at).1.bin as u64 * 20;
        frame.passes(STILL).iter().any(|pass| pass.draws.iter().any(|draw| draw.indirect == Some((args, bin))))
    };
    let mut hidden = 0;
    while world.row_at(at).1.flags & caster_flags::HIDDEN != 0 {
        hidden += 1;
        assert!(hidden < WARM, "it is shown");
        last = world.frame();
    }
    assert!(draws(&world, &last), "shown and not drawn");
    assert!(hidden > 0, "the first frame cannot draw it");
    let boxes = last.boxes();
    assert!(boxes.iter().any(|(_, bounds)| close(bounds, &around(at, 1.0))), "its pages are drawn: {boxes:?}");
}

/// A bin is a material where the material cuts the shadow. More of them than there are bins: the casters of the rest cast
/// nothing, are counted, and that is said once.
#[test]
fn casters_past_the_bins_are_counted_and_said_once() {
    const CUTS: usize = 1_030;
    let mut world = World::settled(&[WHOLE]);
    let capacities = &mut world.scene.host.capacities;
    for rows in [&mut capacities.drawables, &mut capacities.batches, &mut capacities.submeshes, &mut capacities.materials] {
        *rows = 2_048;
    }
    for rows in [&mut capacities.casters, &mut capacities.instances, &mut capacities.ranges, &mut capacities.log_rows] {
        *rows = 16_384;
    }
    let capacities = world.scene.host.capacities;
    assert!(world.kinds.reserve(&capacities));
    world.scene.begin();
    let texture = cut_texture(&mut world.scene);
    let mesh = world.scene.made.first.1;
    for n in 0..CUTS {
        let material = world.scene.host.material(material_surface::CUTOUT, material_flags::CASTS);
        world.scene.host.material_texture(material, 0, texture);
        let batch = world.scene.host.batch(mesh, material);
        world.scene.cast(batch, cube_at([(n % 32) as f32, 0.0, (n / 32) as f32 + 4.0], 0.5));
    }
    world.end();
    (0..4).for_each(|_| drop(world.frame()));
    let rows = world.rows();
    let bins: std::collections::HashSet<usize> = rows.iter().map(|(_, row)| row.bin).collect();
    assert_eq!(bins.len(), 1_024);
    let results = &mut world.scene.host.core.frame.results;
    let said: Vec<String> =
        gbuffer_host::errors(results).iter().filter_map(|error| results.refused(error.text_id).map(str::to_owned)).collect();
    let said: Vec<_> = said.iter().filter(|said| said.contains("no room")).collect();
    let left = CUTS + STANDING.len() - rows.len();
    assert!(left >= CUTS - 1_024);
    let words = format!("{left} casters have no room in the virtual shadow maps (65536 rows, 1024 bins)");
    assert_eq!(said, [&words]);
}

// --- Every variant -------------------------------------------------------------------------------------------------

/// A batch of a plain caster and a mirrored one, and a mirrored one alone in its batch: each is drawn by a draw of its
/// own handedness, whose front faces turn with the mirror.
#[test]
fn a_mirrored_caster_is_drawn_with_its_own_winding() {
    let mut world = World::settled(&[WHOLE]);
    let mirrored = |at: [f32; 3]| {
        let mut matrix = cube_at(at, 1.0);
        for word in &mut matrix[..3] {
            *word = -*word;
        }
        matrix
    };
    let (beside, turned, alone) = ([10.0, 0.0, 0.0], [12.0, 0.0, 0.0], [14.0, 0.0, 0.0]);
    world.scene.begin();
    let (mesh, material) = (world.scene.made.first.1, world.scene.made.material_handle);
    let mixed = world.scene.host.batch(mesh, material);
    world.scene.cast(mixed, cube_at(beside, 1.0));
    world.scene.cast(mixed, mirrored(turned));
    let own = world.scene.host.material(material_surface::OPAQUE, material_flags::CASTS);
    let of_one = world.scene.host.batch(mesh, own);
    world.scene.cast(of_one, mirrored(alone));
    let mut frame = world.end();
    for n in 0.. {
        let rows = world.rows();
        if n > 12 && rows.iter().all(|(_, row)| row.flags & caster_flags::HIDDEN == 0) {
            break;
        }
        assert!(n < WARM, "shown: {rows:?}");
        frame = world.frame();
    }
    let front = |at: [f32; 3]| {
        let (_, row) = world.row_at(at);
        let args = Some((world.buffers["draw_args"], row.bin as u64 * 20));
        let pass = frame.pass(if row.moves() { MOVING } else { STILL });
        let draws: Vec<_> = pass.draws.iter().filter(|draw| draw.indirect == args).collect();
        assert_eq!(draws.len(), 1, "at {at:?}: a draw");
        let pipeline = world.scene.device.inner.pipeline(draws[0].pipeline).unwrap();
        assert_eq!(pipeline.cull, CullMode::Back);
        (row.flags & caster_flags::MIRRORED != 0, pipeline.front_face)
    };
    let (plain, turned, alone) = (front(beside), front(turned), front(alone));
    assert_eq!([plain.0, turned.0, alone.0], [false, true, true], "which are mirrored");
    assert_ne!(plain.1, turned.1, "a mirror turns the winding");
    assert_eq!(turned.1, alone.1, "beside a plain one or not");
}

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
    let texture = cut_texture(&mut world.scene);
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

// --- Which pairs a World has ---------------------------------------------------------------------------------------

/// The numbers of a map's row (`vsm.maps`), as the device has them.
struct Map<'a>(&'a [u32]);

impl Map<'_> {
    fn sun(&self) -> bool {
        self.0[map::KIND as usize] == map_kind::SUN
    }

    fn float(&self, word: u32) -> f64 {
        f64::from(f32::from_bits(self.0[word as usize]))
    }

    /// Light space of a point of the frame: homogeneous.
    fn light(&self, at: [f64; 3]) -> [f64; 4] {
        std::array::from_fn(|row| {
            let of = |column: u32| self.float(map::TO_LIGHT + 4 * column + row as u32);
            of(0) * at[0] + of(1) * at[1] + of(2) * at[2] + of(3)
        })
    }

    /// The square of page `slot`, as `caster.wgsl`'s `page_square` makes it: least x and y, and its side.
    fn page(&self, slot: i32) -> ([f64; 2], f64) {
        if self.sun() {
            let width = f64::from(self.0[map::LEVEL as usize] as i32 - 6).exp2();
            let origin = [map::ORIGIN_X, map::ORIGIN_Y].map(|word| self.0[word as usize] as i32 - 64);
            let at = [slot & 127, slot >> 7];
            return (std::array::from_fn(|i| f64::from(origin[i] + ((at[i] - (origin[i] & 127)) & 127)) * width), width);
        }
        let (mut first, mut pages) = (0, 128);
        while pages > 1 && slot >= first + pages * pages {
            first += pages * pages;
            pages /= 2;
        }
        let step = 2.0 / f64::from(pages);
        ([(slot - first) % pages, (slot - first) / pages].map(|at| f64::from(at) * step - 1.0), step)
    }

    /// Clip space over page `slot`, x and y from -1 to 1, as `page_position` and `page_clip` place a vertex, or none
    /// behind a local light.
    fn on_page(&self, slot: i32, at: [f64; 3]) -> Option<[f64; 3]> {
        let p = self.light(at);
        let (low, side) = self.page(slot);
        if self.sun() {
            let (near, far) = (self.float(map::DEPTH_NEAR), self.float(map::DEPTH_FAR));
            let [x, y] = [0, 1].map(|i| (p[i] - low[i]) / side * 2.0 - 1.0);
            return Some([x, y, (p[2] - near) / (far - near)]);
        }
        let [x, y] = [0, 1].map(|i| (p[i] / p[3] - low[i]) / side * 2.0 - 1.0);
        (p[3] > 1e-4 && p[2] <= p[3]).then_some([x, y, p[2] / p[3]])
    }

    /// The page a point falls on by the kernels' own numbering (`vsmSunEntry`, `vsmMipStart`), at the mip of `slot`.
    fn slot_of(&self, slot: i32, at: [f64; 3]) -> i32 {
        let p = self.light(at);
        let width = self.page(slot).1;
        if self.sun() {
            let [x, y] = [0, 1].map(|i| (p[i] / width).floor() as i32 & 127);
            return y * 128 + x;
        }
        let pages = (2.0 / width).round() as i32;
        let start = (0..).map(|mip| 128 >> mip).take_while(|side| *side > pages).map(|side: i32| side * side).sum::<i32>();
        let [x, y] = [0, 1].map(|i| ((p[i] / p[3] + 1.0) / width).floor() as i32);
        start + y * pages + x
    }

    /// Whether the page's cull pairs `slot` with the box: `vsmOverlaps` of the box's bounds in the map and the page's
    /// rectangle, worked out from the rule's meaning (every point of the box in front of the light, on a fine grid).
    fn pairs(&self, slot: i32, bounds: &[f32; 6]) -> bool {
        const GRID: usize = 24;
        let mut around = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
        for n in 0..(GRID + 1).pow(3) {
            let steps = [n % (GRID + 1), n / (GRID + 1) % (GRID + 1), n / (GRID + 1).pow(2)];
            // the faces hold the extremes
            if steps.iter().all(|step| step % GRID != 0) {
                continue;
            }
            let at = std::array::from_fn(|i| {
                f64::from(bounds[i]) + f64::from(bounds[i + 3] - bounds[i]) * steps[i] as f64 / GRID as f64
            });
            if let Some([x, y, _]) = self.on_page(slot, at) {
                around = [around[0].min(x), around[1].min(y), around[2].max(x), around[3].max(y)];
            }
        }
        around[0] < 1.0 && around[1] < 1.0 && around[2] > -1.0 && around[3] > -1.0
    }
}

/// Over every caster and every page of every live map: a point of the caster falls on a page only where the cull's rule
/// pairs the two; it lies within the page's depth range; and the caster's front faces keep the winding they have in a
/// camera's picture, which is the one the pipelines cull by.
#[test]
fn a_casters_vertices_fall_on_the_pages_it_is_paired_with() {
    let world = World::settled(&[WHOLE]);
    let casters: Vec<Caster> = world.rows().into_iter().map(|(_, row)| row).collect();
    let (mut suns, mut locals, mut on_pages) = (0, 0, 0);
    // (what stays 0 is not sent)
    let mut maps = world.held["maps"].clone();
    maps.resize(maps.len().next_multiple_of(map::WORDS as usize), 0);
    for row in maps.chunks_exact(map::WORDS as usize) {
        let map = Map(row);
        if row[map::FLAGS as usize] & map_flags::LIVE == 0 {
            continue;
        }
        *if map.sun() { &mut suns } else { &mut locals } += 1;
        // (a local map's finest pages are thousands: from its mip of 16 pages a side on)
        let slots = if map.sun() { 0..128 * 128 } else { 21504..21845 };
        for caster in &casters {
            let size = f64::from(caster.bounds[3] - caster.bounds[0]);
            let corner = |c: usize| {
                std::array::from_fn(|i| f64::from(caster.at[i]) + if c >> i & 1 == 0 { -0.499 } else { 0.499 } * size)
            };
            for slot in slots.clone() {
                let inside = |p: [f64; 3]| p[0].abs() <= 1.0 && p[1].abs() <= 1.0;
                let mut falls = Vec::new();
                for c in 0..8 {
                    if let Some(p) = map.on_page(slot, corner(c)).filter(|p| inside(*p)) {
                        assert_eq!(map.slot_of(slot, corner(c)), slot, "the page the kernels number so");
                        falls.push(p);
                    }
                }
                if falls.is_empty() {
                    continue;
                }
                on_pages += 1;
                assert!(falls.iter().all(|p| (0.0..=1.0).contains(&p[2])), "in the depth range: {falls:?}");
                assert!(map.pairs(slot, &caster.bounds), "page {slot} is paired with {caster:?}");
            }
        }
        // x, y and the depth of a page turn as a camera's do (x right, y up, z away: a left-handed space)
        let at = [0.0, -0.5, 0.0];
        let axes: Vec<[f64; 4]> = (0..3)
            .map(|axis| {
                let mut moved = at;
                moved[axis] += 1.0;
                let (a, b) = (map.light(moved), map.light(at));
                std::array::from_fn(|i| a[i] - b[i])
            })
            .collect();
        let depth = if map.sun() { 2 } else { 3 };
        let c = |i: usize, row: usize| axes[i][row];
        let turn = c(0, 0) * (c(1, 1) * c(2, depth) - c(2, 1) * c(1, depth))
            - c(1, 0) * (c(0, 1) * c(2, depth) - c(2, 1) * c(0, depth))
            + c(2, 0) * (c(0, 1) * c(1, depth) - c(1, 1) * c(0, depth));
        assert!(turn > 0.0, "a map is no mirror: {turn}");
    }
    assert_eq!((suns, locals), (14, 7), "the sun's levels, a spot light's map and a point light's six");
    assert!(on_pages > 100, "{on_pages}");
}
