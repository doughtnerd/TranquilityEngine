//! The virtual shadow maps' pages in a frame (CM4, task D8b2; `passes/virtual_shadows`), on the null device through the
//! engine's own table of kinds: which passes and dispatches a frame has for one view and for four, where they stand, what
//! a steady frame uploads, how the counters read back reach the bias, what starts the pages anew (another tier, a device
//! made again, a frame that did not ask), a device that lacks something, and that nobody reads any of it yet. The rows'
//! words are held by the module's own tests; what a kernel makes of them no test here can see.

mod gbuffer_host;
mod kinds_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::collections::HashMap;

use gbuffer_host::{common, ViewRow, IN_DEVICE, VIEWS as VIEW_ROWS};
use kinds_host::{Scene, COLOUR, GEOMETRY};
use render_abi::tables::{fog_flags, frame_flags, light_flags, pass_name, tier_flags};
use render_abi::{Light, View, VirtualShadows, WireRecord};
use render_core::graph::spec::{Made, Source};
use render_core::graph::{names, PassWork, Subresource};
use render_core::kernels::vsm::layout::{counters, map, map_flags, params};
use render_core::kernels::vsm::TIERS;
use render_core::passes::kinds::{And, BuiltIn, Kind, Kinds, Run, Setup};
use render_core::passes::CoreFrame;
use render_core::pipeline::keys::Pass;
use render_core::Status;
use render_device::{BindingResource, BufferId, Caps, DepthLoad, Device};
use render_null::{ComputeRecord, DrawLog, MadeKind, DEFAULT_CAPS};

const MARKING: &str = "virtualShadows/compute/marking";
const PAGES: &str = "virtualShadows/compute/pages";
const MIN_MAX: &str = "virtualShadows/compute/minMax";
const LIGHTS: u32 = 14;
/// The scene's lights, by row: its sun, and its lamps.
const SUN: usize = 1;
const SPOT: usize = 2;
const POINT: usize = 3;
/// The sun's levels in the map rows, the bytes of a row, and of a slot of the parameters.
const LEVELS: usize = 14;
const ROW: usize = map::WORDS as usize * 4;
const SLOT: usize = params::WORDS as usize * 4;
/// `View.kind` of a probe's face.
const PROBE_VIEW: u8 = 4;
/// The most frames until every kernel is made.
const WARM: usize = 40;

/// The dispatches of the pages in a frame no caster moved in.
const PAGES_KERNELS: usize = 23;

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

// --- The scene -----------------------------------------------------------------------------------------------------

/// What the null device and this task leave out: a kind that makes the two pools when it is told to, as task D8b3's
/// raster will, and that writes what the kernels would have counted.
#[derive(Debug, Default)]
struct Stand {
    pools: bool,
    counters: Option<[u32; counters::WORDS as usize]>,
}

impl Kind for Stand {
    const NAME: &'static str = "stand";
    const KEY: u8 = 40;

    fn passes_wanted(&self, before: Pass, _: &render_core::graph::GraphState, _: &render_core::FrameContext) -> usize {
        2 * usize::from(before == Pass::Colour) + usize::from(before == Pass::Tonemap)
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before == Pass::Tonemap && self.counters.is_some() {
            setup.graph.add_pass(Self::NAME).work(PassWork::Compute).upload("vsm.counters");
        }
        if before != Pass::Colour || !self.pools {
            return;
        }
        let pools = ["vsm.static_pool", "vsm.composite_pool"].map(|name| TIERS[1].texture(name).unwrap());
        for pool in pools {
            let Made::Texture(decl) = pool.create([640, 360]).made else {
                panic!("{} is a texture", pool.name);
            };
            let mut pass = setup.graph.add_pass("pools");
            pass.create(pool.name, decl).depth_at(pool.name, Subresource::WHOLE, DepthLoad::Clear(1.0), true);
        }
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        for &pass in run.passes {
            let buffer = frame.graph.targets(pass).and_then(|targets| targets.buffer("vsm.counters"));
            if let (Some(buffer), Some(words)) = (buffer, &self.counters) {
                let bytes: Vec<u8> = words.iter().flat_map(|word| word.to_le_bytes()).collect();
                frame.device.buffer_write(buffer.id, 0, &bytes).unwrap();
            }
        }
        Status::Ok
    }
}

