//! The local shadow pass's pipeline keys (tasks C7a and D9s): the cascade caster's (`passes/shadows/caster.rs`, the same
//! file compiled into this pass, [`super::caster`]), its bits, their order in a key's local value and its module bits,
//! without `CLAMP` (a local map has no depth clamp). A spot light's map and a point light's face are drawn with the same
//! module, and with the same pipeline but for `FLIP_Y`, the winding a map drawn upside down turns. Pure: no table, no
//! device.

use render_abi::tables::caster_key;

use super::caster;
use crate::pipeline::keys;

/// Every bit a draw's bits may have.
pub(super) const KEY_BITS: u32 = caster::KEY_BITS & !caster_key::CLAMP;
/// The generations a key holds, above the caster's bits.
pub(super) const GENERATIONS: u32 = 1 << (keys::LOCAL_BITS - caster::GENERATION_SHIFT);

/// Whether `bits` is one a draw of this pass can have.
pub(super) fn bits_are_valid(bits: u32) -> bool {
    bits & !KEY_BITS == 0 && caster::bits_are_valid(bits)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_local_maps_draw_has_every_bit_of_a_cascades_but_the_clamp() {
        for bits in 0..(1u32 << caster::GENERATION_SHIFT) {
            if bits & !caster::KEY_BITS != 0 {
                continue;
            }
            let clamped = bits & caster_key::CLAMP != 0;
            assert_eq!(bits_are_valid(bits), caster::bits_are_valid(bits) && !clamped, "{bits:#x}");
            if !clamped {
                assert_eq!(caster::decode(caster::encode(bits)), bits);
            }
        }
        assert!(keys::key(
            keys::Pass::LocalShadows,
            (GENERATIONS - 1) << caster::GENERATION_SHIFT
        )
        .is_some());
    }
}
