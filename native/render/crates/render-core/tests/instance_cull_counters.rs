//! The GPU instance cull's two counters as the host reads them (task F25b; `results::diagnostics`, layout revision
//! 11's `Diagnostics.gpu_culled_instances` and `Diagnostics.indirect_draws`), in frames drawn through the engine's
//! own table of kinds (`frame::execute_frame`, as `render-wasm` draws them):
//!
//! - `indirect_draws` is the indirect draws the last core frame recorded, every pass; 0 for a frame that drew none;
//! - `gpu_culled_instances` is what the kernel last counted as left out, every view's slot summed, read back a frame
//!   or more late; 0 before the first answer and in a frame the GPU culls nothing in.
//!
//! The null device runs no kernel, so the counters the cull's frame pass zeroes would be read back as zeros. The
//! frames here are drawn on [`Counts`], the scene's device with one change: the write that zeroes the counters'
//! buffer puts there what a GPU's kernel would have counted by the time the read-back copies it.

mod gbuffer_host;
mod kinds_host;

use std::any::Any;

use gbuffer_host::{common, Watched, BATCH};
use kinds_host::{cube_at, Scene};
use render_abi::tables::{batch_flags, frame_flags};
use render_abi::Batch;
use render_core::instance_cull::layout::*;
use render_core::instance_cull::COUNTERS;
use render_core::{frame, passes, Status};
use render_device::*;

/// The scene's device, whose write of zeros over the counters' buffer (`counters`, once the test knows it) writes
/// `answer` instead: what the kernel counted.
struct Counts<'a> {
    inner: &'a mut Watched,
    counters: Option<BufferId>,
    answer: &'a [u32],
}

macro_rules! as_the_scenes_device {
    (shared { $(fn $shared:ident($($sa:ident: $st:ty),*) $(-> $sr:ty)?;)* } exclusive { $(fn $name:ident($($a:ident: $t:ty),*) $(-> $r:ty)?;)* }) => {
        $(fn $shared(&self $(, $sa: $st)*) $(-> $sr)? { self.inner.$shared($($sa),*) })*
        $(fn $name(&mut self $(, $a: $t)*) $(-> $r)? { self.inner.$name($($a),*) })*
    };
}

