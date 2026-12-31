//! The volumetric fog in a frame (CM4, task D12a; `passes/froxels`), on the null device through the engine's own frame:
//! which passes a frame has and where they stand, a tier's grid, what the kernels are told of a view and of what the
//! fog is made of, what a lit surface's row says of it, the history and what starts it again, views side by side and
//! with targets of their own, a device made again; and that a frame without it has nothing of it, and a steady one makes
//! and allocates nothing. The shaders are `render-shader/tests/fog.rs`'.

mod gbuffer_host;
mod kinds_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::mem::offset_of;

use gbuffer_host::{common, ViewRow, IN_DEVICE, VIEWS as VIEW_ROWS};
use kinds_host::{Scene, CASCADE, COLOUR, POINT};
use render_abi::tables::{fog_flags, fog_volume_flags, frame_flags, particle_quality};
use render_abi::{FogVolume, Light, View};
use render_core::passes;
use render_core::passes::kinds::{BuiltIn, Kinds};
use render_core::{scene, Status};
use render_device::{BindGroupId, BindingResource, BufferId, TextureDimension, TextureFormat, TextureId};
use render_null::{ComputeRecord, DrawLog, MadeKind, PassRecord};
use render_shader::fog::VIEW_BYTES;
use render_shader::lighting::{bind, flag, LightingRow};

const SCATTER: &str = "volumetricFog/compute/scatter";
const REMEMBER: &str = "volumetricFog/compute/remember";
const WALK: &str = "volumetricFog/compute/walk";
const ALL: [&str; 3] = [SCATTER, REMEMBER, WALK];
const LIGHTS: u32 = 14;
const VOLUMES: u32 = 16;
/// `View.kind` of a probe's face.
const PROBE_VIEW: u8 = 4;
/// The word of a view's block that says the frame before's fog is its own (`View.turn.z`).
const REMEMBERS: usize = 78;
/// The most frames until every pipeline of the scene and the fog's is made.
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

fn cameras(rects: &[[f32; 4]]) -> Vec<ViewRow> {
    rects.iter().map(|&rect| ViewRow::camera(rect)).collect()
}

impl World {
    /// The kinds' scene seen by `rects`, in fog on the medium tier that goes on from frame to frame and ends 40 m away;
    /// its first frame begun and not drawn.
    fn foggy(rects: &[[f32; 4]]) -> World {
        let mut scene = Scene::new();
        scene.host.capacities.fog_volumes = 12;
        scene.host.views = cameras(rects);
        let settings = &mut scene.host.settings;
        settings.flags |= frame_flags::LIGHTS;
        settings.fog_flags = fog_flags::VOLUMETRIC | fog_flags::TEMPORAL;
        settings.fog_wind[3] = 2.0;
        settings.volumetric_fog = [40.0, 0.3, 0.5, 0.0];
        settings.fog_albedo = [1.0, 1.0, 1.0, 10.0];
        settings.height_fog = [0.1, 0.0, 0.2, 0.0];
        scene.begin();
        let mut kinds = BuiltIn::default();
        assert!(kinds.reserve(&scene.host.capacities));
        World { scene, kinds }
    }

    fn write<T>(&mut self, table: u32, column: usize, row: usize, value: T) {
        let log_rows = self.scene.host.capacities.log_rows;
        common::write(&mut self.scene.host.core, table, column, row, value, 1, log_rows);
    }

