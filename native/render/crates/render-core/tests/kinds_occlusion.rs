//! The occlusion and the contact shadows in a frame (task D11c; ruling R163; `passes/kinds/{occlusion,contact_shadows}`),
//! on the null device through the engine's own table of kinds: which passes a frame has and where they stand, the layers
//! of `screen_light` and what the lit pass reads of them, what the occlusion reads (the decals' normals with them), its
//! history and what starts it again, views side by side and with targets of their own, the lights' channels, a device
//! made again; and that a frame that asks for neither has nothing of them, and a steady one makes and allocates nothing.
//! The shaders are `render-shader/tests/{occlusion,contact_shadows}.rs`'.

mod gbuffer_host;
mod kinds_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::collections::HashMap;
use std::mem::offset_of;

use gbuffer_host::{common, ViewRow, IN_DEVICE, VIEWS as VIEW_ROWS};
use kinds_host::{Scene, COLOUR, GEOMETRY};
use render_abi::tables::{decal_blend, decal_flags, frame_flags, light_flags, pass_name, tier_flags};
use render_abi::{AmbientOcclusion, Decal, Light, View, WireRecord};
use render_core::graph::names;
use render_core::passes::kinds::{decals, BuiltIn, Kinds};
use render_core::passes;
use render_core::{scene, Status};
use render_device::{BindGroupId, BindingResource, BufferId, ColorLoad, TextureFormat, TextureId};
use render_null::{ComputeRecord, DrawLog, MadeKind, PassRecord, ViewRecord};
use render_shader::lighting::{bind, LightingRow};

const CHAIN: &str = "ambientOcclusion/compute/chain";
const TRACE: &str = "ambientOcclusion/compute/trace";
const FILTER: &str = "ambientOcclusion/compute/filter";
const RESOLVE: &str = "ambientOcclusion/draw/resolve";
const MARCH: &str = "contactShadows/draw/march";
const PATCH: &str = "decals/draw/patch";
const LIGHTS: u32 = 14;
const DECALS: u32 = 32;
/// The scene's lights, by row: its sun, and its lamps.
const SUN: usize = 1;
const SPOT: usize = 2;
const POINT: usize = 3;
/// The most frames until every pipeline of the scene and the kinds' is made.
const WARM: usize = 20;

const WHOLE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];
const LEFT: [f32; 4] = [0.0, 0.0, 0.5, 1.0];
const RIGHT: [f32; 4] = [0.5, 0.0, 0.5, 1.0];
const INSET: [f32; 4] = [0.75, 0.75, 0.25, 0.25];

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

struct World {
    scene: Scene,
    kinds: BuiltIn,
}

/// What a frame did on the device.
struct Frame {
    log: DrawLog,
    writes: Vec<(BufferId, u64, Vec<u8>)>,
}

/// The occlusion a view asks for, as the High tier does.
fn occlusion(view: u32) -> AmbientOcclusion {
    AmbientOcclusion { view, intensity: 2.0, radius: 1.0, ratio: 0.5, samples: 32, ..AmbientOcclusion::default() }
}

fn cameras(rects: &[[f32; 4]]) -> Vec<ViewRow> {
    rects.iter().map(|&rect| ViewRow::camera(rect)).collect()
}

impl World {
    /// The kinds' scene seen by `views`, its first frame begun and not drawn.
    fn bare(views: Vec<ViewRow>) -> World {
        let mut scene = Scene::new();
        scene.host.capacities.decals = 4;
        scene.host.views = views;
        scene.begin();
        let mut kinds = BuiltIn::default();
        assert!(kinds.reserve(&scene.host.capacities));
        World { scene, kinds }
    }

    fn ask_occlusion(&mut self, records: &[AmbientOcclusion]) {
        let out = &mut self.scene.host.records;
        out.clear();
        for record in records {
            out.resize(out.len().next_multiple_of(8), 0);
            out.extend(record.encode());
        }
    }

    /// The lights of `rows` ask for contact shadows `length` metres long, on a tier that draws them; the others do not.
    fn ask_contact(&mut self, rows: &[usize], length: f32) {
        self.scene.host.settings.tier_flags |= tier_flags::CONTACT_SHADOWS;
        for row in [SUN, SPOT, POINT] {
            // SAFETY: the column is read with its own cell type.
            let flags: u16 = common::read(&mut self.scene.host.core, LIGHTS, Light::flags.index(), row);
            let asks = if rows.contains(&row) { light_flags::CONTACT_SHADOWS } else { 0 };
            self.light(row, Light::flags.index(), flags & !light_flags::CONTACT_SHADOWS | asks);
            self.light(row, Light::contact_shadow_length.index(), length);
        }
    }

