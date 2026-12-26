//! The GPU instance cull: a compute pass before the geometry pass that writes the instances and the indirect arguments of the batches the GPU culls (`batch_flags::GPU_CULLED`), whose ranges it claims before the mesh kinds (task F25). **A stub** (CM3's seam S0c): it holds the
//! module's place in the table (`super::BuiltIn`), its pass name (`pass_name::INSTANCE_CULL`, which `PassRecord.ts` reports
//! under), its key kind and its range of pipeline keys (`keys::Pass::InstanceCull`), and declares and draws nothing.
//! Task F25 fills this file and no other in `passes/`: its passes before `keys::Pass::Gbuffer`'s
//! ([`Kind::setup`], [`Kind::passes_wanted`], [`Kind::execute`]), and indirect draws whose instances come from its buffer.

use render_abi::tables::pass_name;

use super::Kind;
use crate::pipeline::keys::Pass;

/// The GPU instance cull.
#[derive(Clone, Copy, Debug, Default)]
pub struct InstanceCull;

impl InstanceCull {
    /// The name its passes' timings are reported under (`render_abi::tables::pass_name`).
    pub const PASS_NAME: u32 = pass_name::INSTANCE_CULL;
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Gbuffer;
}

impl Kind for InstanceCull {
    const NAME: &'static str = Pass::InstanceCull.name();
    const KEY: u8 = 4;
    const KEYS: Option<u8> = Some(Pass::InstanceCull.id());
}
