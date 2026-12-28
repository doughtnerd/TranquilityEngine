//! The skin kind's WGSL compiles (task D14 part 1 of CM3; `native/render/shaders/kinds/skin*.wgsl`): the kernel
//! parses and validates with naga (every check, every capability) with the entry point its pass spec names, and
//! binds no more storage buffers than every device has; the kind's two chunks compose into every template that
//! draws a kind's records (geometry, colour, the cascade caster and the local caster) and validate there, the
//! mesh's own position still what a hashed cutout hashes. The hooks are filled as render-core's `skin::kernels`
//! fills them (render-core cannot be named from here; its `skin_wgsl.rs` holds the texts to the layout's
//! constants and to the spec's bindings).

use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::ShaderStage;
use render_shader::geometry::GeometryVariant;
use render_shader::kind::{Hook, Hooks};
use render_shader::{compose, Define};

const KERNEL: &str = include_str!("../../../shaders/kinds/skin.wgsl");
const SCENE: &str = include_str!("../../../shaders/kinds/skin_scene.wgsl");
const CASTER_CHUNK: &str = include_str!("../../../shaders/kinds/skin_caster.wgsl");
const CASTER: &str = include_str!("../../../shaders/caster.wgsl");
const LOCAL_CASTER: &str = include_str!("../../../shaders/local_caster.wgsl");

const VERTEX_INPUTS: &str = "    @builtin(vertex_index) kind_vertex_index: u32,\n";

/// WebGPU's default `maxStorageBuffersPerShaderStage`, the least a device has.
const STAGE_STORAGE: usize = 8;

/// The kind's hooks, as render-core's `Skin::hooks` fills them.
const HOOKS: Hooks = Hooks::NONE
    .with(Hook::VertexInputs, VERTEX_INPUTS)
    .with(Hook::Vertex, SCENE)
    .with(Hook::CasterVertex, CASTER_CHUNK);

fn module(text: &str) -> Result<naga::Module, String> {
    let module = naga::front::wgsl::parse_str(text).map_err(|e| e.emit_to_string(text))?;
    Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .map_err(|e| format!("{e:?}"))?;
    Ok(module)
}

fn storage(module: &naga::Module) -> usize {
    module
        .global_variables
        .iter()
        .filter(|(_, variable)| matches!(variable.space, naga::AddressSpace::Storage { .. }))
        .count()
}

/// The text of function `name`, to the line of its closing brace.
fn function<'a>(text: &'a str, name: &str) -> &'a str {
    let start = text.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("{name} is in the text"));
    text[start..].split("\n}").next().expect("a function ends")
}

#[test]
fn the_kernel_validates_with_its_entry_point_and_a_run_of_sixteen_words() {
    let module = module(KERNEL).unwrap_or_else(|error| panic!("{error}"));
    let points: Vec<_> = module.entry_points.iter().map(|p| (p.name.as_str(), p.stage, p.workgroup_size)).collect();
    assert_eq!(points, [("skin", ShaderStage::Compute, [64, 1, 1])]);
    // the sources, the palette, the weights, the runs, the work, and the two outputs
    assert_eq!(storage(&module), 7);
    assert!(storage(&module) <= STAGE_STORAGE);
    let (_, run) = module.types.iter().find(|(_, kind)| kind.name.as_deref() == Some("Run")).expect("struct Run");
    assert!(matches!(run.inner, naga::TypeInner::Struct { span: 64, .. }), "{:?}", run.inner);
}

