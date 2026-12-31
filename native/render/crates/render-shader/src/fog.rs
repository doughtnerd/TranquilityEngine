//! Volumetric fog's kernels (CM4, task D12a; `native/render/shaders/fog/`): what a pass needs to run them without reading
//! the WGSL. The first of them lights the fog by the lighting's own chunks ([`crate::colour::LIBRARY`]), so it has the
//! frame's lighting group as its group 3 ([`crate::lighting`]); its groups 0 to 2 are its own.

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
}

impl Module {
    /// Its name, the composer's root.
    pub const fn name(self) -> &'static str {
        match self {
            Module::Scatter => "fog/scatter",
            Module::Walk => "fog/walk",
        }
    }

    const fn source(self) -> &'static str {
        match self {
            Module::Scatter => include_str!("../../../shaders/fog/scatter.wgsl"),
            Module::Walk => include_str!("../../../shaders/fog/walk.wgsl"),
        }
    }
}

/// The chunks that are the fog's own. (`fog/grid` is among the lighting's: a lit surface finds its slice by it.)
const OWN: [(&str, &str); 2] = [
    ("fog/view", include_str!("../../../shaders/fog/view.wgsl")),
    ("fog/media", include_str!("../../../shaders/fog/media.wgsl")),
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
