//! Seam S0c of milestone CM3: the kinds' hooks in the geometry and colour templates. The goldens below were pinned on
//! the templates before they had hooks: a variant with no kind composes to exactly those bytes, so they must never be
//! pinned again for a change that only adds hooks.

use render_shader::fnv1a64;
use render_shader::geometry::GeometryVariant;

/// How many canonical geometry variants there are.
const VARIANT_COUNT: usize = 400;
/// FNV-1a 64 over every variant's geometry text, in variant order, each preceded by its bits (2 bytes, LE).
const GEOMETRY_DIGEST: u64 = 0x5d08_dc25_8618_b1c9;
/// The same over every variant's colour text.
const COLOUR_DIGEST: u64 = 0x7bc1_64d4_ccdb_5341;

fn digest(texts: &[(GeometryVariant, String)]) -> u64 {
    let mut bytes = Vec::new();
    for (variant, text) in texts {
        bytes.extend_from_slice(&variant.bits().to_le_bytes());
        bytes.extend_from_slice(text.as_bytes());
    }
    fnv1a64(&bytes)
}

fn geometry_texts() -> Vec<(GeometryVariant, String)> {
    GeometryVariant::all()
        .map(|v| {
            let text = v
                .compose()
                .unwrap_or_else(|e| panic!("{v:?}: {e}"))
                .into_text();
            (v, text)
        })
        .collect()
}

fn colour_texts() -> Vec<(GeometryVariant, String)> {
    GeometryVariant::all()
        .map(|v| {
            let text = render_shader::colour::compose(v)
                .unwrap_or_else(|e| panic!("{v:?}: {e}"))
                .into_text();
            (v, text)
        })
        .collect()
}

#[test]
fn every_variant_without_a_kind_composes_to_the_text_pinned_before_the_hooks() {
    let geometry = geometry_texts();
    let colour = colour_texts();
    let (g, c) = (digest(&geometry), digest(&colour));
    println!(
        "variants {} geometry {g:#018x} colour {c:#018x}",
        geometry.len()
    );
    assert_eq!(geometry.len(), VARIANT_COUNT, "the canonical variants moved");
    assert_eq!(g, GEOMETRY_DIGEST, "the geometry texts moved");
    assert_eq!(c, COLOUR_DIGEST, "the colour texts moved");
}