    fn light<T>(&mut self, row: usize, column: usize, value: T) {
        let log_rows = self.scene.host.capacities.log_rows;
        common::write(&mut self.scene.host.core, LIGHTS, column, row, value, 1, log_rows);
    }

    /// A decal a metre wide in the middle of the scene, that turns the normal.
    fn decal(&mut self) {
        let log_rows = self.scene.host.capacities.log_rows;
        let handle = scene::try_alloc(&mut self.scene.host.core.scene, DECALS);
        assert_ne!(handle, 0, "a decal row");
        let core = &mut self.scene.host.core;
        let row = common::row(handle);
        let flags = decal_flags::LIVE | decal_flags::ENABLED | decal_flags::AFFECTS_NORMAL;
        common::write(core, DECALS, Decal::flags.index(), row, flags, 1, log_rows);
        common::write(core, DECALS, Decal::blend.index(), row, decal_blend::ALPHA, 1, log_rows);
        common::write(core, DECALS, Decal::world.index(), row, gbuffer_host::at_x(0.0), 1, log_rows);
        common::write(core, DECALS, Decal::color.index(), row, [1.0f32; 4], 1, log_rows);
    }

    /// The canvas has another size, between frames.
    fn resize(&mut self, width: u32, height: u32) {
        let surface = self.scene.surface();
        let core = &mut self.scene.host.core;
        let device = Some(&mut self.scene.device);
        let configured = passes::present_surface_configure(&mut core.passes, &mut core.graph, device, surface, width, height);
        assert_eq!(configured, Status::Ok);
    }

    /// Draws the frame begun.
    fn end(&mut self) -> Frame {
        self.scene.device.inner.take_log();
        self.scene.device.take_writes();
        self.scene.end(&mut self.kinds);
        assert_eq!(self.scene.device.inner.refusals(), [], "the device refused nothing");
        Frame { log: self.scene.device.inner.take_log(), writes: self.scene.device.take_writes() }
    }

    /// One frame, with `between` run after its begin.
    fn frame_with(&mut self, between: impl FnOnce(&mut Scene)) -> Frame {
        self.scene.begin();
        between(&mut self.scene);
        self.end()
    }

    fn frame(&mut self) -> Frame {
        self.frame_with(|_| {})
    }

    /// Frames until `done` says so of one: that one.
    fn until(&mut self, done: impl Fn(&Frame) -> bool) -> Frame {
        for _ in 0..WARM {
            let frame = self.frame();
            if done(&frame) {
                return frame;
            }
        }
        panic!("{WARM} frames, and not yet");
    }

    /// Draws the first frame, then more until `labels`' render passes draw and the scene is lit.
    fn warm(&mut self, labels: &[&str]) {
        self.end();
        self.settle(labels);
    }

    fn settle(&mut self, labels: &[&str]) {
        let drawn = |frame: &Frame, label: &str| {
            let passes = frame.passes(label);
            !passes.is_empty() && passes.iter().any(|pass| !pass.draws.is_empty())
        };
        self.until(|frame| drawn(frame, COLOUR) && labels.iter().all(|label| drawn(frame, label)));
        // the pool settles what the passes just begun need
        self.frame();
    }

    fn texture(&self, name: &str) -> TextureId {
        self.scene.host.core.graph.texture(name).unwrap_or_else(|| panic!("no {name}")).texture
    }

    fn size(&self, texture: TextureId) -> [u32; 3] {
        let made = self.scene.device.inner.texture(texture).unwrap();
        [made.width, made.height, made.depth_or_layers]
    }

    /// What `group` has at `binding`: the texture.
    fn bound(&self, group: BindGroupId, binding: u32) -> TextureId {
        let bound = self.scene.device.inner.bind_group(group).unwrap();
        let entry = bound.iter().find(|entry| entry.binding == binding).expect("the binding");
        let BindingResource::TextureView(view) = entry.resource else {
            panic!("binding {binding} is no texture");
        };
        self.scene.device.inner.view(view).unwrap().texture
    }

