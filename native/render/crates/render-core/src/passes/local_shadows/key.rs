//! The local shadow pass's pipeline keys (task C7a): the cascade caster's bits (`passes/shadows/caster.rs`, the same
//! file compiled into this pass, [`super::caster`]) without `CLAMP` (a local map has no depth clamp), and two of the
//! local maps' own: [`POINT`] (a point light's face: the shader's `POINT`, a fragment stage writing the distance into
//! an `Rgba16Float` target) and [`OVER`] (with `POINT`: a face's movers drawn over its restored still casters, the
//! shader's `OVER`, which reads the face's cache layer). Pure: no table, no device.
//!
//! **A key's local value** (`keys::Pass::LocalShadows`' range): the caster's twelve bits in its own order
//! ([`super::caster::encode`]) and its two reserved places (seam S0h), [`POINT`] and
//! [`OVER`] above them at bits 14 and 15 (moved once, from 11 and 12, with that reservation), then the generation
//! of the pass's layouts from [`GENERATION_SHIFT`]. A key's module is the caster's module bits and these two
//! ([`module_of`]).

use render_abi::tables::caster_key;

use super::caster;
use crate::pipeline::keys;

/// A point light's face: the distance to the light in red (`SM_USEDISTANCE`), a colour target, no clip depth bias.
pub(super) const POINT: u32 = 1 << caster::GENERATION_SHIFT;
/// With [`POINT`]: the movers drawn over a restored face, a farther one discarded against the face's cache layer.
pub(super) const OVER: u32 = 1 << (caster::GENERATION_SHIFT + 1);
/// Every bit a draw's bits may have.
pub(super) const KEY_BITS: u32 = (caster::KEY_BITS & !caster_key::CLAMP) | POINT | OVER;
/// Where a key's generation starts.
pub(super) const GENERATION_SHIFT: u32 = caster::GENERATION_SHIFT + 2;
/// The generations a key holds.
pub(super) const GENERATIONS: u32 = 1 << (keys::LOCAL_BITS - GENERATION_SHIFT);
/// The caster's part of a local value.
const CASTER_MASK: u32 = (1 << caster::GENERATION_SHIFT) - 1;

/// A draw's bits as a key's local value below the generation.
pub(super) fn encode(bits: u32) -> u32 {
    caster::encode(bits & caster::KEY_BITS) | (bits & (POINT | OVER))
}

/// The draw's bits of a key's local value below the generation.
pub(super) fn decode(local: u32) -> u32 {
    caster::decode(local & CASTER_MASK) | (local & (POINT | OVER))
}

/// Whether `bits` is one a draw of this pass can have.
pub(super) fn bits_are_valid(bits: u32) -> bool {
    bits & !KEY_BITS == 0
        && caster::bits_are_valid(bits & caster::KEY_BITS)
        && !(bits & OVER != 0 && bits & POINT == 0)
}

/// Whether `bits`' pipeline has a fragment stage: a cutout, a crossfade, or a point face (it writes the distance).
pub(super) fn has_fragment(bits: u32) -> bool {
    bits & (caster_key::CUTOUT | caster_key::FADE | POINT) != 0
}

/// The shader's names `bits` and the key's stream mask define, into `out`; how many.
pub(super) fn defines(
    bits: u32,
    streams: u16,
    out: &mut [&'static str; caster::NAMES_MOST],
) -> usize {
    let mut count = 0;
    for (bit, name) in [
        (caster_key::NORMAL, "NORMAL"),
        (caster_key::CUTOUT, "CUTOUT"),
        (caster_key::FADE, "FADE"),
        (caster::TURN, "TURN"),
        (caster::HASHED, "HASHED"),
        (POINT, "POINT"),
        (OVER, "OVER"),
    ] {
        if bits & bit != 0 {
            out[count] = name;
            count += 1;
        }
    }
    if has_fragment(bits) {
        out[count] = "FRAGMENT";
        count += 1;
    }
    count + caster::attribute_names(bits, streams, &mut out[count..])
}

/// The module a key's local value and its stream mask are made of: the caster's module bits, then [`POINT`] and
/// [`OVER`].
pub(super) fn module_of(local: u32, streams: u16) -> u32 {
    let own = (local >> caster::GENERATION_SHIFT) & 0b11;
    caster::module_of(local & CASTER_MASK, streams) | own << caster::MODULE_BITS
}

/// A label's last part: which map the pipeline draws.
pub(super) fn map(bits: u32) -> &'static str {
    if bits & POINT == 0 {
        "spot"
    } else if bits & OVER == 0 {
        "point"
    } else {
        "pointOver"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_bit_survives_the_local_value_and_the_clamp_is_none_of_ours() {
        for bits in 0..(1u32 << GENERATION_SHIFT) {
            if bits & !KEY_BITS == 0 {
                assert_eq!(decode(encode(bits)), bits);
                assert!(encode(bits) < 1 << GENERATION_SHIFT);
            }
        }
        assert!(!bits_are_valid(caster_key::CLAMP));
        assert!(!bits_are_valid(OVER));
        assert!(bits_are_valid(POINT | OVER | caster_key::NORMAL));
        assert!(keys::key(
            keys::Pass::LocalShadows,
            (GENERATIONS - 1) << GENERATION_SHIFT
        )
        .is_some());
    }

    #[test]
    fn a_point_face_and_its_over_variant_are_their_own_modules_with_a_fragment_stage() {
        let mut names = [""; caster::NAMES_MOST];
        let hashed = caster_key::CUTOUT | caster_key::UV | caster::HASHED;
        let count = defines(hashed | POINT, 0, &mut names);
        assert_eq!(&names[..count], &["CUTOUT", "HASHED", "POINT", "FRAGMENT"]);
        assert_ne!(module_of(encode(hashed), 0), module_of(encode(hashed & !caster::HASHED), 0));
        assert_ne!(module_of(encode(hashed), 0), module_of(encode(hashed & !caster::HASHED | POINT), 0));
        let count = defines(caster_key::NORMAL, 0, &mut names);
        assert_eq!(
            &names[..count],
            &["NORMAL"],
            "a solid spot caster is depth only"
        );
        let count = defines(POINT | OVER, 0, &mut names);
        assert_eq!(&names[..count], &["POINT", "OVER", "FRAGMENT"]);
        let spot = module_of(encode(caster_key::NORMAL), 0);
        let point = module_of(encode(caster_key::NORMAL | POINT), 0);
        let over = module_of(encode(caster_key::NORMAL | POINT | OVER), 0);
        assert!(spot != point && point != over && spot != over);
        // the bits that change no text share a module
        let quiet = caster_key::FLIP_Y | caster_key::MIRRORED | caster_key::SPLIT | caster::COLOUR;
        assert_eq!(module_of(encode(POINT | quiet), 0), module_of(encode(POINT), 0));
        // a caster of a material with code: the mesh's UV set and streams are named, and a stream is a module
        let coded = POINT | caster::ATTRIBUTES | caster_key::UV;
        let tangents = render_abi::tables::mesh_streams::TANGENT;
        let count = defines(coded, tangents, &mut names);
        assert_eq!(&names[..count], &["POINT", "FRAGMENT", "ATTRIBUTES", "UV", "TANGENT"]);
        assert_ne!(module_of(encode(coded), tangents), module_of(encode(coded), 0));
        assert_ne!(module_of(encode(coded), 0), module_of(encode(coded & !POINT), 0));
    }
}
