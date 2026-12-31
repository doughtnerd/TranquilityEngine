//! The procedural sky's modules (CM4, task D12b; `native/render/shaders/sky/`): what a pass needs to run them without
//! reading the WGSL. The kernels make the tables of the air, the clouds' noises, the cube the sky lights a World by and the
//! clouds' shadow, each when it is due; the clouds' two run every frame a view sees them; and the sky is drawn behind the
//! World, or the environment's image is ([`Module::Skybox`]).

use crate::colour;
use crate::compose::{compose as compose_text, ComposeError, Composed, Define, Includes};

/// A module of the sky's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Module {
    /// The air's tables: [`entry::TRANSMITTANCE`], [`entry::SCATTERING`], [`entry::AROUND`].
    Tables,
    /// The clouds' noises: [`entry::SHAPE`], [`entry::DETAIL`].
    Noise,
    /// The sky as a cube's faces: [`entry::FACE`].
    Bake,
    /// The cube's levels and its texels for the harmonics: [`entry::REDUCE`], [`entry::TEXELS`].
    Levels,
    /// The clouds' shadow on the World: [`entry::SHADE`].
    Shade,
    /// The clouds of a view: [`entry::MARCH`].
    March,
    /// The clouds over the frames: [`entry::RESOLVE`].
    Resolve,
    /// The sky behind the World: [`entry::VERTEX`], [`entry::FRAGMENT`]; the lighting group is its group 3.
    Draw,
    /// The environment's image behind the World: the same entries.
    Skybox,
}

/// The modules' entry points.
pub mod entry {
    pub const TRANSMITTANCE: &str = "cs_transmittance";
    pub const SCATTERING: &str = "cs_scattering";
    pub const AROUND: &str = "cs_around";
    pub const SHAPE: &str = "cs_shape";
    pub const DETAIL: &str = "cs_detail";
    pub const FACE: &str = "cs_face";
    pub const REDUCE: &str = "cs_reduce";
    pub const TEXELS: &str = "cs_texels";
    pub const SHADE: &str = "cs_shade";
    pub const MARCH: &str = "cs_march";
    pub const RESOLVE: &str = "cs_resolve";
    pub const VERTEX: &str = "sky_vertex";
    pub const FRAGMENT: &str = "sky";
}

/// The bytes of the sky's block (`sky/look.wgsl`'s `SkyLook`) and of a view's (`sky/view.wgsl`'s `View`).
pub const LOOK_BYTES: usize = 640;
pub const VIEW_BYTES: usize = 256;

/// The texels across and up of the air's tables (`sky/air.wgsl`).
pub const TRANSMITTANCE_SIZE: [u32; 2] = [256, 64];
pub const SCATTERING_SIZE: [u32; 2] = [32, 32];
pub const AROUND_SIZE: [u32; 2] = [192, 104];

impl Module {
    /// Its name, the composer's root.
    pub const fn name(self) -> &'static str {
        match self {
            Module::Tables => "sky/tables",
            Module::Noise => "sky/noise",
            Module::Bake => "sky/bake",
            Module::Levels => "sky/levels",
            Module::Shade => "sky/shade",
            Module::March => "sky/march",
            Module::Resolve => "sky/resolve",
            Module::Draw | Module::Skybox => "sky/draw",
        }
    }

    const fn source(self) -> &'static str {
        match self {
            Module::Tables => include_str!("../../../shaders/sky/tables.wgsl"),
            Module::Noise => include_str!("../../../shaders/sky/noise.wgsl"),
            Module::Bake => include_str!("../../../shaders/sky/bake.wgsl"),
            Module::Levels => include_str!("../../../shaders/sky/levels.wgsl"),
            Module::Shade => include_str!("../../../shaders/sky/shade.wgsl"),
            Module::March => include_str!("../../../shaders/sky/march.wgsl"),
            Module::Resolve => include_str!("../../../shaders/sky/resolve.wgsl"),
            Module::Draw | Module::Skybox => include_str!("../../../shaders/sky/draw.wgsl"),
        }
    }
}

/// The chunks that are the sky's own; the others are the lighting's.
const OWN: [(&str, &str); 5] = [
    ("sky/air", include_str!("../../../shaders/sky/air.wgsl")),
    ("sky/look", include_str!("../../../shaders/sky/look.wgsl")),
    ("sky/clouds", include_str!("../../../shaders/sky/clouds.wgsl")),
    ("sky/radiance", include_str!("../../../shaders/sky/radiance.wgsl")),
    ("sky/view", include_str!("../../../shaders/sky/view.wgsl")),
];

struct Library;

impl Includes for Library {
    fn source(&self, name: &str) -> Option<&str> {
        OWN[..].source(name).or_else(|| colour::LIBRARY[..].source(name))
    }
}

/// `module`'s text.
pub fn compose(module: Module) -> Result<Composed, ComposeError> {
    let defines: &[Define] = if module == Module::Skybox { &[Define::on("SKYBOX")] } else { &[] };
    compose_text(module.name(), module.source(), defines, &Library)
}
