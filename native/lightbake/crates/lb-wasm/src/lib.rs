//! The lightmap baker's browser module (ADR 0690 §3): lb-core behind wasm-bindgen, for the browser editor's bake
//! worker. Editor only; games never load it.
//!
//! The boundary is the same as the desktop editor's Tauri commands (src-tauri/src/lightbake.rs), so the editor packs
//! and parses one format for both: a scene is made from the packed scene blob (`lb_core::packed`: the flat buffers
//! one after another, a single transferable buffer for the worker), and a finished atlas comes back as the atlas
//! result blob. An atlas or probe job runs tile by tile: the worker calls `bake_tile` for each tile, posting progress
//! between calls and stopping when cancelled, then `finish`. One thread.
use lb_core::packed::{atlas_result_to_bytes, scene_from_bytes};
use lb_core::{AtlasBake, AtlasSettings, BakeError, ProbeBake, ProbeSettings, Scene};
use wasm_bindgen::prelude::*;

/// The source hash `build.rs` embedded.
static SOURCE_HASH: [u8; 16] = *include_bytes!(concat!(env!("OUT_DIR"), "/source_hash.bin"));

/// The source hash the module was built from, as 32 lowercase hex digits (the staleness check).
#[wasm_bindgen]
pub fn source_hash() -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(32);
    for b in SOURCE_HASH {
        out.push(DIGITS[(b >> 4) as usize] as char);
        out.push(DIGITS[(b & 15) as usize] as char);
    }
    out
}

fn why(e: BakeError) -> JsError {
    JsError::new(&e.to_string())
}

/// A scene: geometry with its BVH, materials, lights, environment and atlas materials.
#[wasm_bindgen]
pub struct LightbakeScene {
    inner: Scene,
}

#[wasm_bindgen]
impl LightbakeScene {
    /// Builds the scene from a packed scene blob.
    #[wasm_bindgen(constructor)]
    pub fn new(packed: &[u8]) -> Result<LightbakeScene, JsError> {
        scene_from_bytes(packed)
            .map(|inner| LightbakeScene { inner })
            .map_err(why)
    }

    pub fn triangle_count(&self) -> u32 {
        self.inner.triangle_count() as u32
    }
}

/// One atlas being baked.
#[wasm_bindgen]
pub struct AtlasJob {
    bake: Option<AtlasBake>,
}

#[wasm_bindgen]
impl AtlasJob {
    #[wasm_bindgen(constructor)]
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        scene: &LightbakeScene,
        atlas: u32,
        width: u32,
        height: u32,
        samples: u32,
        bounces: u32,
        directional: bool,
        denoise: bool,
        seed: u32,
    ) -> Result<AtlasJob, JsError> {
        let settings = AtlasSettings {
            atlas,
            width,
            height,
            samples,
            bounces,
            directional,
            denoise,
            seed,
        };
        let bake = AtlasBake::new(&scene.inner, settings).map_err(why)?;
        Ok(AtlasJob { bake: Some(bake) })
    }

    pub fn tile_count(&self) -> u32 {
        self.bake.as_ref().map_or(0, |b| b.tile_count() as u32)
    }

    pub fn covered_texels(&self) -> u32 {
        self.bake.as_ref().map_or(0, |b| b.covered_count() as u32)
    }

    /// Traces tile `tile` (0 ≤ tile < tile_count).
    pub fn bake_tile(&mut self, scene: &LightbakeScene, tile: u32) -> Result<(), JsError> {
        let bake = self
            .bake
            .as_mut()
            .ok_or_else(|| JsError::new("the job is finished"))?;
        if tile as usize >= bake.tile_count() {
            return Err(JsError::new("tile index out of range"));
        }
        bake.bake_tile(&scene.inner, tile as usize);
        Ok(())
    }

    /// Traces tile `tile` without keeping it: its bytes, for the job that keeps every tile (`store_tile`), on one
    /// worker of a pool.
    pub fn trace_tile(&self, scene: &LightbakeScene, tile: u32) -> Result<Vec<u8>, JsError> {
        let bake = self
            .bake
            .as_ref()
            .ok_or_else(|| JsError::new("the job is finished"))?;
        if tile as usize >= bake.tile_count() {
            return Err(JsError::new("tile index out of range"));
        }
        Ok(bake.trace_tile(&scene.inner, tile as usize).to_bytes())
    }

    /// Keeps a tile another job of the same scene and settings traced (`trace_tile`'s bytes).
    pub fn store_tile(&mut self, bytes: &[u8]) -> Result<(), JsError> {
        self.bake
            .as_mut()
            .ok_or_else(|| JsError::new("the job is finished"))?
            .store_bytes(bytes)
            .map_err(why)
    }

    /// Denoises, stitches seams and dilates; returns the atlas result blob.
    pub fn finish(&mut self, scene: &LightbakeScene) -> Result<Vec<u8>, JsError> {
        let bake = self
            .bake
            .take()
            .ok_or_else(|| JsError::new("the job is finished"))?;
        Ok(atlas_result_to_bytes(&bake.finish(&scene.inner)))
    }
}

/// Probes being baked.
#[wasm_bindgen]
pub struct ProbeJob {
    bake: Option<ProbeBake>,
}

#[wasm_bindgen]
impl ProbeJob {
    /// `positions`: 3 floats per probe.
    #[wasm_bindgen(constructor)]
    pub fn new(
        positions: &[f32],
        samples: u32,
        bounces: u32,
        seed: u32,
    ) -> Result<ProbeJob, JsError> {
        let settings = ProbeSettings {
            samples,
            bounces,
            seed,
        };
        let bake = ProbeBake::new(positions, settings).map_err(why)?;
        Ok(ProbeJob { bake: Some(bake) })
    }

    pub fn tile_count(&self) -> u32 {
        self.bake.as_ref().map_or(0, |b| b.tile_count() as u32)
    }

    pub fn bake_tile(&mut self, scene: &LightbakeScene, tile: u32) -> Result<(), JsError> {
        let bake = self
            .bake
            .as_mut()
            .ok_or_else(|| JsError::new("the job is finished"))?;
        if tile as usize >= bake.tile_count() {
            return Err(JsError::new("tile index out of range"));
        }
        bake.bake_tile(&scene.inner, tile as usize);
        Ok(())
    }

    /// Traces tile `tile` without keeping it: its bytes, for the job that keeps every tile (`store_tile`).
    pub fn trace_tile(&self, scene: &LightbakeScene, tile: u32) -> Result<Vec<u8>, JsError> {
        let bake = self
            .bake
            .as_ref()
            .ok_or_else(|| JsError::new("the job is finished"))?;
        if tile as usize >= bake.tile_count() {
            return Err(JsError::new("tile index out of range"));
        }
        Ok(bake.trace_tile(&scene.inner, tile as usize).to_bytes())
    }

    /// Keeps a tile another job of the same probes and settings traced (`trace_tile`'s bytes).
    pub fn store_tile(&mut self, bytes: &[u8]) -> Result<(), JsError> {
        self.bake
            .as_mut()
            .ok_or_else(|| JsError::new("the job is finished"))?
            .store_bytes(bytes)
            .map_err(why)
    }

    /// 13 floats per probe: 12 L1 SH coefficients (`probeVolume/sh.ts`'s layout), then validity.
    pub fn finish(&mut self) -> Result<Vec<f32>, JsError> {
        let bake = self
            .bake
            .take()
            .ok_or_else(|| JsError::new("the job is finished"))?;
        Ok(bake.finish().values)
    }
}
