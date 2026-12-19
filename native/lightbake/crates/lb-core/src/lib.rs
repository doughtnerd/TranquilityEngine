//! Myco's lightmap baker (ADR 0690 §3): a CPU path tracer over static triangles, for lightmap atlases and light probes.
//!
//! - [`scene`]: the input buffers (the layout the editor fills) and the [`Scene`] with its BVH.
//! - [`bvh`]: the SAH-binned BVH.
//! - [`texels`]: texels rasterised into UV2 (conservative), and charts.
//! - [`trace`]: next-event estimation and paths (crate-internal).
//! - [`atlas`]: an atlas bake, tile by tile, then [`AtlasBake::finish`]: denoise ([`denoise`]), seams ([`seams`]),
//!   dilation ([`dilate`]).
//! - [`probes`]: L1 SH probes in `probeVolume/sh.ts`'s form, with validity.
//! - [`packed`]: the scene and result blobs for hosts that pass bytes (the Tauri commands).
//!
//! Units: the result is irradiance over π, the radiance a white Lambertian surface reflects, the same quantity the
//! renderer's `irradiance` point and the probe volumes hold. Bakes are deterministic for a seed: each texel and probe
//! draws from its own stream, so tile order and thread count don't change the result (results from the native and wasm
//! builds may differ in the last bits, as their maths libraries do).
//!
//! The `threads` feature runs tiles in parallel with rayon; without it everything runs on the calling thread.
pub mod atlas;
pub mod bvh;
pub mod denoise;
pub mod dilate;
pub mod instances;
pub mod math;
pub mod packed;
pub mod probes;
pub mod scene;
pub mod seams;
pub mod texels;
pub mod tiles;
mod trace;

pub use atlas::{AtlasBake, AtlasResult, AtlasSettings};
pub use probes::{ProbeBake, ProbeResult, ProbeSettings, PROBE_FLOATS};
pub use scene::{BakeError, Scene, SceneInput, LIGHT_FLOATS, MATERIAL_FLOATS, NOT_LIGHTMAPPED};
