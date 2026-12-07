//! The desktop editor's lightmap baker (ADR 0690 §3): lb-core (`native/lightbake/`) linked natively and threaded with
//! rayon, behind the same interface as the browser editor's wasm module (`src/plugins/lightmaps/editor/bakeCore.ts`).
//!
//! - `lightbake_load_scene` takes the packed scene blob as the raw request body (`lb_core::packed` documents its
//!   layout) and returns a scene id. Scenes stay loaded until `lightbake_free_scene`.
//! - `lightbake_bake_atlas` bakes one atlas of a loaded scene on rayon's pool, posting `[tiles done, tiles in all]` on
//!   `on_progress`, and returns the atlas result blob as raw bytes.
//! - `lightbake_bake_probes` traces probes and returns 13 little-endian floats per probe (12 L1 SH coefficients, then
//!   validity).
//! - `lightbake_cancel` stops the bake with that job id at its next tile; the bake then fails with "cancelled".
//!
//! Job ids are the page's own (any `u32`); a cancel for a job not yet started is remembered until it starts.
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use lb_core::{AtlasBake, AtlasSettings, ProbeBake, ProbeSettings, Scene, packed};
use serde::Deserialize;
use tauri::ipc::{Channel, InvokeBody, Request, Response};

static NEXT_SCENE: AtomicU32 = AtomicU32::new(1);

fn scenes() -> &'static Mutex<HashMap<u32, Arc<Scene>>> {
    static SCENES: OnceLock<Mutex<HashMap<u32, Arc<Scene>>>> = OnceLock::new();
    SCENES.get_or_init(Default::default)
}

fn jobs() -> &'static Mutex<HashMap<u32, Arc<AtomicBool>>> {
    static JOBS: OnceLock<Mutex<HashMap<u32, Arc<AtomicBool>>>> = OnceLock::new();
    JOBS.get_or_init(Default::default)
}

fn scene(id: u32) -> Result<Arc<Scene>, String> {
    scenes()
        .lock()
        .map_err(|_| "the scene table is poisoned".to_string())?
        .get(&id)
        .cloned()
        .ok_or_else(|| format!("no loaded lightbake scene {id}"))
}

/// The cancel flag of `job`, made if it doesn't exist yet (a cancel can arrive before the bake starts).
fn cancel_flag(job: u32) -> Arc<AtomicBool> {
    let mut jobs = jobs().lock().unwrap_or_else(|e| e.into_inner());
    jobs.entry(job).or_default().clone()
}

fn forget_job(job: u32) {
    jobs()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&job);
}

/// Loads a scene from the packed blob in the request body; resolves to its id. Async (borrowing the request, so it
/// returns a `Result`, as Tauri requires) with the BVH built off the main thread.
#[tauri::command]
pub async fn lightbake_load_scene(request: Request<'_>) -> Result<u32, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("lightbake_load_scene takes the packed scene as raw bytes".into());
    };
    let bytes = bytes.clone();
    let scene = tauri::async_runtime::spawn_blocking(move || packed::scene_from_bytes(&bytes))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let id = NEXT_SCENE.fetch_add(1, Ordering::Relaxed);
    scenes()
        .lock()
        .map_err(|_| "the scene table is poisoned".to_string())?
        .insert(id, Arc::new(scene));
    Ok(id)
}

/// Drops a loaded scene.
#[tauri::command]
pub fn lightbake_free_scene(scene: u32) {
    scenes()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&scene);
}

/// Stops job `job` at its next tile.
#[tauri::command]
pub fn lightbake_cancel(job: u32) {
    cancel_flag(job).store(true, Ordering::Relaxed);
}

/// An atlas bake's settings (bakeCore.ts's `AtlasBakeSettings`).
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AtlasArgs {
    pub atlas: u32,
    pub width: u32,
    pub height: u32,
    pub samples: u32,
    pub bounces: u32,
    pub directional: bool,
    pub denoise: bool,
    pub seed: u32,
}

/// Bakes one atlas of loaded scene `scene`; resolves to the atlas result blob.
#[tauri::command]
pub async fn lightbake_bake_atlas(
    scene: u32,
    settings: AtlasArgs,
    job: u32,
    on_progress: Channel<[u32; 2]>,
) -> Result<Response, String> {
    let scene = self::scene(scene)?;
    let cancel = cancel_flag(job);
    let result = tauri::async_runtime::spawn_blocking(move || {
        let s = AtlasSettings {
            atlas: settings.atlas,
            width: settings.width,
            height: settings.height,
            samples: settings.samples,
            bounces: settings.bounces,
            directional: settings.directional,
            denoise: settings.denoise,
            seed: settings.seed,
        };
        let mut bake = AtlasBake::new(&scene, s).map_err(|e| e.to_string())?;
        let progress = |done: usize, total: usize| {
            let _ = on_progress.send([done as u32, total as u32]);
        };
        if !bake.bake_all(&scene, &progress, &cancel) {
            return Err("cancelled".to_string());
        }
        Ok(packed::atlas_result_to_bytes(&bake.finish(&scene)))
    })
    .await
    .map_err(|e| e.to_string());
    forget_job(job);
    result?.map(Response::new)
}

/// Traces probes at `positions` (3 floats each) in loaded scene `scene`; resolves to 13 floats per probe.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn lightbake_bake_probes(
    scene: u32,
    positions: Vec<f32>,
    samples: u32,
    bounces: u32,
    seed: u32,
    job: u32,
    on_progress: Channel<[u32; 2]>,
) -> Result<Response, String> {
    let scene = self::scene(scene)?;
    let cancel = cancel_flag(job);
    let result = tauri::async_runtime::spawn_blocking(move || {
        let settings = ProbeSettings {
            samples,
            bounces,
            seed,
        };
        let mut bake = ProbeBake::new(&positions, settings).map_err(|e| e.to_string())?;
        let progress = |done: usize, total: usize| {
            let _ = on_progress.send([done as u32, total as u32]);
        };
        if !bake.bake_all(&scene, &progress, &cancel) {
            return Err("cancelled".to_string());
        }
        Ok(packed::f32s_to_bytes(&bake.finish().values))
    })
    .await
    .map_err(|e| e.to_string());
    forget_job(job);
    result?.map(Response::new)
}
