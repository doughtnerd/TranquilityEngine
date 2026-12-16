//! The mesh distance-field builder's module (ADR 0784 §1): msdf-core behind wasm-bindgen, for the editor's import worker
//! (`src/engine/models/lod/workerGenerator.ts`, the `distanceField` request) and the export's inline build. Never loaded
//! by games, which read stored fields.
//!
//! One call a mesh: `build` takes the positions (xyz) and triangles and returns the packed field
//! (`msdf_core::packed`), one buffer the worker transfers back. One thread.
use msdf_core::{packed, Settings};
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

/// The packed field of the triangles `indices` over `positions`, built with `resolution` and `two_sided`.
#[wasm_bindgen]
pub fn build(
    positions: &[f32],
    indices: &[u32],
    resolution: u32,
    two_sided: bool,
) -> Result<Vec<u8>, JsError> {
    msdf_core::build(
        positions,
        indices,
        &Settings {
            resolution,
            two_sided,
        },
    )
    .map(|field| packed::to_bytes(&field))
    .map_err(|e| JsError::new(&e.to_string()))
}
