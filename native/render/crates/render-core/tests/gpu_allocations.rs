//! The GPU context allocates nothing once warm (task C3): `run` in `plan`, and a frame's asks in `execute` that the
//! pools and the cache answer from what the frame before freed or made. The test binary counts its own thread's
//! allocations with its own global allocator, as `plan_allocates_nothing.rs` does. One test in the file.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use render_core::gpu::{self, BindEntry, GpuState, Label, TextureSpec};
use render_core::{Capacities, FrameContext};
use render_device::{
    buffer_usage, shader_stage, texture_usage, BindGroupLayoutDesc, BindGroupLayoutEntry,
    BindingResource, BindingType, Device, TextureFormat, TextureSampleType, TextureViewDimension,
};
use render_null::NullDevice;

thread_local! {
    static ALLOCATIONS: Cell<u64> = const { Cell::new(0) };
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
    0
}

#[test]
fn a_warm_frame_allocates_nothing() {
    let mut device = NullDevice::new();
    let layout = device
        .bind_group_layout_create(&BindGroupLayoutDesc {
            label: "test/bind/layout",
            entries: &[
                BindGroupLayoutEntry {
                    binding: 0,
                    visibility: shader_stage::VERTEX,
                    ty: BindingType::UniformBuffer {
                        dynamic_offset: false,
                        min_size: 0,
                    },
                },
                BindGroupLayoutEntry {
                    binding: 1,
                    visibility: shader_stage::FRAGMENT,
                    ty: BindingType::Texture {
                        sample: TextureSampleType::Depth,
                        dimension: TextureViewDimension::D2Array,
                        multisampled: false,
                    },
                },
            ],
        })
        .unwrap();
    let mut state = GpuState::default();
    let mut frame = FrameContext::new(clock);
    assert!(gpu::reserve(&mut state, &Capacities::default()).is_ok());
    let spec = TextureSpec {
        width: 512,
        height: 512,
        depth_or_layers: 4,
        format: TextureFormat::Depth32Float,
        usage: texture_usage::RENDER_ATTACHMENT | texture_usage::TEXTURE_BINDING,
        ..TextureSpec::default()
    };

    // One frame: `plan`'s run, then `execute`'s asks, gives and collect.
    let mut one_frame = |device: &mut NullDevice| {
        gpu::run(&mut state, &mut frame);
        let cx = &mut state.context;
        let mut buffers = [None; 8];
        for (i, slot) in buffers.iter_mut().enumerate() {
            *slot = Some(
                cx.buffer(
                    device,
                    Label::new("test", "instances", "main"),
                    256 << (i % 4),
                    buffer_usage::UNIFORM | buffer_usage::COPY_DST,
                )
                .unwrap(),
            );
        }
        let texture = cx
            .texture(device, Label::new("cascades", "shadow", "atlas"), &spec)
            .unwrap();
        for buffer in buffers.iter().flatten() {
            cx.bind_group(
                device,
                Label::new("test", "draw", "main"),
                layout,
                &[
                    BindEntry {
                        binding: 0,
                        resource: BindingResource::Buffer {
                            buffer: buffer.id,
                            offset: 0,
                            size: 0,
                        },
                        generation: buffer.generation,
                    },
                    BindEntry {
                        binding: 1,
                        resource: BindingResource::TextureView(texture.view),
                        generation: texture.generation,
                    },
                ],
            )
            .unwrap();
        }
        for buffer in buffers.into_iter().flatten() {
            assert!(cx.buffer_release(buffer));
        }
        assert!(cx.texture_release(texture));
        cx.collect(device, 4);
    };

    // The first frame makes what a frame asks for; from the second on, the pools hand back what the frame before
    // freed and the cache answers its groups.
    for _ in 0..3 {
        one_frame(&mut device);
    }
    let warm = allocations(|| {
        for _ in 0..50 {
            one_frame(&mut device);
        }
    });
    assert_eq!(warm, 0, "allocations in 50 warm frames");
    assert_eq!(frame.gpu.made, 0);
    assert_eq!(frame.gpu.bind_groups, 8);
}
