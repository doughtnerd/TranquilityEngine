//! The composer's slot table agrees with the contract, `src/engine/render/feature/slots.ts` (`SLOTS`, task A11): the
//! same names in the same order, each with the same stage and half. Read from the file itself, so a slot added or
//! changed there fails here until `src/slots.rs` follows.

use render_shader::slots::{SlotHalf, SlotStage, SLOTS};

const SLOTS_TS: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../../src/engine/render/feature/slots.ts"
);

/// `(name, stage, half)` of each entry of `export const SLOTS = { ... }`, in order. An entry is a line
/// `<name>: <maker>(...)`, the name bare or quoted; the makers are `vertex`, `surface`, `output` and `lighting`.
fn contract() -> Vec<(String, &'static str, &'static str)> {
    let text = std::fs::read_to_string(SLOTS_TS).expect("src/engine/render/feature/slots.ts");
    let start = text
        .find("export const SLOTS = {")
        .expect("the SLOTS table");
    let end = start
        + text[start..]
            .find("} as const")
            .expect("the end of the SLOTS table");
    let mut out = Vec::new();
    for line in text[start..end].lines().skip(1) {
        let line = line.trim();
        if line.is_empty()
            || line.starts_with("//")
            || line.starts_with("/*")
            || line.starts_with('*')
        {
            continue;
        }
        let (name, maker) = line
            .split_once(':')
            .unwrap_or_else(|| panic!("an entry of SLOTS: {line}"));
        let name = name.trim().trim_matches('"').to_owned();
        let maker = maker.trim();
        let (stage, half) = if maker.starts_with("vertex(") {
            ("vertex", "vertex")
        } else if maker.starts_with("surface(") {
            ("fragment", "surface")
        } else if maker.starts_with("output(") {
            ("fragment", "output")
        } else if maker.starts_with("lighting(") {
            ("fragment", "lighting")
        } else {
            panic!("an entry of SLOTS with a maker this test does not know: {line}")
        };
        out.push((name, stage, half));
    }
    out
}

#[test]
fn the_slot_table_is_slots_ts() {
    let contract = contract();
    let ours: Vec<(String, &str, &str)> = SLOTS
        .iter()
        .map(|s| (s.name.to_owned(), s.stage.name(), s.half.name()))
        .collect();
    assert_eq!(ours, contract);
    assert_eq!(SLOTS.len(), 47);
}

#[test]
fn the_names_of_stages_and_halves_are_the_contracts() {
    assert_eq!(
        [SlotStage::Vertex.name(), SlotStage::Fragment.name()],
        ["vertex", "fragment"]
    );
    assert_eq!(
        [
            SlotHalf::Vertex.name(),
            SlotHalf::Surface.name(),
            SlotHalf::Lighting.name(),
            SlotHalf::Output.name()
        ],
        ["vertex", "surface", "lighting", "output"]
    );
}
