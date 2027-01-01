//! Which shadow each light of a frame has, and who reads the virtual shadow maps' pages (CM4, task D8b3b;
//! `passes/virtual_shadows/{served,masks,receivers}.rs`, `passes/lighting`), on the null device through the engine's own
//! table of kinds: the frames before the pages can be read, a light's row, record, bits and maps in the frames after; a
//! World with more lights than the maps hold; four views, a probe's face, the fog; where the masks stand among the terms of
//! a pixel; what a steady frame sends and makes; and the memory of the maps that are no longer drawn.

mod gbuffer_host;
mod kinds_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::collections::HashMap;

use gbuffer_host::{common, errors, ViewRow, IN_DEVICE, VIEWS as VIEW_ROWS};
use kinds_host::{Scene, CASCADE, COLOUR, GEOMETRY, POINT, SPOT};
use render_abi::tables::{fog_flags, frame_flags, light_flags, light_kind, probe_flags, probe_kind, terrain_detail_flags, tier_flags, view_flags};
use render_abi::{AmbientOcclusion, Light, Pass, Probe, TerrainDetail, View, VirtualShadows as Record, WireRecord};
use render_core::kernels::vsm::layout::{map, map_flags};
use render_core::passes::kinds::{BuiltIn, Kinds, VirtualShadows};
use render_device::{BindingResource, BufferId, Caps, PassCommand, TextureId};
use render_null::{DrawLog, MadeKind, DEFAULT_CAPS};
use render_shader::lighting::{bind, flag, pages, LightingRow, ABSENT_LAYER, LIGHTING_BYTES, LIGHT_BYTES};

const LIGHTS: u32 = 14;
const ALL: u8 = 1;
const PROBES: u32 = Probe::DESC.id;
/// The scene's lights, by row.
const SUN_ROW: usize = 1;
const SPOT_ROW: usize = 2;
const POINT_ROW: usize = 3;
const PAGES: &str = "virtualShadows/compute/pages";
const PROJECT: &str = "virtualShadows/compute/minMax";
const MASKS: &str = "virtualShadows/draw/masks";
/// `View.kind` of a probe's face.
const PROBE_VIEW: u8 = 4;
const SCATTER: &str = "volumetricFog/compute/scatter";
/// The most frames until every pipeline is made.
const WARM: usize = 80;
/// The bytes of a view's row in the lighting's uniform.
const STRIDE: usize = LIGHTING_BYTES.next_multiple_of(256);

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

// --- The World -----------------------------------------------------------------------------------------------------

struct World {
    /// (on the heap: a test's thread has a small stack)
    scene: Box<Scene>,
    kinds: Box<BuiltIn>,
    /// The device's buffers and textures by the name in their label, the last made of each, and what each buffer holds.
    named: HashMap<String, u32>,
    names: HashMap<(bool, u32), String>,
    held: HashMap<BufferId, Vec<u8>>,
}

/// `VIRTUAL_SHADOW_TIERS`' medium, high and ultra.
fn record(tier: usize) -> Record {
    let of = |values: [u16; 3]| values[tier];
    Record {
        static_pages: of([256, 1024, 2048]),
        static_pool_width: of([2048, 4096, 4096]),
        static_pool_height: of([2048, 4096, 8192]),
        composite_pages: of([128, 256, 512]),
        composite_pool_width: of([1024, 2048, 2048]),
        composite_pool_height: of([2048, 2048, 4096]),
        pages_per_frame: of([64, 256, 512]),
        mark_stride: 2,
        slots: 16,
        first_level: 2,
        last_level: 15,
        pairs: [65536, 65536, 131072][tier],
        ..Record::default()
    }
}

impl World {
    /// The kinds' scene seen by `rects`' cameras, its first frame begun: a cascaded sun, a spot and a point light.
    fn bare(rects: &[[f32; 4]]) -> World {
        let mut scene = Box::new(Scene::new());
        scene.host.capacities.lights = 40;
        scene.host.capacities.probes = 4;
        scene.host.views = rects.iter().map(|&rect| ViewRow::camera(rect)).collect();
        scene.host.settings.flags |= frame_flags::LIGHTS | frame_flags::CASTER_FEED;
        scene.begin();
        let mut kinds = Box::<BuiltIn>::default();
        assert!(kinds.reserve(&scene.host.capacities));
        let mut world = World { scene, kinds, named: HashMap::new(), names: HashMap::new(), held: HashMap::new() };
        for row in [SUN_ROW, SPOT_ROW, POINT_ROW] {
            world.put(row, Light::color.index(), [1.0f32; 4]);
        }
        world
    }