struct World {
    scene: Scene,
    kinds: And<Stand, BuiltIn>,
    /// The maps' buffers, by name: the last made of each.
    buffers: HashMap<String, BufferId>,
}

struct Frame {
    log: DrawLog,
    writes: Vec<(BufferId, u64, Vec<u8>)>,
}

/// `VIRTUAL_SHADOW_TIERS`' medium, high and ultra.
fn record(tier: usize) -> VirtualShadows {
    let of = |values: [u16; 3]| values[tier];
    VirtualShadows {
        static_pages: of([256, 1024, 2048]),
        static_pool_width: of([2048, 4096, 4096]),
        static_pool_height: of([2048, 4096, 8192]),
        composite_pages: of([256, 512, 1024]),
        composite_pool_width: of([2048, 2048, 4096]),
        composite_pool_height: of([2048, 4096, 4096]),
        pages_per_frame: of([64, 256, 512]),
        mark_stride: 2,
        slots: 16,
        first_level: 2,
        last_level: 15,
        pairs: [131072, 262144, 262144][tier],
        ..VirtualShadows::default()
    }
}

fn cameras(rects: &[[f32; 4]]) -> Vec<ViewRow> {
    rects.iter().map(|&rect| ViewRow::camera(rect)).collect()
}

impl World {
    /// The kinds' scene seen by `views`, its first frame begun and not drawn.
    fn bare(views: Vec<ViewRow>) -> World {
        let mut scene = Scene::new();
        scene.host.views = views;
        // the lists of lights, as a World's frames have them: they say which is the sun
        scene.host.settings.flags |= frame_flags::LIGHTS;
        scene.begin();
        let mut kinds = And(Stand::default(), BuiltIn::default());
        assert!(kinds.reserve(&scene.host.capacities));
        World { scene, kinds, buffers: HashMap::new() }
    }

    /// One that asks for the maps of the high tier, every kernel of them made and the pages settled.
    fn settled(rects: &[[f32; 4]]) -> World {
        let mut world = World::bare(cameras(rects));
        world.ask(1);
        world.end();
        world.settle();
        world
    }

    fn ask(&mut self, tier: usize) {
        self.scene.host.settings.tier_flags |= tier_flags::VIRTUAL_SHADOWS;
        self.scene.host.records = record(tier).encode().to_vec();
    }

    fn settle(&mut self) {
        self.until(|frame| frame.has(MARKING) && frame.has(PAGES));
        for _ in 0..4 {
            self.frame();
        }
    }

    fn light<T>(&mut self, row: usize, column: usize, value: T) {
        let log_rows = self.scene.host.capacities.log_rows;
        common::write(&mut self.scene.host.core, LIGHTS, column, row, value, 1, log_rows);
    }

    fn end(&mut self) -> Frame {
        self.scene.host.plan();
        self.draw()
    }

    /// Draws the frame planned.
    fn draw(&mut self) -> Frame {
        self.scene.device.inner.take_log();
        self.scene.device.take_writes();
        let status = self.scene.execute(&mut self.kinds);
        assert_eq!(status, Status::Ok, "{:?}", self.scene.host.core.graph.error());
        assert_eq!(self.scene.device.inner.refusals(), [], "the device refused nothing");
        let log = self.scene.device.inner.take_log();
        for made in log.made_of(MadeKind::Buffer) {
            if let Some((_, name)) = made.label.split_once("/vsm.") {
                self.buffers.insert(name.to_string(), BufferId(made.id));
            }
        }
        Frame { log, writes: self.scene.device.take_writes() }
    }

