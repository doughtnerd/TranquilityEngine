//! Task D23's shader (`native/render/shaders/present.wgsl`, the core frame's present pass in
//! `render-core/src/passes/present.rs`): naga, the workspace's pinned one that wgpu builds on, parses and validates it,
//! and it has the entry points and the one binding the pass's pipelines and bind-group layout name.

use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::ShaderStage;

const SOURCE: &str = include_str!("../../../shaders/present.wgsl");

fn module() -> naga::Module {
    naga::front::wgsl::parse_str(SOURCE).unwrap_or_else(|e| panic!("{}", e.emit_to_string(SOURCE)))
}

#[test]
fn naga_validates_the_present_shader() {
    let module = module();
    Validator::new(ValidationFlags::all(), Capabilities::empty())
        .validate(&module)
        .unwrap_or_else(|e| panic!("{e:?}"));
}

#[test]
fn it_has_the_entry_points_and_the_binding_the_pass_names() {
    let module = module();
    let entries: Vec<(&str, ShaderStage)> = module
        .entry_points
        .iter()
        .map(|entry| (entry.name.as_str(), entry.stage))
        .collect();
    assert_eq!(
        entries,
        [
            ("vs_main", ShaderStage::Vertex),
            ("fs_main", ShaderStage::Fragment),
            ("fs_decode", ShaderStage::Fragment),
            // task V1: a camera of its own targets, its finish read across its viewport
            ("vs_view", ShaderStage::Vertex),
            ("fs_view", ShaderStage::Fragment),
            ("fs_view_decode", ShaderStage::Fragment),
        ]
    );
    // one resource: the finish, a 2D float texture at group 0, binding 0 (no sampler: a texel is loaded)
    let bound: Vec<_> = module
        .global_variables
        .iter()
        .filter_map(|(_, var)| var.binding.as_ref().map(|b| (b.group, b.binding, var.ty)))
        .collect();
    assert_eq!(bound.len(), 1);
    let (group, binding, ty) = bound[0];
    assert_eq!((group, binding), (0, 0));
    assert!(matches!(
        module.types[ty].inner,
        naga::TypeInner::Image {
            dim: naga::ImageDimension::D2,
            arrayed: false,
            class: naga::ImageClass::Sampled { kind: naga::ScalarKind::Float, multi: false },
        }
    ));
}
