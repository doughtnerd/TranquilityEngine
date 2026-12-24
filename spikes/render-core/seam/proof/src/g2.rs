//! G2 (task P7b, rulings R48 to R51): the render core's own cascade pass (`render_core::passes`), driven through
//! `Core` and its real wgpu backend on the page's GPU device, with the rows the page gives it: meshes, materials,
//! batches, instances, cascade views and cascade passes.
//!
//! **Why this is here and not the product module's exports.** The cascade pass reads the pass ranges and instance
//! streams that the batching stage writes, and batching (task P4b) has not landed: through the product module a
//! frame has no ranges. So this module builds the core with the host the pass's own tests use
//! (`render-core/tests/passes_host`, on `casters_host`, which writes what batching will), and calls the same
//! `frame::execute_seam` the product export calls. Everything from the casters stage on is the product's code.

use std::cell::RefCell;

use render_core::Status;
use render_device::Device;
use render_wgpu::WgpuDevice;
use wasm_bindgen::prelude::*;

#[path = "../../../../../native/render/crates/render-core/tests/passes_host/mod.rs"]
mod passes_host;

use passes_host::casters_host::capacities;
use passes_host::{Part, Scene, View};

struct G2 {
    device: WgpuDevice,
    scene: Scene,
}

thread_local! {
    static G2: RefCell<Option<G2>> = const { RefCell::new(None) };
}

fn with<R>(body: impl FnOnce(&mut G2) -> Result<R, JsValue>) -> Result<R, JsValue> {
    G2.with(|cell| match cell.borrow_mut().as_mut() {
        Some(g2) => body(g2),
        None => Err(JsValue::from_str("G2: no device is attached")),
    })
}

fn matrix(values: &[f32]) -> Result<[f32; 16], JsValue> {
    values
        .try_into()
        .map_err(|_| JsValue::from_str("G2: a matrix is 16 floats"))
}

/// A core of its own on the page's `GPUDevice`, with room for `drawables` casters in `batches` batches.
#[wasm_bindgen]
pub async fn g2_attach(
    device: JsValue,
    queue: JsValue,
    drawables: u32,
    batches: u32,
    ranges: u32,
    instances: u32,
) -> Result<(), JsValue> {
    let device = render_wgpu::web::attach(device, queue, JsValue::UNDEFINED)
        .await
        .map_err(|error| JsValue::from_str(&format!("G2: attach refused with {error:?}")))?;
    let mut scene = Scene::new(capacities(
        drawables,
        batches,
        4 * drawables,
        ranges,
        instances,
    ));
    // a caster the page moves is a moving caster for the frames after (`FrameSettings.settle_frames`)
    scene.host.settle = 4;
    G2.with(|cell| *cell.borrow_mut() = Some(G2 { device, scene }));
    Ok(())
}

/// `seam_texture_import`: `texture` (a `GPUTexture` of the device) into `slot`, read for what it says it is.
#[wasm_bindgen]
pub fn g2_import(slot: u32, texture: JsValue) -> Result<(), JsValue> {
    with(|g2| {
        g2.device
            .texture_import(slot, &texture, None)
            .map(|_| ())
            .map_err(|error| JsValue::from_str(&format!("G2: import refused with {error:?}")))
    })
}

fn view_of(numbers: &[f32], layer: u32, flags: u32, slot: u32) -> Result<View, JsValue> {
    // 16 of the matrix, then depth bias, normal bias, min z, max z, and the light's direction
    if numbers.len() != 23 {
        return Err(JsValue::from_str("G2: a view is 23 floats"));
    }
    Ok(View {
        layer: layer as u8,
        flags: flags as u16,
        slot: slot as u16,
        view_projection: matrix(&numbers[..16])?,
        depth_bias: numbers[16],
        normal_bias: numbers[17],
        min_z: numbers[18],
        max_z: numbers[19],
        light: [numbers[20], numbers[21], numbers[22]],
    })
}

/// A cascade view row. Returns its row.
#[wasm_bindgen]
pub fn g2_view(layer: u32, flags: u32, slot: u32, numbers: &[f32]) -> Result<u32, JsValue> {
    with(|g2| {
        Ok(u32::from(
            g2.scene.view(view_of(numbers, layer, flags, slot)?),
        ))
    })
}

