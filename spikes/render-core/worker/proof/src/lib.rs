//! The worker proof's module (see ../../README.md): the render core's frame on a surface of its own, in a worker.
//!
//! What is the product's and what is the proof's:
//! - **The product's:** the core ([`render_core::Core`]) and its frame ([`frame::frame_begin`], [`frame::plan`],
//!   [`frame::execute`]); the device interface ([`render_device::Device`]) with its surface calls; the wgpu backend
//!   ([`render_wgpu::web::attach`] with a canvas). Nothing here calls wgpu or WebGPU itself.
//! - **The proof's:** this composition root (the product's is `render-wasm`, which has no export that configures a
//!   surface or draws to one yet), and one pass with an adjustable GPU load (`load.wgsl`), drawn where the core's own
//!   passes will be. The core's passes are task P7b's, so [`frame::execute`] draws nothing of its own here; it polls
//!   the device and ends its frame, which is what presents.
//!
//! One frame is [`frame`], and it is one task of the worker: the surface's texture is acquired, drawn into,
//! submitted and presented inside that one call (a browser takes a canvas's texture back when the task ends).
//!
//! **Where part B's packets go:** before `frame::frame_begin` in [`frame`], marked there.

use std::cell::RefCell;

use render_core::{frame, Capacities, Core, FrameSettings, Status};
use render_device::{
    buffer_usage, shader_stage, BindGroupDesc, BindGroupEntry, BindGroupId, BindGroupLayoutDesc,
    BindGroupLayoutEntry, BindingResource, BindingType, BufferDesc, BufferId, ColorAttachment,
    ColorLoad, ColorTarget, CullMode, Device, DeviceError, FrontFace, PassCommand, PipelineId,
    PipelineState, PresentMode, RenderPassDesc, RenderPipelineDesc, ShaderDesc, SurfaceDesc,
    SurfaceId, TextureFormat, Topology,
};
use render_wgpu::WgpuDevice;
use wasm_bindgen::prelude::*;

/// The picture and the load.
const SHADER: &str = include_str!("load.wgsl");
/// The bytes of the shader's `Frame` uniform.
const UNIFORM_BYTES: usize = 32;
/// The most draws a frame's pass holds.
const MAX_DRAWS: u32 = 4096;

/// What [`frame`] answers.
const PRESENTED: u32 = 0;
/// The surface had no texture this frame; nothing was drawn.
const SKIPPED: u32 = 1;
/// The surface was outdated or lost and was configured again; nothing was drawn.
const RECONFIGURED: u32 = 2;

#[wasm_bindgen]
extern "C" {
    /// `performance.now()`: milliseconds, in a worker as on a page.
    #[wasm_bindgen(js_namespace = performance, js_name = now)]
    fn performance_now() -> f64;
}

/// The core's clock, as `render-wasm` gives it: microseconds.
fn clock_micros() -> u64 {
    (performance_now() * 1000.0) as u64
}

struct Proof {
    core: Core,
    device: WgpuDevice,
    surface: SurfaceId,
    format: TextureFormat,
    /// What the surface was last configured with; `None` until [`configure`].
    desc: Option<SurfaceDesc>,
    uniforms: BufferId,
    group: BindGroupId,
    pipeline: PipelineId,
    /// The core's frame number.
    number: u32,
    /// The pass's commands, kept so a frame allocates nothing for them.
    commands: Vec<PassCommand>,
}

thread_local! {
    static PROOF: RefCell<Option<Proof>> = const { RefCell::new(None) };
}

fn refused(step: &str, error: DeviceError) -> JsValue {
    JsValue::from_str(&format!("{step}: the device refused with {error:?}"))
}

fn with<R>(body: impl FnOnce(&mut Proof) -> Result<R, JsValue>) -> Result<R, JsValue> {
    PROOF.with(|cell| match cell.borrow_mut().as_mut() {
        Some(proof) => body(proof),
        None => Err(JsValue::from_str("no device is attached")),
    })
}

/// WebGPU's name of a surface format.
fn name_of(format: TextureFormat) -> &'static str {
    match format {
        TextureFormat::Bgra8Unorm => "bgra8unorm",
        TextureFormat::Rgba8Unorm => "rgba8unorm",
        TextureFormat::Rgba16Float => "rgba16float",
        _ => "another",
    }
}

/// The layout version this module was built against (seam S1: the proof pins it). The page records it.
#[wasm_bindgen]
pub fn abi_version() -> u32 {
    render_abi::ABI_VERSION
}

