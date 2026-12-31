//! The clusters' WGSL names the layout's constants (task D8b′): every `const NAME: u32 = Nu;` of the kernels and of
//! the vertex pull is a constant of `render_core::clusters::layout` with the same name and value, every constant the
//! kernels must agree on is declared, and a record's struct has the layout's words. (That the texts compile is
//! render-shader's `kinds_clusters.rs`, which has naga.)

use render_core::clusters::kernels;
use render_core::clusters::layout as l;

/// The layout's constants a kernel may name, by name.
const LAYOUT: &[(&str, u32)] = &[
    ("NONE", l::NONE),
    ("NODE_CHILDREN", l::NODE_CHILDREN),
    ("CHILD_LEAF", l::CHILD_LEAF),
    ("CHILD_EMPTY", l::CHILD_EMPTY),
    ("GROUP_RESIDENT", l::GROUP_RESIDENT),
    ("TRIANGLES_MASK", l::TRIANGLES_MASK),
    ("SURFACE_SHIFT", l::SURFACE_SHIFT),
    ("SURFACE_MASK", l::SURFACE_MASK),
    ("FINER_RESIDENT", l::FINER_RESIDENT),
    ("INSTANCE_CASTS", l::INSTANCE_CASTS),
    ("INSTANCE_OCCLUDABLE", l::INSTANCE_OCCLUDABLE),
    ("INSTANCE_HIDDEN", l::INSTANCE_HIDDEN),
    ("INSTANCE_MIRRORED", l::INSTANCE_MIRRORED),
    ("INSTANCE_MOVING", l::INSTANCE_MOVING),
    ("INSTANCE_LOCAL_MOVING", l::INSTANCE_LOCAL_MOVING),
    ("BIN_MAP_WORDS", l::BIN_MAP_WORDS as u32),
    ("BIN_SET_SHADOW", l::BIN_SET_SHADOW),
    ("MAX_PLANES", l::MAX_PLANES),
    ("VIEW_ORTHOGRAPHIC", l::VIEW_ORTHOGRAPHIC),
    ("VIEW_OCCLUSION", l::VIEW_OCCLUSION),
    ("VIEW_SIZE_FIXED", l::VIEW_SIZE_FIXED),
    ("VIEW_LOCAL", l::VIEW_LOCAL),
    ("CASTERS_STILL", l::CASTERS_STILL),
    ("CASTERS_MOVING", l::CASTERS_MOVING),
    ("PHASE_LATE", l::PHASE_LATE),
    ("QUEUES_A_VIEW", l::QUEUES_A_VIEW),
    ("QUEUE_CLUSTERS", l::QUEUE_CLUSTERS),
    ("QUEUE_VISIBLE", l::QUEUE_VISIBLE),
    ("QUEUE_LATE_INSTANCES", l::QUEUE_LATE_INSTANCES),
    ("QUEUE_LATE_NODES", l::QUEUE_LATE_NODES),
    ("QUEUE_LATE_CLUSTERS", l::QUEUE_LATE_CLUSTERS),
    ("COUNTERS_WORDS", l::COUNTERS_WORDS as u32),
    ("COUNTER_VISIBLE_INSTANCES", l::COUNTER_VISIBLE_INSTANCES as u32),
    ("COUNTER_VISIBLE_CLUSTERS", l::COUNTER_VISIBLE_CLUSTERS as u32),
    ("COUNTER_TRIANGLES", l::COUNTER_TRIANGLES as u32),
    ("COUNTER_TESTED_CLUSTERS", l::COUNTER_TESTED_CLUSTERS as u32),
    ("COUNTER_DROPPED_NODES", l::COUNTER_DROPPED_NODES as u32),
    ("COUNTER_DROPPED_CLUSTERS", l::COUNTER_DROPPED_CLUSTERS as u32),
    ("COUNTER_DROPPED_VISIBLE", l::COUNTER_DROPPED_VISIBLE as u32),
    ("COUNTER_DROPPED_LATE_INSTANCES", l::COUNTER_DROPPED_LATE_INSTANCES as u32),
    ("COUNTER_DROPPED_LATE_NODES", l::COUNTER_DROPPED_LATE_NODES as u32),
    ("COUNTER_DROPPED_LATE_CLUSTERS", l::COUNTER_DROPPED_LATE_CLUSTERS as u32),
    ("COUNTER_LATE_DROPPED_NODES", l::COUNTER_LATE_DROPPED_NODES as u32),
    ("COUNTER_LATE_DROPPED_CLUSTERS", l::COUNTER_LATE_DROPPED_CLUSTERS as u32),
    ("COUNTER_LATE_DROPPED_VISIBLE", l::COUNTER_LATE_DROPPED_VISIBLE as u32),
    ("COUNTER_WANTED", l::COUNTER_WANTED as u32),
    ("DISPATCH_WORDS", l::DISPATCH_WORDS as u32),
    ("COUNTED_SIZES", l::COUNTED_SIZES as u32),
    ("COUNTED_MARKS", l::COUNTED_MARKS as u32),
    ("DRAW_ARGS_WORDS", l::DRAW_ARGS_WORDS as u32),
    ("MARKS_PER_32", l::MARKS_PER_32 as u32),
    ("MARK_WANTED", l::MARK_WANTED),
    ("MARK_DRAWN", l::MARK_DRAWN),
    ("DRAW_VERTICES", l::DRAW_VERTICES),
    ("WORKGROUP", l::WORKGROUP),
    ("WALK_STACK", l::WALK_STACK),
    ("LIST_BINS_MOST", l::LIST_BINS_MOST),
    ("LIST_HEADER_WORDS", l::LIST_HEADER_WORDS),
    ("LIST_FLAGS", l::LIST_FLAGS),
    ("PYRAMID_LEVELS_MOST", l::PYRAMID_LEVELS_MOST),
    ("BLOCK_HEADER_WORDS", l::BLOCK_HEADER_WORDS),
    ("BLOCK_STREAMS", l::BLOCK_STREAMS),
    ("BLOCK_ORIGIN", l::BLOCK_ORIGIN),
    ("BLOCK_STEP", l::BLOCK_STEP),
    ("BLOCK_UV_ORIGIN", l::BLOCK_UV_ORIGIN),
    ("BLOCK_UV_STEP", l::BLOCK_UV_STEP),
    ("BLOCK_POSITION_WORDS", l::BLOCK_POSITION_WORDS),
    ("STREAM_NORMAL", l::STREAM_NORMAL),
    ("STREAM_TANGENT", l::STREAM_TANGENT),
    ("STREAM_UV", l::STREAM_UV),
    ("STREAM_LIGHTMAP_UV", l::STREAM_LIGHTMAP_UV),
    ("STREAM_COLOR", l::STREAM_COLOR),
    ("TANGENT_SIGN_BIT", l::TANGENT_SIGN_BIT),
    ("CLUSTER_LIT_SHIFT", l::INSTANCE_LIT_SHIFT),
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

#[test]
fn every_constant_of_the_wgsl_is_the_layouts() {
    let texts = [
        ("walk", kernels::WALK),
        ("cut", kernels::CUT),
        ("bin", kernels::BIN),
        ("pyramid", kernels::PYRAMID),
        ("vertex", kernels::VERTEX),
        ("caster", kernels::CASTER_VERTEX),
    ];
    for (which, text) in texts {
        let found = constants(text);
        assert!(!found.is_empty(), "{which} declares constants");
        for (name, value) in found {
            let expected = LAYOUT.iter().find(|(known, _)| *known == name);
            assert_eq!(
                expected.map(|(_, value)| *value),
                Some(value),
                "{which}: const {name} is not the layout's"
            );
        }
    }
    // the records declare every constant of the table but the pull's and the scene passes' own
    let records = constants(kernels::RECORDS);
    for (name, _) in LAYOUT {
        let pulls = name.starts_with("BLOCK_") || name.starts_with("STREAM_") || ["TANGENT_SIGN_BIT", "CLUSTER_LIT_SHIFT"].contains(name);
        assert_eq!(
            records.iter().any(|(found, _)| found == name),
            !pulls,
            "the records and const {name}"
        );
    }
}

/// The 4-byte words of a WGSL struct's members, in order, by the types the records use.
fn struct_words(text: &str, name: &str) -> usize {
    let head = format!("struct {name} {{");
    let body = text.split(&head).nth(1).expect("the struct");
    let body = body.split('}').next().expect("its end");
    let mut bytes = 0usize;
    let mut most = 4usize;
    for line in body.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with("//") {
            continue;
        }
        let ty = line.split_once(": ").expect("a member").1.trim_end_matches(',');
        let (size, align) = match ty {
            "u32" | "f32" | "atomic<u32>" => (4, 4),
            "vec3f" => (12, 16),
            "vec4f" => (16, 16),
            "mat4x4f" => (64, 16),
            "array<vec4f, 12>" => (192, 16),
            other => panic!("a member type the test does not know: {other}"),
        };
        bytes = bytes.next_multiple_of(align) + size;
        most = most.max(align);
    }
    bytes.next_multiple_of(most) / 4
}

