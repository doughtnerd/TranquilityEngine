//! A steady run stays flat (the wave's Rust review, task C24): thousands of frames that acquire, draw into and present
//! a surface, with a timed pass each, leave the device holding no more memory than after the first few, once each
//! frame's log is taken (task F10 drains it through `draw_log`). Measured with a counting allocator, through the
//! device's own interface; and a view of a frame that is over is still refused at the end.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicIsize, Ordering};

use render_device::{
    ColorAttachment, ColorLoad, ColorTarget, CullMode, Device, DeviceError, FrontFace,
    PassCommand, PresentMode, RenderPassDesc, RenderPipelineDesc, ShaderDesc, SurfaceDesc,
    Timestamp, Topology,
};
use render_null::NullDevice;

/// Bytes allocated and not freed, over the whole test binary (it has this one test, so nothing else allocates).
struct Counting;

static HELD: AtomicIsize = AtomicIsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        HELD.fetch_add(layout.size() as isize, Ordering::Relaxed);
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        HELD.fetch_sub(layout.size() as isize, Ordering::Relaxed);
        unsafe { System.dealloc(ptr, layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        HELD.fetch_add(new_size as isize - layout.size() as isize, Ordering::Relaxed);
        unsafe { System.realloc(ptr, layout, new_size) }
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

#[test]
fn thousands_of_presented_frames_hold_no_more_than_the_first() {
    let mut device = NullDevice::new();
    let surface = device.surface_create(&()).unwrap();
    let format = device.surface_format(surface).unwrap();
    device
        .surface_configure(
            surface,
            &SurfaceDesc {
                width: 640,
                height: 480,
                format,
                present_mode: PresentMode::Fifo,
            },
        )
        .unwrap();
    let shader = device
        .shader_create(&ShaderDesc {
            label: "present",
            wgsl: "// present",
        })
        .unwrap();
    let pipeline = device
        .render_pipeline_request(&RenderPipelineDesc {
            label: "present",
            shader,
            vertex_entry: "vs",
            fragment_entry: Some("fs"),
            layouts: &[],
            vertex_buffers: &[],
            topology: Topology::TriangleList,
            cull: CullMode::None,
            front_face: FrontFace::Cw,
            depth: None,
            color_targets: &[ColorTarget {
                format,
                blend: None,
                write_mask: 0xf,
            }],
            samples: 1,
        })
        .unwrap();
    let commands = [
        PassCommand::SetPipeline(pipeline),
        PassCommand::Draw {
            first_vertex: 0,
            vertex_count: 3,
            first_instance: 0,
            instance_count: 1,
        },
    ];
    let mut timings = [Timestamp::default(); 8];
    let mut first_view = None;
    let mut frame = |device: &mut NullDevice| {
        device.poll();
        device.timestamps_take(&mut timings);
        let view = device.surface_acquire(surface).unwrap();
        first_view.get_or_insert(view);
        let encoder = device.encoder_begin("frame").unwrap();
        let attachments = [ColorAttachment {
            view,
            load: ColorLoad::Clear([0.0; 4]),
            store: true,
        }];
        device
            .render_pass(
                encoder,
                &RenderPassDesc {
                    label: "present",
                    color: &attachments,
                    depth: None,
                    timestamp: Some(4),
                },
                &commands,
                &[],
            )
            .unwrap();
        device.submit(encoder).unwrap();
        device.frame_end().unwrap();
        drop(device.take_log());
    };

    for _ in 0..64 {
        frame(&mut device);
    }
    let settled = HELD.load(Ordering::Relaxed);
    for _ in 0..4000 {
        frame(&mut device);
    }
    let after = HELD.load(Ordering::Relaxed);
    assert!(
        after <= settled,
        "the device grew by {} bytes over 4000 frames",
        after - settled
    );

    // A view of a frame long over is refused all the same.
    let view = first_view.unwrap();
    let encoder = device.encoder_begin("late").unwrap();
    let attachments = [ColorAttachment {
        view,
        load: ColorLoad::Load,
        store: true,
    }];
    let late = RenderPassDesc {
        label: "late",
        color: &attachments,
        depth: None,
        timestamp: None,
    };
    assert_eq!(
        device.render_pass(encoder, &late, &commands, &[]),
        Err(DeviceError::BadHandle)
    );
}
