//! The pipeline manager allocates nothing once its keys are made (task C4a): `run` in `plan`, `request` of a key it
//! holds or has room for, `resolve` per draw and `service` in `execute`. The test binary counts its own thread's
//! allocations with its own global allocator, as `gpu_allocations.rs` does. One test in the file.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use render_core::gpu::{self, GpuState, Label};
use render_core::pipeline::{self, PipelineSource, PipelineState, NO_SLOT};
use render_core::{Capacities, FrameContext, Status};
use render_device::{
    CompareFunction, CullMode, DepthState, Device, FrontFace, RenderPipelineDesc, ShaderId,
    TextureFormat, Topology,
};
use render_null::NullDevice;

thread_local! {
    static ALLOCATIONS: Cell<u64> = const { Cell::new(0) };
    static NOW: Cell<u64> = const { Cell::new(0) };
}

struct Counting;

fn count() {
    let _ = ALLOCATIONS.try_with(|n| n.set(n.get() + 1));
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

fn allocations(body: impl FnOnce()) -> u64 {
    let before = ALLOCATIONS.with(Cell::get);
    body();
    ALLOCATIONS.with(Cell::get) - before
}

fn clock() -> u64 {
    NOW.with(Cell::get)
}

/// The pipelines' one target: they draw depth alone.
const DEPTH: DepthState = DepthState {
    format: TextureFormat::Depth32Float,
    write: true,
    compare: CompareFunction::LessEqual,
    bias: 0,
    bias_slope_scale: 0.0,
    bias_clamp: 0.0,
};

struct Source;

impl PipelineSource for Source {
    fn module_key(&self, key: u32) -> u64 {
        u64::from(key % 4)
    }
    fn module_text(&self, key: u32, text: &mut String) -> bool {
        text.push_str(
            "@vertex fn vertex_all() -> @builtin(position) vec4f { return vec4f(0.0); }\n// ",
        );
        text.push(char::from(b'a' + (key % 4) as u8));
        text.push('\n');
        true
    }
    fn label(&self, _key: u32) -> Label<'_> {
        Label::new("test", "warm", "keys")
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
}

#[test]
fn a_warm_frame_allocates_nothing() {
    let mut device = NullDevice::new();
    let mut gpu = GpuState::default();
    let mut state = PipelineState::default();
    let mut frame = FrameContext::new(clock);
    let capacities = Capacities::default();
    assert_eq!(gpu::reserve(&mut gpu, &capacities), Status::Ok);
    assert_eq!(pipeline::reserve(&mut state, &capacities), Status::Ok);

    let fallback = state.pipelines.request(0, NO_SLOT);
    let slots: Vec<u32> = (1..64)
        .map(|key| state.pipelines.request(key, fallback))
        .collect();
    let mut one_frame =
        |state: &mut PipelineState, gpu: &mut GpuState, frame: &mut FrameContext| {
            NOW.with(|now| now.set(now.get() + 16_000));
            gpu::run(gpu, frame);
            pipeline::run(state, frame);
            device.poll();
            pipeline::service(state, &mut gpu.context, frame, &mut device, &Source).unwrap();
            for &slot in &slots {
                let _ = state.pipelines.resolve(slot);
            }
        };
    // warm: every key made and ready
    for _ in 0..64 {
        one_frame(&mut state, &mut gpu, &mut frame);
    }
    assert_eq!(state.pipelines.stats(), &[0, 64, 0]);

    let warm = allocations(|| {
        for _ in 0..50 {
            one_frame(&mut state, &mut gpu, &mut frame);
            // asked again by a pass's plan: its slot, nothing made
            assert_eq!(state.pipelines.request(5, fallback), slots[4]);
        }
    });
    assert_eq!(warm, 0, "50 warm frames allocated {warm} times");

    let asked = allocations(|| {
        let slot = state.pipelines.request(1_000, fallback);
        assert_ne!(slot, NO_SLOT);
    });
    assert_eq!(asked, 0, "a new key within the room allocates nothing");

    // the warm-up (C4b): a request within the room, and its progress read every frame
    let keys: Vec<u8> = (2_000u32..2_010).flat_map(|k| k.to_le_bytes()).collect();
    let warmed = allocations(|| {
        assert_eq!(pipeline::warm_request(&mut state, &keys), Status::Ok);
        for _ in 0..3 {
            NOW.with(|now| now.set(now.get() + 16_000));
            pipeline::run(&mut state, &mut frame);
            let _ = pipeline::warm_progress(&state);
        }
    });
    assert_eq!(
        warmed, 0,
        "the warm-up's request and progress allocated {warmed} times"
    );
}