    fn ask(&mut self, tier: usize) {
        self.scene.host.settings.tier_flags |= tier_flags::VIRTUAL_SHADOWS;
        self.scene.host.records = record(tier).encode().to_vec();
    }

    /// Frames until the lights read the pages and nothing new is made.
    fn settle(&mut self) {
        self.until(|world, log| world.reads(log) && log.made.is_empty());
    }

    fn settled(rects: &[[f32; 4]]) -> World {
        let mut world = World::bare(rects);
        world.ask(1);
        world.end();
        world.settle();
        world
    }

    fn end(&mut self) -> DrawLog {
        self.scene.host.plan();
        self.draw()
    }

    /// A frame in which a caster moves.
    fn moved(&mut self) -> DrawLog {
        self.scene.begin_moved();
        self.draw()
    }

    /// Draws the frame planned.
    fn draw(&mut self) -> DrawLog {
        self.scene.device.inner.take_log();
        self.scene.device.take_writes();
        self.scene.device.lit.clear();
        let status = self.scene.execute(&mut VirtualShadows::paged(&mut *self.kinds));
        assert_eq!(status, render_core::Status::Ok, "{:?}", self.scene.host.core.graph.error());
        assert_eq!(self.scene.device.inner.refusals(), [], "the device refused nothing");
        let log = self.scene.device.inner.take_log();
        for made in &log.made {
            let texture = made.kind == MadeKind::Texture;
            if texture || made.kind == MadeKind::Buffer {
                let name = made.label.rsplit('/').find(|part| *part != "none").unwrap_or(&made.label).to_string();
                self.named.insert(name.clone(), made.id);
                self.names.insert((texture, made.id), name);
            }
        }
        for (id, at, bytes) in self.scene.device.take_writes() {
            let (held, at) = (self.held.entry(id).or_default(), at as usize);
            // (what is 0 from the start is not sent)
            held.resize(held.len().max((at + bytes.len()).next_multiple_of(LIGHT_BYTES * STRIDE)), 0);
            held[at..at + bytes.len()].copy_from_slice(&bytes);
        }
        log
    }

    fn frame_with(&mut self, between: impl FnOnce(&mut World)) -> DrawLog {
        self.scene.begin();
        between(self);
        self.end()
    }

    fn frame(&mut self) -> DrawLog {
        self.frame_with(|_| {})
    }

    fn until(&mut self, done: impl Fn(&World, &DrawLog) -> bool) -> DrawLog {
        for _ in 0..WARM {
            let log = self.frame();
            if done(self, &log) {
                return log;
            }
        }
        panic!("{WARM} frames, and not yet");
    }

    fn put<T>(&mut self, row: usize, column: usize, value: T) {
        let log_rows = self.scene.host.capacities.log_rows;
        common::write(&mut self.scene.host.core, LIGHTS, column, row, value, ALL, log_rows);
    }

    /// A light more that casts, in the frame begun: its row.
    fn light(&mut self, kind: u8, flags: u16, at: [f32; 4]) -> usize {
        let handle = render_core::scene::try_alloc(&mut self.scene.host.core.scene, LIGHTS);
        assert_ne!(handle, 0);
        let row = common::row(handle);
        let flags = flags | light_flags::LIVE | light_flags::ENABLED | light_flags::CASTS_SHADOWS;
        self.put(row, Light::flags.index(), flags);
        self.put(row, Light::kind.index(), kind);
        self.put(row, Light::color.index(), [1.0f32; 4]);
        self.put(row, Light::intensity.index(), 0.5f32);
        self.put(row, Light::layer_mask.index(), u32::MAX);
        self.put(row, Light::position_range.index(), at);
        self.put(row, Light::direction.index(), [0.1f32, -1.0, 0.0, 0.0]);
        self.put(row, Light::spot_angles.index(), [1.2f32, 1.0]);
        self.put(row, Light::shadow_params.index(), [0.001f32, 0.02, 0.0, 0.0]);
        row
    }

