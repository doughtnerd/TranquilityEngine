//! The kinds' scene in a fog, and what a frame of it did on the null device: what the tests of the World's air stand on
//! (`kinds_froxels.rs`, `kinds_air.rs`). It counts what the heap is asked for outside the device's own calls.

#![allow(dead_code)]

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::mem::offset_of;

use super::gbuffer_host::{self, common, ViewRow, IN_DEVICE};
use super::kinds_host::{Scene, COLOUR};
use render_abi::tables::{fog_flags, fog_volume_flags, frame_flags};
use render_abi::FogVolume;
use render_core::passes;
use render_core::passes::kinds::{BuiltIn, Kinds, VirtualShadows};
use render_core::{scene, Status};
use render_device::{BindGroupId, BindingResource, BufferId, TextureDimension, TextureFormat, TextureId};
use render_null::{ComputeRecord, DrawLog, PassRecord};
use render_shader::fog::VIEW_BYTES;
use render_shader::lighting::{bind, flag, LightingRow};

pub const SCATTER: &str = "volumetricFog/compute/scatter";
pub const REMEMBER: &str = "volumetricFog/compute/remember";
pub const WALK: &str = "volumetricFog/compute/walk";
pub const VOLUMES: u32 = 16;
/// `View.kind` of a probe's face.
pub const PROBE_VIEW: u8 = 4;
/// The word of a view's block that says the frame before's fog is its own (`View.turn.z`).
const REMEMBERS: usize = 78;
/// The most frames until every pipeline of the scene and the fog's is made.
pub const WARM: usize = 20;

pub const WHOLE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];
pub const LEFT: [f32; 4] = [0.0, 0.0, 0.5, 1.0];
pub const RIGHT: [f32; 4] = [0.5, 0.0, 0.5, 1.0];
pub const INSET: [f32; 4] = [0.75, 0.75, 0.25, 0.25];

// --- What the heap is asked for ------------------------------------------------------------------------------------