/// Writes cascade view row `row` again (the host writes its views every frame).
#[wasm_bindgen]
pub fn g2_set_view(
    row: u32,
    layer: u32,
    flags: u32,
    slot: u32,
    numbers: &[f32],
) -> Result<(), JsValue> {
    with(|g2| {
        g2.scene
            .set_view(row as u16, view_of(numbers, layer, flags, slot)?);
        Ok(())
    })
}

/// A cascade pass row over view row `view` (`which`: `PASS_WHICH_ALL`, `_STILL` or `_MOVING`).
#[wasm_bindgen]
pub fn g2_pass(view: u32, which: u32) -> Result<(), JsValue> {
    with(|g2| {
        g2.scene.pass(view as u16, which as u8);
        Ok(())
    })
}

/// `frame_begin` and the rows the host writes every frame.
#[wasm_bindgen]
pub fn g2_begin() -> Result<(), JsValue> {
    with(|g2| {
        g2.scene.begin();
        Ok(())
    })
}

/// A mesh row and its geometry (`mesh_alloc`, `mesh_commit`): `vertices` interleaved in layout `layout`, 32-bit
/// indices when `wide`. Returns the mesh's handle.
#[wasm_bindgen]
pub fn g2_mesh(layout: u32, vertices: &[f32], indices: &[u32], wide: bool) -> Result<u32, JsValue> {
    with(|g2| {
        let layout = layout as u16;
        let mesh = g2.scene.mesh(layout, vertices, indices, wide);
        if !g2
            .scene
            .upload(&mut g2.device, mesh, layout, vertices, indices, wide)
        {
            return Err(JsValue::from_str("G2: mesh_alloc gave no room"));
        }
        Ok(mesh)
    })
}

/// A material row (`uv`: scale x, y, offset x, y). Returns its handle.
#[wasm_bindgen]
pub fn g2_material(
    surface: u32,
    flags: u32,
    cutoff: f32,
    texture: u32,
    uv: &[f32],
) -> Result<u32, JsValue> {
    with(|g2| {
        let uv: [f32; 4] = uv
            .try_into()
            .map_err(|_| JsValue::from_str("G2: a UV transform is 4 floats"))?;
        Ok(g2
            .scene
            .material(surface as u8, flags as u8, cutoff, texture, uv))
    })
}

/// A batch row: all `indices` indices of `mesh` with `material`. Returns its handle.
#[wasm_bindgen]
pub fn g2_batch(flags: u32, mesh: u32, material: u32, indices: u32) -> Result<u32, JsValue> {
    with(|g2| {
        let whole = [Part {
            index_start: 0,
            index_count: indices,
            slot: 0,
        }];
        Ok(g2.scene.batch(flags as u16, mesh, material, 1, &whole))
    })
}

/// A casting drawable of `batch` at `world`, with its crossfade value. Returns its handle.
#[wasm_bindgen]
pub fn g2_instance(batch: u32, world: &[f32], fade: f32) -> Result<u32, JsValue> {
    with(|g2| Ok(g2.scene.instance(batch, matrix(world)?, 0, fade)))
}

/// Writes a drawable's matrix, which makes it a moving caster this frame.
#[wasm_bindgen]
pub fn g2_move(instance: u32, world: &[f32]) -> Result<(), JsValue> {
    with(|g2| {
        g2.scene.host.set_world(instance, matrix(world)?);
        Ok(())
    })
}

/// The frame's plan. Returns what the passes counted: draw calls and triangles.
#[wasm_bindgen]
pub fn g2_plan() -> Result<Vec<u32>, JsValue> {
    with(|g2| {
        g2.scene.plan();
        let summary = g2.scene.host.summary();
        Ok(vec![summary.draw_calls, summary.triangles])
    })
}

/// `execute_seam(which)`: the status code.
#[wasm_bindgen]
pub fn g2_seam(which: u32) -> Result<u32, JsValue> {
    with(|g2| {
        let status: Status = g2.scene.seam(&mut g2.device, which);
        Ok(status.code())
    })
}

/// `pipeline_stats`: pipelines pending, made and failed.
#[wasm_bindgen]
pub fn g2_stats() -> Result<Vec<u32>, JsValue> {
    with(|g2| {
        let at = render_core::passes::pipeline_stats(&mut g2.scene.host.core.passes);
        // SAFETY: three counters, as the entry point says.
        Ok(unsafe { vec![at.read(), at.add(1).read(), at.add(2).read()] })
    })
}
