//! The pipeline keys' ranges, one a pass (seam T16 of `docs/plans/2026-12-core-frame.md`): which pass answers for a
//! key the manager holds. The manager never knows what a key means ([`super::PipelineSource`]); this table is how
//! one source, `render_core::passes`' dispatching source, finds the pass whose own file describes a key's pipeline,
//! so a pass adds pipelines by editing its own file only.
//!
//! **A key is `pass << 24 | local`.** The high byte is the pass's [`Pass::id`], the low 24 bits are the pass's own
//! ([`local`]): its variant bits or a hash of them, as the cascade pass's `caster_key` is today. A pass makes its keys
//! with [`key`] and reads them back with [`local`]; [`pass_of`] routes them.
//!
//! | Id | Pass | Keys | Who fills it |
//! |---|---|---|---|
//! | 0 | [`Pass::Cascades`] | `0x0000_0000..0x0100_0000` | as today: `caster_key` values (0 to 511) lie here unchanged; the cascade pass keeps its own pipelines (`pipeline_request`) until it moves onto the manager (C17) |
//! | 1 | [`Pass::Gbuffer`] | `0x0100_0000..0x0200_0000` | C7b, in `passes/gbuffer.rs` |
//! | 2 | [`Pass::Colour`] | `0x0200_0000..0x0300_0000` | F5, in `passes/colour.rs` |
//! | 3 | [`Pass::Tonemap`] | `0x0300_0000..0x0400_0000` | D11a′, in `passes/tonemap.rs` |
//! | 4 | [`Pass::Present`] | `0x0400_0000..0x0500_0000` | D23, in `passes/present.rs` |
//! | 5 | [`Pass::Shadows`] | `0x0500_0000..0x0600_0000` | C17, in `passes/shadows.rs` (seam S0a made the id and the stub) |
//! | 6 | [`Pass::LocalShadows`] | `0x0600_0000..0x0700_0000` | C7a, in `passes/local_shadows.rs` (seam S0a made the id and the stub) |
//! | 7 to 255 | none yet | | later passes ([`FIRST_FREE_ID`]): a variant of [`Pass`] and a line in the dispatching source each |
//!
//! Pure data: no state, nothing allocated, no device.

use core::ops::Range;

use render_device::{CullMode, FrontFace, RenderPipelineDesc, ShaderId, Topology};

/// Bits of a key that are the pass's own.
pub const LOCAL_BITS: u32 = 24;
/// The mask of a key's own bits.
pub const LOCAL_MASK: u32 = (1 << LOCAL_BITS) - 1;
/// The first pass id no pass has: room for the passes after f1 (D1's pass kinds).
pub const FIRST_FREE_ID: u8 = 7;

/// A pass that owns a range of pipeline keys.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum Pass {
    /// The main light's shadow cascades (the hybrid frame's, `passes/cascades.rs`).
    Cascades = 0,
    /// The core frame's geometry pass: every camera's G-buffer (C7b).
    Gbuffer = 1,
    /// The core frame's basic lit colour pass (F5).
    Colour = 2,
    /// Tone map and the finish's encode (D11a′).
    Tonemap = 3,
    /// Each camera's finish over the canvas (D23).
    Present = 4,
    /// The core frame's cascades: every cascaded light's, into `shadow.cascades`, with the cascade cache (C17).
    Shadows = 5,
    /// The core frame's local shadow maps: spot lights into `shadow.spot`, point lights' faces into `shadow.point`
    /// (C7a).
    LocalShadows = 6,
}

/// Every pass with a range, by id.
pub const PASSES: [Pass; 7] = [
    Pass::Cascades,
    Pass::Gbuffer,
    Pass::Colour,
    Pass::Tonemap,
    Pass::Present,
    Pass::Shadows,
    Pass::LocalShadows,
];

impl Pass {
    /// The key's high byte.
    #[inline]
    pub const fn id(self) -> u8 {
        self as u8
    }