    /// What the colour pass bound at `binding` of the lighting's group in its render pass `at`, by name.
    fn bound_in(&self, at: usize, binding: u32) -> (String, BindingResource) {
        let group = self.scene.device.lit[at].commands.iter().find_map(|command| match *command {
            PassCommand::SetBindGroup { index: 3, group, .. } => Some(group),
            _ => None,
        });
        self.bound(group.expect("the lighting's group"), binding)
    }

    fn bound(&self, group: render_device::BindGroupId, binding: u32) -> (String, BindingResource) {
        let entries = self.scene.device.inner.bind_group(group).unwrap();
        let resource = entries.iter().find(|entry| entry.binding == binding).unwrap().resource;
        let key = match resource {
            BindingResource::Buffer { buffer, .. } => (false, buffer.0),
            BindingResource::TextureView(view) => (true, self.scene.device.inner.view(view).unwrap().texture.0),
            _ => panic!("binding {binding} is a sampler"),
        };
        (self.names.get(&key).cloned().unwrap_or_default(), resource)
    }

    fn bytes(&self, binding: u32) -> &[u8] {
        let BindingResource::Buffer { buffer, .. } = self.bound_in(0, binding).1 else {
            panic!("binding {binding} is no buffer");
        };
        self.held.get(&buffer).map_or(&[], Vec::as_slice)
    }

    fn row(&self, view: usize) -> LightingRow {
        gbuffer_host::lighting_row(&self.bytes(bind::LIGHTING)[view * STRIDE..])
    }

    /// `Light.shadow` of the light at row `row` of the light table: the main sun's, or a local light's record's.
    fn shadow_of(&self, row: usize) -> u32 {
        let lighting = self.row(0);
        if let Some(sun) = lighting.suns.iter().take(lighting.counts[1] as usize).find(|sun| sun.which[0] as usize == row) {
            return sun.which[1];
        }
        for record in self.bytes(bind::LIGHTS).chunks_exact(LIGHT_BYTES) {
            let word = |at: usize| u32::from_le_bytes(record[at * 4..at * 4 + 4].try_into().unwrap());
            if word(15) >> 8 == row as u32 {
                return word(18) & 0xffff;
            }
        }
        panic!("no record of light {row}");
    }

    /// Whether some light of the frame `log` is of reads the pages.
    fn reads(&self, log: &DrawLog) -> bool {
        has(log, MASKS)
    }
}

fn has(log: &DrawLog, label: &str) -> bool {
    log.passes.iter().any(|pass| pass.label == label) || log.computes.iter().any(|pass| pass.label == label)
}

const PAGED: u32 = pages::PAGED;

// --- Which shadow a light has ----------------------------------------------------------------------------------------

#[test]
fn a_light_has_its_own_map_until_the_pages_can_be_read_and_then_theirs() {
    let mut world = World::bare(&[WHOLE]);
    world.ask(1);
    let mut log = world.end();
    let mut own = 0;
    for frame in 0..WARM {
        // the mover's maps are drawn in every frame while there are any
        let read = world.reads(&log);
        if has(&log, COLOUR) && !world.scene.device.lit.is_empty() {
            let shadows = [SUN_ROW, SPOT_ROW, POINT_ROW].map(|row| world.shadow_of(row));
            for (at, shadow) in shadows.into_iter().enumerate() {
                assert_ne!(shadow, 0, "frame {frame}: light {at} has a shadow");
                assert_eq!(shadow & PAGED != 0, read, "frame {frame}: light {at}");
            }
        }
        if read {
            for label in [CASCADE, SPOT, POINT] {
                assert!(!has(&log, label), "{label}");
            }
            assert!(own > 0, "frames with maps of their own came first");
            assert!(has(&log, PROJECT));
            return;
        }
        own += usize::from(has(&log, CASCADE));
        log = world.moved();
    }
    panic!("the pages were never read");
}

