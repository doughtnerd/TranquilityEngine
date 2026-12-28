//! The clusters' WGSL compiles (task D8b′ of CM3; `native/render/shaders/kinds/clusters_*.wgsl`, `pyramid.wgsl`):
//! each kernel's module parses and validates with naga (every check, every capability), with the entry points the
//! clusters' pass specs name; and the clusters' chunks (`kind/vertex_inputs`, `kind/vertex`, `kind/varyings`,
//! `kind/caster_vertex`) compose into every template that draws a kind's records (geometry, colour, the cascade
//! caster and the local caster) and validate there. The parts are joined as render-core's `clusters::kernels` joins
//! them (render-core cannot be named from here; its `clusters_wgsl.rs` holds the texts to the layout's constants).

use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::ShaderStage;
use render_shader::geometry::GeometryVariant;
use render_shader::kind::{Hook, Hooks};
use render_shader::{compose, Define};

const RECORDS: &str = include_str!("../../../shaders/kinds/clusters_records.wgsl");
const TESTS: &str = include_str!("../../../shaders/kinds/clusters_tests.wgsl");
const WALK: &str = include_str!("../../../shaders/kinds/clusters_walk.wgsl");
const CUT: &str = include_str!("../../../shaders/kinds/clusters_cut.wgsl");
const WALK_LATE: &str = include_str!("../../../shaders/kinds/clusters_walk_late.wgsl");
const CUT_LATE: &str = include_str!("../../../shaders/kinds/clusters_cut_late.wgsl");
const BIN: &str = include_str!("../../../shaders/kinds/clusters_bin.wgsl");
const PYRAMID: &str = include_str!("../../../shaders/kinds/pyramid.wgsl");
const PULL: &str = include_str!("../../../shaders/kinds/clusters_pull.wgsl");
const SCENE: &str = include_str!("../../../shaders/kinds/clusters_scene.wgsl");
const CASTER: &str = include_str!("../../../shaders/kinds/clusters_caster.wgsl");

const VERTEX_INPUTS: &str = "    @builtin(vertex_index) kind_vertex_index: u32,\n";
const VARYINGS: &str = "    // (the clusters add no varying; `kind_varyings` rewrites the template's)\n";

fn chunk(parts: &[&str]) -> &'static str {
    Box::leak(parts.concat().into_boxed_str())
}

fn module(text: &str) -> Result<naga::Module, String> {
    let module = naga::front::wgsl::parse_str(text).map_err(|e| e.emit_to_string(text))?;
    Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .map_err(|e| format!("{e:?}"))?;
    Ok(module)
}

/// WebGPU's default `maxStorageBuffersPerShaderStage`, the least a device has.
const STAGE_STORAGE: usize = 8;

/// The storage buffers a module declares.
fn storage_buffers(module: &naga::Module) -> usize {
    module
        .global_variables
        .iter()
        .filter(|(_, variable)| matches!(variable.space, naga::AddressSpace::Storage { .. }))
        .count()
}

#[test]
fn each_kernel_validates_and_has_its_entry_points() {
    let kernels: [(&str, String, &[&str]); 6] = [
        ("walk", [RECORDS, TESTS, WALK].concat(), &["walk"]),
        ("cut", [RECORDS, TESTS, CUT].concat(), &["cut"]),
        // The late phase's modules carry the early entry too (task D8b″): the same text and the late file after it.
        (
            "walk late",
            [RECORDS, TESTS, WALK, WALK_LATE].concat(),
            &["walk", "walk_late_instances", "walk_late_nodes"],
        ),
        ("cut late", [RECORDS, TESTS, CUT, CUT_LATE].concat(), &["cut", "cut_late"]),
        ("bin", [RECORDS, BIN].concat(), &["prefix", "scatter"]),
        (
            "pyramid",
            PYRAMID.to_string(),
            &[
                "level0", "level1", "level2", "level3", "level4", "level5", "level6", "level7",
                "level8", "level9", "level10", "level11",
            ],
        ),
    ];
    for (name, text, entries) in kernels {
        let module = module(&text).unwrap_or_else(|error| panic!("{name}: {error}"));
        // every binding of a kernel is its one stage's: no more storage buffers than every device has (the
        // review's K1; `render_core::graph::spec::STAGE_STORAGE_MOST`)
        let storage = storage_buffers(&module);
        assert!(storage <= STAGE_STORAGE, "{name}: {storage} storage buffers in the compute stage");
        for entry in entries {
            assert!(
                module
                    .entry_points
                    .iter()
                    .any(|point| point.name == *entry && point.stage == ShaderStage::Compute),
                "{name}: entry {entry}"
            );
        }
        assert_eq!(module.entry_points.len(), entries.len(), "{name}: no entry more");
    }
}

fn scene_hooks() -> Hooks {
    Hooks::NONE
        .with(Hook::VertexInputs, VERTEX_INPUTS)
        .with(Hook::Vertex, chunk(&[PULL, SCENE]))
        .with(Hook::Varyings, VARYINGS)
}

fn caster_hooks() -> Hooks {
    Hooks::NONE
        .with(Hook::VertexInputs, VERTEX_INPUTS)
        .with(Hook::CasterVertex, chunk(&[PULL, CASTER]))
}

#[test]
fn the_clusters_chunks_compose_into_the_scene_templates() {
    use GeometryVariant as V;
    let hooks = scene_hooks();
    for bits in [
        V::NORMAL | V::UV,
        V::NORMAL | V::UV | V::CUTOUT | V::BASE_COLOUR_MAP,
        V::NORMAL | V::UV | V::MAPS | V::NORMAL_MAP_GREEN_DOWN,
    ] {
        let variant = V::new(bits);
        let geometry = variant
            .compose_with(&hooks)
            .unwrap_or_else(|e| panic!("{variant:?}: {e}"))
            .into_text();
        assert!(geometry.contains("kind_varyings(in, instance, &out);"));
        if let Err(error) = module(&geometry) {
            panic!("geometry {variant:?}: {error}");
        }
        let colour = render_shader::colour::compose_with(variant, &hooks)
            .unwrap_or_else(|e| panic!("{variant:?}: {e}"))
            .into_text();
        if let Err(error) = module(&colour) {
            panic!("colour {variant:?}: {error}");
        }
    }
}

#[test]
fn the_clusters_chunks_compose_into_the_caster_templates() {
    let hooks = caster_hooks();
    let cascades: [&[&str]; 3] = [
        &["NORMAL"],
        &["NORMAL", "CUTOUT", "TURN", "FRAGMENT"],
        &["NORMAL", "CLAMP"],
    ];
    let local: [&[&str]; 3] = [
        &["NORMAL"],
        &["NORMAL", "POINT", "OVER", "FRAGMENT"],
        &["NORMAL", "CUTOUT", "POINT", "FRAGMENT"],
    ];
    for (name, text, sets) in [
        ("caster", include_str!("../../../shaders/caster.wgsl"), cascades),
        ("local_caster", include_str!("../../../shaders/local_caster.wgsl"), local),
    ] {
        for names in sets {
            let mut defines: Vec<Define<'_>> = names.iter().map(|name| Define::on(name)).collect();
            for hook in Hook::ALL {
                if hooks.get(hook).is_some() {
                    defines.push(Define::on(hook.define()));
                }
            }
            let composed = compose(name, text, &defines, &hooks)
                .unwrap_or_else(|e| panic!("{name} {names:?}: {e}"))
                .into_text();
            if let Err(error) = module(&composed) {
                panic!("{name} {names:?}: {error}");
            }
        }
    }
}