    /// The blocks of the views the pass drew with `group` was told of, each its words.
    fn blocks(&self, frame: &Frame, group: BindGroupId) -> Vec<Vec<u32>> {
        let bound = self.scene.device.inner.bind_group(group).unwrap();
        let BindingResource::Buffer { buffer, .. } = bound.iter().find(|entry| entry.binding == 0).unwrap().resource else {
            panic!("a uniform at 0");
        };
        let (_, _, bytes) = frame.writes.iter().find(|(id, ..)| *id == buffer).expect("written this frame");
        let words: Vec<u32> = bytes.as_chunks::<4>().0.iter().map(|word| u32::from_le_bytes(*word)).collect();
        words.chunks(64).map(<[u32]>::to_vec).collect()
    }

    /// For each view of the frame, whether its occlusion goes on from the frame before.
    fn remembers(&self, frame: &Frame) -> Vec<bool> {
        let group = frame.pass(RESOLVE).draws[0].bind_groups[0];
        self.blocks(frame, group).iter().map(|block| block[21] == 1).collect()
    }

    /// What the colour pass `pass` reads: its texture of `screen_light`, and the occlusion's and the contact shadows'
    /// layer of it, a view each by the views' order.
    fn reads(&self, frame: &Frame, pass: &PassRecord, views: usize) -> (TextureId, Vec<[i32; 2]>) {
        let group = pass.draws[0].bind_groups[3];
        let bound = self.scene.device.inner.bind_group(group).unwrap();
        let lighting = bound.iter().find(|entry| entry.binding == bind::LIGHTING).unwrap().resource;
        let BindingResource::Buffer { buffer, size, .. } = lighting else {
            panic!("a uniform");
        };
        let (_, _, rows) = frame.writes.iter().find(|(id, ..)| *id == buffer).expect("the rows are written a frame");
        let stride = size.next_multiple_of(256) as usize;
        let at = offset_of!(LightingRow, screen_shadow);
        let word = |row: &[u8], at: usize| i32::from_le_bytes(row[at..at + 4].try_into().unwrap());
        let layers = rows.chunks_exact(stride).take(views).map(|row| [word(row, at), word(row, at + 4)]).collect();
        (self.bound(group, bind::SCREEN_LIGHT), layers)
    }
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

    fn compute(&self, label: &str) -> &ComputeRecord {
        let found: Vec<_> = self.log.computes.iter().filter(|pass| pass.label == label).collect();
        assert_eq!(found.len(), 1, "{label}");
        found[0]
    }

    /// The labels of `of` in the order the device ran them, the compute passes among the others.
    fn order(&self, of: &[&str]) -> Vec<&str> {
        let mut out = Vec::new();
        for at in 0..=self.log.passes.len() {
            out.extend(self.log.computes.iter().filter(|pass| pass.passes == at).map(|pass| pass.label.as_str()));
            out.extend(self.log.passes.get(at).map(|pass| pass.label.as_str()));
        }
        out.retain(|label| of.contains(label));
        out
    }

    /// Whether anything of the two kinds' ran, or was made.
    fn has_any(&self) -> bool {
        let ours = |label: &str| label.contains("cclusion") || label.contains("contact") || label.contains("screen_light");
        self.log.passes.iter().any(|pass| ours(&pass.label))
            || self.log.computes.iter().any(|pass| ours(&pass.label))
            || self.log.made.iter().any(|made| ours(&made.label))
    }
}

fn viewports(pass: &PassRecord) -> Vec<([f32; 4], [u32; 4])> {
    let of = |draw: &render_null::DrawRecord| {
        let [x, y, width, height, ..] = draw.viewport.unwrap();
        ([x, y, width, height], draw.scissor.unwrap())
    };
    pass.draws.iter().map(of).collect()
}

// --- Nothing asked for ---------------------------------------------------------------------------------------------

#[test]
fn a_frame_that_asks_for_neither_makes_and_draws_nothing_of_them() {
    let mut world = World::bare(cameras(&[WHOLE]));
    // lights that ask, on a tier that draws no contact shadows; and records that ask for no occlusion
    world.ask_contact(&[SUN, POINT], 0.3);
    world.scene.host.settings.tier_flags = 0;
    world.ask_occlusion(&[
        AmbientOcclusion { intensity: 0.0, ..occlusion(0) },
        AmbientOcclusion { radius: 0.0, ..occlusion(0) },
        AmbientOcclusion { samples: 0, ..occlusion(0) },
    ]);
    let first = world.end();
    assert!(!first.has_any());
    for _ in 0..WARM {
        let frame = world.frame();
        assert!(!frame.has_any());
        if let [colour] = frame.passes(COLOUR)[..] {
            if !colour.draws.is_empty() {
                let (stand_in, layers) = world.reads(&frame, colour, 1);
                assert_eq!((world.size(stand_in), layers), ([1, 1, 2], vec![[-1, -1]]), "a stand-in a texel wide");
            }
        }
    }
    // a tier that draws them, and no light with a length; the sun of a light that is off
    world.ask_contact(&[SUN, POINT], 0.0);
    assert!(!world.frame().has_any());
    world.ask_contact(&[], 0.3);
    assert!(!world.frame().has_any());
}

