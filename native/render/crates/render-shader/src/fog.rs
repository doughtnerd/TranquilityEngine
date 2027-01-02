//! Volumetric fog's kernels (CM4, task D12a; `native/render/shaders/fog/`): what a pass needs to run them without reading
//! the WGSL. The first of them lights the fog by the lighting's own chunks ([`crate::colour::LIBRARY`]), so it has the
//! frame's lighting group as its group 3 ([`crate::lighting`]); its groups 0 to 2 are its own. And the fog pass over the
//! opaque surfaces and the sky (task D12b), which reads that group too, and its own group 0.

use crate::colour;
use crate::compose::{compose as compose_text, ComposeError, Composed, Includes};

/// The bytes of a view's block (`fog/view.wgsl`'s `View`).
pub const VIEW_BYTES: usize = 464;

/// A module of the kernels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Module {
    /// The medium and the light in it: the entry `scatter`.
    Scatter,
    /// What is kept from frame to frame, and the walk through the columns: the entries `remember` and `walk`.
    Walk,
    /// The fog over what was drawn: the entries [`OVER_VERTEX`] and [`OVER_FRAGMENT`].
    Over,
}

/// The fog pass's entries, and the bytes of a view's block in it (`fog/over.wgsl`'s `View`).
pub const OVER_VERTEX: &str = "fog_vertex";
pub const OVER_FRAGMENT: &str = "fog";
pub const OVER_BYTES: usize = 192;

impl Module {
    /// Its name, the composer's root.
    pub const fn name(self) -> &'static str {
        match self {
            Module::Scatter => "fog/scatter",
            Module::Walk => "fog/walk",
            Module::Over => "fog/over",
        }
    }

    const fn source(self) -> &'static str {
        match self {
            Module::Scatter => include_str!("../../../shaders/fog/scatter.wgsl"),
            Module::Walk => include_str!("../../../shaders/fog/walk.wgsl"),
            Module::Over => include_str!("../../../shaders/fog/over.wgsl"),
        }
    }
}

/// The chunks that are the fog's own. (`fog/grid` and `fog/phase` are among the lighting's: a lit
/// surface finds its slice by the one, and is fogged by the other.)
const OWN: [(&str, &str); 3] = [
    ("fog/view", include_str!("../../../shaders/fog/view.wgsl")),
    ("fog/media", include_str!("../../../shaders/fog/media.wgsl")),
    ("fog/area", include_str!("../../../shaders/fog/area.wgsl")),
];

struct Library;

impl Includes for Library {
    fn source(&self, name: &str) -> Option<&str> {
        OWN[..].source(name).or_else(|| colour::LIBRARY[..].source(name))
    }
}

/// `module`'s text.
pub fn compose(module: Module) -> Result<Composed, ComposeError> {
    compose_text(module.name(), module.source(), &[], &Library)
}
