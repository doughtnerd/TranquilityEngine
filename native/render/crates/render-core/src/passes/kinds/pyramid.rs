//! The depth pyramid: compute passes after the geometry pass (declared before the colour pass's), which the late culls read (task F25; D8a is the pass-spec runner and has no file here). **A stub** (CM3's seam S0c): it holds the
//! module's place in the table (`super::BuiltIn`), its pass name (`pass_name::PYRAMID`, which `PassRecord.ts` reports
//! under), its key kind and its range of pipeline keys (`keys::Pass::Pyramid`), and declares and draws nothing.
//! Task F25 fills this file and no other in `passes/`: its passes before `keys::Pass::Colour`'s
//! ([`Kind::setup`], [`Kind::passes_wanted`], [`Kind::execute`]), and no draw.

use render_abi::tables::pass_name;

use super::{key, Kind};
use crate::pipeline::keys::Pass;

/// The depth pyramid.
#[derive(Clone, Copy, Debug, Default)]
pub struct Pyramid;

impl Pyramid {
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Colour;
}

impl Kind for Pyramid {
    const NAME: &'static str = Pass::Pyramid.name();
    const KEY: u8 = key::PYRAMID;
    const PASS_NAME: u32 = pass_name::PYRAMID;
    const KEYS: Option<u8> = Some(Pass::Pyramid.id());
}
