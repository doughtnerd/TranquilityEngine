//! The core frame's caster pipelines (task C17): which key a draw has, the shader variant a key is made of, and the
//! vertex buffer and raster state it is drawn with. Pure: no table, no device.
//!
//! **A key's local value** (`keys::Pass::Shadows`' range): `render_abi`'s `caster_key` bits as the hybrid's cascade pass
//! gives them (`passes/cascades.rs`: the mesh's `NORMAL` and `UV`, the cascade's `CLAMP` and `FLIP_Y`, the material's
//! `CUTOUT` and `DOUBLE_SIDED`, the batch's `FADE`, the handedness `MIRRORED` and `SPLIT`), then two bits of the core
//! frame's own: [`TURN`] (a cutout whose UV set turns, the material's `uv_rotation`: the geometry pass's
//! `transform_uv`) and [`COLOUR`] (the mesh's vertices carry a colour after the UV set, revision 9's layouts, which the
//! shader does not read but the vertex stride counts), and [`HASHED`] (a cutout tested against a hashed threshold).
//! They are held in the local value in their own order ([`encode`]); a key's module is the ones that change the
//! shader's text ([`module_of`]); then the generation of the pass's layouts from [`GENERATION_SHIFT`], so a key names
//! the layouts it is described with.
//!
//! **The shader** is the hybrid's (`native/render/shaders/caster.wgsl`, `passes/shader.rs`' built-in text): the same
//! arithmetic, line for line Babylon's shadow map shader, with two variants added, for [`TURN`] (`#ifdef TURN`, a
//! cutout's UV set turned before its scale and offset) and [`HASHED`], which no hybrid key defines.

use render_abi::tables::caster_key;
use render_device::{CullMode, FrontFace, VertexAttribute, VertexFormat};

/// The `caster_key` bits a key may have.
pub(super) const CASTER_BITS: u32 = caster_key::NORMAL
    | caster_key::UV
    | caster_key::CLAMP
    | caster_key::CUTOUT
    | caster_key::FADE
    | caster_key::DOUBLE_SIDED
    | caster_key::MIRRORED
    | caster_key::FLIP_Y
    | caster_key::SPLIT;
/// The cutout's UV set turns (the material's `uv_rotation`): the shader's `TURN`. Only with `CUTOUT`.
pub(super) const TURN: u32 = 1 << 9;
/// The mesh's vertices carry a colour after the UV set: the vertex stride is 16 bytes longer.
pub(super) const COLOUR: u32 = 1 << 10;
/// The cutout's alpha is tested against a hashed threshold, not the cutoff itself, as the scene's
/// `GeometryVariant::ALPHA_HASHED` (the material's `surface_flags::HASHED_ALPHA`): the shader's `HASHED`. Only with
/// `CUTOUT`.
pub(super) const HASHED: u32 = 1 << 11;
/// **Reserved** (seam S0h; no draw has it and the templates have no `#ifdef` of it yet): a blended surface with a depth prepass casts through its alpha (ruling R100). Task D5a fills it.
pub(super) const BLENDED: u32 = 1 << 12;
/// **Reserved:** the vertex stage declares every attribute the mesh has (its UV set without a cutout, its colour,
/// and the streams of the key's mask), for a caster whose material's vertex slots read them: what moves a surface
/// moves its shadow (ruling R100). Task D5a fills it.
pub(super) const ATTRIBUTES: u32 = 1 << 13;
/// The bits reserved: a place each in a key's local value, so the task that fills one moves no key.
pub(super) const RESERVED_BITS: u32 = BLENDED | ATTRIBUTES;
/// Every bit a draw's bits may have.
pub(super) const KEY_BITS: u32 = CASTER_BITS | TURN | COLOUR | HASHED;
/// Where a key's generation starts: above every bit a draw has and the reserved ones.
pub(super) const GENERATION_SHIFT: u32 = 14;
// no reserved bit is one a draw has yet, and each has a place below the generation
const _: () = assert!(RESERVED_BITS & KEY_BITS == 0 && (KEY_BITS | RESERVED_BITS).count_ones() <= GENERATION_SHIFT);