#[test]
fn a_tier_changed_to_neither_ends_them_and_back_begins_them_whole() {
    let mut world = World::bare(cameras(&[WHOLE]));
    world.ask_contact(&[SUN], 0.3);
    world.ask_occlusion(&[occlusion(0)]);
    world.warm(&[RESOLVE, MARCH]);
    let frame = world.frame();
    assert_eq!(world.reads(&frame, frame.pass(COLOUR), 1).1, [[0, 1]]);
    assert_eq!(world.remembers(&frame), [true]);

    world.scene.host.settings.tier_flags = 0;
    world.scene.host.records.clear();
    world.frame();
    let frame = world.frame();
    assert!(!frame.has_any());
    assert_eq!(world.reads(&frame, frame.pass(COLOUR), 1).1, [[-1, -1]]);

    world.ask_occlusion(&[occlusion(0)]);
    let frame = world.frame();
    assert_eq!(world.reads(&frame, frame.pass(COLOUR), 1).1, [[0, -1]]);
    assert_eq!(world.remembers(&frame), [false], "what was remembered is of another time");
}

// --- The passes ----------------------------------------------------------------------------------------------------

#[test]
fn they_stand_between_the_geometry_and_the_colour_each_in_its_layer() {
    let mut world = World::bare(cameras(&[WHOLE]));
    world.ask_contact(&[SUN], 0.3);
    world.ask_occlusion(&[occlusion(0)]);
    world.warm(&[RESOLVE, MARCH]);
    let frame = world.frame();
    let all = [GEOMETRY, CHAIN, TRACE, FILTER, RESOLVE, MARCH, COLOUR];
    assert_eq!(frame.order(&all), all);
    let tag = |name| Some(render_core::passes::timing_tag(world.scene.host.core.frame.settings.frame, name));
    for label in [CHAIN, TRACE, FILTER] {
        let pass = frame.compute(label);
        assert_eq!((pass.submitted, pass.timestamp), (true, tag(pass_name::AMBIENT_OCCLUSION)), "{label}");
        // half of 640 by 360, eight by eight texels a group
        assert_eq!(pass.dispatches.iter().map(|it| it.groups).collect::<Vec<_>>(), [[40, 23, 1]], "{label}");
    }
    let light = world.texture(names::SCREEN_LIGHT);
    assert_eq!(world.size(light), [640, 360, 2]);
    assert_eq!(world.scene.device.inner.texture(light).unwrap().format, TextureFormat::Rgba16Float);
    let layer = |pass: &PassRecord| pass.color_views[0].map(|ViewRecord { texture, base_layer, layer_count, .. }| (texture, base_layer, layer_count));
    let (resolve, march) = (frame.pass(RESOLVE), frame.pass(MARCH));
    assert_eq!(layer(resolve), Some((light, 0, 1)));
    assert_eq!(layer(march), Some((light, 1, 1)));
    // where nothing is drawn, all of the light is let through
    let open = ColorLoad::Clear([1.0; 4]);
    assert_eq!((resolve.color_load[0], &march.color_load[..]), (open, &[open][..]));
    assert_eq!(resolve.timestamp, tag(pass_name::AMBIENT_OCCLUSION));
    assert_eq!(march.timestamp, tag(pass_name::CONTACT_SHADOWS));
    let whole = ([0.0, 0.0, 640.0, 360.0], [0, 0, 640, 360]);
    assert_eq!((viewports(resolve), viewports(march)), (vec![whole], vec![whole]));
    assert_eq!(world.reads(&frame, frame.pass(COLOUR), 1), (light, vec![[0, 1]]));
}

