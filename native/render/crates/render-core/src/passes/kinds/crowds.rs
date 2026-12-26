//! The crowds: their animation's kernel and their draws (task D8c′). **A stub** (CM3's seam S0c): it holds the
//! module's place in the table (`super::BuiltIn`), its pass name (`pass_name::CROWDS`, which `PassRecord.ts` reports
//! under), its key kind and its range of pipeline keys (`keys::Pass::Crowds`), and declares and draws nothing.
//! Task D8c′ fills this file and no other in `passes/`: its passes before `keys::Pass::Gbuffer`'s
//! ([`Kind::setup`], [`Kind::passes_wanted`], [`Kind::execute`]), and the crowd's draws, its animation's `Vertex` chunk and its impostor card's `Surface` chunk.

use render_abi::tables::pass_name;

use super::{key, Kind};
use crate::pipeline::keys::Pass;

/// The crowds.
#[derive(Clone, Copy, Debug, Default)]
pub struct Crowds;

impl Crowds {
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Gbuffer;
}

impl Kind for Crowds {
    const NAME: &'static str = Pass::Crowds.name();
    const KEY: u8 = key::CROWDS;
    const PASS_NAME: u32 = pass_name::CROWDS;
    const KEYS: Option<u8> = Some(Pass::Crowds.id());
}
