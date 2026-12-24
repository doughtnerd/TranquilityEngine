//! The seam proof's module (see ../../README.md): one clear and one triangle into a texture the page made on the
//! shared GPU device, drawn through the render core's device interface ([`render_device::Device`]) on its wgpu
//! backend ([`render_wgpu::web::attach`]). Nothing here calls wgpu or WebGPU itself: every GPU call goes through the
//! trait the core's passes will use.
//!
//! A throwaway: the product module gets its own draws with `execute_seam` (task P7b).

use std::cell::RefCell;

mod g2;

use render_device::{
    ColorAttachment, ColorLoad, ColorTarget, CompareFunction, CullMode, DepthAttachment, DepthLoad,
    DepthState, Device, FrontFace, PassCommand, PipelineId, PipelineState, RenderPassDesc,
    RenderPipelineDesc, ShaderDesc, TextureFormat, TextureViewDesc, TextureViewId, Topology,
};
use render_wgpu::WgpuDevice;
use wasm_bindgen::prelude::*;

/// The import slot the proof's texture goes into.
const SLOT: u32 = 0;

/// A triangle that holds the centre of the target and none of its corners, whichever way up the target is read.
const SHADER: &str = "
@vertex
fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    var corners = array<vec2f, 3>(vec2f(0.0, 0.6), vec2f(-0.6, -0.6), vec2f(0.6, -0.6));
    return vec4f(corners[index], 0.0, 1.0);
}

@fragment
fn fragment() -> @location(0) vec4f {
    return vec4f(1.0, 0.6, 0.0, 1.0);
}
";

struct Proof {
    device: WgpuDevice,
    view: Option<TextureViewId>,
    pipeline: Option<PipelineId>,
}

thread_local! {
    static PROOF: RefCell<Option<Proof>> = const { RefCell::new(None) };
}

fn refused(step: &str, error: render_device::DeviceError) -> JsValue {
    JsValue::from_str(&format!("{step}: the device refused with {error:?}"))
}

fn with<R>(body: impl FnOnce(&mut Proof) -> Result<R, JsValue>) -> Result<R, JsValue> {
    PROOF.with(|cell| match cell.borrow_mut().as_mut() {
        Some(proof) => body(proof),
        None => Err(JsValue::from_str("no device is attached")),
    })
}

/// Takes the page's `GPUDevice` and its queue, as `device_attach_web` does.
#[wasm_bindgen]
pub async fn attach(device: JsValue, queue: JsValue) -> Result<(), JsValue> {
    let device = render_wgpu::web::attach(device, queue, JsValue::UNDEFINED)
        .await
        .map_err(|error| refused("attach", error))?;
    PROOF.with(|cell| {
        *cell.borrow_mut() = Some(Proof {
            device,
            view: None,
            pipeline: None,
        });
    });
    Ok(())
}

/// Imports `texture` (a `GPUTexture` of the attached device) with no descriptor, so the backend reads what it is from
/// the texture, and makes the view the proof draws into.
#[wasm_bindgen]
pub fn import_texture(texture: JsValue) -> Result<(), JsValue> {
    with(|proof| {
        let id = proof
            .device
            .texture_import(SLOT, &texture, None)
            .map_err(|error| refused("texture_import", error))?;
        if proof.device.texture_imported(SLOT) != Some(id) {
            return Err(JsValue::from_str(
                "texture_import: the slot does not hold the texture",
            ));
        }
        let view = proof
            .device
            .texture_view_create(id, &TextureViewDesc::layer("seam-proof/target", 0))
            .map_err(|error| refused("texture_view_create", error))?;
        proof.view = Some(view);
        Ok(())
    })
}

