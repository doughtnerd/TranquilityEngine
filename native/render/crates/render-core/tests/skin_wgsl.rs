//! The skin kind's WGSL names the layout's constants and words (task D14 part 1): every `const NAME: u32 = Nu;` of
//! the kernel and of the kind's two chunks is a constant of `render_core::skin::layout` with the same value, every
//! constant the two must agree on is declared, a run has the layout's words in the layout's order, the pass spec
//! binds what the kernel declares, and the chunks declare the kind's data at the bindings its records' buffers are
//! bound at. (That the texts compile is render-shader's `kinds_skin.rs`, which has naga.)

use render_abi::tables::SKIN_OUTPUT_STRIDE;
use render_core::graph::spec::{Bind, STAGE_STORAGE_MOST};
use render_core::passes::kinds::data;
use render_core::skin::layout as l;
use render_core::skin::{kernels, SPEC};

const KERNEL: &[(&str, u32)] = &[
    ("WORKGROUP", l::WORKGROUP),
    ("NONE", l::NONE),
    ("RUN_SEED", l::RUN_SEED),
    ("WORK_WORDS", l::WORK_WORDS as u32),
    ("PALETTE_FLOATS", l::PALETTE_FLOATS as u32),
    ("MORPH_WORDS", l::MORPH_WORDS as u32),
    ("OUT_VECTORS", l::OUT_VECTORS as u32),
];

const SCENE: &[(&str, u32)] = &[
    ("SKIN_FIRST_SHIFT", l::FIRST_SHIFT),
    ("SKIN_FLAGS_MASK", l::FLAGS_MASK),
    ("SKIN_OUT_VECTORS", l::OUT_VECTORS as u32),
];

const CASTER: &[(&str, u32)] = &[("SKIN_OUT_VECTORS", l::OUT_VECTORS as u32)];

/// The `const NAME: u32 = Nu;` lines of `text`.
fn constants(text: &str) -> Vec<(&str, u32)> {
    text.lines()
        .filter_map(|line| {
            let rest = line.trim().strip_prefix("const ")?;
            let (name, value) = rest.split_once(": u32 = ")?;
            let digits = value.trim_end_matches(';').trim_end_matches('u');
            Some((name, digits.parse().expect("a u32 constant")))
        })
        .collect()
}

/// The `const NAME: f32 = N;` lines of `text`.
fn floats(text: &str) -> Vec<(&str, f32)> {
    text.lines()
        .filter_map(|line| {
            let rest = line.trim().strip_prefix("const ")?;
            let (name, value) = rest.split_once(": f32 = ")?;
            Some((name, value.trim_end_matches(';').parse().expect("an f32 constant")))
        })
        .collect()
}

/// The `u32` members of `struct name` in `text`, in order.
fn members<'a>(text: &'a str, name: &str) -> Vec<&'a str> {
    let start = text.find(&format!("struct {name} {{")).unwrap_or_else(|| panic!("struct {name}"));
    let body = &text[start..];
    let body = &body[body.find('{').unwrap() + 1..body.find('}').unwrap()];
    body.lines()
        .filter_map(|line| {
            let (member, kind) = line.trim().trim_end_matches(',').split_once(": ")?;
            assert_eq!(kind, "u32", "{name}.{member}");
            Some(member)
        })
        .collect()
}

#[test]
fn every_constant_of_the_wgsl_is_the_layouts_and_every_one_is_declared() {
    for (what, text, layout) in [
        ("the kernel", kernels::SKIN, KERNEL),
        ("the scene chunk", kernels::SCENE_VERTEX, SCENE),
        ("the caster chunk", kernels::CASTER_VERTEX, CASTER),
    ] {
        let found = constants(text);
        for (name, value) in &found {
            let expected = layout.iter().find(|(known, _)| known == name);
            assert_eq!(expected.map(|(_, value)| value), Some(value), "{what}: const {name} is not the layout's");
        }
        for (name, _) in layout {
            assert!(found.iter().any(|(declared, _)| declared == name), "{what}: const {name} is not declared");
        }
    }
    assert_eq!(floats(kernels::SKIN), [("WEIGHT_LEAST", l::WEIGHT_LEAST), ("UNIT_LEAST", l::UNIT_LEAST)]);
    // the workgroup's size is the constant's (an attribute cannot name it in every WGSL the engine meets)
    assert_eq!(kernels::SKIN.matches(&format!("@workgroup_size({})", l::WORKGROUP)).count(), 1);
    // the outputs' strides are the vectors the texts index by
    assert_eq!(l::OUT_VECTORS as u32 * 16, SKIN_OUTPUT_STRIDE);
    assert_eq!(l::PREVIOUS_STRIDE, 16);
    // a first vertex has room above the flags for every vertex the outputs may hold
    assert!(u64::from(l::VERTICES_MOST) << l::FIRST_SHIFT <= 1 << 32);
    assert_eq!(l::FLAGS_MASK, (1 << l::FIRST_SHIFT) - 1);
}