/// A page's depth bounds are worked out in the frame that draws it and in no other, and bounds that were never written say
/// that all of the page is in shadow. So the pages drawn while the bounds' kernel is still being made are drawn again.
#[test]
fn the_pages_drawn_before_their_bounds_could_be_are_drawn_again() {
    let mut world = World::bare(&[WHOLE]);
    world.ask(1);
    let mut log = world.end();
    let mut unbounded = 0;
    for _ in 0..WARM {
        if has(&log, PROJECT) {
            assert!(unbounded > 0, "pages were drawn before");
            let rows = &world.held[&BufferId(world.named["vsm.maps"])];
            let at = map::FLAGS as usize * 4;
            let flags = u32::from_le_bytes(rows[at..at + 4].try_into().unwrap());
            assert_eq!(flags, map_flags::LIVE | map_flags::INVALIDATE, "the sun's finest level");
            let after = world.frame();
            assert!(has(&after, PROJECT));
            let rows = &world.held[&BufferId(world.named["vsm.maps"])];
            let flags = u32::from_le_bytes(rows[at..at + 4].try_into().unwrap());
            assert_eq!(flags, map_flags::LIVE, "once");
            return;
        }
        unbounded += usize::from(has(&log, PAGES));
        log = world.frame();
    }
    panic!("the bounds were never worked out");
}

/// The passes that read the pages join frames after the first pages were drawn. What the pages are is kept in several
/// objects that count on one another (the table says which pages are taken, the list which are free): one made anew alone
/// hands a page that is taken to another place too, which then shows the first one's shadow.
#[test]
fn nothing_the_pages_are_kept_in_is_made_again_when_their_readers_join() {
    let mut world = World::bare(&[WHOLE]);
    world.ask(1);
    let mut log = world.end();
    let mut made = HashMap::<String, usize>::new();
    let mut without = 0;
    for _ in 0..WARM {
        for record in log.made.iter().filter(|made| matches!(made.kind, MadeKind::Buffer | MadeKind::Texture)) {
            let name = record.label.rsplit('/').find(|part| *part != "none").unwrap_or(&record.label);
            if name.starts_with("vsm.") {
                *made.entry(name.to_string()).or_default() += 1;
            }
        }
        if world.reads(&log) {
            break;
        }
        without += usize::from(has(&log, PAGES));
        log = world.frame();
    }
    assert!(world.reads(&log) && without > 0, "pages were drawn before anything read them");
    for name in ["vsm.page_table", "vsm.physical", "vsm.lists", "vsm.static_pool", "vsm.static_min_max"] {
        assert_eq!(made.get(name), Some(&1), "{name}");
    }
    // (the masks live for a frame)
    let twice: Vec<_> = made.iter().filter(|(name, &times)| times > 1 && !name.ends_with("mask")).collect();
    assert!(twice.is_empty(), "{twice:?}");
}

/// The same draws with and without the record until the lights change over, whatever the record asks for.
#[test]
fn a_device_that_lacks_what_a_kernel_needs_keeps_every_lights_own_map() {
    let mut world = World::bare(&[WHOLE]);
    world.ask(1);
    world.end();
    world.settle();
    world.scene.restore_on(Caps { max_storage_buffers: 6, ..DEFAULT_CAPS });
    for _ in 0..24 {
        let log = world.moved();
        assert!(!world.reads(&log));
        if has(&log, COLOUR) && !world.scene.device.lit.is_empty() {
            for row in [SUN_ROW, SPOT_ROW, POINT_ROW] {
                assert_eq!(world.shadow_of(row) & PAGED, 0);
            }
        }
    }
}

#[test]
fn another_tier_and_a_frame_that_does_not_ask_give_every_light_its_own_map_back() {
    let own = |world: &mut World, what: &str| {
        let log = world.moved();
        assert!(!world.reads(&log), "{what}");
        for label in [CASCADE, SPOT, POINT] {
            assert!(has(&log, label), "{what}: {label}");
        }
        for row in [SUN_ROW, SPOT_ROW, POINT_ROW] {
            let shadow = world.shadow_of(row);
            assert!(shadow != 0 && shadow & PAGED == 0, "{what}: light {row}: {shadow}");
        }
    };
    let mut world = World::settled(&[WHOLE]);
    world.ask(2);
    own(&mut world, "another tier");
    world.settle();
    world.scene.host.settings.tier_flags &= !tier_flags::VIRTUAL_SHADOWS;
    own(&mut world, "a frame that does not ask");
    // the same tier as before; its pages were let go: they are filled again before a light reads them
    world.ask(2);
    own(&mut world, "the first frame that asks again");
    world.settle();
}

