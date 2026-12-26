//! The skin kernel: the skinned and morphed vertex stream, written by a compute pass before the shadow maps (a skinned mesh's casters read it too) (task D14). **A stub** (CM3's seam S0c): it holds the
//! module's place in the table (`super::BuiltIn`), its pass name (`pass_name::SKIN`, which `PassRecord.ts` reports
//! under), its key kind and its range of pipeline keys (`keys::Pass::Skin`), and declares and draws nothing.
//! Task D14 fills this file and no other in `passes/`: its passes before `keys::Pass::Shadows`'s
//! ([`Kind::setup`], [`Kind::passes_wanted`], [`Kind::execute`]), and the skinned stream: vertex buffer 1 of its draws (`Kind::stream_layout`) and a `Vertex` chunk.

use render_abi::tables::pass_name;

use super::Kind;
use crate::pipeline::keys::Pass;

/// The skin kernel.
#[derive(Clone, Copy, Debug, Default)]
pub struct Skin;

impl Skin {
    /// The name its passes' timings are reported under (`render_abi::tables::pass_name`).
    pub const PASS_NAME: u32 = pass_name::SKIN;
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Shadows;
}

impl Kind for Skin {
    const NAME: &'static str = Pass::Skin.name();
    const KEY: u8 = 1;
    const KEYS: Option<u8> = Some(Pass::Skin.id());
}
