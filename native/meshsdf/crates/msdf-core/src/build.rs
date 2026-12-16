//! The build (T2 of ADR 0784's wave 1 fills it).
use crate::{BuildError, MeshField, Settings};

/// The field of the triangles `indices` over `positions` (xyz per vertex), in mesh space.
pub fn build(positions: &[f32], indices: &[u32], settings: &Settings) -> Result<MeshField, BuildError> {
    let _ = (positions, indices, settings);
    Err(BuildError::NoSurface)
}