/// Asks for the triangle's pipeline, for an `rgba8unorm` target. It is made asynchronously: poll `pipeline_state`.
#[wasm_bindgen]
pub fn prepare() -> Result<(), JsValue> {
    with(|proof| {
        let shader = proof
            .device
            .shader_create(&ShaderDesc {
                label: "seam-proof/triangle",
                wgsl: SHADER,
            })
            .map_err(|error| refused("shader_create", error))?;
        let pipeline = proof
            .device
            .render_pipeline_request(&RenderPipelineDesc {
                label: "seam-proof/triangle",
                shader,
                vertex_entry: "vertex",
                fragment_entry: Some("fragment"),
                layouts: &[],
                vertex_buffers: &[],
                topology: Topology::TriangleList,
                cull: CullMode::None,
                front_face: FrontFace::Ccw,
                depth: None,
                color_targets: &[ColorTarget {
                    format: TextureFormat::Rgba8Unorm,
                    blend: None,
                    write_mask: 0xf,
                }],
                samples: 1,
            })
            .map_err(|error| refused("render_pipeline_request", error))?;
        proof.pipeline = Some(pipeline);
        Ok(())
    })
}

/// Moves the device's asynchronous work along and says where the pipeline is: 0 pending, 1 ready, 2 failed.
#[wasm_bindgen]
pub fn pipeline_state() -> Result<u32, JsValue> {
    with(|proof| {
        proof.device.poll();
        let pipeline = proof
            .pipeline
            .ok_or_else(|| JsValue::from_str("prepare was not called"))?;
        Ok(match proof.device.render_pipeline_state(pipeline) {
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
            .pipeline_error(proof.pipeline?)
            .map(str::to_owned)
    })
}

/// One pass into the imported texture, submitted before this returns: a clear to `(r, g, b, 1)`, and the triangle
/// when `triangle` is set.
#[wasm_bindgen]
pub fn draw(r: f64, g: f64, b: f64, triangle: bool) -> Result<(), JsValue> {
    with(|proof| {
        let view = proof
            .view
            .ok_or_else(|| JsValue::from_str("import_texture was not called"))?;
        let pipeline = proof
            .pipeline
            .ok_or_else(|| JsValue::from_str("prepare was not called"))?;
        let commands = [
            PassCommand::SetPipeline(pipeline),
            PassCommand::Draw {
                first_vertex: 0,
                vertex_count: 3,
                first_instance: 0,
                instance_count: 1,
            },
        ];
        let encoder = proof
            .device
            .encoder_begin("seam-proof/frame")
            .map_err(|error| refused("encoder_begin", error))?;
        proof
            .device
            .render_pass(
                encoder,
                &RenderPassDesc {
                    label: "seam-proof/target",
                    color: &[ColorAttachment {
                        view,
                        load: ColorLoad::Clear([r, g, b, 1.0]),
                        store: true,
                    }],
                    depth: None,
                    timestamp: None,
                },
                if triangle { &commands } else { &[] },
                &[],
            )
            .map_err(|error| refused("render_pass", error))?;
        proof
            .device
            .submit(encoder)
            .map_err(|error| refused("submit", error))?;
        proof
            .device
            .frame_end()
            .map_err(|error| refused("frame_end", error))
    })
}

// ---------------------------------------------------------------------------------------------------------------------
// G1 (task P7b): a depth pattern in one layer of Babylon's own cascade map.

/// The import slot the cascade map goes into.
const MAP_SLOT: u32 = 1;

/// The pattern's cell, in texels; the page works out the same cells (`main.ts`, `patternDark`).
const PATTERN_CELL: u32 = 32;

/// A full-target triangle whose fragments keep only the dark cells and write depth 0 there: nearer the light than
/// anything, so whatever samples the layer under a dark cell is in shadow. Other texels are left as they were.
const PATTERN_SHADER: &str = "
@vertex
fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    var corners = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
    return vec4f(corners[index], 0.5, 1.0);
}

@fragment
fn fragment(@builtin(position) at: vec4f) -> @builtin(frag_depth) f32 {
    let cell = vec2u(at.xy) / vec2u(32u, 32u);
    if ((cell.x + 2u * cell.y) % 3u != 0u) {
        discard;
    }
    return 0.0;
}
";

struct Pattern {
    view: TextureViewId,
    pipeline: PipelineId,
}

thread_local! {
    static PATTERN: RefCell<Option<Pattern>> = const { RefCell::new(None) };
}

/// The pattern's cell size in texels.
#[wasm_bindgen]
pub fn g1_cell() -> u32 {
    PATTERN_CELL
}

/// Imports `texture` (Babylon's cascade map: a `depth32float` array) and asks for the pattern's pipeline, which
/// draws into `layer` of it. The pipeline is made asynchronously: poll `g1_state`.
#[wasm_bindgen]
pub fn g1_prepare(texture: JsValue, layer: u32) -> Result<(), JsValue> {
    with(|proof| {
        let device = &mut proof.device;
        let id = device
            .texture_import(MAP_SLOT, &texture, None)
            .map_err(|error| refused("texture_import (cascade map)", error))?;
        let view = device
            .texture_view_create(id, &TextureViewDesc::layer("seam-proof/cascade", layer))
            .map_err(|error| refused("texture_view_create (cascade layer)", error))?;
        let shader = device
            .shader_create(&ShaderDesc {
                label: "seam-proof/pattern",
                wgsl: PATTERN_SHADER,
            })
            .map_err(|error| refused("shader_create (pattern)", error))?;
        let pipeline = device
            .render_pipeline_request(&RenderPipelineDesc {
                label: "seam-proof/pattern",
                shader,
                vertex_entry: "vertex",
                fragment_entry: Some("fragment"),
                layouts: &[],
                vertex_buffers: &[],
                topology: Topology::TriangleList,
                cull: CullMode::None,
                front_face: FrontFace::Ccw,
                depth: Some(DepthState {
                    format: TextureFormat::Depth32Float,
                    write: true,
                    compare: CompareFunction::Always,
                    bias: 0,
                    bias_slope_scale: 0.0,
                    bias_clamp: 0.0,
                }),
                color_targets: &[],
                samples: 1,
            })
            .map_err(|error| refused("render_pipeline_request (pattern)", error))?;
        PATTERN.with(|cell| *cell.borrow_mut() = Some(Pattern { view, pipeline }));
        Ok(())
    })
}

/// Moves the device's asynchronous work along and says where the pattern's pipeline is: 0 pending, 1 ready,
/// 2 failed (`g1_error` says why).
#[wasm_bindgen]
pub fn g1_state() -> Result<u32, JsValue> {
    with(|proof| {
        proof.device.poll();
        let pipeline = PATTERN
            .with(|cell| cell.borrow().as_ref().map(|pattern| pattern.pipeline))
            .ok_or_else(|| JsValue::from_str("g1_prepare was not called"))?;
        Ok(match proof.device.render_pipeline_state(pipeline) {
            PipelineState::Pending => 0,
            PipelineState::Ready => 1,
            PipelineState::Failed => 2,
        })
    })
}

/// What the browser said when the pattern's pipeline failed.
#[wasm_bindgen]
pub fn g1_error() -> Option<String> {
    let pipeline = PATTERN.with(|cell| cell.borrow().as_ref().map(|pattern| pattern.pipeline))?;
    PROOF.with(|cell| {
        cell.borrow()
            .as_ref()?
            .device
            .pipeline_error(pipeline)
            .map(str::to_owned)
    })
}

/// One depth-only pass into the layer, submitted before this returns: what the layer holds is loaded, and the
/// pattern's dark cells are written over it.
#[wasm_bindgen]
pub fn g1_draw() -> Result<(), JsValue> {
    with(|proof| {
        let pattern = PATTERN
            .with(|cell| {
                cell.borrow()
                    .as_ref()
                    .map(|pattern| (pattern.view, pattern.pipeline))
            })
            .ok_or_else(|| JsValue::from_str("g1_prepare was not called"))?;
        let commands = [
            PassCommand::SetPipeline(pattern.1),
            PassCommand::Draw {
                first_vertex: 0,
                vertex_count: 3,
                first_instance: 0,
                instance_count: 1,
            },
        ];
        let device = &mut proof.device;
        let encoder = device
            .encoder_begin("seam-proof/pattern")
            .map_err(|error| refused("encoder_begin", error))?;
        device
            .render_pass(
                encoder,
                &RenderPassDesc {
                    label: "seam-proof/cascade",
                    color: &[],
                    depth: Some(DepthAttachment {
                        view: pattern.0,
                        load: DepthLoad::Load,
                        store: true,
                    }),
                    timestamp: None,
                },
                &commands,
                &[],
            )
            .map_err(|error| refused("render_pass (pattern)", error))?;
        device
            .submit(encoder)
            .map_err(|error| refused("submit", error))?;
        device
            .frame_end()
            .map_err(|error| refused("frame_end", error))
    })
}
