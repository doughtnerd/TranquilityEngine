//! The clusters' WGSL compiles (task D8b′ of CM3; `native/render/shaders/kinds/clusters_*.wgsl`, `pyramid.wgsl`):
//! each kernel's module parses and validates with naga (every check, every capability), with the entry points the
//! clusters' pass specs name; and the clusters' chunks (`kind/vertex_inputs`, `kind/vertex`, `kind/varyings`,
//! `kind/caster_vertex`) compose into every template that draws a kind's records (geometry, colour, the cascade
//! caster and the local caster) and validate there. The parts are joined as render-core's `clusters::kernels` joins
//! them (render-core cannot be named from here; its `clusters_wgsl.rs` holds the texts to the layout's constants).

use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::ShaderStage;
use render_shader::context::ShadingModel;
use render_shader::fill::Contribution;
use render_shader::frame::{self, Code, Request, Shader, Shaders, Template};
use render_shader::geometry::GeometryVariant;
use render_shader::key::ShaderKey;
use render_shader::kind::{Hook, Hooks, SlotFrame};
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
const SLOTS: &str = include_str!("../../../shaders/kinds/clusters_slots.wgsl");
const SCENE: &str = include_str!("../../../shaders/kinds/clusters_scene.wgsl");
const CASTER: &str = include_str!("../../../shaders/kinds/clusters_caster.wgsl");
/// `render_core::clusters::kernels::SLOT_FRAME`'s texts.
const SLOT_FRAME: SlotFrame = SlotFrame {
    position: "cluster_slots_position(vertex);",
    world: "cluster_slots_world(vertex);",
    previous: "cluster_slots_previous(vertex);",
    end: "cluster_slots_end(vertex);",
};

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
        .with(Hook::Vertex, chunk(&[PULL, SLOTS, SCENE]))
        .with(Hook::Varyings, VARYINGS)
}

fn caster_hooks() -> Hooks {
    Hooks::NONE
        .with(Hook::VertexInputs, VERTEX_INPUTS)
        .with(Hook::CasterVertex, chunk(&[PULL, SLOTS, CASTER]))
}

/// The kind's hooks as `passes/kinds/clusters_early.rs` gives them: every chunk, and the statements around a
/// material's vertex code.
fn kind_hooks() -> Hooks {
    scene_hooks()
        .with(Hook::CasterVertex, chunk(&[PULL, SLOTS, CASTER]))
        .around_vertex_code(SLOT_FRAME)
}