#[test]
fn a_term_alone_has_the_only_layer() {
    let mut world = World::bare(cameras(&[WHOLE]));
    world.ask_occlusion(&[occlusion(0)]);
    world.warm(&[RESOLVE]);
    let frame = world.frame();
    assert!(frame.passes(MARCH).is_empty());
    assert_eq!(world.size(world.texture(names::SCREEN_LIGHT)), [640, 360, 1]);
    assert_eq!(world.reads(&frame, frame.pass(COLOUR), 1).1, [[0, -1]]);

    let mut world = World::bare(cameras(&[WHOLE]));
    world.ask_contact(&[POINT], 0.3);
    world.warm(&[MARCH]);
    let frame = world.frame();
    assert!(frame.passes(RESOLVE).is_empty() && frame.log.computes.iter().all(|pass| pass.label != TRACE));
    assert_eq!(world.size(world.texture(names::SCREEN_LIGHT)), [640, 360, 1]);
    assert_eq!(world.reads(&frame, frame.pass(COLOUR), 1).1, [[-1, 0]]);
}

/// The channel each light is marched into is the one its record names, a sun's in the view's row and a lamp's in the
/// lights' buffer, plus one; 0 for a light that asks for none.
#[test]
fn a_light_that_asks_names_its_channel_in_its_record() {
    for (asking, sun, lamps) in [(&[SUN, POINT][..], 1, [0, 2]), (&[POINT][..], 0, [0, 1]), (&[SUN][..], 1, [0, 0])] {
        let mut world = World::bare(cameras(&[WHOLE]));
        world.scene.host.settings.flags |= frame_flags::LIGHTS;
        for row in [SUN, SPOT, POINT] {
            world.light(row, Light::layer_mask.index(), u32::MAX);
            world.light(row, Light::color.index(), [1.0f32; 4]);
            world.light(row, Light::intensity.index(), 1.0f32);
        }
        world.ask_contact(asking, 0.3);
        // what every buffer holds by the writes it had
        let mut held: HashMap<BufferId, Vec<u8>> = HashMap::new();
        let mut frame = world.end();
        for _ in 0..WARM {
            for (to, offset, bytes) in &frame.writes {
                let (into, from) = (held.entry(*to).or_default(), *offset as usize);
                into.resize(into.len().max(from + bytes.len()), 0);
                into[from..from + bytes.len()].copy_from_slice(bytes);
            }
            frame = world.frame();
        }
        let group = frame.pass(COLOUR).draws[0].bind_groups[3];
        let words = |binding: u32| -> Vec<u32> {
            let bound = world.scene.device.inner.bind_group(group).unwrap();
            let entry = bound.iter().find(|entry| entry.binding == binding).unwrap();
            let BindingResource::Buffer { buffer, .. } = entry.resource else { panic!("a buffer") };
            held[&buffer].as_chunks::<4>().0.iter().map(|word| u32::from_le_bytes(*word)).collect()
        };
        let row = words(bind::LIGHTING);
        assert_eq!(row[offset_of!(LightingRow, suns) / 4 + 8], SUN as u32);
        assert_eq!(row[offset_of!(LightingRow, suns) / 4 + 11], sun, "{asking:?}");
        // (`LightRecord`: the row from bit 8 of word 15, the channel in the upper half of word 18)
        let lights = words(bind::LIGHTS);
        let found: Vec<_> = lights.chunks_exact(20).take(2).map(|r| (r[15] >> 8, r[18] >> 16)).collect();
        assert_eq!(found, [(SPOT as u32, lamps[0]), (POINT as u32, lamps[1])], "{asking:?}");
    }
}

#[test]
fn until_a_pipeline_is_ready_its_layer_is_cleared_to_all_of_the_light() {
    let mut world = World::bare(cameras(&[WHOLE]));
    world.ask_contact(&[SUN], 0.3);
    world.ask_occlusion(&[occlusion(0)]);
    world.end();
    let (mut waited, mut first) = ([0; 2], None);
    for _ in 0..WARM {
        let frame = world.frame();
        for (at, label) in [RESOLVE, MARCH].into_iter().enumerate() {
            let pass = frame.pass(label);
            assert_eq!(pass.color_load[0], ColorLoad::Clear([1.0; 4]), "{label}");
            waited[at] += usize::from(pass.draws.is_empty());
        }
        let colour = frame.pass(COLOUR);
        if !colour.draws.is_empty() {
            assert_eq!(world.reads(&frame, colour, 1).1, [[0, 1]], "the layers are there from the first");
        }
        if first.is_none() && !frame.pass(RESOLVE).draws.is_empty() {
            first = Some(world.remembers(&frame));
        }
    }
    assert!(waited.iter().all(|&waited| waited > 0 && waited < WARM), "{waited:?}");
    assert_eq!(first, Some(vec![false]), "the first frame drawn has nothing to go on from");
}

