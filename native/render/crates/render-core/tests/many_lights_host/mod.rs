//! The kinds' scene in a fog with many lights (`fog_host`), and what a frame of it says of who lights what: the records'
//! marks, the layers a surface reads, the kernels that ran and the words they were given.

#![allow(dead_code)]

use std::collections::HashMap;
use std::mem::offset_of;

use super::fog_host::{cameras, Frame, World, SCATTER, WARM};
use super::gbuffer_host::{common, VIEWS as VIEW_ROWS};
use super::kinds_host::{Scene, COLOUR};
use render_core::passes::kinds::{BuiltIn, Kinds, VirtualShadows};
use render_abi::tables::{light_flags, light_kind, many_lights, tier_flags};
use render_abi::{GlobalIllumination, Light, View, WireRecord};
use render_device::{BindGroupId, BindingResource, BufferId, Caps};
use render_null::{DispatchRecord, DEFAULT_CAPS};
use render_core::kernels::lights::layout::{params, view_flags};
use render_shader::lighting::{bind, LightRecord, LightingRow};

pub const LIGHTS: u32 = 14;
pub const CHOOSE: &str = "manyLights/choose/chain";
pub const LIGHT: &str = "manyLights/light/chain";
pub const VOLUME: &str = "manyLights/volume/chain";
pub const LAY: &str = "manyLights/draw/lay";
/// A desktop GPU's: the kernels bind 10 storage buffers.
pub const DESKTOP: Caps = Caps { max_storage_buffers: 16, texture_formats_tier1: true, ..DEFAULT_CAPS };
/// The flags of a lamp that casts no shadow.
pub const PLAIN: u16 = light_flags::LIVE | light_flags::ENABLED;

pub struct Lit {
    pub world: World,
    /// `View.view_id` of each view of the frame.
    pub ids: Vec<u32>,
    /// What every frame's views are given over what the scene writes.
    pub alter: fn(&mut Scene),
    /// What each buffer holds: every write since the device was made.
    held: HashMap<BufferId, Vec<u32>>,
}

/// What a view's kernels were told of its history.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Told {
    /// Nothing of the frame before is its own.
    pub cut: bool,
    /// How many frames it went on for.
    pub frame: u32,
}

/// A write of a view's column, which every frame makes anew.
pub fn view<T>(scene: &mut Scene, column: usize, row: usize, value: T) {
    // SAFETY: `cell` checks the row; the column is written with its own cell type.
    unsafe { common::cell::<T>(&mut scene.host.core, VIEW_ROWS, column, row).write(value) };
}

impl Lit {
    /// The scene (a sun, a spot and a point light that cast; no fog) seen by `rects`, on the medium quality; its first
    /// frame begun and not drawn.
    pub fn new(rects: &[[f32; 4]]) -> Lit {
        Lit::on(DESKTOP, rects)
    }

    /// The same on a device of `caps`.
    pub fn on(caps: Caps, rects: &[[f32; 4]]) -> Lit {
        let mut world = World::foggy(&rects[..1]);
        world.end();
        world.scene.host.views = cameras(rects);
        world.scene.restore_on(caps);
        world.scene.commit_meshes();
        let capacities = &mut world.scene.host.capacities;
        [capacities.lights, capacities.views, capacities.field_instances] = [64, 8, 64];
        assert!(world.kinds.reserve(&world.scene.host.capacities));
        let settings = &mut world.scene.host.settings;
        settings.fog_flags = 0;
        settings.tier_flags |= tier_flags::MANY_LIGHTS;
        settings.many_lights = many_lights::MEDIUM;
        let mut lit = Lit { world, ids: (1..=rects.len() as u32).collect(), alter: |_| {}, held: HashMap::new() };
        lit.begin();
        // (the scene writes three floats where a light's colour has four, so its lights are not all white)
        (1..=3).for_each(|row| lit.world.write(LIGHTS, Light::color.index(), row, [1.0f32; 4]));
        lit
    }

    pub fn begin(&mut self) {
        self.world.scene.begin();
        for (row, id) in self.ids.iter().enumerate() {
            view(&mut self.world.scene, View::view_id.index(), row, *id);
            view(&mut self.world.scene, View::origin_shift.index(), row, [0.0f32; 4]);
        }
        (self.alter)(&mut self.world.scene);
    }