thread_local! {
    pub static ALLOCATIONS: Cell<u64> = const { Cell::new(0) };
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

pub struct World {
    pub scene: Scene,
    pub kinds: BuiltIn,
}

/// What a frame did on the device.
pub struct Frame {
    pub log: DrawLog,
    pub writes: Vec<(BufferId, u64, Vec<u8>)>,
}

pub fn cameras(rects: &[[f32; 4]]) -> Vec<ViewRow> {
    rects.iter().map(|&rect| ViewRow::camera(rect)).collect()
}

impl World {
    /// The kinds' scene seen by `rects`, in fog on the medium tier that goes on from frame to frame and ends 40 m away;
    /// its first frame begun and not drawn.
    pub fn foggy(rects: &[[f32; 4]]) -> World {
        let mut scene = Scene::new();
        scene.host.capacities.fog_volumes = 12;
        scene.host.views = cameras(rects);
        let settings = &mut scene.host.settings;
        settings.flags |= frame_flags::LIGHTS;
        settings.fog_flags = fog_flags::VOLUMETRIC | fog_flags::TEMPORAL;
        settings.fog_grid = 2.0;
        settings.volumetric_fog = [40.0, 0.3, 0.5, 0.0];
        settings.fog_albedo = [1.0, 1.0, 1.0, 10.0];
        settings.height_fog = [0.1, 0.0, 0.2, 0.0];
        scene.begin();
        let mut kinds = BuiltIn::default();
        assert!(kinds.reserve(&scene.host.capacities));
        World { scene, kinds }
    }

    pub fn write<T>(&mut self, table: u32, column: usize, row: usize, value: T) {
        let log_rows = self.scene.host.capacities.log_rows;
        common::write(&mut self.scene.host.core, table, column, row, value, 1, log_rows);
    }

    /// A ball of fog two metres across, `x` metres to the right of the scene's middle.
    pub fn volume(&mut self, x: f32, density: f32) -> usize {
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
    pub fn resize(&mut self, width: u32, height: u32) {
        let surface = self.scene.surface();
        let core = &mut self.scene.host.core;
        let device = Some(&mut self.scene.device);
        let configured = passes::present_surface_configure(&mut core.passes, &mut core.graph, device, surface, width, height);
        assert_eq!(configured, Status::Ok);
    }

    /// Draws the frame begun.
    pub fn end(&mut self) -> Frame {
        self.end_with(|scene, kinds| scene.end(&mut VirtualShadows::paged(kinds)))
    }

    /// The same as `draw` ends the frame (`end` draws with the table the engine's own frame does, `frame::execute_frame`).
    pub fn end_with(&mut self, draw: impl FnOnce(&mut Scene, &mut BuiltIn)) -> Frame {
        self.scene.device.inner.take_log();
        self.scene.device.take_writes();
        draw(&mut self.scene, &mut self.kinds);
        assert_eq!(self.scene.device.inner.refusals(), [], "the device refused nothing");
        Frame { log: self.scene.device.inner.take_log(), writes: self.scene.device.take_writes() }
    }

    pub fn frame_with(&mut self, between: impl FnOnce(&mut Scene)) -> Frame {
        self.scene.begin();
        between(&mut self.scene);
        self.end()
    }

    pub fn frame(&mut self) -> Frame {
        self.frame_with(|_| {})
    }

    /// Frames until the fog is made and a surface is lit.
    pub fn until_foggy(&mut self) -> Frame {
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
    pub fn warm(&mut self) {
        self.end();
        self.until_foggy();
        self.frame();
    }

    pub fn texture(&self, texture: TextureId) -> ([u32; 3], TextureDimension, TextureFormat) {
        let made = self.scene.device.inner.texture(texture).unwrap();
        ([made.width, made.height, made.depth_or_layers], made.dimension, made.format)
    }

    pub fn entry(&self, group: BindGroupId, binding: u32) -> BindingResource {
        let bound = self.scene.device.inner.bind_group(group).unwrap();
        bound.iter().find(|entry| entry.binding == binding).expect("the binding").resource
    }

    /// What `group` has at `binding`: the texture.
    pub fn bound(&self, group: BindGroupId, binding: u32) -> TextureId {
        let BindingResource::TextureView(view) = self.entry(group, binding) else {
            panic!("binding {binding} is no texture");
        };
        self.scene.device.inner.view(view).unwrap().texture
    }

    /// What the frame wrote into the buffer at `binding` of `group`.
    pub fn words(&self, frame: &Frame, group: BindGroupId, binding: u32) -> Vec<u32> {
        let BindingResource::Buffer { buffer, .. } = self.entry(group, binding) else {
            panic!("binding {binding} is no buffer");
        };
        let (_, _, bytes) = frame.writes.iter().find(|(id, ..)| *id == buffer).expect("written this frame");
        bytes.as_chunks::<4>().0.iter().map(|word| u32::from_le_bytes(*word)).collect()
    }

    /// The views' blocks, in the views' order.
    pub fn blocks(&self, frame: &Frame) -> Vec<Vec<u32>> {
        let words = self.words(frame, frame.computes(SCATTER)[0].dispatches[0].bind_groups[0], 0);
        words.chunks(VIEW_BYTES.next_multiple_of(256) / 4).map(<[u32]>::to_vec).collect()
    }

    /// For each view of the frame, whether its fog goes on from the frame before.
    pub fn remembers(&self, frame: &Frame) -> Vec<bool> {
        self.blocks(frame).iter().map(|block| f32::from_bits(block[REMEMBERS]) == 1.0).collect()
    }

    /// What the colour pass `pass` reads: its volume, and what each view's row says of it, `None` for one with no fog.
    pub fn reads(&self, frame: &Frame, pass: &PassRecord, views: usize) -> (TextureId, Vec<Option<[f32; 4]>>) {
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
    pub fn passes(&self, label: &str) -> Vec<&PassRecord> {
        self.log.passes.iter().filter(|pass| pass.label == label).collect()
    }

    pub fn computes(&self, label: &str) -> Vec<&ComputeRecord> {
        self.log.computes.iter().filter(|pass| pass.label == label).collect()
    }

    /// The one compute pass labelled `label`.
    pub fn compute(&self, label: &str) -> &ComputeRecord {
        let found = self.computes(label);
        assert_eq!(found.len(), 1, "{label}");
        found[0]
    }

    /// The labels of `of` in the order the device ran them, the compute passes among the others.
    pub fn order(&self, of: &[&str]) -> Vec<&str> {
        let mut out = Vec::new();
        for at in 0..=self.log.passes.len() {
            out.extend(self.log.computes.iter().filter(|pass| pass.passes == at).map(|pass| pass.label.as_str()));
            out.extend(self.log.passes.get(at).map(|pass| pass.label.as_str()));
        }
        out.retain(|label| of.contains(label));
        out
    }

    /// [`Self::order`] with the passes that stand together as one: a chain is a pass for each name its kernels are timed under.
    pub fn turns(&self, of: &[&str]) -> Vec<&str> {
        let mut out = self.order(of);
        out.dedup();
        out
    }

    /// The workgroups of every kernel of the chain `label`, in its order.
    pub fn groups_of(&self, label: &str) -> Vec<[u32; 3]> {
        self.computes(label).into_iter().flat_map(groups).collect()
    }

    /// Whether anything of the volumetric fog's ran, or was made.
    pub fn has_any(&self) -> bool {
        let ours = |label: &str| (label.contains("olumetric") || label.contains("fog")) && !label.contains("fogOver");
        self.log.computes.iter().any(|pass| ours(&pass.label)) || self.log.made.iter().any(|made| ours(&made.label))
    }
}

pub fn groups(pass: &ComputeRecord) -> Vec<[u32; 3]> {
    pass.dispatches.iter().map(|it| it.groups).collect()
}