/// A key's local value holds the bits in this order: five that change the shader's text first, those that do not, then
/// the text's bits filled since, each at the place kept for it ([`module_of`] gathers the text's).
const ORDER: [u32; GENERATION_SHIFT as usize] = [
    caster_key::NORMAL,
    caster_key::CUTOUT,
    caster_key::CLAMP,
    caster_key::FADE,
    TURN,
    caster_key::UV,
    caster_key::DOUBLE_SIDED,
    caster_key::MIRRORED,
    caster_key::FLIP_Y,
    caster_key::SPLIT,
    COLOUR,
    HASHED,
    // reserved (seam S0h): each changes the shader's text, so its task adds its place to `module_of`
    BLENDED,
    ATTRIBUTES,
];
/// The bits [`module_of`] gives: the low places of a local value that change the shader's text, then [`HASHED`]'s.
pub(super) const MODULE_BITS: u32 = LOW_TEXT_BITS + 1;
const LOW_TEXT_BITS: u32 = 5;
const HASHED_PLACE: u32 = 11;

/// A draw's bits as a key's local value below the generation.
pub(super) fn encode(bits: u32) -> u32 {
    let mut local = 0;
    for (at, &bit) in ORDER.iter().enumerate() {
        if bits & bit != 0 {
            local |= 1 << at;
        }
    }
    local
}

/// The draw's bits of a key's local value below the generation.
pub(super) fn decode(local: u32) -> u32 {
    let mut bits = 0;
    for (at, &bit) in ORDER.iter().enumerate() {
        if local & (1 << at) != 0 {
            bits |= bit;
        }
    }
    bits
}

/// Whether `bits` (a key's local value below the generation) is one a draw can have.
pub(super) fn bits_are_valid(bits: u32) -> bool {
    let cutout = bits & caster_key::CUTOUT != 0;
    let double = bits & caster_key::DOUBLE_SIDED != 0;
    let handed = bits & (caster_key::MIRRORED | caster_key::SPLIT) != 0;
    bits & !KEY_BITS == 0
        && !(cutout && bits & caster_key::UV == 0)
        && !(bits & (TURN | HASHED) != 0 && !cutout)
        && !(double && handed)
}