/// The shader's text, for the page's own check of the load's GPU time (a timestamp query on the same shader).
#[wasm_bindgen]
pub fn shader_wgsl() -> String {
    SHADER.to_owned()
}

/// Makes the core, takes the worker's `GPUDevice` and its queue, makes the device's surface on `canvas` (an
/// `OffscreenCanvas`), and asks for the picture's pipeline in the surface's format. Answers that format's WebGPU
/// name. The pipeline is made asynchronously: poll [`pipeline_state`].
#[wasm_bindgen]
pub async fn attach(device: JsValue, queue: JsValue, canvas: JsValue) -> Result<String, JsValue> {
    let core = Core::new(&[], clock_micros)
        .map_err(|status| JsValue::from_str(&format!("core_init: {status:?}")))?;
    let mut device = render_wgpu::web::attach(device, queue, canvas)
        .await
        .map_err(|error| refused("attach", error))?;
    let surface = device
        .attached_surface()
        .ok_or_else(|| JsValue::from_str("attach: the device has no surface"))?;
    let format = device
        .surface_format(surface)
        .map_err(|error| refused("surface_format", error))?;

    let uniforms = device
        .buffer_create(&BufferDesc {
            label: "worker-proof/frame",
            size: UNIFORM_BYTES as u64,
            usage: buffer_usage::UNIFORM | buffer_usage::COPY_DST,
        })
        .map_err(|error| refused("buffer_create", error))?;
    let layout = device
        .bind_group_layout_create(&BindGroupLayoutDesc {
            label: "worker-proof/frame",
            entries: &[BindGroupLayoutEntry {
                binding: 0,
                visibility: shader_stage::FRAGMENT,
                ty: BindingType::UniformBuffer {
                    dynamic_offset: false,
                    min_size: UNIFORM_BYTES as u64,
                },
            }],
        })
        .map_err(|error| refused("bind_group_layout_create", error))?;
    let group = device
        .bind_group_create(&BindGroupDesc {
            label: "worker-proof/frame",
            layout,
            entries: &[BindGroupEntry {
                binding: 0,
                resource: BindingResource::Buffer {
                    buffer: uniforms,
                    offset: 0,
                    size: 0,
                },
            }],
        })
        .map_err(|error| refused("bind_group_create", error))?;
    let shader = device
        .shader_create(&ShaderDesc {
            label: "worker-proof/load",
            wgsl: SHADER,
        })
        .map_err(|error| refused("shader_create", error))?;
    let pipeline = device
        .render_pipeline_request(&RenderPipelineDesc {
            label: "worker-proof/load",
            shader,
            vertex_entry: "vertex",
            fragment_entry: Some("fragment"),
            layouts: &[layout],
            vertex_buffers: &[],
            topology: Topology::TriangleList,
            cull: CullMode::None,
            front_face: FrontFace::Ccw,
            depth: None,
            color_targets: &[ColorTarget {
                format,
                blend: None,
                write_mask: 0xf,
            }],
            samples: 1,
        })
        .map_err(|error| refused("render_pipeline_request", error))?;

    PROOF.with(|cell| {
        *cell.borrow_mut() = Some(Proof {
            core,
            device,
            surface,
            format,
            desc: None,
            uniforms,
            group,
            pipeline,
            number: 0,
            commands: Vec::new(),
        });
    });
    Ok(name_of(format).to_owned())
}

/// Configures the surface for frames of `width` x `height` pixels: once before the first frame, and again at every
/// resize. The canvas takes that size.
#[wasm_bindgen]
pub fn configure(width: u32, height: u32) -> Result<(), JsValue> {
    with(|proof| {
        let desc = SurfaceDesc {
            width,
            height,
            format: proof.format,
            present_mode: PresentMode::Fifo,
        };
        proof
            .device
            .surface_configure(proof.surface, &desc)
            .map_err(|error| refused("surface_configure", error))?;
        proof.desc = Some(desc);
        Ok(())
    })
}

/// Moves the device's asynchronous work along and says where the pipeline is: 0 pending, 1 ready, 2 failed.
#[wasm_bindgen]
pub fn pipeline_state() -> Result<u32, JsValue> {
    with(|proof| {
        proof.device.poll();
        Ok(match proof.device.render_pipeline_state(proof.pipeline) {
            PipelineState::Pending => 0,
            PipelineState::Ready => 1,
            PipelineState::Failed => 2,
        })
    })
}