/// Of more lights than a view has slots those that hold one read the pages, and every other keeps its map; no frame has a
/// light without either that the World without the maps would shadow.
#[test]
fn of_more_lights_than_slots_the_rest_keep_their_maps_and_none_goes_without() {
    let crowd = |world: &mut World| -> Vec<usize> {
        let at = |k: usize| [k as f32 - 8.0, 4.0 + 0.1 * k as f32, (k % 3) as f32, 12.0];
        let lights = (0..18).map(|k| world.light(light_kind::SPOT, 0, at(k))).collect();
        // and a second sun, which no virtual map is of
        world.light(light_kind::DIRECTIONAL, light_flags::CASCADED, [0.0; 4]);
        lights
    };
    let mut plain = World::bare(&[WHOLE]);
    let lights = crowd(&mut plain);
    plain.end();
    for _ in 0..WARM {
        plain.frame();
    }
    let shadowed: Vec<usize> = [SPOT_ROW, POINT_ROW].into_iter().chain(lights).filter(|&row| plain.shadow_of(row) != 0).collect();

    let mut world = World::bare(&[WHOLE]);
    world.ask(1);
    let lights = crowd(&mut world);
    let second = lights.last().unwrap() + 1;
    world.end();
    world.settle();
    for frame in 0..8 {
        let log = world.frame();
        assert!(world.reads(&log));
        let all: Vec<u32> = [SPOT_ROW, POINT_ROW].into_iter().chain(lights.iter().copied()).map(|row| world.shadow_of(row)).collect();
        let paged = all.iter().filter(|shadow| **shadow & PAGED != 0).count();
        assert_eq!(paged, 16, "frame {frame}: a slot each: {all:x?}");
        for &row in &shadowed {
            assert_ne!(world.shadow_of(row), 0, "frame {frame}: light {row}");
        }
        assert_eq!(world.shadow_of(SUN_ROW), PAGED);
        let other = world.shadow_of(second);
        assert!(other != 0 && other & PAGED == 0, "the second sun keeps its cascades: {other}");
        // a view with masks keeps the lights' own maps bound, and is told so
        let row = world.row(0);
        assert_eq!((row.counts[0] & flag::PAGES, row.screen_shadow[3]), (0, 0));
        assert_ne!(world.bound_in(0, bind::SHADOW_CASCADES).0, "vsm.static_pool");
        assert_ne!(world.bound_in(0, bind::LIGHT_SHADOWS).0, "vsm.page_table");
        assert!(row.screen_shadow[2] != ABSENT_LAYER && row.screen_other[2] == row.screen_shadow[2] + 1);
    }
}

// --- Who reads the pages ------------------------------------------------------------------------------------------------