    /// A lamp of `kind` at `at` that casts no shadow, its row.
    pub fn lamp(&mut self, kind: u8, at: [f32; 4]) -> usize {
        let handle = render_core::scene::try_alloc(&mut self.world.scene.host.core.scene, LIGHTS);
        assert_ne!(handle, 0, "a light's row");
        let row = common::row(handle);
        let world = &mut self.world;
        world.write(LIGHTS, Light::flags.index(), row, PLAIN);
        world.write(LIGHTS, Light::kind.index(), row, kind);
        world.write(LIGHTS, Light::color.index(), row, [1.0f32; 4]);
        world.write(LIGHTS, Light::intensity.index(), row, 1.0f32);
        world.write(LIGHTS, Light::volumetric.index(), row, 1.0f32);
        world.write(LIGHTS, Light::layer_mask.index(), row, u32::MAX);
        world.write(LIGHTS, Light::position_range.index(), row, at);
        world.write(LIGHTS, Light::direction.index(), row, [0.0f32, -1.0, 0.0, 0.0]);
        world.write(LIGHTS, Light::tangent.index(), row, [1.0f32, 0.0, 0.0, 0.0]);
        world.write(LIGHTS, Light::spot_angles.index(), row, [1.2f32, 1.0]);
        world.write(LIGHTS, Light::area_size.index(), row, [1.0f32, 1.0]);
        row
    }

    pub fn point(&mut self, x: f32) -> usize {
        self.lamp(light_kind::POINT, [x, 2.0, 0.0, 6.0])
    }

    pub fn frame_with(&mut self, change: impl FnOnce(&mut Lit)) -> Frame {
        self.begin();
        change(self);
        self.end()
    }

    /// Draws the frame begun.
    pub fn end(&mut self) -> Frame {
        self.end_with(|scene, kinds| scene.end(&mut VirtualShadows::paged(kinds)))
    }

    /// The same as `draw` ends the frame.
    pub fn end_with(&mut self, draw: impl FnOnce(&mut Scene, &mut BuiltIn)) -> Frame {
        let frame = self.world.end_with(draw);
        for (buffer, offset, bytes) in &frame.writes {
            put(self.held.entry(*buffer).or_default(), *offset, bytes);
        }
        frame
    }

    /// The device is gone, and another like it is there; a frame is begun on it.
    pub fn lose(&mut self) {
        self.world.scene.restore_on(DESKTOP);
        self.world.scene.commit_meshes();
        self.held.clear();
    }

    /// The World has a distance field (`gi/giRules.ts`' `low`).
    pub fn fielded(&mut self) {
        let field = GlobalIllumination {
            field_size: 128,
            field_steps: 32,
            field_atlas_bytes: 32 << 20,
            field_instances: 65536,
            field_meshes: 4096,
            voxel_size: 0,
            voxels_per_brick: 0,
            voxel_lights: 0,
            probe_grid: [0; 3],
            gather: 0,
            probes_per_frame: 0,
            probe_rays: 0,
            gather_screen_steps: 0,
            reflection_rays: 0,
            reserved: 0,
            gather_direction_share: 0.0,
            gather_trace_distance: 0.0,
            reflection_roughness_most: 0.0,
            reflection_trace_distance: 0.0,
        };
        self.world.scene.host.records = field.encode().to_vec();
    }

    pub fn frame(&mut self) -> Frame {
        self.frame_with(|_| {})
    }

    /// Frames until the pass lights its views and a surface reads them.
    pub fn until_lit(&mut self) -> Frame {
        for _ in 0..WARM {
            let frame = self.frame();
            let drawn = frame.passes(COLOUR).iter().any(|pass| !pass.draws.is_empty());
            if drawn && laid(&frame) != 0 {
                return frame;
            }
        }
        panic!("{WARM} frames, and no light yet");
    }

    /// The scene drawn until its views go on from frame to frame.
    pub fn warm(&mut self) -> Frame {
        self.end();
        self.until_lit();
        // (what a history is written into this frame it is read from the next: both have their groups then)
        (0..3).for_each(|_| drop(self.frame()));
        self.frame()
    }