    fn frame_with(&mut self, between: impl FnOnce(&mut World)) -> Frame {
        self.scene.begin();
        between(self);
        self.end()
    }

    fn frame(&mut self) -> Frame {
        self.frame_with(|_| {})
    }

    fn until(&mut self, done: impl Fn(&Frame) -> bool) -> Frame {
        for _ in 0..WARM {
            let frame = self.frame();
            if done(&frame) {
                return frame;
            }
        }
        panic!("{WARM} frames, and not yet");
    }

    /// The name of the maps' buffer `id`.
    fn name(&self, id: BufferId) -> Option<&str> {
        self.buffers.iter().find(|(_, held)| **held == id).map(|(name, _)| name.as_str())
    }

    /// What `frame` uploads to the maps' buffers: name, byte offset, bytes.
    fn sent(&self, frame: &Frame) -> Vec<(String, u64, usize)> {
        let of = |(id, at, bytes): &(BufferId, u64, Vec<u8>)| Some((self.name(*id)?.to_string(), *at, bytes.len()));
        let mut sent: Vec<_> = frame.writes.iter().filter_map(of).collect();
        sent.sort();
        sent
    }

    /// A word of slot `slot` of the parameters `frame` sent.
    fn param(&self, frame: &Frame, slot: usize, word: u32) -> u32 {
        let own = self.buffers["params"];
        let (_, at, bytes) = frame.writes.iter().find(|(id, ..)| *id == own).expect("the parameters");
        assert_eq!(*at, 0);
        let at = slot * SLOT + word as usize * 4;
        u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
    }

    /// What `vsm.maps` was last sent of the flags of row `row`; none for a frame that sent it nothing there.
    fn flags(&self, frame: &Frame, row: usize) -> Option<u32> {
        let own = self.buffers["maps"];
        let word = row * ROW + map::FLAGS as usize * 4;
        frame.writes.iter().filter(|(id, ..)| *id == own).find_map(|(_, at, bytes)| {
            let from = word.checked_sub(*at as usize)?;
            Some(u32::from_le_bytes(bytes.get(from..from + 4)?.try_into().unwrap()))
        })
    }

    /// The part of the buffer at `binding` of the dispatch `at` of `pass`: name, first byte, bytes.
    fn part(&self, pass: &ComputeRecord, at: usize, binding: u32) -> (String, u64, u64) {
        let group = pass.dispatches[at].bind_groups[0];
        let bound = self.scene.device.inner.bind_group(group).unwrap();
        let BindingResource::Buffer { buffer, offset, size } = bound.iter().find(|entry| entry.binding == binding).unwrap().resource else {
            panic!("binding {binding} is no buffer");
        };
        (self.name(buffer).unwrap_or("another's").to_string(), offset, size)
    }
}

impl Frame {
    fn computes(&self, label: &str) -> Vec<&ComputeRecord> {
        self.log.computes.iter().filter(|pass| pass.label == label).collect()
    }

    fn has(&self, label: &str) -> bool {
        !self.computes(label).is_empty()
    }

    /// The one compute pass labelled `label`.
    fn compute(&self, label: &str) -> &ComputeRecord {
        let passes = self.computes(label);
        assert_eq!(passes.len(), 1, "{label}");
        passes[0]
    }

    /// Whether anything of the maps' ran, or was made.
    fn has_any(&self) -> bool {
        self.log.computes.iter().any(|pass| pass.label.starts_with("virtualShadows"))
            || self.log.made.iter().any(|made| made.label.contains("vsm") || made.label.contains("virtualShadows"))
    }

    fn made_vsm(&self) -> Vec<&str> {
        self.log.made.iter().map(|made| made.label.as_str()).filter(|label| label.contains("/vsm.")).collect()
    }
}

// --- What a frame has ----------------------------------------------------------------------------------------------

