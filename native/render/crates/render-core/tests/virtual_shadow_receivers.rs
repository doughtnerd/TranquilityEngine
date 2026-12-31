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
use kinds_host::{Scene, CASCADE, COLOUR, POINT, SPOT};
use render_abi::tables::{frame_flags, light_flags, tier_flags};
use render_abi::{Light, View, VirtualShadows as Record, WireRecord};
use render_core::passes::kinds::{BuiltIn, Kinds, VirtualShadows};
use render_device::{BindingResource, BufferId, PassCommand};
use render_null::{DrawLog, MadeKind};
use render_shader::lighting::{bind, pages, LightingRow, LIGHT_BYTES};

const LIGHTS: u32 = 14;
const ALL: u8 = 1;
/// The scene's lights, by row.
const SUN_ROW: usize = 1;
const SPOT_ROW: usize = 2;
const POINT_ROW: usize = 3;
const PROJECT: &str = "virtualShadows/compute/minMax";
const MASKS: &str = "virtualShadows/draw/masks";
/// `View.kind` of a probe's face.
const PROBE_VIEW: u8 = 4;
/// The most frames until every pipeline is made.
const WARM: usize = 80;
/// The bytes of a view's row in the lighting's uniform.
const STRIDE: usize = 1024;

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
    scene: Scene,
    kinds: BuiltIn,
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
        let mut scene = Scene::new();
        scene.host.capacities.lights = 40;
        scene.host.views = rects.iter().map(|&rect| ViewRow::camera(rect)).collect();
        scene.host.settings.flags |= frame_flags::LIGHTS | frame_flags::CASTER_FEED;
        scene.begin();
        let mut kinds = BuiltIn::default();
        assert!(kinds.reserve(&scene.host.capacities));
        World { scene, kinds, named: HashMap::new(), names: HashMap::new(), held: HashMap::new() }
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
        self.scene.device.inner.take_log();
        self.scene.device.take_writes();
        self.scene.device.lit.clear();
        self.scene.end(&mut VirtualShadows::paged(&mut self.kinds));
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
            held.resize(held.len().max(at + bytes.len()), 0);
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
        self.put(row, Light::color.index(), [1.0f32; 3]);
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
        world.scene.begin_moved();
        log = world.end();
    }
    panic!("the pages were never read");
}
