//! The kinds' scene in a fog with many lights (`fog_host`), and what a frame of it says of who lights what: the records'
//! marks, the layers a surface reads, the kernels that ran and the words they were given.

#![allow(dead_code)]

use std::mem::offset_of;

use super::fog_host::{Frame, World, WARM};
use super::gbuffer_host::{common, VIEWS as VIEW_ROWS};
use super::kinds_host::{Scene, COLOUR};
use render_abi::tables::{light_flags, light_kind, many_lights, tier_flags};
use render_abi::{Light, View};
use render_device::{BindGroupId, BindingResource, BufferId, Caps};
use render_null::{DispatchRecord, DEFAULT_CAPS};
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
        let mut world = World::foggy(rects);
        world.end();
        world.scene.restore_on(caps);
        world.scene.commit_meshes();
        let settings = &mut world.scene.host.settings;
        settings.fog_flags = 0;
        settings.tier_flags |= tier_flags::MANY_LIGHTS;
        settings.many_lights = many_lights::MEDIUM;
        let mut lit = Lit { world, ids: (1..=rects.len() as u32).collect(), alter: |_| {} };
        lit.begin();
        lit
    }

    pub fn begin(&mut self) {
        self.world.scene.begin();
        for (row, id) in self.ids.iter().enumerate() {
            view(&mut self.world.scene, View::view_id.index(), row, *id);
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
        self.world.end()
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
        self.world.end();
        self.until_lit();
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
            let first = *offset as usize / 4;
            let wrote = bytes.as_chunks::<4>().0;
            words.resize(words.len().max(first + wrote.len()), 0);
            for (at, word) in wrote.iter().enumerate() {
                words[first + at] = u32::from_le_bytes(*word);
            }
        }
        words
    }

    /// `MlParams` of each view, in the order they were lit.
    pub fn params(&self, frame: &Frame) -> Vec<Vec<u32>> {
        let runs = self.runs(frame, "manyLights/kernel/sampling");
        runs.iter().map(|run| self.written(frame, self.params_buffer(run))).collect()
    }

    fn params_buffer(&self, run: &DispatchRecord) -> BufferId {
        let spec = render_core::kernels::lights::SAMPLING;
        let at = spec.bindings.iter().position(|it| is(&it.source, "many_lights.params")).unwrap();
        self.buffer(run, spec.bindings[at].binding)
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
    /// whether no map of its own shadows it. By the last frame that wrote them.
    pub fn marks(&self, frame: &Frame) -> Vec<(u32, bool, bool)> {
        let words = self.written(frame, self.buffer_of(self.group(frame), bind::LIGHTS));
        let records = words.chunks_exact(size_of::<LightRecord>() / 4);
        let mut marks: Vec<_> = records
            .map(|record| record[15])
            .filter(|word| word >> 8 != 0)
            .map(|word| (word >> 8, word & LightRecord::SAMPLED != 0, word & LightRecord::UNMAPPED != 0))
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

/// Whether `source` is `name`, by what it prints: the kinds of sources are the module's own.
fn is(source: &impl core::fmt::Debug, name: &str) -> bool {
    format!("{source:?}").contains(&format!("\"{name}\""))
}

/// The rectangles the frame laid light into its layers in.
pub fn laid(frame: &Frame) -> usize {
    frame.passes(LAY).iter().map(|pass| pass.draws.len()).sum()
}
