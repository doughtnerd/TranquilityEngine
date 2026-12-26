//! The instanced batches (seam S0c's second kind, behaviour unchanged): a batch drawn instanced
//! (`batch_flags::THIN`), each of its ranges one instanced draw a submesh as [`super::mesh`] draws a range, in the
//! camera views and in the shadow rows; its instances are packed on the CPU. A batch the GPU culls
//! (`batch_flags::GPU_CULLED`, task F25) is claimed by the instance cull's kind, which sits before this one in the
//! table. No pass, no pipeline and no chunk of its own.

use render_abi::tables::batch_flags;

use super::{mesh, CasterPlan, Kind, Range, ViewPlan, KEY_MESH};

/// The instanced batches.
#[derive(Clone, Copy, Debug, Default)]
pub struct Instanced;

impl Kind for Instanced {
    const NAME: &'static str = "instanced";
    const KEY: u8 = KEY_MESH;

    fn range_draws(&mut self, range: &Range, plan: &mut ViewPlan<'_>) -> bool {
        if range.flags & batch_flags::THIN == 0 {
            return false;
        }
        mesh::view_range(Self::KEY, range, plan);
        true
    }

    fn caster_range_draws(&mut self, range: &Range, plan: &mut CasterPlan<'_>) -> bool {
        if range.flags & batch_flags::THIN == 0 {
            return false;
        }
        mesh::caster_range(Self::KEY, range, plan);
        true
    }
}
