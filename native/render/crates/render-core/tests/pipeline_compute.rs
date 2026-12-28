//! Compute pipelines in the pipeline manager (CM3, seam S0b), over the null device, which makes a pipeline in one
//! poll: a kernel is a key in the manager's one key space, asked of the device with its compute call, pending and
//! then ready as a render pipeline is, counted by the warm-up beside the render pipelines, taken with
//! `resolve_compute` (never `resolve`), with no fallback; a key its source has no kernel for fails; a kernel is
//! destroyed with the rest when the shader text changes, and made again. Frames are driven as `execute_frame` drives
//! the manager: `run` (in `plan`), the device's poll, the service.

use std::cell::Cell;

use render_core::gpu::{self, GpuState, Label};
use render_core::pipeline::{
    self, KeyState, PipelineSource, PipelineState, WarmProgress, NO_SLOT,
};
use render_core::{Capacities, FrameContext, Status};
use render_device::{
    CompareFunction, ComputePipelineDesc, ComputePipelineId, CullMode, DepthState, Device,
    FrontFace, PipelineId, PipelineState as Made, RenderPipelineDesc, ShaderId, TextureFormat,
    Topology,
};
use render_null::{MadeKind, NullDevice};

thread_local! {
    static NOW: Cell<u64> = const { Cell::new(0) };
}

/// The host's clock: 16 ms a read, so every frame is calm and the budget stays two.
fn clock() -> u64 {
    NOW.with(|now| {
        now.set(now.get() + 16_000);
        now.get()
    })
}

/// The first key that is a kernel: the keys below it are render pipelines.
const KERNELS: u32 = 100;
/// A kernel key the source says is one and has no pipeline for.
const MISSING: u32 = 199;

/// The render pipelines' one target: they draw depth alone.
const DEPTH: DepthState = DepthState {
    format: TextureFormat::Depth32Float,
    write: true,
    compare: CompareFunction::LessEqual,
    bias: 0,
    bias_slope_scale: 0.0,
    bias_clamp: 0.0,
};

/// A pass's pipelines: keys below [`KERNELS`] draw, the keys from it are kernels.
struct Source;

impl PipelineSource for Source {
    fn module_key(&self, key: u32) -> u64 {
        u64::from(key)
    }
    fn module_text(&self, key: u32, text: &mut String) -> bool {
        if key >= KERNELS {
            text.push_str(&format!(
                "// key {key}\n@compute @workgroup_size(64) fn kernel() {{}}\n"
            ));
        } else {
            text.push_str(&format!(
                "// key {key}\n@vertex fn vertex_all() -> @builtin(position) vec4f {{ return vec4f(0.0); }}\n"
            ));
        }
        true
    }
    fn label(&self, key: u32) -> Label<'_> {
        if key >= KERNELS {
            Label::new("test", "kernel", "key")
        } else {
            Label::new("test", "draw", "key")
        }
    }
    fn describe<R>(
        &self,
        _key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        make(&RenderPipelineDesc {
            label: "ignored",
            shader,
            vertex_entry: "vertex_all",
            fragment_entry: None,
            layouts: &[],
            vertex_buffers: &[],
            topology: Topology::TriangleList,
            cull: CullMode::Back,
            front_face: FrontFace::Ccw,
            depth: Some(DEPTH),
            color_targets: &[],
            samples: 1,
        })
    }
    fn is_compute(&self, key: u32) -> bool {
        key >= KERNELS
    }
    fn describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        (key != MISSING).then(|| {
            make(&ComputePipelineDesc {
                label: "ignored",
                shader,
                entry: "kernel",
                layouts: &[],
            })
        })
    }
}

/// The GPU context and the manager, driven a frame at a time.
struct Stages {
    gpu: GpuState,
    pipeline: PipelineState,
    frame: FrameContext,
}

impl Stages {
    fn new() -> Self {
        let mut stages = Stages {
            gpu: GpuState::default(),
            pipeline: PipelineState::default(),
            frame: FrameContext::new(clock),
        };
        let capacities = Capacities::default();
        assert_eq!(gpu::reserve(&mut stages.gpu, &capacities), Status::Ok);
        assert_eq!(
            pipeline::reserve(&mut stages.pipeline, &capacities),
            Status::Ok
        );
        stages
    }

    /// One core frame's share of the manager: `run`, the device's poll, the service. Returns the progress after it.
    fn frame(&mut self, device: &mut NullDevice) -> WarmProgress {
        pipeline::run(&mut self.pipeline, &mut self.frame);
        device.poll();
        pipeline::service(
            &mut self.pipeline,
            &mut self.gpu.context,
            &mut self.frame,
            device,
            &Source,
        )
        .expect("the device is not lost");
        pipeline::warm_progress(&self.pipeline)
    }

    fn warm(&mut self, keys: &[u32]) -> Status {
        let bytes: Vec<u8> = keys.iter().flat_map(|key| key.to_le_bytes()).collect();
        pipeline::warm_request(&mut self.pipeline, &bytes)
    }
}

fn progress(asked: u32, ready: u32, failed: u32, drained: bool) -> WarmProgress {
    WarmProgress {
        asked,
        ready,
        failed,
        drained,
    }
}

fn made(device: &NullDevice, kind: MadeKind) -> usize {
    device.log().made_of(kind).count()
}