#[test]
fn the_scene_chunk_composes_into_geometry_and_colour_and_the_rest_position_is_the_meshs_own() {
    use GeometryVariant as V;
    for bits in [
        V::NORMAL,
        V::NORMAL | V::UV,
        V::NORMAL | V::UV | V::VERTEX_COLOR,
        V::NORMAL | V::UV | V::CUTOUT | V::BASE_COLOUR_MAP,
        V::NORMAL | V::UV | V::CUTOUT | V::BASE_COLOUR_MAP | V::ALPHA_HASHED,
        V::NORMAL | V::UV | V::MAPS | V::TANGENT,
        V::NORMAL | V::UV | V::NORMAL_MAP | V::TANGENT | V::TWO_SIDED | V::NORMAL_MAP_GREEN_DOWN,
        V::NORMAL | V::UV | V::MAPS | V::TANGENT | V::CUTOUT | V::ALPHA_HASHED,
    ] {
        let variant = V::new(bits);
        let geometry = variant.compose_with(&HOOKS).unwrap_or_else(|e| panic!("{variant:?}: {e}")).into_text();
        assert!(geometry.contains("    let kind = kind_vertex(&in);"), "{variant:?}");
        assert!(geometry.contains("    @builtin(vertex_index) kind_vertex_index: u32,"), "{variant:?}");
        // the kind's vertex: the deformed position, normal and previous position by the instance's first vertex,
        // the flags handed on without it
        let vertex = function(&geometry, "kind_vertex");
        for line in [
            "let first = kind.tags.x >> SKIN_FIRST_SHIFT;",
            "kind.tags.x = kind.tags.x & SKIN_FLAGS_MASK;",
            "let at = first + (*in).kind_vertex_index;",
            "kind.position = skin_now[at * SKIN_OUT_VECTORS].xyz;",
            "kind.previous = skin_previous[at].xyz;",
        ] {
            assert!(vertex.contains(line), "{variant:?}: `{line}`");
        }
        // K30: the rest position is never written by the chunk, so a hashed cutout hashes the mesh's own
        assert!(!vertex.contains("kind.rest"), "{variant:?}");
        if bits & V::ALPHA_HASHED != 0 {
            assert!(geometry.contains("    out.hashed_position = kind.rest;"), "{variant:?}");
            assert!(function(&geometry, "kind_bound").contains("kind.rest = in.position;"), "{variant:?}");
        }
        let checked = module(&geometry).unwrap_or_else(|error| panic!("geometry {variant:?}: {error}"));
        assert!(storage(&checked) <= STAGE_STORAGE, "{variant:?}");
        let colour = render_shader::colour::compose_with(variant, &HOOKS)
            .unwrap_or_else(|e| panic!("{variant:?}: {e}"))
            .into_text();
        assert!(function(&colour, "kind_vertex").contains("kind.previous = skin_previous[at].xyz;"), "{variant:?}");
        if let Err(error) = module(&colour) {
            panic!("colour {variant:?}: {error}");
        }
    }
}

#[test]
fn the_caster_chunk_composes_into_both_casters_and_reads_the_first_vertex_by_the_instance() {
    let cascades: [&[&str]; 5] = [
        &[],
        &["NORMAL"],
        &["NORMAL", "CUTOUT", "TURN", "FRAGMENT"],
        &["NORMAL", "CLAMP", "FADE", "FRAGMENT"],
        &["CUTOUT", "CLAMP", "FADE", "FRAGMENT"],
    ];
    let local: [&[&str]; 5] = [
        &[],
        &["NORMAL"],
        &["NORMAL", "CUTOUT", "TURN", "FRAGMENT"],
        &["NORMAL", "POINT", "OVER", "FRAGMENT"],
        &["CUTOUT", "FADE", "POINT", "FRAGMENT"],
    ];
    for (name, text, sets) in [("caster", CASTER, cascades), ("local_caster", LOCAL_CASTER, local)] {
        for names in sets {
            let mut defines: Vec<Define<'_>> = names.iter().map(|name| Define::on(name)).collect();
            for hook in Hook::ALL {
                if HOOKS.get(hook).is_some() {
                    defines.push(Define::on(hook.define()));
                }
            }
            let composed = compose(name, text, &defines, &HOOKS)
                .unwrap_or_else(|e| panic!("{name} {names:?}: {e}"))
                .into_text();
            let vertex = function(&composed, "kind_vertex");
            for line in [
                "first = skin_firsts[(*in).instance];",
                "let at = first + (*in).kind_vertex_index;",
                "kind.position = skin_now[at * SKIN_OUT_VECTORS].xyz;",
            ] {
                assert!(vertex.contains(line), "{name} {names:?}: `{line}`");
            }
            assert!(!vertex.contains("kind.rest") && !composed.contains("skin_previous"), "{name} {names:?}");
            let checked = module(&composed).unwrap_or_else(|error| panic!("{name} {names:?}: {error}"));
            assert!(storage(&checked) <= STAGE_STORAGE, "{name} {names:?}");
        }
    }
}
