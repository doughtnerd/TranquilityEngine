//! Seam S0h of milestone CM3, the templates' half: the frame's four templates take slot code. For every slot of the
//! contract, one owner's code for it is composed into each template through [`Shaders::compose`], over a spread of each
//! template's variants, with and without a kind: where the table ([`render_shader::placed`]) says a template holds the
//! slot, some variant's text calls the code and naga validates every variant's; where it says another template holds
//! it, the code gives nothing and the text still validates; where no template holds it, the code is refused by name
//! with who brings the slot's point. The table is held to the document's rows (`layouts.md`, "Slots as placed") too.
//!
//! With no code, a template composes to what composer v0 gives it (`tests/frame.rs`): nothing of the slots is in it.

mod common;

use render_shader::fill::{rule, Contribution, SlotKind};
use render_shader::frame::{
    Code, FrameError, Plugin, Request, Shaders, Template, CASTER, COLOUR, GEOMETRY, LOCAL_CASTER,
};
use render_shader::colour::LIBRARY;
use render_shader::geometry::{GeometryVariant, MODULE};
use render_shader::key::ShaderKey;
use render_shader::kind::{Hook, Hooks};
use render_shader::placed::{
    has_marker, placed, IN_CASTER, IN_COLOUR, IN_GEOMETRY, IN_LOCAL_CASTER, PLACED, UNTIL_LAYERS,
};
use render_shader::slots::SLOTS;
use render_shader::Define;

use common::validated;

/// A scene kind of the test's own: a stream that moves the vertex.
const SCENE_KIND: Hooks = Hooks::NONE
    .with(
        Hook::VertexInputs,
        "    @location(8) kind_offset: vec3f,\n",
    )
    .with(
        Hook::Vertex,
        "fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.position = kind.position + (*in).kind_offset;
    return kind;
}
",
    );

/// A caster kind of the test's own.
const CASTER_KIND: Hooks = Hooks::NONE
    .with(
        Hook::VertexInputs,
        "    @location(8) kind_offset: vec3f,\n",
    )
    .with(
        Hook::CasterVertex,
        "fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.position = kind.position + (*in).kind_offset;
    return kind;
}
",
    );

/// The scene variants the code is composed into: none of the bits, all of them, and what lies between that a slot's
/// conditionals read (a cutout, a normal map, a mesh with no UV set, the crossfade).
fn scene_variants() -> Vec<GeometryVariant> {
    use GeometryVariant as V;
    [
        0,
        V::ALL_BITS,
        V::NORMAL,
        V::NORMAL | V::CUTOUT | V::TWO_SIDED | V::VERTEX_COLOR,
        V::NORMAL | V::UV | V::CUTOUT | V::BASE_COLOUR_MAP,
        V::UV | V::NORMAL_MAP | V::METAL_ROUGHNESS_MAP | V::EMISSIVE_MAP,
        V::NORMAL | V::UV | V::FADE,
    ]
    .into_iter()
    .map(V::new)
    .collect()
}

/// The cascades' caster's names, as the pass defines them (`passes/shadows/caster.rs`).
const CASTER_SETS: [&[&str]; 6] = [
    &[],
    &["NORMAL"],
    &["NORMAL", "CUTOUT", "FRAGMENT"],
    &["NORMAL", "CUTOUT", "TURN", "CLAMP", "FADE", "FRAGMENT"],
    &["CUTOUT", "FADE", "FRAGMENT"],
    &["CLAMP", "FRAGMENT"],
];

/// The local casters' (`passes/local_shadows/key.rs`).
const LOCAL_SETS: [&[&str]; 6] = [
    &[],
    &["NORMAL"],
    &["NORMAL", "CUTOUT", "FRAGMENT"],
    &["NORMAL", "CUTOUT", "TURN", "FADE", "POINT", "OVER", "FRAGMENT"],
    &["CUTOUT", "POINT", "FRAGMENT"],
    &["POINT", "FRAGMENT"],
];

