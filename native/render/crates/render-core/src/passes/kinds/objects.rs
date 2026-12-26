//! The per-object meshes (seam S0c's first kind, behaviour unchanged): a batch the batcher did not make an instanced
//! one of (`batch_flags::THIN` clear), each of its ranges drawn as [`super::mesh`] draws a range, in the camera views
//! and in the shadow rows. No pass, no pipeline and no chunk of its own.

use render_abi::tables::batch_flags;

use super::{mesh, CasterPlan, Kind, Range, ViewPlan, KEY_MESH};

/// The per-object meshes.
#[derive(Clone, Copy, Debug, Default)]
pub struct Objects;

impl Kind for Objects {
    const NAME: &'static str = "objects";
    const KEY: u8 = KEY_MESH;

    fn range_draws(&mut self, range: &Range, plan: &mut ViewPlan<'_>) -> bool {
        if range.flags & batch_flags::THIN != 0 {
            return false;
        }
        mesh::view_range(Self::KEY, range, plan);
        true
    }

    fn caster_range_draws(&mut self, range: &Range, plan: &mut CasterPlan<'_>) -> bool {
        if range.flags & batch_flags::THIN != 0 {
            return false;
        }
        mesh::caster_range(Self::KEY, range, plan);
        true
    }
}