impl Device for Counts<'_> {
    fn buffer_write(&mut self, buffer: BufferId, offset: u64, data: &[u8]) -> DeviceResult<()> {
        if Some(buffer) == self.counters && offset == 0 && data.len() == self.answer.len() * 4 {
            assert!(data.iter().all(|&byte| byte == 0), "the frame pass zeroes the counters");
            let bytes: Vec<u8> = self.answer.iter().flat_map(|word| word.to_le_bytes()).collect();
            return self.inner.buffer_write(buffer, offset, &bytes);
        }
        self.inner.buffer_write(buffer, offset, data)
    }

    as_the_scenes_device! {
        shared {
            fn caps() -> Caps;
            fn epoch() -> u32;
            fn refusal() -> Option<&'static str>;
            fn texture_imported(slot: u32) -> Option<TextureId>;
            fn render_pipeline_state(pipeline: PipelineId) -> PipelineState;
            fn pipeline_error(pipeline: PipelineId) -> Option<&str>;
            fn compute_pipeline_state(pipeline: ComputePipelineId) -> PipelineState;
            fn compute_pipeline_error(pipeline: ComputePipelineId) -> Option<&str>;
            fn readback_state(readback: ReadbackId) -> ReadbackState;
            fn readback_next() -> Option<Readback>;
            fn readback_next_in(first: u32, last: u32) -> Option<Readback>;
            fn readbacks_dropped() -> u32;
            fn surface_format(surface: SurfaceId) -> DeviceResult<TextureFormat>;
        }
        exclusive {
            fn poll();
            fn scope_open() -> DeviceResult<ScopeId>;
            fn scope_close();
            fn scope_take(scope: ScopeId) -> ScopeAnswer;
            fn scope_forget(scope: ScopeId);
            fn buffer_create(desc: &BufferDesc<'_>) -> DeviceResult<BufferId>;
            fn buffer_destroy(buffer: BufferId);
            fn texture_create(desc: &TextureDesc<'_>) -> DeviceResult<TextureId>;
            fn texture_write(texture: TextureId, write: &TextureWrite, data: &[u8]) -> DeviceResult<()>;
            fn texture_view_create(texture: TextureId, desc: &TextureViewDesc<'_>) -> DeviceResult<TextureViewId>;
            fn texture_import(slot: u32, source: &dyn Any, desc: Option<&TextureDesc<'_>>) -> DeviceResult<TextureId>;
            fn texture_view_destroy(view: TextureViewId);
            fn texture_destroy(texture: TextureId);
            fn sampler_create(desc: &SamplerDesc<'_>) -> DeviceResult<SamplerId>;
            fn sampler_destroy(sampler: SamplerId);
            fn shader_create(desc: &ShaderDesc<'_>) -> DeviceResult<ShaderId>;
            fn shader_destroy(shader: ShaderId);
            fn bind_group_layout_create(desc: &BindGroupLayoutDesc<'_>) -> DeviceResult<BindGroupLayoutId>;
            fn bind_group_layout_destroy(layout: BindGroupLayoutId);
            fn bind_group_create(desc: &BindGroupDesc<'_>) -> DeviceResult<BindGroupId>;
            fn bind_group_destroy(group: BindGroupId);
            fn render_pipeline_request(desc: &RenderPipelineDesc<'_>) -> DeviceResult<PipelineId>;
            fn render_pipeline_destroy(pipeline: PipelineId);
            fn compute_pipeline_request(desc: &ComputePipelineDesc<'_>) -> DeviceResult<ComputePipelineId>;
            fn compute_pipeline_destroy(pipeline: ComputePipelineId);
            fn encoder_begin(label: &str) -> DeviceResult<EncoderId>;
            fn render_pass(encoder: EncoderId, desc: &RenderPassDesc<'_>, commands: &[PassCommand], dynamic_offsets: &[u32]) -> DeviceResult<()>;
            fn render_pass_resolved(encoder: EncoderId, desc: &RenderPassDesc<'_>, resolve: &[TextureViewId], commands: &[PassCommand], dynamic_offsets: &[u32]) -> DeviceResult<()>;
            fn texture_copy(encoder: EncoderId, copy: &TextureCopy) -> DeviceResult<()>;
            fn compute_pass(encoder: EncoderId, desc: &ComputePassDesc<'_>, commands: &[ComputeCommand], dynamic_offsets: &[u32]) -> DeviceResult<()>;
            fn buffer_copy(encoder: EncoderId, copy: &BufferCopy) -> DeviceResult<()>;
            fn readback_request(encoder: EncoderId, desc: &ReadbackDesc) -> DeviceResult<ReadbackId>;
            fn readback_take(readback: ReadbackId, out: &mut [u8]) -> DeviceResult<usize>;
            fn readback_cancel(readback: ReadbackId);
            fn submit(encoder: EncoderId) -> DeviceResult<()>;
            fn frame_end() -> DeviceResult<()>;
            fn surface_create(target: &dyn Any) -> DeviceResult<SurfaceId>;
            fn surface_configure(surface: SurfaceId, desc: &SurfaceDesc) -> DeviceResult<()>;
            fn surface_acquire(surface: SurfaceId) -> DeviceResult<TextureViewId>;
            fn surface_destroy(surface: SurfaceId);
            fn timestamps_take(out: &mut [Timestamp]) -> usize;
        }
    }
}

/// `kinds_host`'s scene with a batch the GPU culls of five cubes, drawn through the engine's own kinds.
struct World {
    scene: Scene,
    /// The surface these frames finish on (the scene's own is the one its own `execute` presents on).
    surface: u32,
    /// The counters' buffer, once a frame of the cull made it.
    counters: Option<BufferId>,
    /// Whether the frame begun is the scene's first, which `Scene::new` began.
    begun: bool,
}

impl World {
    fn new() -> World {
        let mut scene = Scene::new();
        let batch = scene.host.batch(scene.made.first.1, scene.made.material_handle);
        let flags = batch_flags::LIVE | batch_flags::THIN | batch_flags::GPU_CULLED;
        let log_rows = scene.host.capacities.log_rows;
        common::write(&mut scene.host.core, BATCH, Batch::flags.index(), common::row(batch), flags, 1, log_rows);
        for i in 0..5 {
            scene.host.drawable(batch, cube_at([i as f32 * 1.5 - 3.0, 0.0, 4.0], 1.0));
        }
        let surface = passes::present_surface_attach(&mut scene.host.core.passes, &mut scene.device, Box::new(()));
        assert_ne!(surface, 0);
        let core = &mut scene.host.core;
        let configured =
            passes::present_surface_configure(&mut core.passes, &mut core.graph, Some(&mut scene.device), surface, 640, 360);
        assert_eq!(configured, Status::Ok);
        World {
            scene,
            surface,
            counters: None,
            begun: true,
        }
    }

    /// One frame, the GPU cull asked for or not, on a device whose kernel counts `answer` (the counters' words,
    /// slot by slot).
    fn frame(&mut self, cull: bool, answer: &[u32]) {
        if !core::mem::take(&mut self.begun) {
            self.scene.begin();
        }
        if cull {
            self.scene.host.core.frame.settings.flags |= frame_flags::GPU_CULLING;
        }
        self.scene.host.plan();
        let mut device = Counts {
            inner: &mut self.scene.device,
            counters: self.counters,
            answer,
        };
        let status = frame::execute_frame(&mut self.scene.host.core, &mut device, self.surface);
        assert_eq!(status, Status::Ok, "{:?}", self.scene.host.core.graph.error());
        if let Some(buffer) = self.scene.host.core.graph.buffer(COUNTERS) {
            self.counters = Some(buffer.id);
        }
    }

    /// (`gpu_culled_instances`, `indirect_draws`) as the host reads them after the last frame.
    fn read(&mut self) -> (u32, u32) {
        let diagnostics = common::diagnostics(&mut self.scene.host.core);
        (diagnostics.gpu_culled_instances, diagnostics.indirect_draws)
    }
}

/// The counters a kernel leaves: slot 0 tested five and left out three, slot 3 (a second view's) left out four.
fn counted() -> Vec<u32> {
    let mut words = vec![0u32; VIEWS_MOST * COUNTER_WORDS];
    words[COUNTER_TESTED] = 5;
    words[COUNTER_CULLED] = 3;
    words[COUNTER_KEPT] = 2;
    words[COUNTER_TRIANGLES] = 2 * 12;
    words[3 * COUNTER_WORDS + COUNTER_TESTED] = 4;
    words[3 * COUNTER_WORDS + COUNTER_CULLED] = 4;
    words
}

#[test]
fn the_host_reads_the_indirect_draws_of_the_frame_and_the_instances_the_kernel_left_out() {
    let mut world = World::new();
    let nothing = vec![0u32; VIEWS_MOST * COUNTER_WORDS];
    // frames the GPU does not cull: the scene's pipelines are made, and no draw is indirect
    for _ in 0..8 {
        world.frame(false, &nothing);
        assert_eq!(world.read(), (0, 0));
    }
    // the first frame it culls: the batch's one draw is indirect in the geometry pass and in the colour pass, and
    // nothing was counted yet
    world.frame(true, &nothing);
    assert_eq!(world.read(), (0, 2));
    assert!(world.counters.is_some());
    // the kernel counts from here on; the count is read back a frame or more late, every slot's summed
    let counted = counted();
    let mut read = Vec::new();
    for _ in 0..8 {
        world.frame(true, &counted);
        read.push(world.read());
    }
    assert!(read.iter().all(|&(_, indirect)| indirect == 2), "{read:?}");
    assert_eq!(read[0].0, 0, "not in the frame that counts: {read:?}");
    assert_eq!(read.last().expect("frames").0, 7, "{read:?}");
    let first = read.iter().position(|&(culled, _)| culled != 0).expect("an answer");
    assert!(read[first..].iter().all(|&(culled, _)| culled == 7), "{read:?}");

    // a frame the GPU culls nothing in: no indirect draw, and nothing left out by a kernel that did not run
    world.frame(false, &counted);
    assert_eq!(world.read(), (0, 0));
    // and back: the draws are indirect again at once, and what the kernel counted before the frame it did not run
    // in (answers still on their way then) is not what these frames leave out
    for _ in 0..4 {
        world.frame(true, &nothing);
        assert_eq!(world.read(), (0, 2));
    }
    world.frame(true, &counted);
    world.frame(true, &counted);
    world.frame(true, &counted);
    world.frame(true, &counted);
    assert_eq!(world.read(), (7, 2));
}