    /// The dispatches of the kernel labelled `kernel` in `frame`.
    pub fn runs<'a>(&self, frame: &'a Frame, kernel: &str) -> Vec<&'a DispatchRecord> {
        let device = &self.world.scene.device.inner;
        let named = |run: &&DispatchRecord| device.compute_pipeline(run.pipeline).unwrap().label == kernel;
        frame.log.computes.iter().flat_map(|pass| &pass.dispatches).filter(named).collect()
    }

    /// The buffer at `binding` of group 0 of `run`.
    pub fn buffer(&self, run: &DispatchRecord, binding: u32) -> BufferId {
        self.buffer_of(run.bind_groups[0], binding)
    }

    pub fn buffer_of(&self, group: BindGroupId, binding: u32) -> BufferId {
        let BindingResource::Buffer { buffer, .. } = self.world.entry(group, binding) else {
            panic!("binding {binding} is no buffer")
        };
        buffer
    }

    /// The words the frame wrote from the beginning of `buffer`, none for one it did not write.
    pub fn written(&self, frame: &Frame, buffer: BufferId) -> Vec<u32> {
        let mut words = Vec::new();
        for (_, offset, bytes) in frame.writes.iter().filter(|write| write.0 == buffer) {
            put(&mut words, *offset, bytes);
        }
        words
    }

    /// `MlParams` of each view, in the order they were lit.
    pub fn params(&self, frame: &Frame) -> Vec<Vec<u32>> {
        let runs = self.runs(frame, "many_lights.sampling/kernel/main");
        runs.iter().map(|run| self.written(frame, self.params_buffer(run))).collect()
    }

    /// `binding(0)` of every kernel but the depth chain's.
    fn params_buffer(&self, run: &DispatchRecord) -> BufferId {
        self.buffer(run, 0)
    }

    /// What each view's kernels were told of its history, in the order they were lit.
    pub fn told(&self, frame: &Frame) -> Vec<Told> {
        let of = |words: Vec<u32>| Told { cut: words[params::FLAGS as usize] & view_flags::CUT != 0, frame: words[params::FRAME as usize] };
        self.params(frame).into_iter().map(of).collect()
    }

    /// The rows of the pass's table: how many of the frame's lights it holds, and their words.
    pub fn table(&self, frame: &Frame) -> (BufferId, u32) {
        let run = self.runs(frame, "many_lights.sampling/kernel/main")[0];
        (self.buffer(run, 1), self.written(frame, self.params_buffer(run))[params::LIGHT_COUNT as usize])
    }

    /// The words `buffer` holds.
    pub fn held(&self, buffer: BufferId) -> &[u32] {
        self.held.get(&buffer).map_or(&[], |words| words)
    }

    /// The word of the first view's block that says how many slices of the volume stand in a row, as the fog's kernel
    /// reads it.
    pub fn volume_told(&self, frame: &Frame) -> f32 {
        let block = self.buffer_of(frame.computes(SCATTER)[0].dispatches[0].bind_groups[0], 0);
        f32::from_bits(self.written(frame, block)[99])
    }

    /// The pipelines, buffers, textures and groups the frame made.
    pub fn made(frame: &Frame) -> Vec<&str> {
        frame.log.made.iter().map(|made| made.label.as_str()).collect()
    }

    /// The words of each rectangle's block: x, y, width, height, the volume's texels across and down, the far plane.
    pub fn blocks(&self, frame: &Frame) -> Vec<Vec<u32>> {
        let passes = frame.passes(LAY);
        let Some(draw) = passes.iter().flat_map(|pass| &pass.draws).next() else { return Vec::new() };
        let words = self.written(frame, self.buffer_of(draw.bind_groups[0], 0));
        words.chunks(64).map(|block| block[..7].to_vec()).take(laid(frame)).collect()
    }

    fn group(&self, frame: &Frame) -> BindGroupId {
        let pass = frame.passes(COLOUR)[0];
        pass.draws[0].bind_groups[3]
    }

    /// The marks of the local lights' records, by their row in the light table: whether the many lights hold it, and
    /// whether it casts and no map of its own shadows it. A record that names a map says it has none in no case.
    pub fn marks(&self, frame: &Frame) -> Vec<(u32, bool, bool)> {
        // (written when they change)
        let words = &self.held[&self.buffer_of(self.group(frame), bind::LIGHTS)];
        let records = words.chunks_exact(size_of::<LightRecord>() / 4);
        let mut marks: Vec<_> = records
            .map(|record| (record[15], record[18] & 0xffff != 0))
            .filter(|(word, _)| word >> 8 != 0)
            .map(|(word, has_map)| {
                let unmapped = word & LightRecord::UNMAPPED != 0;
                assert!(!(has_map && unmapped), "light {}", word >> 8);
                (word >> 8, word & LightRecord::SAMPLED != 0, unmapped)
            })
            .collect();
        marks.sort_unstable();
        marks
    }

    /// `lighting.screen_indirect.xy` of each of `views` views: the layers the two lobes are read from.
    pub fn layers(&self, frame: &Frame, views: usize) -> Vec<[i32; 2]> {
        let words = self.written(frame, self.buffer_of(self.group(frame), bind::LIGHTING));
        let at = offset_of!(LightingRow, screen_indirect) / 4;
        words.chunks(768 / 4).take(views).map(|row| [row[at] as i32, row[at + 1] as i32]).collect()
    }
}

/// Puts the write of `bytes` at `offset` into `words`.
fn put(words: &mut Vec<u32>, offset: u64, bytes: &[u8]) {
    let first = offset as usize / 4;
    let wrote = bytes.as_chunks::<4>().0;
    words.resize(words.len().max(first + wrote.len()), 0);
    for (word, bytes) in words[first..].iter_mut().zip(wrote) {
        *word = u32::from_le_bytes(*bytes);
    }
}

/// The rectangles the frame laid light into its layers in.
pub fn laid(frame: &Frame) -> usize {
    frame.passes(LAY).iter().map(|pass| pass.draws.len()).sum()
}
