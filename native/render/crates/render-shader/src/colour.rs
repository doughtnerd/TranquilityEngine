//! The colour pass's lit fragment (task F5; `native/render/shaders/colour.wgsl`, [`crate::COLOUR_SOURCE`]): what a pass
//! needs to draw with it without reading the WGSL. Its groups 0 to 2 are the geometry template's
//! ([`crate::geometry::bind`]); this module gives the rest.
//!
//! - [`MODULE`], [`SOURCE`], [`compose`]: the module composed with the template included as a library, for a
//!   [`GeometryVariant`] (every variant the geometry pass draws has its colour twin); [`compose_with`] for a kind's
//!   hooks ([`crate::kind`]).
//! - [`entry`]: the fragment entry (the vertex stages are the template's, [`crate::geometry::entry`]).
//! - Group 3, the lights, is [`crate::lighting`]'s.

use crate::compose::{compose as compose_text, ComposeError, Composed, Includes};
use crate::geometry::{self, GeometryVariant};
use crate::kind::Hooks;

/// The colour module's name (the composer's root).
pub const MODULE: &str = "colour";

/// The colour module's text as built in.
pub const SOURCE: &str = crate::COLOUR_SOURCE;

/// The colour module of `variant`: [`SOURCE`] with the variant's defines and the geometry template as its include.
/// (`colour.wgsl` defines [`geometry::LIBRARY_DEFINE`] itself.)
pub fn compose(variant: GeometryVariant) -> Result<Composed, ComposeError> {
    let includes: [(&str, &str); 1] = [(geometry::MODULE, geometry::SOURCE)];
    compose_text(MODULE, SOURCE, &variant.defines(), &includes[..])
}

/// The colour module of `variant` for a kind ([`crate::kind`]): as [`compose`], with the defines of the hooks `hooks`
/// fills and their chunks as modules beside the geometry template. [`Hooks::NONE`] gives [`compose`]'s bytes.
pub fn compose_with(variant: GeometryVariant, hooks: &Hooks) -> Result<Composed, ComposeError> {
    let defines = geometry::with_hooks(&variant.defines(), hooks);
    compose_text(MODULE, SOURCE, &defines, &WithGeometry(hooks))
}

/// The geometry template and a kind's chunks.
struct WithGeometry<'h>(&'h Hooks);

impl Includes for WithGeometry<'_> {
    fn source(&self, name: &str) -> Option<&str> {
        if name == geometry::MODULE {
            Some(geometry::SOURCE)
        } else {
            self.0.source(name)
        }
    }
}

/// The entry points of the colour module's own.
pub mod entry {
    /// The lit fragment: one `vec4f` at location 0, `scene_colour` (rgba16float, linear HDR). Its vertex stages are
    /// the template's ([`crate::geometry::entry::VERTEX_ALL`] and the others), with the geometry pass's cull and front
    /// face for the same variant and entry.
    pub const FRAGMENT: &str = "colour";
}