#[test]
fn the_occlusion_reads_the_normals_with_the_decals_in_them() {
    let mut world = World::bare(cameras(&[WHOLE]));
    world.ask_occlusion(&[occlusion(0)]);
    world.decal();
    world.warm(&[RESOLVE, PATCH]);
    let frame = world.frame();
    // its first reader: without one the graph leaves the patch pass out (`kinds_decals.rs`)
    assert_eq!(frame.order(&[GEOMETRY, PATCH, TRACE, RESOLVE, COLOUR]), [GEOMETRY, PATCH, TRACE, RESOLVE, COLOUR]);
    let patched = frame.pass(PATCH).color_views[0].unwrap().texture;
    assert_eq!(patched, world.texture(decals::NORMAL));
    let trace = frame.compute(TRACE).dispatches[0].bind_groups[0];
    let resolve = frame.pass(RESOLVE).draws[0].bind_groups[0];
    assert_eq!([world.bound(trace, 2), world.bound(resolve, 2)], [patched; 2]);

    // with no decal in view, the geometry pass's own
    let mut world = World::bare(cameras(&[WHOLE]));
    world.ask_occlusion(&[occlusion(0)]);
    world.warm(&[RESOLVE]);
    let frame = world.frame();
    assert!(frame.passes(PATCH).is_empty());
    let trace = frame.compute(TRACE).dispatches[0].bind_groups[0];
    assert_eq!(world.bound(trace, 2), world.texture(names::GBUFFER_NORMAL));
}

// --- What the frame before knew ------------------------------------------------------------------------------------

#[test]
fn a_view_goes_on_from_its_last_frame_until_a_cut_a_resize_or_another_device() {
    let mut world = World::bare(cameras(&[WHOLE]));
    world.ask_occlusion(&[occlusion(0)]);
    world.warm(&[RESOLVE]);
    let mut wrote = Vec::new();
    for _ in 0..4 {
        let frame = world.frame();
        assert_eq!(world.remembers(&frame), [true]);
        let resolve = frame.pass(RESOLVE);
        let (reads, writes) = (world.bound(resolve.draws[0].bind_groups[0], 6), resolve.color_views[1].unwrap().texture);
        assert_ne!(reads, writes);
        if let Some(last) = wrote.last() {
            assert_eq!(reads, *last, "it reads what the frame before wrote");
        }
        wrote.push(writes);
    }

    // the camera is elsewhere
    let moved = |z: f32| {
        move |scene: &mut Scene| {
            let mut view: [f32; 16] = common::read(&mut scene.host.core, VIEW_ROWS, View::view_matrix.index(), 0);
            view[14] = z;
            // SAFETY: `cell` checks the row; the column is written with its own cell type.
            unsafe { common::cell::<[f32; 16]>(&mut scene.host.core, VIEW_ROWS, View::view_matrix.index(), 0).write(view) };
        }
    };
    let frame = world.frame_with(moved(11.0));
    assert_eq!(world.remembers(&frame), [true], "a metre is no cut");
    let frame = world.frame_with(moved(30.0));
    assert_eq!(world.remembers(&frame), [false]);
    assert_eq!(frame.pass(RESOLVE).draws.len(), 1, "the frame of a cut is whole");
    let frame = world.frame_with(moved(30.0));
    assert_eq!(world.remembers(&frame), [true]);

    // the canvas has another size
    world.frame();
    world.resize(320, 180);
    let frame = world.frame();
    assert_eq!(world.remembers(&frame), [false]);
    assert_eq!(world.size(world.texture(names::SCREEN_LIGHT)), [320, 180, 1]);
    let frame = world.frame();
    assert_eq!(world.remembers(&frame), [true]);

    // ... twice as wide, with the view in its left half: the same view, and other textures
    world.resize(640, 180);
    world.scene.host.views[0].rect = LEFT;
    let frame = world.frame();
    assert_eq!(viewports(frame.pass(RESOLVE))[0].1, [0, 0, 320, 180]);
    assert_eq!(world.remembers(&frame), [false]);
    let frame = world.frame();
    assert_eq!(world.remembers(&frame), [true]);

    world.scene.restore();
    world.scene.commit_meshes();
    let frame = world.until(|frame| frame.passes(RESOLVE).iter().any(|pass| !pass.draws.is_empty()));
    assert_eq!(world.remembers(&frame), [false], "nothing of the device that is gone");
    let frame = world.frame();
    assert_eq!(world.remembers(&frame), [true]);
}