#[test]
fn a_frame_that_does_not_ask_has_nothing_of_them() {
    let mut world = World::bare(cameras(&[WHOLE]));
    // the record without the tier's flag, the flag without a record, and pools no kernel was generated for
    world.scene.host.records = record(1).encode().to_vec();
    assert!(!world.end().has_any());
    assert!(!world.frame().has_any());
    world.ask(1);
    world.scene.host.records.clear();
    world.frame();
    assert!(!world.frame().has_any());
    world.scene.host.records = VirtualShadows { static_pages: 300, ..record(1) }.encode().to_vec();
    world.frame();
    assert!(!world.frame().has_any());
}

#[test]
fn a_view_is_a_marking_and_a_frame_is_one_run_of_the_pages() {
    let mut world = World::settled(&[WHOLE]);
    let frame = world.frame();
    let tag = Some(render_core::passes::timing_tag(world.scene.host.core.frame.settings.frame, pass_name::VIRTUAL_SHADOWS));
    let (marking, pages) = (frame.compute(MARKING), frame.compute(PAGES));
    for pass in [marking, pages] {
        assert!(pass.submitted);
        assert_eq!(pass.timestamp, tag, "{}", pass.label);
    }
    // 640 by 360 pixels, eight by eight a tile
    assert_eq!(marking.dispatches.iter().map(|it| (it.groups, it.offsets[0])).collect::<Vec<_>>(), [([80, 45, 1], 512)]);
    // its kernels once each, and what arms a list before each it sizes; nothing moved, so no box is looked at
    assert_eq!(pages.dispatches.len(), PAGES_KERNELS);
    let kernel = |it: &render_null::DispatchRecord| {
        let label = &world.scene.device.inner.compute_pipeline(it.pipeline).unwrap().label;
        label.split('/').next().unwrap().trim_start_matches("vsm.").to_string()
    };
    // `render/vsm/shadows.ts`: `encodeFrame`, then `encodeView`
    let order = "frame_entries coarse reset view_entries age_count age_prefix age_scatter arm allocate arm render_count \
        render_prefix render_scatter arm compose arm cull arm cull_movers bin_prefix arm bin_scatter finish";
    let order: Vec<_> = order.split_whitespace().collect();
    assert_eq!(pages.dispatches.iter().map(kernel).collect::<Vec<_>>(), order);
    assert!(pages.dispatches.iter().all(|it| it.offsets[0] == 0), "all of the frame's slot");
    let sized: Vec<u64> = pages.dispatches.iter().filter_map(|it| it.indirect.map(|(_, at)| at)).collect();
    assert_eq!(sized, [4, 36, 36, 68, 260, 292, 164]);

    // after the geometry pass whose depth it reads, before the lit pass; the pages after the marks
    let at = |label: &str| frame.log.passes.iter().position(|pass| pass.label == label).unwrap();
    assert!(marking.passes > at(GEOMETRY) && pages.passes <= at(COLOUR));
    let place = |label: &str| frame.log.computes.iter().position(|pass| pass.label == label).unwrap();
    assert!(place(MARKING) < place(PAGES));
    // no pools, so no bounds of what is in them
    assert!(!frame.has(MIN_MAX));
}

