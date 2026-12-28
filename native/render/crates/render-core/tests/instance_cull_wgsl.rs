//! The instance cull's WGSL names the layout's constants and words (task F25): every `const NAME: u32 = Nu;` of the
//! kernel is a constant of `render_core::instance_cull::layout` (or the pyramid's) with the same name and value,
//! every constant the two must agree on is declared, each struct has the layout's words in the layout's order, and
//! the pass spec binds what the module declares. (That the text compiles is render-shader's
//! `kinds_instance_cull.rs`, which has naga.)

use render_core::clusters::layout::PYRAMID_LEVELS_MOST;
use render_core::graph::spec::{Bind, STAGE_STORAGE_MOST};
use render_core::instance_cull::layout as l;
use render_core::instance_cull::{kernels, SPEC};

const LAYOUT: &[(&str, u32)] = &[
    ("INSTANCE_WORDS", l::INSTANCE_WORDS as u32),
    ("WORKGROUP", l::WORKGROUP),
    ("VIEW_TESTS", l::VIEW_TESTS),
    ("VIEW_ORTHOGRAPHIC", l::VIEW_ORTHOGRAPHIC),
    ("ITEM_STILL", l::ITEM_STILL),
    ("ITEM_REGION_MASK", l::ITEM_REGION_MASK),
    ("PYRAMID_LEVELS_MOST", PYRAMID_LEVELS_MOST),
];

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

/// The members of `struct name` in `text`, in order: each name and the words it takes.
fn members(text: &str, name: &str) -> Vec<(String, usize)> {
    let start = text.find(&format!("struct {name} {{")).unwrap_or_else(|| panic!("struct {name}"));
    let body = &text[start..];
    let body = &body[body.find('{').unwrap() + 1..body.find('}').unwrap()];
    body.lines()
        .filter_map(|line| {
            let line = line.trim().trim_end_matches(',');
            let (member, kind) = line.split_once(": ")?;
            let words = match kind {
                "u32" | "f32" | "atomic<u32>" => 1,
                "vec3f" => 3,
                "mat4x4f" => 16,
                "array<u32, 36>" => 36,
                other => panic!("{name}.{member}: {other}"),
            };
            Some((member.to_string(), words))
        })
        .collect()
}

/// The word `member` of `struct name` starts at, when every member before it is packed (a `vec3f` followed by a
/// one-word member fills four words, which is how every struct here is written).
fn word_of(text: &str, name: &str, member: &str) -> usize {
    let mut at = 0;
    for (found, words) in members(text, name) {
        if found == member {
            return at;
        }
        at += words;
    }
    panic!("{name}.{member}")
}

fn words_of(text: &str, name: &str) -> usize {
    members(text, name).iter().map(|(_, words)| words).sum()
}

#[test]
fn every_constant_of_the_wgsl_is_the_layouts_and_every_one_is_declared() {
    let found = constants(kernels::CULL);
    for (name, value) in &found {
        let expected = LAYOUT.iter().find(|(known, _)| known == name);
        assert_eq!(expected.map(|(_, value)| value), Some(value), "const {name} is not the layout's");
    }
    for (name, _) in LAYOUT {
        assert!(found.iter().any(|(declared, _)| declared == name), "const {name} is not declared");
    }
    // the workgroup's size is the constant's (an attribute cannot name it in every WGSL the engine meets)
    let sizes = kernels::CULL.matches(&format!("@workgroup_size({})", l::WORKGROUP)).count();
    assert_eq!(sizes, kernels::ENTRIES.len());
}