#[test]
fn a_run_has_the_layouts_words_in_the_layouts_order() {
    let run = members(kernels::SKIN, "Run");
    for (member, word) in [
        ("vertices", l::RUN_VERTICES),
        ("at", l::RUN_AT),
        ("stride", l::RUN_STRIDE),
        ("normal", l::RUN_NORMAL),
        ("tangent", l::RUN_TANGENT),
        ("joints", l::RUN_JOINTS),
        ("influences", l::RUN_INFLUENCES),
        ("morphs", l::RUN_MORPHS),
        ("targets", l::RUN_TARGETS),
        ("palette", l::RUN_PALETTE),
        ("palette_joints", l::RUN_PALETTE_JOINTS),
        ("weights", l::RUN_WEIGHTS),
        ("out", l::RUN_OUT),
        ("flags", l::RUN_FLAGS),
    ] {
        assert_eq!(run.iter().position(|found| *found == member), Some(word), "Run.{member}");
    }
    assert_eq!(run.len(), l::RUN_WORDS);
    // a work entry: the run, then the first of its vertices the workgroup deforms
    assert_eq!((l::WORK_RUN, l::WORK_FIRST, l::WORK_WORDS), (0, 1, 2));
    for line in ["let item = group.x * WORK_WORDS;", "let run_index = work[item];", "let v = work[item + 1u] + thread;"] {
        assert!(kernels::SKIN.contains(line), "{line}");
    }
}

#[test]
fn the_spec_is_valid_and_binds_what_the_kernel_declares() {
    assert_eq!(SPEC.check(), Ok(()));
    assert!(SPEC.storage_bindings() <= STAGE_STORAGE_MOST, "{}", SPEC.storage_bindings());
    let t = kernels::SKIN;
    for binding in SPEC.bindings {
        let access = match binding.bind {
            Bind::StorageRead => "var<storage, read>",
            Bind::StorageWrite | Bind::StorageReadWrite => "var<storage, read_write>",
            other => panic!("{other:?}"),
        };
        let declared = format!("@group(0) @binding({}) {access} ", binding.binding);
        assert!(t.contains(&declared), "{declared}");
    }
    assert_eq!(t.matches("@binding(").count(), SPEC.bindings.len());
    assert_eq!(SPEC.steps.len(), 1);
    assert_eq!(SPEC.steps[0].entry, kernels::ENTRY);
    assert!(t.contains(&format!("fn {}(@builtin(workgroup_id)", kernels::ENTRY)));
}

#[test]
fn the_chunks_declare_the_kinds_data_at_the_bindings_its_records_buffers_are_bound_at() {
    // the records' data, in order: the outputs now, the outputs before, the casters' first vertices
    let at = |nth: u32| format!("@group(2) @binding({}) var<storage, read> ", data::FIRST + nth);
    let scene = kernels::SCENE_VERTEX;
    assert!(scene.contains(&format!("{}skin_now: array<vec4f>;", at(0))));
    assert!(scene.contains(&format!("{}skin_previous: array<vec4f>;", at(1))));
    assert_eq!(scene.matches("@binding(").count(), 2);
    let caster = kernels::CASTER_VERTEX;
    assert!(caster.contains(&format!("{}skin_now: array<vec4f>;", at(0))));
    assert!(caster.contains(&format!("{}skin_firsts: array<u32>;", at(2))));
    assert_eq!(caster.matches("@binding(").count(), 2);
    // the vertex's index is the kind's own vertex input
    assert_eq!(kernels::VERTEX_INPUTS, "    @builtin(vertex_index) kind_vertex_index: u32,\n");
    for chunk in [scene, caster] {
        assert!(chunk.contains("let at = first + (*in).kind_vertex_index;"));
    }
}