#[test]
fn four_views_mark_each_its_own_and_share_the_pages() {
    let mut world = World::settled(&QUARTERS);
    let frame = world.frame();
    let marking = frame.compute(MARKING);
    let ran: Vec<_> = marking.dispatches.iter().map(|it| (it.groups, it.offsets[0])).collect();
    // 320 by 180 pixels each
    assert_eq!(ran, [512, 1024, 1536, 2048].map(|slot| ([40, 23, 1], slot)));
    assert_eq!(frame.compute(PAGES).dispatches.len(), PAGES_KERNELS, "one run, whatever the views");
    // each view's tiles in a part of their own, or two views' would be one's
    let masks = render_core::kernels::vsm::MARK.bindings.iter().find(|binding| {
        matches!(binding.source, Source::Graph("vsm.tile_masks"))
    });
    let binding = masks.unwrap().binding;
    let mut parts: Vec<u64> = Vec::new();
    for (at, dispatch) in marking.dispatches.iter().enumerate() {
        let (name, offset, size) = world.part(marking, at, binding);
        assert_eq!((name.as_str(), size), ("tile_masks", 2 << 20));
        parts.push(offset + u64::from(dispatch.offsets[1]));
    }
    assert_eq!(parts, [1, 2, 3, 4].map(|view: u64| view * (2 << 20)));
    // where each stands in the targets, its rows from the top
    let corners: Vec<_> = (1..5).map(|slot| [0, 1, 2, 3].map(|at| world.param(&frame, slot, params::VIEWPORT + at))).collect();
    assert_eq!(corners, [[0, 180, 320, 180], [320, 180, 320, 180], [0, 0, 320, 180], [320, 0, 320, 180]]);
    assert_eq!((1..5).map(|slot| world.param(&frame, slot, params::VIEW)).collect::<Vec<_>>(), [0, 1, 2, 3]);
    assert_eq!((1..5).map(|slot| world.param(&frame, slot, params::FIRST_LIGHT)).collect::<Vec<_>>(), [0, 16, 32, 48]);
}

#[test]
fn a_view_with_volumetric_fog_marks_for_its_columns_too() {
    let mut world = World::settled(&[WHOLE]);
    world.scene.host.settings.fog_flags |= fog_flags::VOLUMETRIC;
    world.scene.host.settings.volumetric_fog[0] = 60.0;
    let frame = world.until(|frame| frame.computes(MARKING).iter().any(|pass| pass.dispatches.len() == 2));
    // columns of eight pixels, sixty-four a workgroup
    assert_eq!(frame.compute(MARKING).dispatches[1].groups, [10, 6, 1]);
    assert_eq!([0, 1, 2].map(|at| world.param(&frame, 1, params::FROXEL_COLUMNS + at)), [80, 45, 128]);
}

#[test]
fn what_was_drawn_is_bounded_once_something_draws_it() {
    let mut world = World::settled(&[WHOLE]);
    world.kinds.0.pools = true;
    let frame = world.until(|frame| frame.has(MIN_MAX));
    // the pages a frame draws at most, of either list; then the view's pixels, by eight
    assert_eq!(frame.compute(MIN_MAX).dispatches.iter().map(|it| it.groups).collect::<Vec<_>>(), [[512, 2, 1], [80, 45, 1]]);
    let place = |label: &str| frame.log.computes.iter().position(|pass| pass.label == label).unwrap();
    assert!(place(PAGES) < place(MIN_MAX));
    world.kinds.0.pools = false;
    world.frame();
    assert!(!world.frame().has(MIN_MAX));
}

/// No light is shadowed by a page nothing drew: the lights keep their cascades and maps.
#[test]
fn the_lights_keep_their_own_shadows() {
    // (a World at a time: two are more than a test's stack holds)
    let labels = |asks: bool| {
        let mut world = if asks { World::settled(&[WHOLE]) } else { World::bare(cameras(&[WHOLE])) };
        if !asks {
            world.end();
            world.until(|frame| frame.log.passes.iter().any(|pass| pass.label == COLOUR && !pass.draws.is_empty()));
            for _ in 0..8 {
                world.frame();
            }
        }
        world.scene.begin_moved();
        world.draw().log.passes.iter().map(|pass| pass.label.clone()).collect::<Vec<_>>()
    };
    let drawn = labels(true);
    assert_eq!(drawn, labels(false), "the same render passes");
    for label in [kinds_host::CASCADE, kinds_host::SPOT, kinds_host::POINT] {
        assert!(drawn.iter().any(|drawn| drawn == label), "{label}");
    }
}

// --- What a frame sends --------------------------------------------------------------------------------------------

