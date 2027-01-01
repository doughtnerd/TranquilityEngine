//! A terrain's details among the virtual shadow maps' casters (CM4, K119; `passes/virtual_shadows/details.rs`), on the null
//! device through the engine's own table: which kernels go through the instances, and when; the draws they make pairs for;
//! what a still camera, a step of it, the wind and a chunk that changes, comes or goes ask of the kept pages. (The pairs
//! themselves, and the pages marked: `render-shader/tests/virtual_shadow_details.rs` runs the kernels.)

mod gbuffer_host;
mod kinds_host;
mod registry_record;
mod terrain_details_host;
mod terrain_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::collections::HashMap;

use gbuffer_host::{common, errors, ViewRow, IN_DEVICE};
use registry_record::{Entry, Record};
use render_abi::tables::{
    frame_flags, material_flags, material_surface, mesh_streams, shading_model, surface_flags, terrain_detail_flags, texture_format, tier_flags,
};
use render_abi::{TerrainDetail, VirtualShadows, WireRecord};
use render_core::kernels::vsm::layout::{bin, caster, caster_flags, dirty, dirty_kind};
use render_core::passes::kinds::registry::record;
use render_core::passes::kinds::{BuiltIn, VirtualShadows as Maps};
use render_core::Status;
use render_device::BufferId;
use render_null::{DrawLog, MadeKind};
use terrain_details_host::{Chunk, Details, FAR, NEAR, SIDE};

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

const STILL: &str = "virtualShadows/raster/still";
const MOVING: &str = "virtualShadows/raster/moving";
const FRAMES: usize = 60;
const FED: [&str; 4] = ["casters", "bins", "dirty", "details"];
const ROW: usize = caster::WORDS as usize;
const BIN: usize = bin::WORDS as usize;
const BOX: usize = dirty::WORDS as usize;
/// Where the entries begin in what the kernels are told, and an entry's words.
const ENTRIES_AT: usize = 4 + 96 * 8;
const ENTRY: usize = 16;
const READY: u32 = 1;
const NEW: u32 = 2;
const MARKS: u32 = 4;
/// Each of the near chunk's instances as both surfaces of its mesh.
const SURFACES: u32 = 2;

/// (on the heap: a test's thread has a small stack)
struct Stand {
    world: Box<Details>,
    kinds: Box<BuiltIn>,
    buffers: HashMap<&'static str, BufferId>,
    held: HashMap<&'static str, Vec<u32>>,
    kernels: HashMap<u32, String>,
    allocations: u64,
}

struct Frame {
    log: DrawLog,
    sent: Vec<(&'static str, Vec<u32>)>,
    /// The workgroups of the kernel that marks pages and of the one that makes pairs; none: it did not run.
    mark: Option<u32>,
    cull: Option<u32>,
}

impl Frame {
    fn boxes(&self) -> Vec<[f32; 6]> {
        let boxes = self.sent.iter().filter(|(name, _)| *name == "dirty").flat_map(|(_, words)| words.chunks_exact(BOX));
        let still = boxes.filter(|words| words[dirty::KIND as usize] == dirty_kind::STILL);
        still.map(|words| [0, 1, 2, 4, 5, 6].map(|at| f32::from_bits(words[at]))).collect()
    }
}

fn high() -> VirtualShadows {
    VirtualShadows {
        static_pages: 1024,
        static_pool_width: 4096,
        static_pool_height: 4096,
        composite_pages: 512,
        composite_pool_width: 2048,
        composite_pool_height: 4096,
        pages_per_frame: 256,
        mark_stride: 2,
        slots: 16,
        first_level: 2,
        last_level: 15,
        pairs: 262144,
        shadow_moves_distance: 50.0,
        ..VirtualShadows::default()
    }
}

impl Stand {
    fn new() -> Stand {
        Stand::seen(1, |_| {})
    }

    /// Seen by `views` cameras, with the world as `change` leaves it before its first frame.
    fn seen(views: usize, change: impl FnOnce(&mut Details)) -> Stand {
        let mut kinds = Box::new(BuiltIn::default());
        let mut world = Box::new(Details::new(&mut kinds));
        let host = &mut world.world.scene.host;
        host.settings.flags |= frame_flags::LIGHTS | frame_flags::CASTER_FEED;
        host.settings.tier_flags |= tier_flags::VIRTUAL_SHADOWS;
        host.records = high().encode().to_vec();
        if views == 4 {
            let quarter = |x, y| ViewRow { planes: host.views[0].planes, ..ViewRow::camera([x, y, 0.5, 0.5]) };
            host.views = vec![quarter(0.0, 0.0), quarter(0.5, 0.0), quarter(0.0, 0.5), quarter(0.5, 0.5)];
        }
        change(&mut world);
        let (buffers, held, kernels) = Default::default();
        let mut stand = Stand { world, kinds, buffers, held, kernels, allocations: 0 };
        for _ in 0..FRAMES {
            stand.end();
            stand.world.begin();
        }
        stand
    }