    /// A ball of fog two metres across, `x` metres to the right of the scene's middle.
    fn volume(&mut self, x: f32, density: f32) -> usize {
        let handle = scene::try_alloc(&mut self.scene.host.core.scene, VOLUMES);
        assert_ne!(handle, 0, "a fog volume's row");
        let row = common::row(handle);
        let flags = fog_volume_flags::LIVE | fog_volume_flags::ENABLED;
        self.write(VOLUMES, FogVolume::flags.index(), row, flags);
        self.write(VOLUMES, FogVolume::world.index(), row, gbuffer_host::at_x(x));
        self.write(VOLUMES, FogVolume::color_density.index(), row, [1.0f32, 0.5, 0.0, density]);
        self.write(VOLUMES, FogVolume::falloff.index(), row, 0.25f32);
        self.write(VOLUMES, FogVolume::noise.index(), row, [0.5f32, 4.0, 0.0, 0.0]);
        row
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

    fn frame_with(&mut self, between: impl FnOnce(&mut Scene)) -> Frame {
        self.scene.begin();
        between(&mut self.scene);
        self.end()
    }

    fn frame(&mut self) -> Frame {
        self.frame_with(|_| {})
    }

    /// Frames until the fog is made and a surface is lit.
    fn until_foggy(&mut self) -> Frame {
        for _ in 0..WARM {
            let frame = self.frame();
            let lit = frame.passes(COLOUR).iter().any(|pass| !pass.draws.is_empty());
            if lit && !frame.computes(WALK).is_empty() {
                return frame;
            }
        }
        panic!("{WARM} frames, and no fog yet");
    }

    /// The scene drawn until its fog goes on from frame to frame.
    fn warm(&mut self) {
        self.end();
        self.until_foggy();
        self.frame();
    }

    fn texture(&self, texture: TextureId) -> ([u32; 3], TextureDimension, TextureFormat) {
        let made = self.scene.device.inner.texture(texture).unwrap();
        ([made.width, made.height, made.depth_or_layers], made.dimension, made.format)
    }

    fn entry(&self, group: BindGroupId, binding: u32) -> BindingResource {
        let bound = self.scene.device.inner.bind_group(group).unwrap();
        bound.iter().find(|entry| entry.binding == binding).expect("the binding").resource
    }

    /// What `group` has at `binding`: the texture.
    fn bound(&self, group: BindGroupId, binding: u32) -> TextureId {
        let BindingResource::TextureView(view) = self.entry(group, binding) else {
            panic!("binding {binding} is no texture");
        };
        self.scene.device.inner.view(view).unwrap().texture
    }

    /// What the frame wrote into the buffer at `binding` of `group`.
    fn words(&self, frame: &Frame, group: BindGroupId, binding: u32) -> Vec<u32> {
        let BindingResource::Buffer { buffer, .. } = self.entry(group, binding) else {
            panic!("binding {binding} is no buffer");
        };
        let (_, _, bytes) = frame.writes.iter().find(|(id, ..)| *id == buffer).expect("written this frame");
        bytes.as_chunks::<4>().0.iter().map(|word| u32::from_le_bytes(*word)).collect()
    }

    /// The views' blocks, in the views' order.
    fn blocks(&self, frame: &Frame) -> Vec<Vec<u32>> {
        let words = self.words(frame, frame.computes(SCATTER)[0].dispatches[0].bind_groups[0], 0);
        words.chunks(VIEW_BYTES.next_multiple_of(256) / 4).map(<[u32]>::to_vec).collect()
    }

    /// For each view of the frame, whether its fog goes on from the frame before.
    fn remembers(&self, frame: &Frame) -> Vec<bool> {
        self.blocks(frame).iter().map(|block| f32::from_bits(block[REMEMBERS]) == 1.0).collect()
    }

    /// What the colour pass `pass` reads: its volume, and what each view's row says of it, `None` for one with no fog.
    fn reads(&self, frame: &Frame, pass: &PassRecord, views: usize) -> (TextureId, Vec<Option<[f32; 4]>>) {
        let group = pass.draws[0].bind_groups[3];
        let BindingResource::Buffer { size, .. } = self.entry(group, bind::LIGHTING) else {
            panic!("a uniform");
        };
        let rows = self.words(frame, group, bind::LIGHTING);
        let (froxels, counts) = (offset_of!(LightingRow, froxels) / 4, offset_of!(LightingRow, counts) / 4);
        let of = |row: &[u32]| {
            let place = core::array::from_fn(|at| f32::from_bits(row[froxels + at]));
            (row[counts] & flag::FROXELS != 0).then_some(place)
        };
        let stride = size.next_multiple_of(256) as usize / 4;
        (self.bound(group, bind::FROXELS), rows.chunks(stride).take(views).map(of).collect())
    }
}

impl Frame {
    fn passes(&self, label: &str) -> Vec<&PassRecord> {
        self.log.passes.iter().filter(|pass| pass.label == label).collect()
    }

    fn computes(&self, label: &str) -> Vec<&ComputeRecord> {
        self.log.computes.iter().filter(|pass| pass.label == label).collect()
    }