// --- Views and target sets -----------------------------------------------------------------------------------------

#[test]
fn views_side_by_side_have_their_own_rectangles_and_layers() {
    let mut world = World::bare(cameras(&[LEFT, RIGHT]));
    world.ask_contact(&[SUN, POINT], 0.3);
    world.ask_occlusion(&[occlusion(0), AmbientOcclusion { radius: 0.5, ..occlusion(1) }]);
    world.warm(&[RESOLVE, MARCH]);
    let frame = world.frame();
    let halves = [([0.0, 0.0, 320.0, 360.0], [0, 0, 320, 360]), ([320.0, 0.0, 320.0, 360.0], [320, 0, 320, 360])];
    let (resolve, march) = (frame.pass(RESOLVE), frame.pass(MARCH));
    assert_eq!((viewports(resolve), viewports(march)), (halves.to_vec(), halves.to_vec()));
    // the occlusion is worked out in a layer a view, each as large as a view's half
    let traced = world.bound(frame.compute(FILTER).dispatches[0].bind_groups[0], 5);
    assert_eq!(world.size(traced), [160, 184, 2]);
    for label in [CHAIN, TRACE, FILTER] {
        let dispatches: Vec<_> = frame.compute(label).dispatches.iter().map(|it| (it.groups, it.offsets[0])).collect();
        assert_eq!(dispatches, [([20, 23, 1], 0), ([20, 23, 1], 256)], "{label}");
    }
    let blocks = world.blocks(&frame, resolve.draws[0].bind_groups[0]);
    let of: Vec<_> = blocks.iter().map(|block| (&block[..4], block[7], f32::from_bits(block[12]))).collect();
    assert_eq!(of, [(&[0, 0, 320, 360][..], 0, 1.0), (&[320, 0, 320, 360][..], 1, 0.5)]);
    let blocks = world.blocks(&frame, march.draws[0].bind_groups[0]);
    let rects: Vec<_> = blocks.iter().map(|block| &block[44..48]).collect();
    assert_eq!(rects, [&[0, 0, 320, 360][..], &[320, 0, 320, 360][..]]);
    assert_eq!(world.reads(&frame, frame.pass(COLOUR), 2).1, [[0, 1]; 2]);

    // a view that does not ask is left cleared in the same layer
    world.ask_occlusion(&[occlusion(1)]);
    let frame = world.frame();
    assert_eq!(viewports(frame.pass(RESOLVE)), halves[1..]);
    assert_eq!(world.reads(&frame, frame.pass(COLOUR), 2).1, [[0, 1]; 2]);
}

#[test]
fn a_view_with_targets_of_its_own_has_its_own_layers() {
    let mut world = World::bare(cameras(&[WHOLE, INSET]));
    world.ask_contact(&[SUN], 0.3);
    world.ask_occlusion(&[occlusion(0), occlusion(1)]);
    world.warm(&[RESOLVE, MARCH]);
    let frame = world.frame();
    let (resolves, marches, colours) = (frame.passes(RESOLVE), frame.passes(MARCH), frame.passes(COLOUR));
    assert_eq!([resolves.len(), marches.len(), colours.len()], [2; 3]);
    for (at, size) in [[640, 360], [160, 90]].into_iter().enumerate() {
        let light = resolves[at].color_views[0].unwrap().texture;
        assert_eq!(world.size(light), [size[0], size[1], 2]);
        assert_eq!(marches[at].color_views[0].unwrap().texture, light);
        assert_eq!(viewports(resolves[at])[0].1, [0, 0, size[0], size[1]], "from its own target's corner");
        assert_eq!(world.reads(&frame, colours[at], 2), (light, vec![[0, 1]; 2]));
    }

    // the inset alone asks: the shared set's layer is cleared, and lets all of the light through
    world.ask_occlusion(&[occlusion(1)]);
    let frame = world.frame();
    let resolves = frame.passes(RESOLVE);
    assert_eq!(resolves.iter().map(|pass| pass.draws.len()).collect::<Vec<_>>(), [0, 1]);
    assert_eq!(resolves[0].color_load, [ColorLoad::Clear([1.0; 4])]);
}