#[test]
fn a_steady_frame_sends_its_parameters_alone_and_allocates_and_makes_nothing() {
    for (rects, slots) in [(&QUARTERS[..], 5), (&[WHOLE][..], 2)] {
        let mut world = World::settled(rects);
        for _ in 0..4 {
            let frame = world.frame();
            assert_eq!(world.sent(&frame), [("params".to_string(), 0, slots * SLOT)]);
            for kind in [MadeKind::Pipeline, MadeKind::Buffer, MadeKind::Texture, MadeKind::BindGroup] {
                let made: Vec<_> = frame.log.made_of(kind).collect();
                assert!(made.is_empty(), "{made:?}");
            }
        }
        world.scene.begin();
        world.scene.host.plan();
        let before = ALLOCATIONS.with(Cell::get);
        let status = world.scene.execute(&mut world.kinds);
        let counted = ALLOCATIONS.with(Cell::get) - before;
        assert_eq!((status, counted), (Status::Ok, 0));
        assert!(world.scene.device.inner.log().computes.iter().any(|pass| pass.label == PAGES), "it ran them");
    }
}

#[test]
fn a_light_that_moves_sends_its_rows_and_a_camera_that_moves_the_levels() {
    let mut world = World::settled(&[WHOLE]);
    let mut place: [f32; 4] = common::read(&mut world.scene.host.core, LIGHTS, Light::position_range.index(), SPOT);
    place[1] += 0.25;
    let frame = world.frame_with(|world| world.light(SPOT, Light::position_range.index(), place));
    let sent = world.sent(&frame);
    assert_eq!(sent.iter().map(|(name, ..)| name.as_str()).collect::<Vec<_>>(), ["lights", "maps", "params"]);
    let (_, at, bytes) = &sent[1];
    // the spot light's row and no other
    let row = *at as usize / ROW;
    assert!(row >= LEVELS && (*at as usize + bytes - 1) / ROW == row, "{sent:?}");
    assert_eq!(world.flags(&frame, row), Some(map_flags::LIVE | map_flags::INVALIDATE));
    // the frame after takes the flag back, and then all is still
    let frame = world.frame();
    assert_eq!(world.flags(&frame, row), Some(map_flags::LIVE));
    let frame = world.frame();
    assert_eq!(world.sent(&frame).len(), 1);

    let moved = |world: &mut World| {
        // the scene's camera, a metre to the right
        let mut view = gbuffer_host::at_x(-1.0);
        (view[13], view[14]) = (-2.0, 10.0);
        // SAFETY: `cell` checked the row; the column is written with its own type.
        unsafe { common::cell::<[f32; 16]>(&mut world.scene.host.core, VIEW_ROWS, View::view_matrix.index(), 0).write(view) };
    };
    let frame = world.frame_with(moved);
    assert_eq!(world.flags(&frame, 0), Some(map_flags::LIVE | map_flags::SCROLLED));
}

#[test]
fn a_light_that_is_off_gives_its_pages_back() {
    let mut world = World::settled(&[WHOLE]);
    for row in [SUN, POINT] {
        let flags: u16 = common::read(&mut world.scene.host.core, LIGHTS, Light::flags.index(), row);
        let frame = world.frame_with(|world| world.light(row, Light::flags.index(), flags & !light_flags::ENABLED));
        let gone = (0..LEVELS + 96).filter(|&at| world.flags(&frame, at) == Some(map_flags::RELEASE)).count();
        assert_eq!(gone, if row == SUN { LEVELS } else { 6 }, "light {row}");
    }
}

// --- What comes back -----------------------------------------------------------------------------------------------