#[test]
fn a_records_struct_has_the_layouts_words() {
    let records = kernels::RECORDS;
    assert_eq!(struct_words(records, "View"), l::VIEW_WORDS);
    assert_eq!(struct_words(records, "NodeSlot"), l::NODE_SLOT_WORDS);
    assert_eq!(struct_words(records, "Group"), l::GROUP_WORDS);
    assert_eq!(struct_words(records, "Cluster"), l::CLUSTER_WORDS);
    assert_eq!(struct_words(records, "ClusterInstance"), l::INSTANCE_WORDS);
    assert_eq!(struct_words(records, "Item"), l::WORK_ITEM_WORDS);
    // the pull's copies of the two records it reads
    assert_eq!(struct_words(kernels::VERTEX, "Cluster"), l::CLUSTER_WORDS);
    assert_eq!(struct_words(kernels::VERTEX, "ClusterInstance"), l::INSTANCE_WORDS);
    // the kernels' queues and bins
    for text in [kernels::WALK, kernels::CUT, kernels::BIN] {
        assert_eq!(struct_words(text, "Queue"), l::QUEUE_WORDS);
    }
    for text in [kernels::CUT, kernels::BIN] {
        assert_eq!(struct_words(text, "Bin"), l::BIN_WORDS);
    }
    assert!(l::VIEW_BYTES <= l::VIEW_STRIDE && l::VIEW_STRIDE % 256 == 0);
}