#[test]
fn each_struct_has_the_layouts_words_in_the_layouts_order() {
    let t = kernels::CULL;
    let view = [
        ("clip", l::VIEW_CLIP),
        ("shift", l::VIEW_SHIFT),
        ("grow", l::VIEW_GROW),
        ("flags", l::VIEW_FLAGS),
        ("pyramid_width", l::VIEW_PYRAMID_WIDTH),
        ("pyramid_height", l::VIEW_PYRAMID_HEIGHT),
        ("pyramid_first", l::VIEW_PYRAMID_FIRST),
        ("pyramid_top", l::VIEW_PYRAMID_TOP),
        ("near", l::VIEW_NEAR),
        ("unproject_a", l::VIEW_UNPROJECT_A),
        ("unproject_b", l::VIEW_UNPROJECT_B),
        ("first_item", l::VIEW_FIRST_ITEM),
        ("items", l::VIEW_ITEMS),
        ("first_draw", l::VIEW_FIRST_DRAW),
        ("draws", l::VIEW_DRAWS),
        ("slot", l::VIEW_SLOT),
    ];
    for (member, word) in view {
        assert_eq!(word_of(t, "CullView", member), word, "CullView.{member}");
    }
    assert_eq!(words_of(t, "CullView"), l::VIEW_WORDS);
    // a uniform block's size is a multiple of 16 bytes, and the stride holds it
    assert_eq!(l::VIEW_WORDS % 4, 0);
    assert!((l::VIEW_WORDS * 4) as u64 <= l::VIEW_STRIDE);

    for (member, word) in [("lo", l::ITEM_LO), ("region", l::ITEM_REGION), ("hi", l::ITEM_HI), ("record", l::ITEM_RECORD)] {
        assert_eq!(word_of(t, "Item", member), word, "Item.{member}");
    }
    assert_eq!(words_of(t, "Item"), l::ITEM_WORDS);

    for (member, word) in [("first", l::REGION_FIRST), ("instances", l::REGION_INSTANCES), ("count", l::REGION_COUNT)] {
        assert_eq!(word_of(t, "Region", member), word, "Region.{member}");
    }
    assert_eq!(words_of(t, "Region"), l::REGION_WORDS);

    let args = [
        ("index_count", l::ARGS_INDEX_COUNT),
        ("instances", l::ARGS_INSTANCES),
        ("first_index", l::ARGS_FIRST_INDEX),
        ("base_vertex", l::ARGS_BASE_VERTEX),
        ("first_instance", l::ARGS_FIRST_INSTANCE),
        ("region", l::ARGS_REGION),
        ("triangles", l::ARGS_TRIANGLES),
    ];
    for (member, word) in args {
        assert_eq!(word_of(t, "DrawArgs", member), word, "DrawArgs.{member}");
    }
    assert_eq!(words_of(t, "DrawArgs"), l::ARGS_WORDS);
    // the first five words are an indexed indirect draw's arguments, in WebGPU's order
    assert_eq!(
        [l::ARGS_INDEX_COUNT, l::ARGS_INSTANCES, l::ARGS_FIRST_INDEX, l::ARGS_BASE_VERTEX, l::ARGS_FIRST_INSTANCE],
        [0, 1, 2, 3, 4]
    );

    let counters = [
        ("tested", l::COUNTER_TESTED),
        ("culled", l::COUNTER_CULLED),
        ("triangles", l::COUNTER_TRIANGLES),
        ("kept", l::COUNTER_KEPT),
    ];
    for (member, word) in counters {
        assert_eq!(word_of(t, "Counters", member), word, "Counters.{member}");
    }
    assert_eq!(words_of(t, "Counters"), l::COUNTER_WORDS);
    assert_eq!(words_of(t, "Record"), l::INSTANCE_WORDS);
    assert_eq!(l::INSTANCE_WORDS * 4, render_shader::geometry::INSTANCE_STRIDE);
}

#[test]
fn the_spec_is_valid_binds_what_the_module_declares_and_no_more_storage_than_every_device_has() {
    assert_eq!(SPEC.check(), Ok(()));
    assert!(SPEC.storage_bindings() <= STAGE_STORAGE_MOST, "{}", SPEC.storage_bindings());
    let t = kernels::CULL;
    for binding in SPEC.bindings {
        let access = match binding.bind {
            Bind::Uniform => "var<uniform>",
            Bind::StorageRead => "var<storage, read>",
            Bind::StorageWrite | Bind::StorageReadWrite => "var<storage, read_write>",
            other => panic!("{other:?}"),
        };
        let declared = format!("@group(0) @binding({}) {access} ", binding.binding);
        assert!(t.contains(&declared), "{declared}");
    }
    assert_eq!(t.matches("@binding(").count(), SPEC.bindings.len());
    // the view's block is bound a repetition, its words whole
    assert_eq!(SPEC.bindings[0].size, (l::VIEW_WORDS * 4) as u64);
    assert_eq!(SPEC.bindings[0].stride, l::VIEW_STRIDE);
    for (step, entry) in SPEC.steps.iter().zip(kernels::ENTRIES) {
        assert_eq!(step.entry, entry);
        assert!(t.contains(&format!("fn {entry}(@builtin(global_invocation_id)")), "{entry}");
    }
    assert_eq!(SPEC.steps.len(), kernels::ENTRIES.len());
    // the counters read back are every slot's
    assert_eq!(SPEC.readbacks.len(), 1);
    assert_eq!(SPEC.readbacks[0].range.size, l::COUNTERS_BYTES);
}
