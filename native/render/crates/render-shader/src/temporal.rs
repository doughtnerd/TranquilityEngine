//! The temporal anti-aliasing's kernels (CM4, task D10′; `native/render/shaders/temporal/resolve.wgsl`): what its pass
//! needs to run them without reading the WGSL.

/// The module's text, which is made of no chunks.
pub const SOURCE: &str = include_str!("../../../shaders/temporal/resolve.wgsl");

/// The entry that resolves a view over the frames, and the one that copies a view nothing moves.
pub const RESOLVE: &str = "cs_resolve";
pub const COPY: &str = "cs_copy";

/// The side of a workgroup, in pixels.
pub const GROUP: u32 = 8;

/// The bytes of a view's block (`View`).
pub const VIEW_BYTES: usize = 144;