/// The shader's names `bits` defines, into `out`; how many. A variant with a fragment stage (`CLAMP`, `CUTOUT`,
/// `FADE`) defines `FRAGMENT`.
pub(super) fn defines(bits: u32, out: &mut [&'static str; 7]) -> usize {
    let mut count = 0;
    for (bit, name) in [
        (caster_key::NORMAL, "NORMAL"),
        (caster_key::CUTOUT, "CUTOUT"),
        (caster_key::CLAMP, "CLAMP"),
        (caster_key::FADE, "FADE"),
        (TURN, "TURN"),
        (HASHED, "HASHED"),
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
    count
}

/// Whether `bits`' pipeline has a fragment stage.
pub(super) fn has_fragment(bits: u32) -> bool {
    bits & (caster_key::CLAMP | caster_key::CUTOUT | caster_key::FADE) != 0
}

/// The module a key's local value is made of: the bits that change the shader's text, [`MODULE_BITS`] of them.
pub(super) fn module_of(local: u32) -> u32 {
    local & ((1 << LOW_TEXT_BITS) - 1) | (local >> HASHED_PLACE & 1) << (MODULE_BITS - 1)
}

/// The vertex buffer `bits`' pipeline reads: the stride of the mesh's layout (position, then the normal, the UV set
/// and the colour it has), and the attributes the variant declares (the position; the normal; the UV set only where
/// it is tested).
pub(super) fn vertex_attributes(bits: u32) -> (u32, [VertexAttribute; 3], usize) {
    let normal = bits & caster_key::NORMAL != 0;
    let uv = bits & caster_key::UV != 0;
    let stride = 12
        + if normal { 12 } else { 0 }
        + if uv { 8 } else { 0 }
        + if bits & COLOUR != 0 { 16 } else { 0 };
    let position = VertexAttribute {
        location: 0,
        offset: 0,
        format: VertexFormat::Float32x3,
    };
    let mut attributes = [position; 3];
    let mut count = 1;
    if normal {
        attributes[count] = VertexAttribute {
            location: 1,
            offset: 12,
            format: VertexFormat::Float32x3,
        };
        count += 1;
    }
    if bits & caster_key::CUTOUT != 0 {
        attributes[count] = VertexAttribute {
            location: 2,
            offset: if normal { 24 } else { 12 },
            format: VertexFormat::Float32x2,
        };
        count += 1;
    }
    (stride, attributes, count)
}

/// The vertex entry point, the cull mode and the front face of `bits`' pipeline, as the hybrid's: back faces culled
/// unless two-sided; the engine's meshes wind clockwise seen from the front, drawn into a map upside down (`FLIP_Y`)
/// that turns the winding, and so does a mirroring matrix.
pub(super) fn raster(bits: u32) -> (&'static str, CullMode, FrontFace) {
    let mirrored = bits & caster_key::MIRRORED != 0;
    let flipped = bits & caster_key::FLIP_Y != 0;
    let entry = match (bits & caster_key::SPLIT != 0, mirrored) {
        (false, _) => "vertex_all",
        (true, false) => "vertex_plain",
        (true, true) => "vertex_mirrored",
    };
    let cull = if bits & caster_key::DOUBLE_SIDED != 0 {
        CullMode::None
    } else {
        CullMode::Back
    };
    let front = if flipped != mirrored {
        FrontFace::Cw
    } else {
        FrontFace::Ccw
    };
    (entry, cull, front)
}

/// A label's feature for `bits`: what kind of caster the pipeline draws.
pub(super) fn feature(bits: u32) -> &'static str {
    if bits & caster_key::CUTOUT != 0 {
        "cutout"
    } else {
        "solid"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_turn_or_a_cutout_needs_what_it_reads_and_two_sided_takes_no_handedness() {
        let cutout = caster_key::CUTOUT | caster_key::UV;
        assert!(bits_are_valid(cutout | TURN));
        assert!(!bits_are_valid(caster_key::CUTOUT));
        assert!(!bits_are_valid(TURN | caster_key::UV));
        assert!(!bits_are_valid(
            caster_key::DOUBLE_SIDED | caster_key::SPLIT
        ));
        assert!(!bits_are_valid(1 << GENERATION_SHIFT));
        assert!(bits_are_valid(COLOUR | caster_key::NORMAL));
    }

    #[test]
    fn the_reserved_bits_have_places_of_their_own_and_no_draw_has_one_yet() {
        // a place each above the bits a draw has, below the generation: filling one moves no key
        for (at, bit) in [BLENDED, ATTRIBUTES].into_iter().enumerate() {
            assert_eq!(encode(bit), 1 << (12 + at));
            assert_eq!(decode(encode(bit)), bit);
            assert!(encode(bit) < 1 << GENERATION_SHIFT);
            assert!(!bits_are_valid(bit | caster_key::NORMAL), "reserved, not a draw's");
        }
        assert_eq!(RESERVED_BITS & KEY_BITS, 0);
        // every bit a draw has keeps the place it had, the hashed cutout's the one kept for it (task D3′)
        assert_eq!(encode(KEY_BITS), (1 << 12) - 1);
        assert_eq!(encode(HASHED), 1 << 11);
    }

    #[test]
    fn a_hashed_cutout_is_a_module_of_its_own_and_needs_the_cutout() {
        let cutout = caster_key::CUTOUT | caster_key::UV;
        assert!(bits_are_valid(cutout | HASHED));
        assert!(!bits_are_valid(HASHED | caster_key::UV));
        let mut names = [""; 7];
        let count = defines(cutout | HASHED | TURN, &mut names);
        assert_eq!(&names[..count], &["CUTOUT", "TURN", "HASHED", "FRAGMENT"]);
        // every set of the text's bits its own module, within the bits a module has
        let text = [caster_key::NORMAL, caster_key::CUTOUT, caster_key::CLAMP, caster_key::FADE, TURN, HASHED];
        let mut seen = alloc::vec::Vec::new();
        for set in 0..1u32 << text.len() {
            let bits = (0..text.len()).filter(|at| set & (1 << at) != 0).fold(0, |bits, at| bits | text[at]);
            let module = module_of(encode(bits | COLOUR | caster_key::FLIP_Y | caster_key::SPLIT));
            assert!(module < 1 << MODULE_BITS && !seen.contains(&module), "{bits:#x}");
            seen.push(module);
        }
    }

    #[test]
    fn the_stride_counts_every_attribute_of_the_meshs_layout() {
        use render_abi::tables::mesh_vertex_layout as layout;
        for (vertex_layout, bits) in [
            (layout::POSITION, 0),
            (layout::POSITION_UV, caster_key::UV),
            (layout::POSITION_NORMAL, caster_key::NORMAL),
            (
                layout::POSITION_NORMAL_UV,
                caster_key::NORMAL | caster_key::UV,
            ),
            (layout::POSITION_COLOR, COLOUR),
            (layout::POSITION_UV_COLOR, caster_key::UV | COLOUR),
            (layout::POSITION_NORMAL_COLOR, caster_key::NORMAL | COLOUR),
            (
                layout::POSITION_NORMAL_UV_COLOR,
                caster_key::NORMAL | caster_key::UV | COLOUR,
            ),
        ] {
            assert_eq!(
                Some(vertex_attributes(bits).0),
                layout::stride(vertex_layout)
            );
        }
        let (_, attributes, count) =
            vertex_attributes(caster_key::NORMAL | caster_key::UV | caster_key::CUTOUT | COLOUR);
        assert_eq!(count, 3);
        assert_eq!(attributes[2].offset, 24);
    }

    #[test]
    fn the_fragment_stage_and_the_turn_are_defined_by_the_bits_that_need_them() {
        let mut names = [""; 7];
        let count = defines(caster_key::CUTOUT | caster_key::UV | TURN, &mut names);
        assert_eq!(&names[..count], &["CUTOUT", "TURN", "FRAGMENT"]);
        let count = defines(caster_key::NORMAL | caster_key::FLIP_Y, &mut names);
        assert_eq!(&names[..count], &["NORMAL"]);
        // the bits that change no text share a module
        let text = caster_key::NORMAL | caster_key::CUTOUT | caster_key::UV | TURN;
        let other = caster_key::FLIP_Y | caster_key::SPLIT | caster_key::MIRRORED | COLOUR;
        assert_eq!(module_of(encode(text | other)), module_of(encode(text)));
        assert_ne!(
            module_of(encode(text)),
            module_of(encode(caster_key::NORMAL))
        );
        assert_eq!(module_of(encode(other)), 0);
    }

    #[test]
    fn a_keys_local_value_holds_every_bit_once_the_texts_bits_lowest() {
        for bits in 0..=KEY_BITS {
            if bits & !KEY_BITS == 0 {
                assert_eq!(decode(encode(bits)), bits);
                assert!(encode(bits) < 1 << GENERATION_SHIFT);
            }
        }
        assert_eq!(encode(caster_key::NORMAL | caster_key::CUTOUT), 0b11);
    }

    #[test]
    fn the_winding_turns_with_the_flip_and_with_a_mirror() {
        assert_eq!(raster(0), ("vertex_all", CullMode::Back, FrontFace::Ccw));
        assert_eq!(
            raster(caster_key::FLIP_Y),
            ("vertex_all", CullMode::Back, FrontFace::Cw)
        );
        assert_eq!(
            raster(caster_key::FLIP_Y | caster_key::MIRRORED | caster_key::SPLIT),
            ("vertex_mirrored", CullMode::Back, FrontFace::Ccw)
        );
        assert_eq!(raster(caster_key::DOUBLE_SIDED).1, CullMode::None);
    }
}
