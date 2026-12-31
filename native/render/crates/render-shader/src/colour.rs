//! The colour pass's lit fragment (task F5; `native/render/shaders/colour.wgsl`, [`crate::COLOUR_SOURCE`]): what a pass
//! needs to draw with it without reading the WGSL. Its groups 0 to 2 are the geometry template's
//! ([`crate::geometry::bind`]); this module gives the rest.
//!
//! - [`MODULE`], [`SOURCE`], [`compose`]: the module composed with the template included as a library, for a
//!   [`GeometryVariant`] (every variant the geometry pass draws has its colour twin); [`compose_with`] for a kind's
//!   hooks ([`crate::kind`]).
//! - [`LIBRARY`]: what it includes: the template, and the chunks of the lighting (`shaders/lighting/`, one an input;
//!   `layouts.md` section 27).
//! - [`entry`]: the fragment entry (the vertex stages are the template's, [`crate::geometry::entry`]).
//! - Group 3, the lights, is [`crate::lighting`]'s.

use crate::compose::{compose as compose_text, ComposeError, Composed, Includes};
use crate::geometry::{self, GeometryVariant};
use crate::kind::Hooks;

/// The colour module's name (the composer's root).
pub const MODULE: &str = "colour";

/// The colour module's text as built in.
pub const SOURCE: &str = crate::COLOUR_SOURCE;

/// A chunk of the lighting: its name in an `#include`, and its text.
macro_rules! chunk {
    ($name:literal) => {
        (
            concat!("lighting/", $name),
            include_str!(concat!("../../../shaders/lighting/", $name, ".wgsl")),
        )
    };
}

/// The modules [`SOURCE`] includes: the geometry template, the lighting's chunks in the order it includes them, and what
/// the chunks `ibl`, `volumes` and `fog` include (the environment's own, which its filter's tests run too; where the
/// slices of the fog's grid stand, how the fog turns light, which its kernels include, and the height fog's integral, which
/// the baked sky has too).
pub const LIBRARY: [(&str, &str); 23] = [
    (geometry::MODULE, geometry::SOURCE),
    chunk!("group"),
    chunk!("brdf"),
    chunk!("cascades"),
    chunk!("local_shadows"),
    chunk!("page_pools"),
    chunk!("pages"),
    chunk!("area"),
    chunk!("cookies"),
    chunk!("surface_steps"),
    chunk!("clouds"),
    chunk!("lights"),
    chunk!("ibl"),
    chunk!("captures"),
    chunk!("lightmap"),
    chunk!("screen"),
    chunk!("decals"),
    chunk!("fog"),
    chunk!("volumes"),
    ("environment/light", include_str!("../../../shaders/environment/light.wgsl")),
    ("fog/grid", include_str!("../../../shaders/fog/grid.wgsl")),
    ("fog/phase", include_str!("../../../shaders/fog/phase.wgsl")),
    ("fog/height", include_str!("../../../shaders/fog/height.wgsl")),
];

/// The colour module of `variant`: [`SOURCE`] with the variant's defines and [`LIBRARY`] to include from.
/// (`colour.wgsl` defines [`geometry::LIBRARY_DEFINE`] itself.)
pub fn compose(variant: GeometryVariant) -> Result<Composed, ComposeError> {
    compose_text(MODULE, SOURCE, &variant.defines(), &LIBRARY[..])
}

/// The colour module of `variant` for a kind ([`crate::kind`]): as [`compose`], with the defines of the hooks `hooks`
/// fills and their chunks as modules beside [`LIBRARY`]. [`Hooks::NONE`] gives [`compose`]'s bytes.
pub fn compose_with(variant: GeometryVariant, hooks: &Hooks) -> Result<Composed, ComposeError> {
    let defines = geometry::with_hooks(&variant.defines(), hooks);
    compose_text(MODULE, SOURCE, &defines, &WithKind(hooks))
}

/// The library and a kind's chunks.
struct WithKind<'h>(&'h Hooks);

impl Includes for WithKind<'_> {
    fn source(&self, name: &str) -> Option<&str> {
        LIBRARY[..].source(name).or_else(|| self.0.source(name))
    }
}

/// The entry points of the colour module's own.
pub mod entry {
    /// The lit fragment: one `vec4f` at location 0, `scene_colour` (rgba16float, linear HDR). Its vertex stages are
    /// the template's ([`crate::geometry::entry::VERTEX_ALL`] and the others), with the geometry pass's cull and front
    /// face for the same variant and entry.
    pub const FRAGMENT: &str = "colour";
}
