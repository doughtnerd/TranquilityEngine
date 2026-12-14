//! Which shadow casters of the render scene each cascade draws (ADR 0739), worked out over flat arrays the engine keeps.
//!
//! `src/engine/render/visibility/casterCulling.ts` has the same rule in TypeScript, used where WebAssembly SIMD is missing
//! and until the module has loaded; its test holds the two to one answer.
mod casters;

pub use casters::{Casters, Size};
