//! What a draw's pipeline key is made of (CM3, seam S0e): the one place a record-drawing pass's **full key**
//! (`pipeline::keys::FullKey`) is put together and taken apart, for the two scene passes (geometry, colour) and the
//! two caster passes (cascades, local maps).
//!
//! A pass keeps its own bits (its `local` value: the template's variant, its raster and target bits) and asks this
//! file for the full key of `local` and what the draw is **of** ([`Of`]: today its kind and its vertex streams). The
//! full key is what the pass's table interns (`KeyTable::key`) and what its pipeline source reads back
//! ([`scene_parts`], [`caster_parts`]) to compose the module and describe the pipeline.
//!
//! **Task D2 (the link) fills this file**: a material's shader key (`render_shader::key::ShaderKey`: the shader's id
//! and the features past the variant) becomes part of [`Of`], read from the record in [`Of::record`], written into
//! `FullKey::shader` here and handed back by the two `_parts`. The four pass files hold an [`Of`] where they held a
//! kind and a stream mask and name no field of it but through this file, so the link changes this file and the
//! pass files D2 already has, never `scene.rs`, `caster_draws.rs` or `pipeline/keys.rs`.
//!
//! Pure data: no device, no allocation.

use render_shader::geometry::GeometryVariant;

use super::kinds::DrawRecord;
use super::scene::VARIANT_BITS;
use crate::pipeline::keys::FullKey;

/// What a draw's key is of beyond its pass's own bits: its kind (whose chunks fill the template's hooks) and its
/// vertex streams (`mesh_streams`). The default is the plain mesh kind's with no stream: the colour pass's fill.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Of {
    pub kind: u8,
    pub streams: u16,
}

impl Of {
    /// What `record`'s key is of.
    pub(super) fn record(record: &DrawRecord) -> Self {
        Of {
            kind: record.kind,
            streams: record.streams,
        }
    }

    /// What `full` is of.
    fn full(full: &FullKey) -> Self {
        Of {
            kind: full.kind,
            streams: full.streams,
        }
    }
}

/// A scene pass's full key of the local value `local` (the variant in its low [`VARIANT_BITS`], then the scene
/// passes' shared three and the pass's own), for a draw of `of`, described with the layouts of `generation`: the
/// variant is the shader key's first features, the bits above it the key's `state`.
pub(super) fn scene(generation: u32, local: u32, of: Of) -> FullKey {
    let mut full = FullKey {
        generation,
        state: local >> VARIANT_BITS,
        streams: of.streams,
        kind: of.kind,
        ..FullKey::default()
    };
    full.shader.features[0] = u64::from(local & ((1 << VARIANT_BITS) - 1));
    full
}

/// What [`scene`] was made of: the generation, the bits beyond the variant (as a local value has them), the variant,
/// and what the draw is of.
pub(super) fn scene_parts(full: &FullKey) -> (u32, u32, GeometryVariant, Of) {
    (
        full.generation,
        full.state << VARIANT_BITS,
        GeometryVariant::new(full.shader.features[0] as u16),
        Of::full(full),
    )
}

/// A shadow pass's full key of `local` (the draw's bits as the pass's keys order them, the bits that change the
/// shader's text lowest: the shader key's first features), for a caster of `of`, described with the layouts of
/// `generation`.
pub(super) fn caster(generation: u32, local: u32, of: Of) -> FullKey {
    let mut full = FullKey {
        generation,
        streams: of.streams,
        kind: of.kind,
        ..FullKey::default()
    };
    full.shader.features[0] = u64::from(local);
    full
}

/// What [`caster`] was made of: the generation, the local value, and what the caster is of.
pub(super) fn caster_parts(full: &FullKey) -> (u32, u32, Of) {
    (
        full.generation,
        full.shader.features[0] as u32,
        Of::full(full),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_key_gives_back_what_it_was_made_of() {
        let of = Of {
            kind: 9,
            streams: 0x21,
        };
        // a scene pass's: the variant below, the pass's bits above
        let variant = (1 << VARIANT_BITS) - 3;
        let local = 0b101 << VARIANT_BITS | variant;
        let full = scene(7, local, of);
        assert_eq!(
            scene_parts(&full),
            (7, 0b101 << VARIANT_BITS, GeometryVariant::new(variant as u16), of)
        );
        assert_eq!((full.kind, full.streams, full.shader.shader), (9, 0x21, 0));
        // a caster's: its local value whole
        let full = caster(3, 0x1ff, of);
        assert_eq!(caster_parts(&full), (3, 0x1ff, of));
        // what a draw is of is part of the key
        assert_ne!(scene(7, local, of), scene(7, local, Of::default()));
        assert_ne!(caster(3, 0x1ff, of), caster(3, 0x1ff, Of::default()));
    }
}