/// Code that compiles in `slot` whatever the template: it reads and writes a field every template's context has.
fn probe(slot: &'static str) -> Contribution<'static> {
    let slot_rule = rule(slot).expect("a slot of the table");
    let lighting = slot_rule.contexts.iter().any(|c| c.name == "GBufferCtx");
    let (wgsl, reads): (&str, &[&str]) = match slot_rule.kind {
        SlotKind::Definitions => (
            match slot {
                "vertex.definitions" => "fn probe_of_vertex() -> f32 {\n    return 1.0;\n}",
                "fragment.top" => "const PROBE_TOP: f32 = 1.0;",
                _ => "fn probe_of_fragment() -> f32 {\n    return 1.0;\n}",
            },
            &[],
        ),
        SlotKind::Value { .. } => ("return value * surface.alpha;", &[]),
        SlotKind::Statement if lighting => ("pixel.frag_coord.x += 1.0;", &["frag_coord"]),
        SlotKind::Statement => {
            if slot_rule.contexts.iter().any(|c| c.name == "VertexCtx") {
                ("vertex.pos_world += vertex.normal * vertex.uv.x;\nvertex.pos_local += vec3f(f32(vertex.instance));", &[])
            } else {
                ("surface.alpha *= 0.5 + surface.uv.x + surface.pos_w.y;", &[])
            }
        }
    };
    Contribution::new("probe", slot, wgsl, reads)
}

/// What marks the probe's code in a composed text.
fn placed_text(slot: &str) -> String {
    match slot {
        "vertex.definitions" => "fn probe_of_vertex(".into(),
        "fragment.top" => "const PROBE_TOP".into(),
        "fragment.definitions" => "fn probe_of_fragment(".into(),
        _ => format!("probe__{}(", slot.replace('.', "_")),
    }
}

/// Each variant of `template` (its defines, its kind) with the probe for `slot`: the texts, or the refusal.
fn compose_all(
    template: &Template<'_>,
    variants: &[(Vec<Define<'static>>, Hooks)],
    slot: &'static str,
) -> Result<Vec<String>, FrameError> {
    let code = [Code::new(probe(slot))];
    let shaders = Shaders {
        shaders: &[],
        features: &[],
        plugins: &[Plugin {
            feature: None,
            code: &code,
        }],
    };
    variants
        .iter()
        .map(|(defines, hooks)| {
            shaders
                .compose(&Request {
                    template,
                    defines,
                    hooks,
                    key: &ShaderKey::new(0),
                })
                .map(|module| module.into_text())
        })
        .collect()
}

fn scene() -> Vec<(Vec<Define<'static>>, Hooks)> {
    let mut out = Vec::new();
    for variant in scene_variants() {
        for hooks in [Hooks::NONE, SCENE_KIND] {
            out.push((variant.defines().to_vec(), hooks));
        }
    }
    out
}

fn casters(sets: &[&[&'static str]]) -> Vec<(Vec<Define<'static>>, Hooks)> {
    let mut out = Vec::new();
    for names in sets {
        for hooks in [Hooks::NONE, CASTER_KIND] {
            out.push((names.iter().map(|n| Define::on(n)).collect(), hooks));
        }
    }
    out
}

#[test]
fn every_slot_is_placed_where_the_table_says_or_refused_by_name_and_naga_takes_every_text() {
    let templates: [(&Template<'_>, u8, Vec<(Vec<Define<'static>>, Hooks)>); 4] = [
        (&GEOMETRY, IN_GEOMETRY, scene()),
        (&COLOUR, IN_COLOUR, scene()),
        (&CASTER, IN_CASTER, casters(&CASTER_SETS)),
        (&LOCAL_CASTER, IN_LOCAL_CASTER, casters(&LOCAL_SETS)),
    ];
    let (mut held, mut later, mut texts) = (0, 0, 0);
    for row in &PLACED {
        for (template, bit, variants) in &templates {
            let got = compose_all(template, variants, row.slot);
            if row.templates == 0 {
                // no template holds it: refused by name, with who brings its point
                assert!(!row.until.is_empty(), "{}", row.slot);
                assert_eq!(
                    got.unwrap_err(),
                    FrameError::NotPlaced {
                        owner: "probe".into(),
                        slot: row.slot.into(),
                        template: template.name.into(),
                        until: row.until,
                    },
                    "{} in {}",
                    row.slot,
                    template.name
                );
                later += 1;
                continue;
            }
            assert!(row.until.is_empty(), "{}", row.slot);
            let got = got.unwrap_or_else(|e| panic!("{} in {}: {e}", row.slot, template.name));
            let mark = placed_text(row.slot);
            let mut called = 0;
            for (text, (defines, _)) in got.iter().zip(variants.iter()) {
                validated(
                    &format!("{} in {} {defines:?}", row.slot, template.name),
                    text,
                );
                texts += 1;
                called += usize::from(text.contains(&mark));
            }
            if row.templates & bit != 0 {
                assert!(called > 0, "{} is not placed in {}", row.slot, template.name);
                held += 1;
            } else {
                assert_eq!(called, 0, "{} is placed in {}", row.slot, template.name);
            }
        }
    }
    // 36 slots have a point today: the geometry template holds 21 of them, the colour template 34 (the 14 lighting
    // slots are its alone), each caster 11
    assert_eq!(held, 21 + 34 + 11 + 11);
    // the layers' 11 have none, in each of the four templates
    assert_eq!(later, 11 * 4);
    println!("{texts} texts validated");
}

#[test]
fn the_table_is_the_templates_markers_and_the_contracts_slots() {
    assert_eq!(PLACED.len(), SLOTS.len());
    for (row, slot) in PLACED.iter().zip(SLOTS.iter()) {
        assert_eq!(row.slot, slot.name, "the table follows the contract's order");
    }
    // the colour template has what its own text holds and what the geometry template holds outside its geometry
    // outputs (which the library form leaves out)
    let geometry = GEOMETRY.source;
    let library = geometry
        .split("#ifndef GEOMETRY_LIBRARY")
        .next()
        .expect("the geometry outputs are the template's last part");
    for row in &PLACED {
        for (bit, name, holds) in [
            (IN_GEOMETRY, "geometry", has_marker(geometry, row.slot)),
            (
                IN_COLOUR,
                "colour",
                has_marker(COLOUR.source, row.slot)
                    || has_marker(library, row.slot)
                    || LIBRARY.iter().any(|(name, chunk)| *name != MODULE && has_marker(chunk, row.slot)),
            ),
            (IN_CASTER, "caster", has_marker(CASTER.source, row.slot)),
            (
                IN_LOCAL_CASTER,
                "local_caster",
                has_marker(LOCAL_CASTER.source, row.slot),
            ),
        ] {
            assert_eq!(row.templates & bit != 0, holds, "{} in {name}", row.slot);
        }
        assert_eq!(row.templates == 0, !row.until.is_empty(), "{}", row.slot);
    }
    assert_eq!(PLACED.iter().filter(|p| p.until == UNTIL_LAYERS).count(), 11);
    // every lighting slot of the contract is the colour template's alone
    let lighting = SLOTS.iter().filter(|slot| slot.half == render_shader::slots::SlotHalf::Lighting);
    assert_eq!(lighting.clone().count(), 14);
    for slot in lighting {
        assert_eq!(placed(slot.name).unwrap().templates, IN_COLOUR, "{}", slot.name);
    }
}

/// The names in a row's "Templates" cell, as the table's bits.
fn templates_of(cell: &str) -> u8 {
    let mut bits = 0;
    for name in cell.split(',').map(str::trim) {
        bits |= match name {
            "geometry" => IN_GEOMETRY,
            "colour" => IN_COLOUR,
            "caster" => IN_CASTER,
            "local caster" => IN_LOCAL_CASTER,
            "all four" => IN_GEOMETRY | IN_COLOUR | IN_CASTER | IN_LOCAL_CASTER,
            other => panic!("`{other}` is no template"),
        };
    }
    bits
}

#[test]
fn the_documents_rows_are_the_table() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../../docs/design/0827-render-core/layouts.md"
    );
    let doc = std::fs::read_to_string(path).expect("layouts.md");
    let section = doc
        .split("### Slots as placed")
        .nth(1)
        .expect("the subsection \"Slots as placed\"");
    // to the next heading, of a section or a subsection
    let section = section.split("\n##").next().unwrap();
    let mut seen = 0;
    for line in section.lines() {
        let Some(rest) = line.strip_prefix("| `") else {
            continue;
        };
        let cells: Vec<&str> = rest.split('|').map(str::trim).collect();
        let slot = cells[0].trim_end_matches('`');
        let row = placed(slot).unwrap_or_else(|| panic!("the document's `{slot}` is no slot"));
        if row.templates == 0 {
            assert_eq!(cells[1], row.until, "{slot}");
        } else {
            assert_eq!(templates_of(cells[1]), row.templates, "{slot}");
        }
        seen += 1;
    }
    assert_eq!(seen, PLACED.len(), "a row a slot");
}