#[test]
fn what_the_kernels_counted_reaches_the_bias() {
    let mut world = World::settled(&[WHOLE]);
    let bias = |world: &World, frame: &Frame| {
        [params::SUN_BIAS, params::LOCAL_BIAS].map(|word| f32::from_bits(world.param(frame, 1, word)))
    };
    let mut total = [0u32; counters::WORDS as usize];
    let mut run = |world: &mut World, failures: u32| {
        total[counters::REQUESTED as usize] += 1000;
        total[counters::FAILURES as usize] += failures;
        world.kinds.0.counters = Some(total);
        world.frame()
    };
    // a page in a thousand fails: a pool that is as good as wide enough
    for _ in 0..30 {
        let frame = run(&mut world, 1);
        assert_eq!(bias(&world, &frame), [0.0; 2]);
    }
    let mut frames = 0;
    let raised = loop {
        let frame = run(&mut world, 200);
        frames += 1;
        assert!(frames < 60, "never raised");
        if bias(&world, &frame) != [0.0; 2] {
            break bias(&world, &frame);
        }
    };
    // eight full frames, and those an answer is on its way
    assert!(frames > 8 && raised[0] == raised[1] && raised[0] > 0.0, "{raised:?} after {frames}");
    // a frame drawn while no answer comes changes nothing
    world.scene.device.inner.set_readback_latency(None);
    for _ in 0..10 {
        world.frame();
    }
    let frame = world.frame();
    let held = bias(&world, &frame);
    let frame = world.frame();
    assert_eq!(bias(&world, &frame), held);
}

// --- What starts again ---------------------------------------------------------------------------------------------

/// Whether `frame` is the pages' first: their table holds its first contents and every level is drawn.
fn begins(world: &World, frame: &Frame) -> bool {
    let table = world.buffers["page_table"];
    let started = frame.writes.iter().any(|(id, ..)| *id == table) || frame.made_vsm().iter().any(|label| label.ends_with("vsm.page_table"));
    let drawn = (0..LEVELS).all(|at| world.flags(frame, at).is_some_and(|flags| flags & map_flags::INVALIDATE != 0));
    started && drawn
}

#[test]
fn another_tier_has_pages_of_its_own_from_the_start() {
    let mut world = World::settled(&[WHOLE]);
    let table = world.buffers["page_table"];
    let mut pages = 1024;
    for (tier, now) in [(0, 256), (2, 2048), (1, 1024)] {
        world.ask(tier);
        let frame = world.frame();
        assert!(begins(&world, &frame), "tier {tier}");
        assert_eq!(world.param(&frame, 0, params::STATIC_PAGES), now);
        assert_ne!(now, pages);
        // every word of the rows, whatever the tier before was sent
        let whole = |(name, at, bytes): &(String, u64, usize)| name == "maps" && *at == 0 && *bytes > (LEVELS + 6) * ROW;
        assert!(world.sent(&frame).iter().any(whole), "tier {tier}: {:?}", world.sent(&frame));
        pages = now;
        let frame = world.frame();
        assert!(!begins(&world, &frame), "tier {tier}: once");
    }
    assert_ne!(world.buffers["page_table"], table);
}

#[test]
fn a_frame_that_did_not_ask_ends_the_pages() {
    let mut world = World::settled(&[WHOLE]);
    world.scene.host.settings.tier_flags = 0;
    world.frame();
    world.frame();
    world.ask(1);
    let frame = world.until(|frame| frame.has(PAGES));
    assert!(begins(&world, &frame));
}

/// The pages are kept through a frame whose passes did not run, and the flags it would have taken are lost with it.
#[test]
fn after_a_frame_the_device_refused_every_page_is_drawn_again() {
    let mut world = World::settled(&[WHOLE]);
    world.scene.begin();
    world.scene.host.plan();
    world.scene.device.refuse_writes = true;
    assert_eq!(world.scene.execute(&mut world.kinds), Status::Device);
    world.scene.device.refuse_writes = false;
    let frame = world.frame();
    assert!(frame.has(PAGES) && !frame.made_vsm().iter().any(|label| label.ends_with("page_table")), "the same pages");
    assert_eq!(world.flags(&frame, 0), Some(map_flags::LIVE | map_flags::INVALIDATE));
    let frame = world.frame();
    assert_eq!(world.flags(&frame, 0), Some(map_flags::LIVE));
}