    /// The pass's name, as the first part of its GPU objects' labels (ruling R24).
    pub const fn name(self) -> &'static str {
        match self {
            Pass::Cascades => "cascades",
            Pass::Gbuffer => "gbuffer",
            Pass::Colour => "colour",
            Pass::Tonemap => "tonemap",
            Pass::Present => "present",
            Pass::Shadows => "shadows",
            Pass::LocalShadows => "localShadows",
        }
    }

    /// The pass of id `id`; `None` for an id no pass has.
    pub const fn from_id(id: u8) -> Option<Pass> {
        match id {
            0 => Some(Pass::Cascades),
            1 => Some(Pass::Gbuffer),
            2 => Some(Pass::Colour),
            3 => Some(Pass::Tonemap),
            4 => Some(Pass::Present),
            5 => Some(Pass::Shadows),
            6 => Some(Pass::LocalShadows),
            _ => None,
        }
    }

    /// The pass's keys.
    pub const fn keys(self) -> Range<u32> {
        let first = (self.id() as u32) << LOCAL_BITS;
        first..first + (1 << LOCAL_BITS)
    }
}

/// The key of `pass`'s own value `local`; `None` when `local` does not fit in [`LOCAL_BITS`].
#[inline]
pub const fn key(pass: Pass, local: u32) -> Option<u32> {
    if local > LOCAL_MASK {
        None
    } else {
        Some(((pass.id() as u32) << LOCAL_BITS) | local)
    }
}

/// The pass whose range holds `key`; `None` for a key in no pass's range.
#[inline]
pub const fn pass_of(key: u32) -> Option<Pass> {
    Pass::from_id((key >> LOCAL_BITS) as u8)
}

/// `key`'s own bits: what its pass made it of.
#[inline]
pub const fn local(key: u32) -> u32 {
    key & LOCAL_MASK
}

/// What a source answers in `describe` for a key it has no pipeline for. Never reached through the manager: such a
/// source answers false in `module_text` first, which fails the key before a pipeline is described. A vertex-only
/// descriptor with no layout and the entry `none`, which a device refuses.
pub const fn unmade(shader: ShaderId) -> RenderPipelineDesc<'static> {
    RenderPipelineDesc {
        label: "none",
        shader,
        vertex_entry: "none",
        fragment_entry: None,
        layouts: &[],
        vertex_buffers: &[],
        topology: Topology::TriangleList,
        cull: CullMode::None,
        front_face: FrontFace::Ccw,
        depth: None,
        color_targets: &[],
        samples: 1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_key_routes_to_the_pass_whose_range_holds_it() {
        for pass in PASSES {
            let keys = pass.keys();
            assert_eq!(Pass::from_id(pass.id()), Some(pass));
            assert_eq!(pass_of(keys.start), Some(pass), "{pass:?} first key");
            assert_eq!(pass_of(keys.end - 1), Some(pass), "{pass:?} last key");
            assert_eq!(key(pass, 0), Some(keys.start));
            assert_eq!(key(pass, LOCAL_MASK), Some(keys.end - 1));
            assert_eq!(key(pass, LOCAL_MASK + 1), None, "a local value too wide");
            assert_eq!(local(key(pass, 0x1234).unwrap()), 0x1234);
        }
        // the ranges are consecutive and do not overlap
        for pair in PASSES.windows(2) {
            assert_eq!(pair[0].keys().end, pair[1].keys().start);
        }
        assert_eq!(PASSES.len(), usize::from(FIRST_FREE_ID));
    }

    #[test]
    fn the_shadow_passes_have_ids_5_and_6() {
        // seam S0a: the core frame's cascades (C17) and local shadow maps (C7a), after CM1's four
        assert_eq!((Pass::Shadows.id(), Pass::LocalShadows.id()), (5, 6));
        assert_eq!(pass_of(0x0500_0000), Some(Pass::Shadows));
        assert_eq!(pass_of(0x06FF_FFFF), Some(Pass::LocalShadows));
        assert_eq!(
            (Pass::Shadows.name(), Pass::LocalShadows.name()),
            ("shadows", "localShadows")
        );
        assert_eq!(FIRST_FREE_ID, 7);
    }

    #[test]
    fn the_cascade_keys_are_unchanged_and_the_free_ids_route_nowhere() {
        // `caster_key` values today: nine flag bits
        for caster_key in [0u32, 1, 0x1ff] {
            assert_eq!(pass_of(caster_key), Some(Pass::Cascades));
            assert_eq!(local(caster_key), caster_key);
        }
        for id in FIRST_FREE_ID..=u8::MAX {
            assert_eq!(Pass::from_id(id), None);
            assert_eq!(pass_of(u32::from(id) << LOCAL_BITS), None);
        }
    }
}