#[test]
fn a_view_with_masks_reads_them_and_a_probes_face_reads_the_pages_and_marks_none() {
    let mut world = World::bare(&[WHOLE, WHOLE]);
    let core = &mut world.scene.host.core;
    let probe = common::row(render_core::scene::try_alloc(&mut core.scene, PROBES));
    // SAFETY: the frame is begun; `cell` checks the row, and each column is written with its own row type.
    unsafe {
        common::cell::<u16>(core, PROBES, Probe::flags.index(), probe).write(probe_flags::LIVE | probe_flags::ENABLED);
        common::cell::<u8>(core, PROBES, Probe::kind.index(), probe).write(probe_kind::REFLECTION);
        common::cell::<[f32; 4]>(core, PROBES, Probe::extent.index(), probe).write([2.0, 2.0, 2.0, 0.0]);
        common::cell::<[f32; 4]>(core, PROBES, Probe::rotation.index(), probe).write([0.0, 0.0, 0.0, 1.0]);
        common::cell::<f32>(core, PROBES, Probe::intensity.index(), probe).write(1.0);
        common::cell::<u32>(core, PROBES, Probe::version.index(), probe).write(1);
        common::cell::<u16>(core, PROBES, Probe::resolution.index(), probe).write(64);
        common::cell::<u16>(core, PROBES, Probe::capture_slot.index(), probe).write(1);
    }
    // its first face, taken again in every frame
    let face = |world: &mut World| {
        let core = &mut world.scene.host.core;
        // SAFETY: the frame is begun, and the view and the pass table have two rows.
        unsafe {
            common::cell::<u8>(core, VIEW_ROWS, View::kind.index(), 1).write(PROBE_VIEW);
            common::cell::<u16>(core, VIEW_ROWS, View::width.index(), 1).write(64);
            common::cell::<u16>(core, VIEW_ROWS, View::height.index(), 1).write(64);
            common::cell::<u16>(core, Pass::DESC.id, Pass::target_slot.index(), 1).write(probe as u16);
            common::cell::<u16>(core, Pass::DESC.id, Pass::target_layer.index(), 1).write(0);
        }
    };
    world.ask(1);
    face(&mut world);
    world.end();
    let log = (0..WARM).map(|_| world.frame_with(face)).find(|log| has(log, MASKS)).expect("the camera's masks");
    let masks: Vec<_> = log.passes.iter().filter(|pass| pass.label == MASKS).collect();
    assert_eq!(masks.len(), 2, "a pass a set of targets: the camera's, and the face's cleared");
    let [camera, face] = [0, 1].map(|view| world.row(view));
    assert_eq!(camera.screen_shadow[3], 0);
    assert_eq!(face.screen_shadow[3], ABSENT_LAYER);
    assert_ne!(face.counts[0] & flag::PAGES, 0);
    // how wide a pixel is a metre away
    for row in [camera, face] {
        let wide = f32::from_bits(row.screen_other[3] as u32);
        assert!(wide > 0.0 && wide < 0.1, "{wide}");
    }
    assert_eq!(world.scene.device.lit.len(), 2, "the camera's draws and the face's");
    for pass in 0..2 {
        for (binding, name) in
            [(bind::SHADOW_CASCADES, "vsm.static_pool"), (bind::SPOT_SHADOWS, "vsm.composite_pool"), (bind::LIGHT_SHADOWS, "vsm.page_table")]
        {
            assert_eq!(world.bound_in(pass, binding).0, name, "pass {pass}");
        }
        assert_eq!(world.bound_in(pass, bind::SHADOW_PAGES).0, "vsm.receivers");
    }
}

/// The sun's levels are centred on the World's main camera, whatever camera is drawn before it (K91).
#[test]
fn the_main_camera_has_the_first_place_whatever_is_drawn_before_it() {
    let sizes = [[40, 23, 1], [40, 45, 1]];
    for main in [0, 1] {
        let mut world = World::bare(&[[0.0, 0.0, 0.5, 0.5], [0.5, 0.0, 0.5, 1.0]]);
        let mark = |world: &mut World| {
            for row in 0..2 {
                // SAFETY: the frame is begun, and the view table has two rows.
                let flags = common::cell::<u16>(&mut world.scene.host.core, VIEW_ROWS, View::flags.index(), row);
                let other = unsafe { flags.read() } & !view_flags::MAIN;
                unsafe { flags.write(if row == main { other | view_flags::MAIN } else { other }) };
            }
        };
        world.ask(1);
        mark(&mut world);
        world.end();
        let log = (0..WARM).map(|_| world.frame_with(mark)).find(|log| has(log, MASKS)).expect("masks");
        let project = log.computes.iter().find(|pass| pass.label == PROJECT).unwrap();
        // the bounds, then a view a place
        let places: Vec<_> = project.dispatches[1..].iter().map(|dispatch| dispatch.groups).collect();
        assert_eq!(places, [sizes[main], sizes[1 - main]], "the main camera is view {main}");
    }
}