#[test]
fn a_device_made_again_has_new_pages_and_every_kernel_again() {
    let mut world = World::settled(&[WHOLE]);
    world.scene.restore();
    world.buffers.clear();
    // the pages that never ran are asked for until they do
    let frame = world.until(|frame| frame.has(MARKING) && frame.has(PAGES));
    let drawn = world.flags(&frame, 0).is_none_or(|flags| flags & map_flags::INVALIDATE != 0);
    assert!(drawn, "the first frame that runs draws every page");
    world.settle();
    let frame = world.frame();
    assert_eq!(world.sent(&frame), [("params".to_string(), 0, 2 * SLOT)]);
}

#[test]
fn a_device_that_lacks_what_a_kernel_needs_draws_without_them_and_says_so_once() {
    let mut world = World::bare(cameras(&[WHOLE]));
    world.ask(1);
    world.end();
    world.scene.restore_on(Caps { max_storage_buffers: 6, ..DEFAULT_CAPS });
    for _ in 0..12 {
        let frame = world.frame();
        assert!(!frame.has(MARKING) && !frame.has(PAGES) && !frame.has(MIN_MAX));
        assert!(frame.made_vsm().is_empty());
    }
    let results = &mut world.scene.host.core.frame.results;
    let ids: Vec<u32> = gbuffer_host::errors(results).iter().map(|error| error.text_id).collect();
    let said: Vec<&str> = ids.into_iter().filter_map(|id| results.refused(id)).filter(|said| said.contains("is left out")).collect();
    let [said] = said[..] else {
        panic!("{said:?}");
    };
    assert_eq!(said, "vsm.view_entries is left out: it needs 7 storage buffers a stage, and the device allows 6");
    assert!(world.frame().log.passes.iter().any(|pass| pass.label == COLOUR), "the frame is drawn");
}

#[test]
fn a_view_with_targets_of_its_own_marks_by_its_own_depth() {
    let mut views = cameras(&[WHOLE, [0.75, 0.75, 0.25, 0.25]]);
    // fewer targets than the first view's: a set of its own
    views[1].targets = 0x33;
    let mut world = World::bare(views);
    world.ask(1);
    world.end();
    world.settle();
    let frame = world.frame();
    let marking = frame.compute(MARKING);
    assert_eq!(marking.dispatches.len(), 2);
    assert_eq!([0, 1].map(|at| marking.dispatches[at].groups), [[80, 45, 1], [20, 12, 1]]);
    let depth = |at: usize| {
        let group = marking.dispatches[at].bind_groups[0];
        let bound = world.scene.device.inner.bind_group(group).unwrap();
        bound.iter().find_map(|entry| match entry.resource {
            BindingResource::TextureView(view) => Some(world.scene.device.inner.view(view).unwrap().texture),
            _ => None,
        })
    };
    let shared = world.scene.host.core.graph.texture(names::GBUFFER_VIEW_DEPTH).map(|texture| texture.texture);
    assert_eq!(depth(0), shared);
    assert!(depth(1).is_some());
}

#[test]
fn a_probes_face_asks_for_no_pages() {
    let mut world = World::bare(cameras(&[WHOLE, WHOLE]));
    let face = |world: &mut World| {
        let core = &mut world.scene.host.core;
        // SAFETY: the frame is begun, and the view table has two rows.
        unsafe {
            common::cell::<u8>(core, VIEW_ROWS, View::kind.index(), 1).write(PROBE_VIEW);
            common::cell::<u16>(core, VIEW_ROWS, View::width.index(), 1).write(64);
            common::cell::<u16>(core, VIEW_ROWS, View::height.index(), 1).write(64);
        }
    };
    world.ask(1);
    face(&mut world);
    world.end();
    let frame = (0..WARM).map(|_| world.frame_with(face)).find(|frame| frame.has(MARKING)).expect("the camera's marking");
    let marked: Vec<_> = frame.compute(MARKING).dispatches.iter().map(|it| it.groups).collect();
    assert_eq!(marked, [[80, 45, 1]], "the camera's alone");
}
