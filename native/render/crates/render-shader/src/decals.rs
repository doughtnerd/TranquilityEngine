//! The decal pass's template for a registered shader's code (task K83): a decal whose material is a shader graph or a
//! shader asset draws into the DBuffer with a module composed from it, one a shader and set of keywords, by
//! [`crate::frame::Shaders::compose`] as the surfaces' are. The built-in decal is drawn by `decals_draw.wgsl` as it
//! stands, which this template includes for its vertex stage and its functions.
//!
//! It is not one of the frame's four templates ([`crate::placed`]): code without a marker here (a vertex offset, the
//! lighting's slots) is left out, never refused, since one shader's code serves surfaces and decals.

use crate::frame::{Library, Template, KIND_WORLD};
use crate::Define;

/// The built-in decals' shader, the template's library.
const DRAW: &str = include_str!("../../../shaders/kinds/decals_draw.wgsl");

/// The template: entry points [`VERTEX`] and [`FRAGMENT`]. To be composed with [`DEFINES`] and no hooks.
pub const DECALS: Template<'static> = Template {
    name: "decals",
    source: include_str!("../../../shaders/kinds/decals_graph.wgsl"),
    library: Library::Modules(&[("decals/draw", DRAW)]),
};

/// The defines every variant of [`DECALS`] is asked with: a decal's matrix is `kind_world()`, as a kind's that places
/// its vertex is, where a shader's code asks for the world's.
pub const DEFINES: [Define<'static>; 1] = [Define::on(KIND_WORLD)];

/// The vertex entry point, the built-in decals' own.
pub const VERTEX: &str = "vertex_decal";
/// The fragment entry point.
pub const FRAGMENT: &str = "fragment_graph";