    /// The frame begun, planned and drawn.
    fn end(&mut self) -> Frame {
        let given = self.world.given.iter().copied();
        terrain_host::registry(&mut self.kinds).give(given);
        let scene = &mut self.world.world.scene;
        scene.device.inner.take_log();
        scene.device.take_writes();
        let before = ALLOCATIONS.with(Cell::get);
        scene.host.plan();
        let status = scene.execute(&mut Maps::paged(&mut *self.kinds));
        self.allocations = ALLOCATIONS.with(Cell::get) - before;
        assert_eq!(status, Status::Ok, "{:?}", scene.host.core.graph.error());
        assert_eq!(scene.device.inner.refusals(), [], "the device refused nothing");
        let log = scene.device.inner.take_log();
        for made in &log.made {
            if made.kind == MadeKind::ComputePipeline {
                self.kernels.insert(made.id, made.label.clone());
            }
            let fed = FED.into_iter().find(|name| made.label.ends_with(&format!("/vsm.{name}")));
            if let (MadeKind::Buffer, Some(name)) = (made.kind, fed) {
                self.buffers.insert(name, BufferId(made.id));
                self.held.insert(name, Vec::new());
            }
        }
        let mut sent = Vec::new();
        for (id, at, bytes) in scene.device.take_writes() {
            let Some(name) = FED.into_iter().find(|name| self.buffers.get(name) == Some(&id)) else { continue };
            let words: Vec<u32> = bytes.as_chunks::<4>().0.iter().map(|word| u32::from_le_bytes(*word)).collect();
            let (first, held) = (at as usize / 4, self.held.get_mut(name).unwrap());
            held.resize(held.len().max(first + words.len()), 0);
            held[first..first + words.len()].copy_from_slice(&words);
            sent.push((name, words));
        }
        let groups = |kernel: &str| {
            let passes = log.computes.iter().filter(|pass| pass.label == "virtualShadows/compute/pages");
            let all = passes.flat_map(|pass| &pass.dispatches);
            let own: Vec<_> = all.filter(|one| self.kernels[&one.pipeline.0].contains(kernel)).collect();
            assert!(own.len() < 2, "{kernel} runs once a frame, whatever the cameras");
            own.first().map(|one| one.groups[0])
        };
        let (mark, cull) = (groups("detail_mark"), groups("detail_cull"));
        Frame { log, sent, mark, cull }
    }

    fn frame_with(&mut self, change: impl FnOnce(&mut Details)) -> Frame {
        change(&mut self.world);
        let frame = self.end();
        self.world.begin();
        frame
    }

    fn frame(&mut self) -> Frame {
        self.frame_with(|_| {})
    }

    /// Writes the chunk `at` as `change` makes it, and gives the frame that has it.
    fn chunk(&mut self, at: usize, change: impl FnOnce(&mut Chunk)) -> Frame {
        self.frame_with(|world| {
            change(&mut world.chunks[at]);
            world.fill(at);
            world.upload(0, terrain_details_host::SLOTS);
            world.write(at);
        })
    }

    /// What the kernels were told last: the entries.
    fn entries(&self) -> Vec<Vec<u32>> {
        let words = &self.held["details"];
        words[ENTRIES_AT..][..words[0] as usize * ENTRY].chunks(ENTRY).map(<[u32]>::to_vec).collect()
    }

