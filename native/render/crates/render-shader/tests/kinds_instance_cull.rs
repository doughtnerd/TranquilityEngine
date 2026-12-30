//! The instance cull's WGSL compiles (task F25 of CM3; `native/render/shaders/kinds/instance_cull.wgsl`): the
//! kernel's module parses and validates with naga (every check, every capability), with the two entry points its
//! pass spec names, and binds no more storage buffers than every device has. (render-core cannot be named from here;
//! its `instance_cull_wgsl.rs` holds the text to the layout's constants and words, and to the spec's bindings.)

use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::ShaderStage;

const CULL: &str = include_str!("../../../shaders/kinds/instance_cull.wgsl");

/// WebGPU's default `maxStorageBuffersPerShaderStage`, the least a device has.
const STAGE_STORAGE: usize = 8;

fn module(text: &str) -> Result<naga::Module, String> {
    let module = naga::front::wgsl::parse_str(text).map_err(|e| e.emit_to_string(text))?;
    Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .map_err(|e| format!("{e:?}"))?;
    Ok(module)
}

#[test]
fn the_kernel_validates_and_has_its_entry_points() {
    let module = module(CULL).unwrap_or_else(|error| panic!("{error}"));
    for entry in ["cull", "spread"] {
        let point = module
            .entry_points
            .iter()
            .find(|point| point.name == entry)
            .unwrap_or_else(|| panic!("entry {entry}"));
        assert_eq!(point.stage, ShaderStage::Compute);
        assert_eq!(point.workgroup_size, [64, 1, 1], "{entry}");
    }
    assert_eq!(module.entry_points.len(), 2);
}

#[test]
fn the_kernel_binds_no_more_storage_buffers_than_every_device_has() {
    let module = module(CULL).unwrap_or_else(|error| panic!("{error}"));
    let storage = module
        .global_variables
        .iter()
        .filter(|(_, variable)| matches!(variable.space, naga::AddressSpace::Storage { .. }))
        .count();
    assert_eq!(storage, 7);
    assert!(storage <= STAGE_STORAGE);
    let uniforms = module
        .global_variables
        .iter()
        .filter(|(_, variable)| variable.space == naga::AddressSpace::Uniform)
        .count();
    assert_eq!(uniforms, 1);
}

#[test]
fn a_record_is_copied_whole_and_the_structs_have_the_sizes_the_buffers_are_made_with() {
    let module = module(CULL).unwrap_or_else(|error| panic!("{error}"));
    let size = |name: &str| {
        let (_, found) = module
            .types
            .iter()
            .find(|(_, kind)| kind.name.as_deref() == Some(name))
            .unwrap_or_else(|| panic!("struct {name}"));
        match found.inner {
            naga::TypeInner::Struct { span, .. } => span,
            ref other => panic!("{name}: {other:?}"),
        }
    };
    // bytes: the view's block, an item, a region, a draw's arguments, a view's counters, an instance record
    assert_eq!(size("CullView"), 144);
    assert_eq!(size("Item"), 32);
    assert_eq!(size("Region"), 16);
    assert_eq!(size("DrawArgs"), 32);
    assert_eq!(size("Counters"), 16);
    assert_eq!(size("Record"), 160);
}