/// The fog lights a froxel by the pages, through pools of its own beside the lights' own maps.
#[test]
fn the_fogs_kernel_reads_the_pages_beside_the_maps_of_the_others() {
    let mut world = World::bare(&[WHOLE]);
    world.scene.host.settings.fog_flags |= fog_flags::VOLUMETRIC;
    world.scene.host.settings.volumetric_fog[0] = 60.0;
    world.ask(1);
    let extra = world.light(light_kind::DIRECTIONAL, light_flags::CASCADED, [0.0; 4]);
    world.end();
    let kernels = |world: &World, log: &DrawLog| {
        let scatter = log.computes.iter().find(|pass| pass.label == SCATTER);
        let groups = &scatter.expect(SCATTER).dispatches[0].bind_groups;
        let own = [1, 2, 3].map(|binding| world.bound(groups[1], binding).0);
        (own, world.bound(groups[3], bind::SHADOW_CASCADES).0)
    };
    let log = world.until(|_, log| has(log, SCATTER));
    let (own, cascades) = kernels(&world, &log);
    if !world.reads(&log) {
        assert!(own.iter().all(|name| !name.starts_with("vsm")), "{own:?}");
    }
    assert!(!cascades.starts_with("vsm"));
    world.settle();
    let log = world.frame();
    let (own, cascades) = kernels(&world, &log);
    assert_eq!(own, ["vsm.static_pool", "vsm.composite_pool", "vsm.page_table"]);
    assert!(!cascades.starts_with("vsm"), "the second sun's cascades: {cascades}");
    assert_eq!(world.shadow_of(extra) & PAGED, 0);
}

// --- The terms of a pixel -----------------------------------------------------------------------------------------------

/// The layers of `screen_light` are the occlusion, the contact shadows, the sun's mask, and then the second mask when more
/// than eight lights cast; whoever comes first makes the texture, and each pass that writes a layer runs before the lit one.
#[test]
fn the_masks_stand_after_the_occlusion_and_the_contact_shadows_for_one_view_and_for_four() {
    for rects in [&[WHOLE][..], &QUARTERS[..]] {
        for terms in 0..4 {
            let (occlusion, contact) = (terms & 1 != 0, terms & 2 != 0);
            let mut world = World::bare(rects);
            world.ask(1);
            if occlusion {
                for view in 0..rects.len() as u32 {
                    let asked = AmbientOcclusion { view, intensity: 2.0, radius: 1.0, ratio: 0.5, samples: 32, ..AmbientOcclusion::default() };
                    let out = &mut world.scene.host.records;
                    out.resize(out.len().next_multiple_of(8), 0);
                    out.extend(asked.encode());
                }
            }
            if contact {
                world.scene.host.settings.tier_flags |= tier_flags::CONTACT_SHADOWS;
                // SAFETY: the column is read with its own cell type.
                let flags: u16 = common::read(&mut world.scene.host.core, LIGHTS, Light::flags.index(), SUN_ROW);
                world.put(SUN_ROW, Light::flags.index(), flags | light_flags::CONTACT_SHADOWS);
                world.put(SUN_ROW, Light::contact_shadow_length.index(), 0.3f32);
            }
            world.end();
            world.settle();
            let log = world.frame();
            let layer = |on: bool, at: i32| if on { at } else { ABSENT_LAYER };
            let first = i32::from(occlusion);
            for view in 0..rects.len() {
                let row = world.row(view);
                let place = i32::from(occlusion) + i32::from(contact);
                assert_eq!(row.screen_shadow, [layer(occlusion, 0), layer(contact, first), place, view as i32]);
                assert_eq!(row.screen_other[2], ABSENT_LAYER);
            }
            let (_, resource) = world.bound_in(0, bind::SCREEN_LIGHT);
            let BindingResource::TextureView(view) = resource else { panic!("a texture") };
            let texture: TextureId = world.scene.device.inner.view(view).unwrap().texture;
            let layers = world.scene.device.inner.texture(texture).unwrap().depth_or_layers;
            assert_eq!(layers as i32, 1 + i32::from(occlusion) + i32::from(contact));
            let at = |label: &str| log.passes.iter().position(|pass| pass.label == label).unwrap();
            assert!(at(GEOMETRY) < at(MASKS) && at(MASKS) < at(COLOUR));
        }
    }
}