#[test]
fn a_kernel_is_pending_then_ready_and_the_warm_up_counts_it_beside_the_render_pipelines() {
    let mut device = NullDevice::new();
    let mut stages = Stages::new();
    // one draw's pipeline and one kernel, warmed together: two keys of one warm-up
    assert_eq!(stages.warm(&[1, KERNELS]), Status::Ok);
    let kernel = stages.pipeline.pipelines.request(KERNELS, NO_SLOT);
    let draw = stages.pipeline.pipelines.request(1, NO_SLOT);
    assert_eq!(
        pipeline::warm_progress(&stages.pipeline),
        progress(2, 0, 0, false)
    );

    // frame 1: both asked of the device (the frame's budget is two), each with its own call; neither is ready
    assert_eq!(stages.frame(&mut device), progress(2, 0, 0, false));
    assert_eq!(made(&device, MadeKind::ComputePipeline), 1);
    assert_eq!(made(&device, MadeKind::Pipeline), 1);
    let record = device.log().made_of(MadeKind::ComputePipeline).next().unwrap();
    assert_eq!(record.label, "test/kernel/key");
    let id = ComputePipelineId(record.id);
    assert_eq!(device.compute_pipeline_state(id), Made::Pending);
    assert_eq!(device.compute_pipeline(id).unwrap().entry, "kernel");
    assert_eq!(
        stages.pipeline.pipelines.state(kernel),
        Some(KeyState::Compiling)
    );
    // a dispatch this frame is skipped and counted: a kernel has no fallback, and nothing waits
    assert_eq!(
        stages.pipeline.pipelines.resolve_compute(kernel),
        ComputePipelineId::NULL
    );

    // frame 2: the device made them at its poll; the kernel is the pass's to dispatch
    assert_eq!(stages.frame(&mut device), progress(2, 2, 0, false));
    assert_eq!(stages.frame.pipeline.missing, 1);
    assert_eq!(stages.frame.pipeline.skipped_draws, 1);
    assert_eq!(device.compute_pipeline_state(id), Made::Ready);
    assert_eq!(stages.pipeline.pipelines.state(kernel), Some(KeyState::Ready));
    assert_eq!(stages.pipeline.pipelines.resolve_compute(kernel), id);
    // each kind of key answers only its own call: a render pass is never handed a kernel, nor a dispatch a draw's
    assert_eq!(stages.pipeline.pipelines.resolve(kernel), PipelineId::NULL);
    assert_eq!(
        stages.pipeline.pipelines.resolve_compute(draw),
        ComputePipelineId::NULL
    );
    assert!(!stages.pipeline.pipelines.resolve(draw).is_null());

    // frame 3: nothing to start, nothing compiling: drained
    assert_eq!(stages.frame(&mut device), progress(2, 2, 0, true));
    assert_eq!(made(&device, MadeKind::ComputePipeline), 1);
    assert_eq!(*stages.pipeline.pipelines.stats(), [0, 2, 0]);
}

#[test]
fn kernels_share_the_frames_budget_with_the_render_pipelines() {
    let mut device = NullDevice::new();
    let mut stages = Stages::new();
    assert_eq!(
        stages.warm(&[1, KERNELS, 2, KERNELS + 1, KERNELS + 2]),
        Status::Ok
    );
    let seen: Vec<WarmProgress> = (0..5).map(|_| stages.frame(&mut device)).collect();
    assert_eq!(
        seen,
        [
            progress(5, 0, 0, false), // two started, of either kind
            progress(5, 2, 0, false),
            progress(5, 4, 0, false),
            progress(5, 5, 0, false),
            progress(5, 5, 0, true),
        ]
    );
    assert_eq!(made(&device, MadeKind::Pipeline), 2);
    assert_eq!(made(&device, MadeKind::ComputePipeline), 3);
}

#[test]
fn a_kernel_its_source_has_no_pipeline_for_fails_and_does_not_hold_the_drain() {
    let mut device = NullDevice::new();
    let mut stages = Stages::new();
    assert_eq!(stages.warm(&[KERNELS, MISSING]), Status::Ok);
    let missing = stages.pipeline.pipelines.request(MISSING, NO_SLOT);
    let mut last = WarmProgress::default();
    for _ in 0..6 {
        last = stages.frame(&mut device);
        if last.drained {
            break;
        }
    }
    assert_eq!(last, progress(2, 1, 1, true));
    assert_eq!(
        stages.pipeline.pipelines.state(missing),
        Some(KeyState::Failed)
    );
    assert_eq!(
        stages.pipeline.pipelines.resolve_compute(missing),
        ComputePipelineId::NULL
    );
    assert_eq!(made(&device, MadeKind::ComputePipeline), 1);
}

#[test]
fn a_kernel_is_destroyed_and_made_again_when_the_shader_text_changes() {
    let mut device = NullDevice::new();
    let mut stages = Stages::new();
    assert_eq!(stages.warm(&[KERNELS]), Status::Ok);
    let kernel = stages.pipeline.pipelines.request(KERNELS, NO_SLOT);
    for _ in 0..3 {
        stages.frame(&mut device);
    }
    let first = stages.pipeline.pipelines.resolve_compute(kernel);
    assert!(device.compute_pipeline(first).is_some());

    stages.pipeline.pipelines.remake(&mut device);
    assert!(device.compute_pipeline(first).is_none(), "destroyed");
    assert_eq!(
        stages.pipeline.pipelines.resolve_compute(kernel),
        ComputePipelineId::NULL
    );
    for _ in 0..3 {
        stages.frame(&mut device);
    }
    let second = stages.pipeline.pipelines.resolve_compute(kernel);
    assert!(!second.is_null() && second != first);
    assert_eq!(device.compute_pipeline_state(second), Made::Ready);
    assert_eq!(made(&device, MadeKind::ComputePipeline), 2);
}