    /// The one compute pass labelled `label`.
    fn compute(&self, label: &str) -> &ComputeRecord {
        let found = self.computes(label);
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

    /// Whether anything of the fog's ran, or was made.
    fn has_any(&self) -> bool {
        let ours = |label: &str| label.contains("olumetric") || label.contains("fog");
        self.log.computes.iter().any(|pass| ours(&pass.label)) || self.log.made.iter().any(|made| ours(&made.label))
    }
}

fn groups(pass: &ComputeRecord) -> Vec<[u32; 3]> {
    pass.dispatches.iter().map(|it| it.groups).collect()
}

// --- Without -------------------------------------------------------------------------------------------------------

#[test]
fn a_frame_without_volumetric_fog_makes_and_draws_nothing_of_it() {
    let mut world = World::foggy(&[WHOLE]);
    // fog there is, but not that
    world.scene.host.settings.fog_flags = fog_flags::HEIGHT | fog_flags::TEMPORAL;
    world.scene.begin();
    world.volume(0.0, 1.0);
    let mut frame = world.end();
    for _ in 0..WARM {
        assert!(!frame.has_any());
        frame = world.frame();
    }
    let colour = frame.passes(COLOUR)[0];
    let (stand_in, rows) = world.reads(&frame, colour, 1);
    assert_eq!((world.texture(stand_in).0, rows), ([1; 3], vec![None]));
}

#[test]
fn until_the_kernels_are_ready_a_surface_is_told_of_no_fog() {
    let mut world = World::foggy(&[WHOLE]);
    let mut frame = world.end();
    let mut waited = 0;
    while frame.computes(WALK).is_empty() {
        waited += 1;
        assert!(waited < WARM);
        assert!(ALL.iter().all(|label| frame.computes(label).is_empty()), "all of them or none");
        if let Some(colour) = frame.passes(COLOUR).first().filter(|pass| !pass.draws.is_empty()) {
            assert_eq!(world.reads(&frame, colour, 1).1, [None]);
        }
        frame = world.frame();
    }
    assert!(waited > 0);
    assert_eq!(world.remembers(&frame), [false], "the first has nothing to go on from");
    let frame = world.frame();
    assert_eq!(world.remembers(&frame), [true]);
}

// --- The passes ----------------------------------------------------------------------------------------------------

#[test]
fn the_fog_is_made_after_the_shadow_maps_it_reads_and_before_the_first_lit_surface() {
    let mut world = World::foggy(&[WHOLE]);
    world.warm();
    world.scene.begin_moved(); // so that the shadow maps are drawn again
    let frame = {
        world.scene.device.inner.take_log();
        world.scene.device.take_writes();
        assert_eq!(world.scene.execute(&mut world.kinds), Status::Ok);
        Frame { log: world.scene.device.inner.take_log(), writes: world.scene.device.take_writes() }
    };
    let mut order = frame.order(&[CASCADE, POINT, SCATTER, REMEMBER, WALK, COLOUR]);
    order.dedup();
    assert!(order.contains(&CASCADE) && order.contains(&POINT), "{order:?}");
    assert_eq!(order[order.len() - 4..], [SCATTER, REMEMBER, WALK, COLOUR]);

    // 640 by 360 on the medium tier: a froxel for twelve pixels each way, 96 slices
    assert_eq!(groups(frame.compute(SCATTER)), [[14, 8, 24]]);
    assert_eq!(groups(frame.compute(REMEMBER)), [[14, 8, 24]]);
    assert_eq!(groups(frame.compute(WALK)), [[7, 4, 1]]);
    let [scatter, remember, walk] = ALL.map(|label| frame.compute(label).dispatches[0].bind_groups);
    assert!(ALL.iter().all(|label| frame.compute(label).submitted));
    let times = ALL.map(|label| frame.compute(label).timestamp);
    assert!(times[0].is_some() && times.iter().all(|time| *time == times[0]), "one name for all of its time");

    let (scattered, remembered, fog) = (world.bound(scatter[2], 0), world.bound(remember[2], 0), world.bound(walk[2], 0));
    for texture in [scattered, remembered, fog] {
        assert_eq!(world.texture(texture), ([54, 30, 96], TextureDimension::D3, TextureFormat::Rgba16Float));
    }
    assert_eq!(world.bound(remember[1], 0), scattered);
    assert_eq!(world.bound(walk[1], 0), remembered);
    // the lights are the surfaces' own: the group the colour pass draws with
    let colour = frame.passes(COLOUR)[0];
    let [suns, lights] = [bind::LIGHTING, bind::LIGHTS].map(|at| world.entry(scatter[3], at));
    assert_eq!([suns, lights], [bind::LIGHTING, bind::LIGHTS].map(|at| world.entry(colour.draws[0].bind_groups[3], at)));
    let map = |group, at| world.bound(group, at);
    assert_eq!(map(scatter[3], bind::SHADOW_CASCADES), map(colour.draws[0].bind_groups[3], bind::SHADOW_CASCADES));

    // from the near plane to the fog's end, 32 slices for each doubling before the last is reached
    let (read, rows) = world.reads(&frame, colour, 1);
    assert_eq!(read, fog);
    let [start, scale, end, place] = rows[0].expect("fog");
    assert_eq!((start, end, place), (0.1, 40.0, 12.0), "the first column, and its froxels' pixels");
    assert!(scale > 0.0);
    let block = &world.blocks(&frame)[0];
    assert_eq!(block[60..64], [54, 30, 96, 0]);
    assert_eq!(block[64..67], [start, scale, end].map(f32::to_bits), "the kernels and the surface agree");
}

#[test]
fn a_tier_has_its_own_grid() {
    for (tier, size) in [(1.0, [40, 23, 64]), (2.0, [54, 30, 96]), (3.0, [80, 45, 128])] {
        let mut world = World::foggy(&[WHOLE]);
        world.scene.host.settings.fog_wind[3] = tier;
        world.warm();
        let frame = world.frame();
        let fog = world.bound(frame.compute(WALK).dispatches[0].bind_groups[2], 0);
        assert_eq!(world.texture(fog).0, size, "tier {tier}");
    }
}

#[test]
fn fog_that_keeps_nothing_has_no_history() {
    let mut world = World::foggy(&[WHOLE]);
    world.scene.host.settings.fog_flags = fog_flags::VOLUMETRIC;
    world.warm();
    let frame = world.frame();
    assert!(frame.computes(REMEMBER).is_empty());
    let [scatter, walk] = [SCATTER, WALK].map(|label| frame.compute(label).dispatches[0].bind_groups);
    assert_eq!(world.bound(walk[1], 0), world.bound(scatter[2], 0), "the walk goes through this frame's own");

    // it is asked for: it begins with this frame's alone
    world.scene.host.settings.fog_flags |= fog_flags::TEMPORAL;
    let frame = world.until_foggy();
    if !frame.computes(REMEMBER).is_empty() {
        assert_eq!(world.remembers(&frame), [false]);
    }
    world.frame();
    let frame = world.frame();
    assert_eq!(world.remembers(&frame), [true]);
}

// --- What the fog is made of ---------------------------------------------------------------------------------------

#[test]
fn the_kernels_are_told_of_the_volumes_in_view_and_of_how_strongly_each_light_lights_the_fog() {
    let mut world = World::foggy(&[WHOLE]);
    world.scene.host.settings.time = 2.0;
    let near = world.volume(3.0, 0.8);
    for (row, share) in [(1, 1.0f32), (2, 0.0), (3, 2.5)] {
        world.write(LIGHTS, Light::volumetric.index(), row, share);
    }
    world.write(VOLUMES, FogVolume::wind.index(), near, [1.0f32, 0.0, 0.0, 0.0]);
    world.warm();
    let frame = world.frame();
    let block = &world.blocks(&frame)[0];
    let media = world.words(&frame, frame.compute(SCATTER).dispatches[0].bind_groups[1], 0);
    let floats = |from: usize, count: usize| -> Vec<f32> {
        media[from..from + count].iter().map(|word| f32::from_bits(*word)).collect()
    };
    assert_eq!(floats(0, 4), [1.0, 1.0, 0.0, 2.5], "row 0 is the default rig's sun");
    let [first, count] = [block[92], block[93]];
    assert_eq!(count, 1);
    let volume = floats(first as usize * 4, 24);
    // the world to the unit ball, three rows
    assert_eq!(volume[..12], [1.0, 0.0, 0.0, -3.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
    // its colour out of sRGB, its density, falloff and noise
    assert_eq!([volume[12], volume[14], volume[15]], [1.0, 0.0, 0.8]);
    assert!((volume[13] - 0.214_041_1).abs() < 1e-6, "{}", volume[13]);
    assert_eq!(volume[16..18], [0.25, 0.5]);
    // two seconds of a wind of a metre a second are half a patch of four metres, back in the noise's period
    assert_eq!(volume[20..], [9999.5, 0.0, 0.0, 0.25]);
    // no particles, the fog's own phase and the ambient's share
    assert_eq!(block[97], 0);
    assert_eq!([f32::from_bits(block[91]), f32::from_bits(block[96])], [0.3, 0.5]);

    // off, it is not there
    world.write(VOLUMES, FogVolume::flags.index(), near, fog_volume_flags::LIVE);
    let frame = world.frame();
    assert_eq!(world.blocks(&frame)[0][93], 0);
}

// --- What the frame before knew ------------------------------------------------------------------------------------

#[test]
fn a_view_goes_on_from_its_last_frame_until_a_cut_another_grid_a_resize_or_another_device() {
    let mut world = World::foggy(&[WHOLE]);
    world.warm();
    let mut wrote = None;
    for _ in 0..4 {
        let frame = world.frame();
        assert_eq!(world.remembers(&frame), [true]);
        let remember = frame.compute(REMEMBER).dispatches[0].bind_groups;
        let (reads, writes) = (world.bound(remember[1], 1), world.bound(remember[2], 0));
        assert_ne!(reads, writes);
        assert!(wrote.is_none_or(|last| last == reads), "it reads what the frame before wrote");
        wrote = Some(writes);
    }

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
    let read = world.reads(&frame, frame.passes(COLOUR)[0], 1).1;
    assert!(read[0].is_some(), "the frame of a cut has its fog");
    let frame = world.frame_with(moved(30.0));
    assert_eq!(world.remembers(&frame), [true]);

    // the fog ends elsewhere: a slice is no longer where it was
    world.frame();
    world.scene.host.settings.volumetric_fog[0] = 50.0;
    let frame = world.frame();
    assert_eq!(world.remembers(&frame), [false]);
    let frame = world.frame();
    assert_eq!(world.remembers(&frame), [true]);

    world.resize(320, 180);
    let frame = world.frame();
    assert_eq!(world.remembers(&frame), [false]);
    let frame = world.frame();
    assert_eq!(world.remembers(&frame), [true]);

    world.scene.restore();
    world.scene.commit_meshes();
    let frame = world.until_foggy();
    assert_eq!(world.remembers(&frame), [false], "nothing of the device that is gone");
    let frame = world.frame();
    assert_eq!(world.remembers(&frame), [true]);
}

#[test]
fn fog_turned_off_and_on_again_begins_anew() {
    let mut world = World::foggy(&[WHOLE]);
    world.warm();
    let on = world.scene.host.settings.fog_flags;
    world.scene.host.settings.fog_flags = 0;
    let frame = world.frame();
    assert!(ALL.iter().all(|label| frame.computes(label).is_empty()));
    assert_eq!(world.reads(&frame, frame.passes(COLOUR)[0], 1).1, [None]);
    world.scene.host.settings.fog_flags = on;
    let frame = world.frame();
    assert_eq!(world.remembers(&frame), [false]);
}

// --- Views and target sets -----------------------------------------------------------------------------------------

#[test]
fn views_of_one_picture_stand_side_by_side_in_one_volume() {
    let mut world = World::foggy(&[LEFT, RIGHT]);
    world.warm();
    let frame = world.frame();
    let fog = world.bound(frame.compute(WALK).dispatches[0].bind_groups[2], 0);
    // 320 pixels of 12: 27 columns each
    assert_eq!(world.texture(fog).0, [54, 30, 96]);
    let stride = VIEW_BYTES.next_multiple_of(256) as u32;
    for (label, groups) in [(SCATTER, [7, 8, 24]), (REMEMBER, [7, 8, 24]), (WALK, [4, 4, 1])] {
        let dispatches: Vec<_> = frame.compute(label).dispatches.iter().map(|it| (it.groups, it.offsets[0])).collect();
        assert_eq!(dispatches, [(groups, 0), (groups, stride)], "{label}");
    }
    let blocks = world.blocks(&frame);
    assert_eq!([&blocks[0][60..64], &blocks[1][60..64]], [[27, 30, 96, 0], [27, 30, 96, 27]]);
    let rects = blocks.iter().take(2).map(|block| [68, 69, 70, 71].map(|at| f32::from_bits(block[at])));
    assert_eq!(rects.collect::<Vec<_>>(), [[0.0, 0.0, 320.0, 360.0], [320.0, 0.0, 320.0, 360.0]]);
    let (read, rows) = world.reads(&frame, frame.passes(COLOUR)[0], 2);
    assert_eq!(read, fog);
    let places: Vec<_> = rows.iter().map(|row| row.expect("fog")[3]).collect();
    assert_eq!(places, [12.0, 27.0 * 256.0 + 12.0]);
    assert_eq!(world.remembers(&frame), [true; 2]);
}

#[test]
fn a_view_with_targets_of_its_own_has_a_volume_of_its_own() {
    let mut world = World::foggy(&[WHOLE, INSET]);
    world.warm();
    let frame = world.frame();
    let (walks, colours) = (frame.computes(WALK), frame.passes(COLOUR));
    assert_eq!([walks.len(), colours.len()], [2; 2]);
    // 160 by 90 pixels in the inset
    for (at, size) in [[54, 30, 96], [14, 8, 96]].into_iter().enumerate() {
        let fog = world.bound(walks[at].dispatches[0].bind_groups[2], 0);
        assert_eq!(world.texture(fog).0, size);
        let (read, rows) = world.reads(&frame, colours[at], 2);
        assert_eq!(read, fog);
        assert_eq!(rows[at].expect("fog")[3], 12.0, "from its own volume's first column");
    }
    assert_eq!(world.remembers(&frame)[..2], [true; 2]);
}

#[test]
fn a_probes_face_has_no_volume_and_its_light_no_froxels() {
    let mut world = World::foggy(&[WHOLE, WHOLE]);
    let face = |scene: &mut Scene| {
        let core = &mut scene.host.core;
        // SAFETY: the frame is begun, and the view table has two rows.
        unsafe {
            common::cell::<u8>(core, VIEW_ROWS, View::kind.index(), 1).write(PROBE_VIEW);
            common::cell::<u16>(core, VIEW_ROWS, View::width.index(), 1).write(64);
            common::cell::<u16>(core, VIEW_ROWS, View::height.index(), 1).write(64);
        }
    };
    face(&mut world.scene);
    world.end();
    let frame = (0..WARM)
        .map(|_| world.frame_with(face))
        .find(|frame| !frame.computes(WALK).is_empty() && !frame.passes(COLOUR).is_empty())
        .expect("the camera's fog");
    assert_eq!(ALL.map(|label| frame.computes(label).len()), [1; 3], "the camera's alone");
    let (_, rows) = world.reads(&frame, frame.passes(COLOUR)[0], 2);
    assert_eq!([rows[0].is_some(), rows[1].is_some()], [true, false]);
}

// --- A steady frame ------------------------------------------------------------------------------------------------

#[test]
fn a_steady_frame_makes_nothing_and_allocates_nothing() {
    let mut world = World::foggy(&[LEFT, RIGHT, INSET]);
    for at in 0..10 {
        world.volume(at as f32 * 0.5 - 2.0, 0.5);
    }
    world.warm();
    for _ in 0..4 {
        world.frame();
    }
    let frame = world.frame();
    for kind in [MadeKind::Pipeline, MadeKind::Buffer, MadeKind::Texture, MadeKind::BindGroup] {
        let made: Vec<_> = frame.log.made_of(kind).collect();
        assert!(made.is_empty(), "{made:?}");
    }
    assert_eq!(world.blocks(&frame)[0][93], 8, "the most volumes a view has");
    world.scene.host.settings.particle_quality = particle_quality::LOW;
    let frame = world.frame();
    assert_eq!(world.blocks(&frame)[0][93], 4, "and on the low particle quality");
    world.scene.begin();
    world.scene.host.plan();
    let before = ALLOCATIONS.with(Cell::get);
    let status = world.scene.execute(&mut world.kinds);
    let counted = ALLOCATIONS.with(Cell::get) - before;
    assert_eq!((status, counted), (Status::Ok, 0));
    assert!(world.scene.device.inner.log().computes.iter().any(|pass| pass.label == WALK), "it made the fog");
}