/// The masks are of the pages as this frame drew them: a page drawn again because finer clusters came (K78), or because
/// something in it moved, is drawn before a mask is worked out from it.
#[test]
fn the_masks_are_worked_out_after_the_pages_are_drawn() {
    let mut world = World::settled(&[WHOLE]);
    let log = world.moved();
    let project = log.computes.iter().find(|pass| pass.label == PROJECT).unwrap();
    assert!(has(&log, "virtualShadows/raster/still"), "{:?}", log.passes.iter().map(|pass| &pass.label).collect::<Vec<_>>());
    let raster = log.passes.iter().rposition(|pass| pass.label.starts_with("virtualShadows/raster")).unwrap();
    let masks = log.passes.iter().position(|pass| pass.label == MASKS).unwrap();
    assert!(raster < project.passes && project.passes <= masks, "{raster} {} {masks}", project.passes);
    // the bounds of what was drawn, and then the view
    assert_eq!(project.dispatches.len(), 2);
    assert_eq!(project.dispatches[1].groups, [80, 45, 1]);
}

// --- What it costs --------------------------------------------------------------------------------------------------------

#[test]
fn a_steady_frame_makes_nothing_and_allocates_nothing() {
    for rects in [&[WHOLE][..], &QUARTERS[..]] {
        let mut world = World::settled(rects);
        for _ in 0..4 {
            let log = world.frame();
            assert!(log.made.is_empty(), "{:?}", log.made);
        }
        world.scene.begin();
        world.scene.host.plan();
        let before = ALLOCATIONS.with(Cell::get);
        let status = world.scene.execute(&mut VirtualShadows::paged(&mut *world.kinds));
        let counted = ALLOCATIONS.with(Cell::get) - before;
        assert_eq!((status, counted), (render_core::Status::Ok, 0));
        assert!(has(world.scene.device.inner.log(), MASKS), "it had the masks");
        let rows = world.named["vsm.receivers"];
        let written = world.scene.device.take_writes();
        assert!(!written.is_empty() && written.iter().all(|(buffer, ..)| buffer.0 != rows), "the lookups' rows are not sent again");
    }
}

/// The textures of the lights' own maps are let go once the pages serve every light.
#[test]
fn the_lights_own_maps_are_let_go() {
    let mut world = World::settled(&[WHOLE]);
    let maps: Vec<(String, u32)> = world.named.iter().filter(|(name, _)| name.starts_with("shadow.")).map(|(name, id)| (name.clone(), *id)).collect();
    assert!(maps.len() >= 3, "{:?}", world.named.keys());
    for _ in 0..WARM {
        world.frame();
    }
    for (name, id) in maps {
        if world.names.contains_key(&(true, id)) {
            assert!(world.scene.device.inner.texture(TextureId(id)).is_none(), "{name}");
        }
    }
}

/// What the core said of grass, over the frames so far.
fn said_of_grass(world: &mut World) -> usize {
    let results = &mut world.scene.host.core.frame.results;
    let ids: Vec<u32> = errors(results).iter().map(|error| error.text_id).collect();
    ids.into_iter().filter_map(|id| results.refused(id)).filter(|said| said.contains("grass")).count()
}

#[test]
fn a_terrains_details_that_cast_into_no_page_are_named_once() {
    let mut world = World::settled(&[WHOLE]);
    world.frame();
    assert_eq!(said_of_grass(&mut world), 0, "a World without any is told nothing");
    world.scene.host.capacities.terrain_details = 4;
    world.scene.host.capacities.terrains = 2;
    world.scene.begin();
    let table = TerrainDetail::DESC.id;
    let row = common::row(render_core::scene::try_alloc(&mut world.scene.host.core.scene, table));
    let flags = terrain_detail_flags::LIVE | terrain_detail_flags::CASTS;
    let log_rows = world.scene.host.capacities.log_rows;
    common::write(&mut world.scene.host.core, table, TerrainDetail::flags.index(), row, flags, ALL, log_rows);
    world.end();
    assert_eq!(said_of_grass(&mut world), 1);
    for _ in 0..4 {
        world.frame();
    }
    assert_eq!(said_of_grass(&mut world), 1, "said once");
}