#[test]
fn a_view_the_geometry_pass_does_not_draw_has_neither() {
    let mut world = World::bare(cameras(&[WHOLE]));
    world.ask_contact(&[SUN], 0.3);
    world.ask_occlusion(&[occlusion(0)]);
    world.warm(&[RESOLVE, MARCH]);
    let frame = world.frame_with(|scene| {
        // SAFETY: `cell` checks the row; the column is written with its own cell type.
        unsafe { common::cell::<u16>(&mut scene.host.core, VIEW_ROWS, View::geometry_targets.index(), 0).write(0) };
    });
    assert!(frame.passes(RESOLVE).is_empty() && frame.passes(MARCH).is_empty());
}

// --- The contact shadows' lights -----------------------------------------------------------------------------------

#[test]
fn the_march_is_towards_the_sun_first_and_then_the_nearest_lamps_that_ask() {
    let mut world = World::bare(cameras(&[WHOLE]));
    world.ask_contact(&[SUN, SPOT, POINT], 0.25);
    world.warm(&[MARCH]);
    let lights = |world: &World, frame: &Frame| -> Vec<[f32; 4]> {
        let block = &world.blocks(frame, frame.pass(MARCH).draws[0].bind_groups[0])[0];
        block[24..44].as_chunks::<4>().0.iter().map(|words| words.map(f32::from_bits)).collect()
    };
    let near = |got: [f32; 4], want: [f32; 4]| got.iter().zip(want).all(|(a, b)| (a - b).abs() < 1e-5);
    let frame = world.frame();
    let [sun, first, second, none, lengths] = lights(&world, &frame)[..] else { panic!("five vectors") };
    // the way to the sun, whose light travels along (0.3, -1, 0.2), in a view that only moves
    let long = (0.09f32 + 1.0 + 0.04).sqrt();
    assert!(near(sun, [-0.3 / long, 1.0 / long, -0.2 / long, 1.0]), "{sun:?}");
    // the camera is at (0, 2, -10): the point light, 3 m up, is nearer than the spot's, 10 m up
    assert!(near(first, [0.0, 1.0, 10.0, 2.0]), "{first:?}");
    assert!(near(second, [0.0, 8.0, 10.0, 2.0]), "{second:?}");
    assert_eq!((none, lengths), ([0.0; 4], [0.25, 0.25, 0.25, 0.0]));

    // the sun asks no more: its channel is a lamp's, or nobody's, and the lamps' stay
    world.ask_contact(&[SPOT, POINT], 0.25);
    let frame = world.frame();
    let kinds: Vec<f32> = lights(&world, &frame)[..4].iter().map(|light| light[3]).collect();
    assert_eq!(kinds, [0.0, 2.0, 2.0, 0.0]);
    // a lamp that is off has none
    let flags = light_flags::LIVE | light_flags::CONTACT_SHADOWS;
    world.light(POINT, Light::flags.index(), flags);
    let frame = world.frame();
    let kinds: Vec<f32> = lights(&world, &frame)[..4].iter().map(|light| light[3]).collect();
    assert_eq!(kinds, [0.0, 0.0, 2.0, 0.0]);
}

// --- A steady frame ------------------------------------------------------------------------------------------------

#[test]
fn a_steady_frame_makes_nothing_and_allocates_nothing() {
    let mut world = World::bare(cameras(&[LEFT, RIGHT, INSET]));
    world.ask_contact(&[SUN, SPOT, POINT], 0.3);
    world.ask_occlusion(&[occlusion(0), occlusion(1), occlusion(2)]);
    world.decal();
    world.warm(&[RESOLVE, MARCH, PATCH]);
    for _ in 0..4 {
        world.frame();
    }
    let frame = world.frame();
    for kind in [MadeKind::Pipeline, MadeKind::Buffer, MadeKind::Texture, MadeKind::BindGroup] {
        let made: Vec<_> = frame.log.made_of(kind).collect();
        assert!(made.is_empty(), "{made:?}");
    }
    world.scene.begin();
    world.scene.host.plan();
    let before = ALLOCATIONS.with(Cell::get);
    let status = world.scene.execute(&mut world.kinds);
    let counted = ALLOCATIONS.with(Cell::get) - before;
    assert_eq!((status, counted), (Status::Ok, 0));
    assert!(world.scene.device.inner.log().passes.iter().any(|pass| pass.label == RESOLVE), "it drew them");
}