/// `shader`'s module in `template` for the clusters' kind, which naga takes.
fn coded(shader: &Shader<'_>, template: &Template<'_>, defines: &[Define<'_>], hooks: &Hooks) -> String {
    let shaders = Shaders { shaders: &[*shader], features: &[], plugins: &[] };
    let key = ShaderKey::new(shader.id);
    let text = shaders
        .compose(&Request { template, defines, hooks, key: &key })
        .unwrap_or_else(|e| panic!("{}: {e}", template.name))
        .into_text();
    if let Err(error) = module(&text) {
        panic!("{}: {error}", template.name);
    }
    text
}

/// Ruling R132 as amended, the review's K-b: a material's vertex code runs between the clusters' own statements in
/// all four templates, whatever layer its owner gives it, so the cluster's place wins after the slots in a shadow as
/// in a view; surface code alone composes to what it would with no such statements.
#[test]
fn the_clusters_place_wins_after_a_materials_vertex_code_in_views_and_in_the_casters() {
    const SURFACE: [Code<'static>; 2] = [
        Code::new(Contribution::new("ember", "vertex.definitions", "fn ember_gain(a: f32) -> f32 {\n    return a * 0.5;\n}", &[])),
        Code::new(Contribution::new("ember", "albedoBlock", "surface.alpha = ember_gain(surface.alpha) + surface.own0.x;", &[])),
    ];
    // the lowest and the highest layer an owner may give
    let vertex = |slot, wgsl, layer| Code::new(Contribution { layer, ..Contribution::new("ember", slot, wgsl, &[]) });
    let shader = |code| Shader { id: 9, name: "graphs/ember", model: ShadingModel::Default, keywords: &[], code };
    let surface = SURFACE.to_vec();
    let both = [
        SURFACE[0],
        vertex("vertex.position", "vertex.pos_local.x += ember_gain(1.0);", 0),
        vertex("vertex.world", "vertex.own1 = vec4f(vertex.pos_world, 1.0);", 0),
        vertex("previousPosition", "vertex.prev_world.y += 1.0;", 0),
        vertex("vertex.end", "vertex.own0 = vec4f(vertex.normal, 0.0);\nvertex.pos_world.y += 1.0;", u32::MAX),
        SURFACE[1],
    ]
    .to_vec();
    let scene = GeometryVariant::new(GeometryVariant::NORMAL | GeometryVariant::UV | GeometryVariant::CUTOUT).defines();
    let caster = ["NORMAL", "CUTOUT", "FRAGMENT"].map(Define::on);
    let hooks = kind_hooks();
    let chunks = scene_hooks().with(Hook::CasterVertex, chunk(&[PULL, SLOTS, CASTER]));
    for (template, defines) in [
        (&frame::GEOMETRY, &scene[..]),
        (&frame::COLOUR, &scene[..]),
        (&frame::CASTER, &caster[..]),
        (&frame::LOCAL_CASTER, &caster[..]),
    ] {
        let name = template.name;
        let without = coded(&shader(&surface), template, defines, &hooks);
        assert!(without.contains("surface.own0.x;"), "{name}");
        // surface code alone: none of the clusters' statements
        assert_eq!(without, coded(&shader(&surface), template, defines, &chunks), "{name}");
        assert!(!without.contains("fn cluster_slots"), "{name}");
        // with vertex code: the calls of the slots' function, in order
        let text = coded(&shader(&both), template, defines, &hooks);
        let calls: Vec<&str> = text.lines().filter_map(|line| line.trim().strip_suffix("(&vertex);")).collect();
        let in_view = [frame::GEOMETRY.name, frame::COLOUR.name].contains(&name);
        let mut expected = vec!["myco_kind__vertex_position", "ember__vertex_position", "myco_kind__vertex_world", "ember__vertex_world"];
        if in_view {
            expected.extend(["myco_kind__previousPosition", "ember__previousPosition"]);
        }
        expected.extend(["ember__vertex_end", "myco_kind__vertex_end"]);
        assert_eq!(calls, expected, "{name}");
        // what they do: the cluster's instance's matrix first, the cluster's place last
        for line in [
            "(*vertex).pos_world = (cluster_slots_matrix * vec4f((*vertex).pos_local, 1.0)).xyz;",
            "(*vertex).pos_world = cluster_slots_place;",
            "(*vertex).normal = cluster_slots_normal;",
        ] {
            assert!(text.contains(line), "{name}: {line}");
        }
        // the stage fills them from the corner it pulled, and hands the slots the pulled vertex in the cluster's own
        // space (a caster with no vertex code moves it to the world itself: its worlds are the identity)
        assert!(text.contains("cluster_slots_fill(pulled);"), "{name}: the place is never filled");
        assert!(text.contains("(*in).position = pulled.position;"), "{name}: the slots are not shown the model's vertex");
        if !in_view {
            assert!(!text.contains("(*in).position = (of_cluster * vec4f(pulled.position, 1.0)).xyz;"), "{name}");
            assert!(without.contains("(*in).position = (of_cluster * vec4f(pulled.position, 1.0)).xyz;"), "{name}");
        }
    }
}

/// FX1c's contract for a kind with statements around the vertex code (`render_shader::kind::SlotFrame`): a module
/// that has such code is given `KIND_WORLD`, and the kind's vertex chunks declare `kind_world()`, the matrix of the
/// vertex the slots are shown. A graph whose vertex stage reads world positions and normals (the host's own code for
/// one, D6's golden) reads the cluster's own instance's matrix on a cluster, in all four templates.
#[test]
fn a_graphs_world_matrix_is_the_clusters_instances_on_a_cluster() {
    let golden = include_str!("../../../../../src/engine/render/core/frame/graphPlacement/builtins.wgsl").replace("\r\n", "\n");
    let slots = golden.split("//@@ slot ").skip(1).map(|part| part.split_once('\n').expect("a slot's name, then its text"));
    let code: Vec<Code<'_>> = slots.map(|(slot, wgsl)| Code::new(Contribution::new("graph", slot, wgsl, &[]))).collect();
    let shader = Shader { id: 9, name: "graphs/builtins", model: ShadingModel::Default, keywords: &[], code: &code };
    let scene = GeometryVariant::new(GeometryVariant::NORMAL | GeometryVariant::UV).defines();
    let caster = ["NORMAL", "CUTOUT", "FRAGMENT"].map(Define::on);
    let hooks = kind_hooks();
    for (template, defines) in [
        (&frame::GEOMETRY, &scene[..]),
        (&frame::COLOUR, &scene[..]),
        (&frame::CASTER, &caster[..]),
        (&frame::LOCAL_CASTER, &caster[..]),
    ] {
        // (`coded` has naga take the module: a `kind_world` nobody declares is refused there)
        let text = coded(&shader, template, defines, &hooks);
        let text = text.lines().filter(|line| !line.is_empty()).collect::<Vec<_>>().join("\n");
        assert!(text.contains("fn mycoWorldMatrix(instance: u32) -> mat4x4f {\n  return kind_world();\n}"), "{}", template.name);
        assert!(text.contains("fn kind_world() -> mat4x4f {\n    return cluster_slots_matrix;\n}"), "{}", template.name);
    }
}

/// The review's K10: a cluster's normal is turned to the world by the templates' `world_normal` (the cofactors: exact
/// under shear and with a flat axis, ruling R107) in the casters as in the scene passes, by the cluster's own
/// instance's matrix; no chunk keeps the form that divides each axis by its squared length (up to 62 degrees off
/// under shear, not a number without scale: `geometry_outputs.rs` holds `world_normal` to the moved surface).
#[test]
fn a_clusters_normal_is_turned_by_the_templates_world_normal_in_every_chunk() {
    for (name, text) in [("pull", PULL), ("slots", SLOTS), ("scene", SCENE), ("caster", CASTER)] {
        let code: String = text.lines().filter(|line| !line.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
        assert!(!code.contains("/ vec3f(dot("), "{name}: a normal divided by its axes' squared lengths");
        assert!(!code.contains("normalize(axes *"), "{name}");
    }
    let caster: String = CASTER.lines().filter(|line| !line.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
    assert!(caster.contains("(*in).normal = world_normal(of_cluster, pulled.normal);"));
    assert!(SCENE.contains("(*out).normal = world_normal(world, in.normal);"));
    assert!(SLOTS.contains("cluster_slots_normal = world_normal(cluster_slots_matrix, pulled.normal);"));
}

/// An object-space normal map's frame (three flat columns, the geometry flags in the first's w: the variant has no
/// `flags` varying) is the cluster's own instance's, written with the rest of what the template made of the bound
/// instance.
#[test]
fn the_scene_chunk_writes_an_object_space_normal_maps_frame_from_the_clusters_instance() {
    use GeometryVariant as V;
    let hooks = scene_hooks();
    let variant = V::new(V::NORMAL | V::UV | V::MAPS | V::NORMAL_MAP_OBJECT_SPACE);
    let geometry = variant.compose_with(&hooks).unwrap_or_else(|e| panic!("{e}")).into_text();
    if let Err(error) = module(&geometry) {
        panic!("geometry: {error}");
    }
    let colour = render_shader::colour::compose_with(variant, &hooks).unwrap_or_else(|e| panic!("{e}")).into_text();
    if let Err(error) = module(&colour) {
        panic!("colour: {error}");
    }
    for text in [&geometry, &colour] {
        assert!(text.contains("let object = object_frame(world);"));
        assert!(text.contains("(*out).object_x = vec4f(object[0], f32(flags));"));
    }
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
