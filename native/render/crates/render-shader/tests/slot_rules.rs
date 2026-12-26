//! The slots' rules and contexts agree with the contract, `src/engine/render/feature/slots.ts`: one rule a slot in
//! the slot table's order; a lighting slot's contexts give exactly what the contract lets its code read
//! (`GBUFFER_READS` and its own context, read from the file) and never the surface's; the shading models are the
//! contract's, in id order; and the generated context structs and constants are WGSL naga accepts.

mod common;

use render_shader::context::{
    contexts_wgsl, shading_models_wgsl, ShadingModel, BUILTIN_SHADERS, CONTEXTS, GBUFFER,
    SHADING_MODELS, SURFACE,
};
use render_shader::fill::{rule, SlotKind, SLOT_RULES};
use render_shader::slots::{SlotHalf, SLOTS};

const SLOTS_TS: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../../src/engine/render/feature/slots.ts"
);

fn slots_ts() -> String {
    std::fs::read_to_string(SLOTS_TS).expect("src/engine/render/feature/slots.ts")
}

/// The names of a `const NAME = ["a", "b"] as const;` line.
fn const_list(text: &str, name: &str) -> Vec<String> {
    let start = text
        .find(&format!("const {name} = ["))
        .unwrap_or_else(|| panic!("const {name}"));
    let rest = &text[start..];
    let list = &rest[rest.find('[').unwrap() + 1..rest.find(']').unwrap()];
    list.split(',')
        .map(|s| s.trim().trim_matches('"').to_owned())
        .filter(|s| !s.is_empty())
        .collect()
}

/// `slot → what its code may read`, for each `lighting(...)` entry of `SLOTS`: `PIXEL`, the named lists, and the
/// G-buffer's reads.
fn lighting_reads(text: &str) -> Vec<(String, Vec<String>)> {
    let gbuffer = const_list(text, "GBUFFER_READS");
    let pixel = const_list(text, "PIXEL");
    let start = text.find("export const SLOTS = {").unwrap();
    let end = start + text[start..].find("} as const").unwrap();
    let mut out = Vec::new();
    for line in text[start..end].lines() {
        let line = line.trim();
        let Some((name, maker)) = line.split_once(':') else {
            continue;
        };
        let Some(args) = maker.trim().strip_prefix("lighting(") else {
            continue;
        };
        let args = &args[..args.find(')').unwrap()];
        let mut reads: Vec<String> = gbuffer.iter().chain(&pixel).cloned().collect();
        for list in args.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            reads.extend(const_list(text, list));
        }
        reads.sort();
        out.push((name.trim().trim_matches('"').to_owned(), reads));
    }
    out
}

#[test]
fn there_is_one_rule_a_slot_in_the_tables_order() {
    assert_eq!(SLOT_RULES.len(), SLOTS.len());
    for (rule, slot) in SLOT_RULES.iter().zip(SLOTS.iter()) {
        assert_eq!(rule.slot, slot.name);
    }
}

#[test]
fn a_lighting_slot_sees_what_the_contract_lets_it_read_and_never_the_surface() {
    let contract = lighting_reads(&slots_ts());
    assert_eq!(
        contract.len(),
        SLOTS
            .iter()
            .filter(|s| s.half == SlotHalf::Lighting)
            .count()
    );
    for (slot, reads) in contract {
        let rule = rule(&slot).unwrap();
        let mut ours: Vec<String> = rule
            .contexts
            .iter()
            .flat_map(|c| c.fields.iter().map(|f| f.name.to_owned()))
            .collect();
        ours.sort();
        assert_eq!(ours, reads, "{slot}");
        assert!(rule.contexts.contains(&GBUFFER), "{slot}");
        assert!(!rule.contexts.contains(&SURFACE), "{slot}");
    }
    for (rule, slot) in SLOT_RULES.iter().zip(SLOTS.iter()) {
        if slot.half != SlotHalf::Lighting {
            assert!(
                !rule.contexts.contains(&GBUFFER),
                "{}: only lighting reads the G-buffer",
                slot.name
            );
        }
        if slot.half == SlotHalf::Vertex {
            assert!(
                rule.contexts.iter().all(|c| c.name == "VertexCtx"),
                "{}: a vertex slot sees the vertex",
                slot.name
            );
        }
        if let SlotKind::Value { target, .. } = rule.kind {
            assert!(!target.is_empty());
        }
    }
}

#[test]
fn the_shading_models_are_the_contracts() {
    let names: Vec<&str> = SHADING_MODELS.iter().map(|m| m.name()).collect();
    assert_eq!(names, const_list(&slots_ts(), "SHADING_MODELS"));
    for (id, model) in SHADING_MODELS.iter().enumerate() {
        assert_eq!(model.id() as usize, id);
        assert_eq!(ShadingModel::from_id(id as u32), Some(*model));
    }
    assert_eq!(ShadingModel::from_id(SHADING_MODELS.len() as u32), None);
    let builtins: Vec<&str> = BUILTIN_SHADERS.iter().map(|(n, _)| *n).collect();
    assert_eq!(
        builtins,
        [
            "lit",
            "unlit",
            "physical",
            "hair",
            "skin",
            "eye",
            "subsurface",
            "sprite-lit",
            "sprite-unlit"
        ]
    );
}

#[test]
fn the_generated_structs_and_constants_are_wgsl() {
    let text = format!("{}{}", contexts_wgsl(), shading_models_wgsl());
    let module = common::validated("contexts", &text);
    for context in CONTEXTS {
        let ty = module
            .types
            .iter()
            .find(|(_, t)| t.name.as_deref() == Some(context.name))
            .unwrap_or_else(|| panic!("{}", context.name));
        let naga::TypeInner::Struct { members, .. } = &ty.1.inner else {
            panic!()
        };
        let names: Vec<&str> = members.iter().map(|m| m.name.as_deref().unwrap()).collect();
        let ours: Vec<&str> = context.fields.iter().map(|f| f.name).collect();
        assert_eq!(names, ours);
    }
    assert_eq!(module.constants.len(), SHADING_MODELS.len());
}