/// What the browser said when the pipeline failed.
#[wasm_bindgen]
pub fn pipeline_error() -> Option<String> {
    PROOF.with(|cell| {
        let proof = cell.borrow();
        let proof = proof.as_ref()?;
        proof
            .device
            .pipeline_error(proof.pipeline)
            .map(str::to_owned)
    })
}

/// One frame of the core, presented on the surface: 0 presented, 1 skipped (the surface had no texture), 2 the
/// surface was configured again (nothing drawn; the next frame draws).
///
/// `stamp` is the id of the frame the page asked for, drawn into the picture's corner. The load is `draws` draws of
/// the whole target, each fragment running `iterations` steps. `seconds` moves the picture's bar.
#[wasm_bindgen]
pub fn frame(stamp: u32, draws: u32, iterations: u32, seconds: f64) -> Result<u32, JsValue> {
    with(|proof| {
        let desc = proof
            .desc
            .ok_or_else(|| JsValue::from_str("frame: configure was not called"))?;

        // --- The core's frame begins. Part B: the worker applies the page's packet to the core's tables here,
        // --- before `frame_begin` reads their logs (`packet_apply`; api-and-models.md section 3.7).
        proof.number = proof.number.wrapping_add(1);
        let settings = FrameSettings {
            frame: proof.number,
            time: seconds,
            ..FrameSettings::default()
        };
        let begun = frame::frame_begin(&mut proof.core, &Capacities::default(), &settings);
        if !begun.is_ok() {
            return Err(JsValue::from_str(&format!("frame_begin: {begun:?}")));
        }
        frame::plan(&mut proof.core);

        // --- The proof's pass, where the core's own passes will be.
        let view = match proof.device.surface_acquire(proof.surface) {
            Ok(view) => view,
            Err(DeviceError::NoFrame) => {
                frame::execute(&mut proof.core, &mut proof.device);
                return Ok(SKIPPED);
            }
            Err(DeviceError::SurfaceOutdated | DeviceError::SurfaceLost) => {
                frame::execute(&mut proof.core, &mut proof.device);
                proof
                    .device
                    .surface_configure(proof.surface, &desc)
                    .map_err(|error| refused("surface_configure", error))?;
                return Ok(RECONFIGURED);
            }
            Err(error) => return Err(refused("surface_acquire", error)),
        };

        let mut uniforms = [0u8; UNIFORM_BYTES];
        uniforms[0..4].copy_from_slice(&stamp.to_le_bytes());
        uniforms[4..8].copy_from_slice(&iterations.to_le_bytes());
        uniforms[8..12].copy_from_slice(&(desc.width as f32).to_le_bytes());
        uniforms[12..16].copy_from_slice(&(desc.height as f32).to_le_bytes());
        uniforms[16..20].copy_from_slice(&((seconds % 4096.0) as f32).to_le_bytes());
        proof
            .device
            .buffer_write(proof.uniforms, 0, &uniforms)
            .map_err(|error| refused("buffer_write", error))?;

        proof.commands.clear();
        proof
            .commands
            .push(PassCommand::SetPipeline(proof.pipeline));
        proof.commands.push(PassCommand::SetBindGroup {
            index: 0,
            group: proof.group,
            offset_first: 0,
            offset_count: 0,
        });
        for _ in 0..draws.clamp(1, MAX_DRAWS) {
            proof.commands.push(PassCommand::Draw {
                first_vertex: 0,
                vertex_count: 3,
                first_instance: 0,
                instance_count: 1,
            });
        }
        let encoder = proof
            .device
            .encoder_begin("worker-proof/frame")
            .map_err(|error| refused("encoder_begin", error))?;
        proof
            .device
            .render_pass(
                encoder,
                &RenderPassDesc {
                    label: "worker-proof/load",
                    color: &[ColorAttachment {
                        view,
                        load: ColorLoad::Clear([0.0, 0.0, 0.0, 1.0]),
                        store: true,
                    }],
                    depth: None,
                    timestamp: None,
                },
                &proof.commands,
                &[],
            )
            .map_err(|error| refused("render_pass", error))?;
        proof
            .device
            .submit(encoder)
            .map_err(|error| refused("submit", error))?;

        // --- The core's frame ends: `execute` polls the device, draws the core's passes (none yet: `NotImplemented`
        // --- is the stub's answer) and ends the device's frame, which presents the surface.
        match frame::execute(&mut proof.core, &mut proof.device) {
            Status::Ok | Status::NotImplemented => Ok(PRESENTED),
            status => Err(JsValue::from_str(&format!("execute: {status:?}"))),
        }
    })
}