    /// The details' draws of the pass `label`: each one's bin.
    fn bins(&self, frame: &Frame, label: &str) -> Vec<u64> {
        let pass = frame.log.passes.iter().find(|pass| pass.label == label);
        let draws = pass.into_iter().flat_map(|pass| &pass.draws);
        let device = &self.world.world.scene.device;
        let own = draws.filter(|draw| device.module_text(draw.pipeline).contains("detail_slots"));
        own.map(|draw| {
            let text = device.module_text(draw.pipeline);
            assert!(text.contains("page_begin") && text.contains("detail_still(") && !text.contains("(*in).instance"), "a pair's instance");
            draw.indirect.expect("as many as there are pairs").1 / 20
        })
        .collect()
    }
}

fn calm(world: &mut Details) {
    world.inputs.wind[2] = 0.0;
}

/// The far chunk's shape, near the camera.
const BESIDE: [f32; 6] = [6.0, 0.0, 0.0, 8.0, 1.0, 2.0];

#[test]
fn what_sways_near_the_camera_is_drawn_each_frame_and_nothing_else_is_asked_of_it() {
    let mut stand = Stand::new();
    for _ in 0..3 {
        let frame = stand.frame();
        assert_eq!((frame.mark, frame.cull), (Some(SURFACES), Some(SURFACES)), "a workgroup a surface");
        assert_eq!(stand.bins(&frame, MOVING).len(), 2, "its mesh's two surfaces, over the kept pages");
        assert_eq!(stand.bins(&frame, STILL).len(), 0);
        assert!(frame.sent.is_empty(), "{:?}", frame.sent);
        assert_eq!(stand.allocations, 0);
    }
    let words = &stand.held["details"];
    let entries = stand.entries();
    assert_eq!(entries.len(), 2, "the far chunk is past its distance, and the one beside casts nothing");
    for (at, entry) in entries.iter().enumerate() {
        let near = stand.world.chunks[NEAR];
        assert_eq!(entry[..4], [at as u32, near.first, near.count, if at == 0 { 5 } else { 1 }], "the first marks for both");
        assert_eq!([entry[4], entry[5]].map(f32::from_bits), [50.0; 2], "the tier's distance");
        assert_eq!(entry[6], u32::MAX, "none of it stands still");
        // the row a pair names says the bin and that it moves
        let row = &stand.held["casters"][entry[7] as usize * ROW..][..ROW];
        let own = (entry[7] - words[3]) as usize;
        assert_eq!((row[caster::BIN as usize], row[caster::FLAGS as usize]), (own as u32, caster_flags::LIVE | caster_flags::CASTS | caster_flags::MOVER));
        let drawn = &stand.held["bins"][own * BIN..];
        assert_eq!([bin::INDEX_COUNT, bin::FIRST_INDEX].map(|word| drawn[word as usize]), [18, 18 * at as u32]);
    }
}

#[test]
fn four_cameras_share_the_work() {
    let mut stand = Stand::seen(4, |_| {});
    for _ in 0..3 {
        let frame = stand.frame();
        assert_eq!((frame.mark, frame.cull), (Some(SURFACES), Some(SURFACES)));
        assert!(frame.sent.is_empty());
        assert_eq!(stand.allocations, 0);
    }
}

#[test]
fn without_a_wind_it_stands_in_the_kept_pages_and_a_still_frame_asks_for_none() {
    let mut stand = Stand::seen(1, calm);
    for _ in 0..3 {
        let frame = stand.frame();
        assert_eq!((frame.mark, frame.cull), (None, Some(SURFACES)), "no page is drawn again");
        assert_eq!((stand.bins(&frame, STILL).len(), stand.bins(&frame, MOVING).len()), (2, 0));
        assert!(frame.sent.is_empty());
        assert_eq!(stand.allocations, 0);
    }
    // the camera moves: nothing, until it is a fiftieth of the kind's distance (40 m) from where they are thinned from
    for (eye, steps) in [([0.5, 2.0, -10.0], false), ([0.7, 2.0, -10.0], false), ([0.9, 2.0, -10.0], true), ([0.2, 2.0, -10.0], false)] {
        stand.world.inputs.eye = eye;
        stand.frame();
        let frame = stand.frame();
        assert_eq!(frame.mark, steps.then_some(SURFACES), "{eye:?}");
        assert!(frame.boxes().is_empty(), "the kernel finds the pages");
        assert_eq!((stand.frame().mark, stand.allocations), (None, 0), "once");
    }
    // the wind rises: they begin to move, and the pages that held them are drawn again
    stand.world.inputs.wind[2] = 1.0;
    stand.frame();
    let frame = stand.frame();
    assert_eq!(frame.mark, Some(SURFACES));
    assert_eq!([4, 5].map(|word| f32::from_bits(stand.entries()[0][word])), [50.0, 0.0], "within, now and before");
    stand.frame();
    assert_eq!([4, 5].map(|word| f32::from_bits(stand.entries()[0][word])), [50.0; 2]);
}

const EMBER: u32 = 0x656d_6265;

/// A material that the near chunk's first surface gets, and `surface` and `flags` of its own, whose code is [`EMBER`].
fn coded(world: &mut Details, flags: u8) {
    let material = world.material;
    world.world.scene.host.material_flags(material, flags);
    world.world.scene.material_shader(common::row(material), EMBER, [0, 0], shading_model::DEFAULT);
}

#[test]
fn a_material_that_moves_casts_anew_without_a_wind() {
    let mut stand = Stand::seen(1, calm);
    let ember = Record::shader(EMBER, "graphs/ember", "ember").entry(Entry::new("vertex.position", "vertex.pos_local.x += 0.125;"));
    assert!(terrain_host::registry(&mut stand.kinds).register(record::KIND_SHADER, &ember.bytes()));
    stand.frame_with(|world| coded(world, material_flags::CASTS | material_flags::SHADOW_MOVES));
    (0..FRAMES).for_each(|_| drop(stand.frame()));
    let frame = stand.frame();
    assert_eq!((stand.bins(&frame, STILL).len(), stand.bins(&frame, MOVING).len()), (1, 1), "one surface of the two");
    let moving = frame.log.passes.iter().find(|pass| pass.label == MOVING).unwrap().draws.last().unwrap();
    assert!(stand.world.world.scene.device.module_text(moving.pipeline).contains("vertex.pos_local.x += 0.125;"));
    // the surface that moves, first; the other marks for itself, for it stands otherwise
    let entries = stand.entries();
    assert_eq!(entries.iter().map(|entry| f32::from_bits(entry[4])).collect::<Vec<_>>(), [50.0, 0.0]);
    assert!(entries.iter().all(|entry| entry[3] & MARKS != 0));
    assert_eq!((frame.mark, frame.cull), (Some(1), Some(2)), "the pages are marked for that one alone");
    // without code of its own the material's movement is the host's, and it casts nothing here (ruling R48)
    stand.frame_with(|world| {
        let row = common::row(world.material);
        world.world.scene.material_shader(row, 0, [0, 0], shading_model::DEFAULT);
    });
    (0..4).for_each(|_| drop(stand.frame()));
    let frame = stand.frame();
    assert_eq!((stand.bins(&frame, STILL).len(), stand.bins(&frame, MOVING).len()), (1, 0));
}

/// What of it does not sway stands still in any wind: a rock, a mushroom.
#[test]
fn a_mesh_without_a_sway_stands_in_the_kept_pages() {
    let mut stand = Stand::new();
    stand.chunk(NEAR, |chunk| chunk.kind[0] = 0.0);
    (0..4).for_each(|_| drop(stand.frame()));
    let frame = stand.frame();
    assert_eq!((stand.bins(&frame, STILL).len(), stand.bins(&frame, MOVING).len()), (2, 0));
    assert_eq!((frame.mark, frame.cull), (None, Some(SURFACES)));
}

/// A leaf's card: a material cut out by its texture, hashed or not, and one seen from both sides. Each has a draw of its own, in a
/// page as in a cascade.
#[test]
fn a_cut_out_card_is_cut_out_in_the_pages() {
    for (surface_bits, hashed) in [(0, false), (surface_flags::HASHED_ALPHA, true)] {
        let mut stand = Stand::new();
        stand.frame_with(|world| {
            let texture = texture(world, true);
            let host = &mut world.world.scene.host;
            let material = host.material(material_surface::CUTOUT, material_flags::CASTS | material_flags::DOUBLE_SIDED);
            host.material_texture(material, 0, texture);
            host.material_surface_flags(material, surface_flags::CORE_COMPOSES | surface_bits);
            world.put(NEAR, TerrainDetail::material.index(), material);
            world.put(NEAR, TerrainDetail::material_count.index(), 1u16);
        });
        (0..FRAMES).for_each(|_| drop(stand.frame()));
        let frame = stand.frame();
        let bins = stand.bins(&frame, MOVING);
        assert!(!bins.is_empty());
        let moving = frame.log.passes.iter().find(|pass| pass.label == MOVING).unwrap();
        let text = stand.world.world.scene.device.module_text(moving.draws.last().unwrap().pipeline);
        assert!(text.contains("alpha_texture"));
        assert_eq!(text.contains("let hashed = hashed_threshold("), hashed);
        let entries = stand.entries();
        let cut = entries.iter().filter(|entry| {
            stand.held["casters"][entry[7] as usize * ROW + caster::FLAGS as usize] & caster_flags::CUTOUT != 0
        });
        assert_eq!(cut.count(), 1, "the other surface has the default material");
    }
}

/// A texture of the core's, with texels or without any yet.
fn texture(world: &mut Details, filled: bool) -> u32 {
    let scene = &mut world.world.scene;
    let texture = scene.host.core.gpu.context.texture_alloc(Some(&mut scene.device), [4, 4, 1], texture_format::RGBA8, 1);
    if filled {
        fill(world, texture);
    }
    texture
}

fn fill(world: &mut Details, texture: u32) {
    let scene = &mut world.world.scene;
    assert_eq!(scene.host.core.gpu.context.texture_write(&mut scene.device, texture, 0, &[200; 64]), Status::Ok);
}

#[test]
fn past_the_distance_a_shadow_sways_to_it_stands_still() {
    let mut stand = Stand::new();
    // instances 42 m away and on, 50 m and more with them: some would move and some would not
    let frame = stand.chunk(FAR, |chunk| (chunk.distance, chunk.bounds) = (100.0, [0.0, 0.0, 38.0, 8.0, 1.0, 46.0]));
    drop(frame);
    (0..FRAMES).for_each(|_| drop(stand.frame()));
    let frame = stand.frame();
    assert_eq!((stand.bins(&frame, STILL).len(), stand.bins(&frame, MOVING).len()), (2, 2), "a draw in both kinds of page");
    let both = stand.entries().iter().filter(|entry| entry[6] != u32::MAX && entry[7] != u32::MAX).count();
    assert_eq!(both, 2);
    // all of it past the distance: it asks for no marks
    stand.chunk(FAR, |chunk| chunk.bounds = [0.0, 0.0, 60.0, 8.0, 1.0, 68.0]);
    (0..4).for_each(|_| drop(stand.frame()));
    let frame = stand.frame();
    assert_eq!((frame.mark, frame.cull), (Some(SURFACES), Some(2 * SURFACES)));
}

#[test]
fn a_chunk_that_comes_changes_moves_or_goes_has_its_pages_drawn_again_once() {
    let mut stand = Stand::seen(1, calm);
    let new = |stand: &Stand| stand.entries().iter().filter(|entry| entry[3] & NEW != 0).count();
    // comes
    let frame = stand.chunk(FAR, |chunk| chunk.bounds = BESIDE);
    assert_eq!((frame.mark, frame.cull, new(&stand)), (Some(2 * SURFACES), Some(2 * SURFACES), 2));
    assert!(frame.boxes().is_empty(), "the kernel finds its instances' pages");
    let frame = stand.frame();
    assert_eq!((frame.mark, new(&stand)), (None, 0), "once");
    // its instances are written anew where they stand: its old pages by its box, its new ones by the kernel
    let frame = stand.chunk(FAR, |_| {});
    assert_eq!((frame.mark, frame.boxes(), new(&stand)), (Some(2 * SURFACES), vec![BESIDE], 2));
    assert_eq!(stand.frame().mark, None);
    // moves
    let to = [10.0, 0.0, 0.0, 12.0, 1.0, 2.0];
    assert_eq!(stand.chunk(FAR, |chunk| chunk.bounds = to).boxes(), [BESIDE]);
    assert!(stand.frame().boxes().is_empty());
    // is drawn of other density, which its record alone says
    let frame = stand.chunk(FAR, |chunk| chunk.kind[1] = 0.5);
    assert_eq!((frame.boxes(), new(&stand)), (vec![to], 2));
    // stops casting
    let frame = stand.chunk(FAR, |chunk| chunk.flags = terrain_detail_flags::LIVE);
    assert_eq!((frame.boxes(), frame.cull), (vec![to], Some(SURFACES)));
    assert!(stand.frame().boxes().is_empty());
    // the last that casts goes, and with it the kernels
    let near = stand.world.chunks[NEAR].bounds;
    let frame = stand.chunk(NEAR, |chunk| chunk.flags = 0);
    assert_eq!((frame.boxes(), frame.mark, frame.cull), (vec![near], None, None));
    let frame = stand.frame();
    assert!(frame.sent.is_empty() && frame.cull.is_none());
}

#[test]
fn a_chunk_waits_for_what_it_is_drawn_with_and_then_has_its_pages() {
    let mut stand = Stand::seen(1, calm);
    // cut out by a texture that is on its way
    let map = texture(&mut stand.world, false);
    stand.frame_with(|world| {
        let material = world.world.scene.host.material(material_surface::CUTOUT, material_flags::CASTS);
        world.world.scene.host.material_texture(material, 0, map);
        world.chunks[SIDE].flags = terrain_detail_flags::LIVE | terrain_detail_flags::CASTS;
        world.fill(SIDE);
        world.upload(0, terrain_details_host::SLOTS);
        world.write(SIDE);
        world.put(SIDE, TerrainDetail::material.index(), material);
        world.put(SIDE, TerrainDetail::material_count.index(), 1u16);
    });
    let first = stand.world.chunks[SIDE].first;
    let flags = |stand: &Stand| {
        let own: Vec<_> = stand.entries().iter().filter(|entry| entry[1] == first).map(|entry| entry[3] & (READY | NEW)).collect();
        own.iter().fold(own.first().copied(), |all, &one| all.filter(|&all| all == one))
    };
    assert_eq!(flags(&stand), Some(NEW), "its surfaces wait");
    for _ in 0..3 {
        assert!(stand.frame().mark.is_some(), "it is asked about until it is there");
        assert_eq!(flags(&stand), Some(NEW));
    }
    fill(&mut stand.world, map);
    let after: Vec<_> = (0..4).map(|_| (stand.frame().mark.is_some(), flags(&stand))).collect();
    let there = after.iter().position(|one| *one != (true, Some(NEW))).expect("it is there");
    assert_eq!(after[there], (true, Some(READY | NEW)), "its pages are drawn in the frame it can be");
    assert_eq!(after[there + 1..], vec![(false, Some(READY)); 3 - there], "once");
}

/// The render origin follows the camera: the kept pages move with it, and the records do, which hold the terrain's place.
#[test]
fn a_moved_render_origin_draws_its_pages_again_once() {
    let mut stand = Stand::seen(1, calm);
    let by = [512.0f32, 0.0, -256.0];
    stand.world.inputs.origin = by.map(f64::from);
    let eye = stand.world.inputs.eye;
    stand.world.inputs.eye = [0, 1, 2].map(|k| eye[k] - by[k]);
    // (the frame begun has the origin of before)
    stand.frame();
    stand.world.world.place(terrain_host::upright([0, 1, 2].map(|k| terrain_host::CORNER[k] - by[k])));
    let old = stand.world.chunks[NEAR].bounds;
    let to = core::array::from_fn(|k| old[k] - by[k % 3]);
    let frame = stand.frame_with(|world| world.put(NEAR, TerrainDetail::bounds.index(), to));
    assert_eq!(frame.mark, Some(SURFACES));
    assert!(frame.boxes().contains(&to), "where it was, as the pages have moved: {:?}", frame.boxes());
    let frame = stand.frame();
    assert_eq!((frame.mark, frame.boxes()), (None, vec![]), "once: and it is not thinned from another place");
}

#[test]
fn a_lost_devices_details_are_sent_again_whole() {
    let mut stand = Stand::seen(1, calm);
    // (not their draws' rows, which are given out anew)
    let told = |stand: &Stand| stand.entries().iter().map(|entry| [&entry[..6], &entry[8..]].concat()).collect::<Vec<_>>();
    let words = told(&stand);
    stand.world.world.scene.restore();
    stand.world.begin();
    let (_, mesh, layout) = stand.world.mesh;
    let scene = &mut stand.world.world.scene;
    scene.commit_meshes();
    scene.host.cube_commit(&mut scene.device, mesh, layout, mesh_streams::TANGENT);
    stand.world.give(2, terrain_details_host::SLOTS);
    stand.buffers.clear();
    stand.held.clear();
    (0..FRAMES).for_each(|_| drop(stand.frame()));
    let frame = stand.frame();
    assert_eq!((frame.mark, frame.cull, stand.bins(&frame, STILL).len()), (None, Some(SURFACES), 2));
    assert_eq!(told(&stand), words);
    for entry in stand.entries() {
        let row = &stand.held["casters"][entry[6] as usize * ROW..][..ROW];
        assert_eq!(row[caster::FLAGS as usize], caster_flags::LIVE | caster_flags::CASTS);
    }
}

#[test]
fn nothing_is_said_of_grass_and_a_scene_without_details_runs_no_kernel_of_theirs() {
    let mut stand = Stand::new();
    let results = &mut stand.world.world.scene.host.core.frame.results;
    let said: Vec<_> = errors(results).iter().filter_map(|error| results.refused(error.text_id).map(str::to_owned)).collect();
    assert!(!said.iter().any(|said| said.contains("grass") || said.contains("details")), "{said:?}");
    for at in [NEAR, FAR, SIDE] {
        stand.chunk(at, |chunk| chunk.flags = 0);
    }
    let frame = stand.frame();
    assert_eq!((frame.mark, frame.cull), (None, None));
}
