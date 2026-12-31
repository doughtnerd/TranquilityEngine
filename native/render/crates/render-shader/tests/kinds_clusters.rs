//! The clusters' WGSL compiles (task D8b′ of CM3; `native/render/shaders/kinds/clusters_*.wgsl`, `pyramid.wgsl`):
//! each kernel's module parses and validates with naga (every check, every capability), with the entry points the
//! clusters' pass specs name; and the clusters' chunks (`kind/vertex_inputs`, `kind/vertex`, `kind/caster_vertex`)
//! compose into every template that draws a kind's records (geometry, colour, the cascade
//! caster and the local caster) and validate there. The parts are joined as render-core's `clusters::kernels` joins
//! them (render-core cannot be named from here; its `clusters_wgsl.rs` holds the texts to the layout's constants).

use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::ShaderStage;
use render_shader::context::ShadingModel;
use render_shader::fill::Contribution;
use render_shader::frame::{self, Code, Request, Shader, Shaders, Template};
use render_shader::geometry::GeometryVariant;
use render_shader::key::ShaderKey;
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

/// The text of function `name`, to the line of its closing brace.
fn function<'a>(text: &'a str, name: &str) -> &'a str {
    let start = text.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("{name} is in the text"));
    text[start..].split("\n}").next().expect("a function ends")
}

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
}

fn caster_hooks() -> Hooks {
    Hooks::NONE
        .with(Hook::VertexInputs, VERTEX_INPUTS)
        .with(Hook::CasterVertex, chunk(&[PULL, CASTER]))
}

/// The kind's hooks as `passes/kinds/clusters_early.rs` gives them: every chunk.
fn kind_hooks() -> Hooks {
    scene_hooks().with(Hook::CasterVertex, chunk(&[PULL, CASTER]))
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

/// Ruling R132 (kept by R134), the review's K-b: a material's vertex code runs on the pulled vertex in all four
/// templates, shown the cluster's own instance's matrix, and **one place** of each template, straight after the
/// slots, takes the cluster's position, normal and motion again, whatever layer the code's owner gives it: the
/// cluster's place wins in a shadow as in a view. No statement of the kind's stands in the slots.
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
    for (template, defines) in [
        (&frame::GEOMETRY, &scene[..]),
        (&frame::COLOUR, &scene[..]),
        (&frame::CASTER, &caster[..]),
        (&frame::LOCAL_CASTER, &caster[..]),
    ] {
        let name = template.name;
        let without = coded(&shader(&surface), template, defines, &hooks);
        assert!(without.contains("surface.own0.x;"), "{name}");
        // surface code alone: no vertex slots, so nothing to take again, and no matrix to show
        assert!(!without.contains("fn slots_vertex") && !without.contains("kind_world"), "{name}");
        // with vertex code: the calls of the slots' function are the owner's alone, in order
        let text = coded(&shader(&both), template, defines, &hooks);
        let calls: Vec<&str> = text.lines().filter_map(|line| line.trim().strip_suffix("(&vertex);")).collect();
        let in_view = [frame::GEOMETRY.name, frame::COLOUR.name].contains(&name);
        let mut expected = vec!["ember__vertex_position", "ember__vertex_world"];
        if in_view {
            expected.push("ember__previousPosition");
        }
        expected.push("ember__vertex_end");
        assert_eq!(calls, expected, "{name}");
        assert!(!text.contains("myco_kind") && !text.contains("cluster_slots"), "{name}");
        // the slots are shown the pulled vertex in the cluster's own space and its own instance's matrix
        let project = function(&text, "project");
        let slots = function(&text, "slots_vertex");
        let own = function(&text, "kind_vertex");
        assert!(own.contains("kind.position = pulled.position;"), "{name}: the slots are not shown the model's vertex");
        assert!(own.contains("kind.world = cluster_instances[pulled.instance].world;"), "{name}");
        let (matrix, called, by) = if in_view {
            (
                "let instance = Instance(kind.world, kind.prev_world, kind.tags, kind.lightmap);",
                "var slots = slots_vertex(in, kind, instance);",
                "instance.world",
            )
        } else {
            ("let world = kind.world;", "var slots = slots_vertex(in, world, kind);", "world")
        };
        let at = |line: &str| project.find(line).unwrap_or_else(|| panic!("{name}: no `{line}`"));
        assert!(at(matrix) < at(called), "{name}");
        assert!(slots.contains(&format!("vertex.pos_world = ({by} * vec4f(vertex.pos_local, 1.0)).xyz;")), "{name}");
        // the one place: straight after the slots, before anything reads their result
        let mut wins = vec![
            "slots.pos_world = (kind.world * vec4f(kind.position, 1.0)).xyz;",
            "slots.normal = world_normal(kind.world, kind.normal);",
        ];
        if in_view {
            wins.push("slots.prev_world = (kind.prev_world * vec4f(kind.previous, 1.0)).xyz;");
        }
        let first_read = project
            .match_indices("slots.")
            .map(|(place, _)| place)
            .find(|&place| !wins.iter().any(|line| project[place..].starts_with(line)))
            .expect("the slots' result is read");
        for line in &wins {
            assert!(at(called) < at(line) && at(line) < first_read, "{name}: `{line}`");
            assert_eq!(text.matches(line).count(), 1, "{name}: `{line}`");
        }
        for member in ["slots.pos_world = ", "slots.normal = ", "slots.prev_world = "] {
            assert_eq!(text.matches(member).count(), usize::from(in_view || member != "slots.prev_world = "), "{name}");
        }
        // the lightmap rectangle the slots see is the cluster's instance's, in a shadow as in a view
        assert!(own.contains("kind.lightmap = cluster_instances[pulled.instance].scale_offset;"), "{name}");
        let filled = if in_view { "instance.lightmap" } else { "kind.lightmap" };
        assert!(slots.contains(&format!("vertex.inst_st = {filled};")), "{name}");
        assert_eq!(text.matches("inst_st = ").count(), 1, "{name}: the rectangle is written again");
    }
}

/// A module of a kind that says what its vertex is, with vertex code, is given `KIND_WORLD`, and the templates declare
/// `kind_world()`, the matrix of the vertex the slots are shown, set from the kind's vertex before them (FX1c's
/// contract, the templates' since the vertex seam). A graph whose vertex stage reads world positions and normals (the
/// host's own code for one, D6's golden) reads the cluster's own instance's matrix on a cluster, in all four
/// templates.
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
        assert!(text.contains("fn kind_world() -> mat4x4f {\n    return kind_shown_world;\n}"), "{}", template.name);
        assert_eq!(text.matches("fn kind_world(").count(), 1, "{}: the chunk declares none", template.name);
        let project = function(&text, "project");
        let set = if project.contains("let world = kind.world;") { "kind_shown_world = world;" } else { "kind_shown_world = instance.world;" };
        let at = |line: &str| project.find(line).unwrap_or_else(|| panic!("{}: no `{line}`", template.name));
        assert!(at("let kind = kind_vertex(&in);") < at(set) && at(set) < at("slots_vertex(in, "), "{}", template.name);
    }
}

/// K12: a lightmapped bin's module (UV2 and LIGHTMAP) places the page's second UV set in the cluster's own instance's
/// rectangle, with a material's vertex code and without. Its draw binds one vertex, the constant zero, so the module
/// takes no second UV attribute; a kind of the bound mesh still does.
#[test]
fn a_lightmapped_bins_atlas_place_is_the_pulled_second_uv_set_and_no_attribute() {
    const BOUND: &str = "fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {\n    return kind_bound(*in);\n}\n";
    let code = [Code::new(Contribution::new("ember", "vertex.world", "vertex.uv2.x += vertex.inst_st.x;", &[]))];
    let shader = |code| Shader { id: 9, name: "graphs/ember", model: ShadingModel::Default, keywords: &[], code };
    let variant = GeometryVariant::NORMAL | GeometryVariant::UV | GeometryVariant::UV2 | GeometryVariant::LIGHTMAP;
    let defines = GeometryVariant::new(variant).defines();
    let bound = kind_hooks().with(Hook::Vertex, BOUND);
    const INPUT: &str = "@location(5) uv2: vec2f,";
    for template in [&frame::GEOMETRY, &frame::COLOUR] {
        for (code, from) in [(&[][..], "kind_uv2"), (&code[..], "slots.uv2")] {
            let text = coded(&shader(code), template, &defines, &kind_hooks());
            assert!(!text.contains(INPUT), "{}: the bin's draw binds no second UV set", template.name);
            assert!(function(&text, "kind_vertex").contains("kind_uv2 = pulled.uv2;"), "{}", template.name);
            // (the geometry pass writes the UVs themselves, the colour pass their place in the atlas)
            let project = function(&text, "project");
            assert!(project.contains(&format!("out.uv2 = {from};")), "{}: {project}", template.name);
            if template.name == frame::COLOUR.name {
                let place = format!("out.lightmap = {from} * instance.lightmap.xy + instance.lightmap.zw;");
                assert!(project.contains(&place), "{project}");
            }
            if !code.is_empty() {
                assert!(function(&text, "slots_vertex").contains("vertex.uv2 = kind_uv2;"), "{}", template.name);
            }
        }
        let text = coded(&shader(&[]), template, &defines, &bound);
        assert!(text.contains(INPUT) && !text.contains("kind_uv2"), "{}", template.name);
    }
}

/// A kind that moves a plain mesh's vertex (it starts from `kind_bound`) has the same `kind_world()`: the bound
/// instance's matrix, by way of the struct.
#[test]
fn a_kind_of_the_bound_instance_shows_its_vertex_code_the_bound_matrix_through_the_struct() {
    const MOVES: &str = "fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.position.y += 1.0;
    return kind;
}
";
    let hooks = Hooks::NONE.with(Hook::Vertex, MOVES).with(Hook::CasterVertex, MOVES);
    let code = [Code::new(Contribution::new("ember", "vertex.world", "vertex.pos_world.y += vertex.inst_st.x;", &[]))];
    let shader = Shader { id: 9, name: "graphs/ember", model: ShadingModel::Default, keywords: &[], code: &code };
    let scene = GeometryVariant::new(GeometryVariant::NORMAL | GeometryVariant::UV).defines();
    let caster = ["NORMAL", "FADE", "FRAGMENT"].map(Define::on);
    for (template, defines) in [
        (&frame::GEOMETRY, &scene[..]),
        (&frame::COLOUR, &scene[..]),
        (&frame::CASTER, &caster[..]),
        (&frame::LOCAL_CASTER, &caster[..]),
    ] {
        let text = coded(&shader, template, defines, &hooks);
        assert!(text.contains("fn kind_world() -> mat4x4f {\n    return kind_shown_world;\n}"), "{}", template.name);
        assert!(function(&text, "kind_vertex").contains("kind_bound(*in)"), "{}", template.name);
    }
}

/// The register's K33: a slot's text is resolved apart from the chunks, by the composer's defines, so the composer
/// gives it `KIND_OWN_TANGENT` where the kind's vertex chunk writes it: slot code tells a kind that hands its own
/// tangents (0 for a mesh that had none) from one whose draws bind the mesh's stream, and from a plain mesh.
#[test]
fn slot_code_sees_which_kind_hands_its_own_tangents() {
    const BOUND: &str = "// A kind that binds the stream writes no `#define KIND_OWN_TANGENT`.
fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    return kind_bound(*in);
}
";
    const ASKS: &str = "#ifdef KIND_OWN_TANGENT
fn ember_own() -> f32 { return 1.0; }
#else
fn ember_bound() -> f32 { return 0.0; }
#endif
";
    let bound = Hooks::NONE.with(Hook::Vertex, BOUND).with(Hook::CasterVertex, BOUND);
    let code = [Code::new(Contribution::new("ember", "vertex.definitions", ASKS, &[]))];
    let shader = Shader { id: 9, name: "graphs/ember", model: ShadingModel::Default, keywords: &[], code: &code };
    let scene = GeometryVariant::new(GeometryVariant::NORMAL | GeometryVariant::UV | GeometryVariant::TANGENT).defines();
    let caster = ["NORMAL", "CUTOUT", "FRAGMENT"].map(Define::on);
    for (template, defines) in [
        (&frame::GEOMETRY, &scene[..]),
        (&frame::COLOUR, &scene[..]),
        (&frame::CASTER, &caster[..]),
        (&frame::LOCAL_CASTER, &caster[..]),
    ] {
        for (hooks, own) in [(kind_hooks(), true), (bound, false), (Hooks::NONE, false)] {
            let text = coded(&shader, template, defines, &hooks);
            assert_eq!(text.contains("fn ember_own()"), own, "{}", template.name);
            assert_eq!(text.contains("fn ember_bound()"), !own, "{}", template.name);
        }
    }
}

/// The review's K10: a cluster's normal is turned to the world by the templates' `world_normal` (the cofactors: exact
/// under shear and with a flat axis, ruling R107) in the casters as in the scene passes, by the cluster's own
/// instance's matrix; no chunk keeps the form that divides each axis by its squared length (up to 62 degrees off
/// under shear, not a number without scale: `geometry_outputs.rs` holds `world_normal` to the moved surface). Since
/// the vertex seam no chunk turns a normal at all: each hands the pulled normal and the instance's matrix, and the
/// templates turn it.
#[test]
fn a_clusters_normal_is_turned_by_the_templates_world_normal_and_by_no_chunk() {
    for (name, text) in [("pull", PULL), ("scene", SCENE), ("caster", CASTER)] {
        let code: String = text.lines().filter(|line| !line.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
        assert!(!code.contains("/ vec3f(dot("), "{name}: a normal divided by its axes' squared lengths");
        assert!(!code.contains("normalize(axes *") && !code.contains("world_normal("), "{name}");
    }
    for text in [SCENE, CASTER] {
        assert!(text.contains("    kind.normal = pulled.normal;"));
        assert!(text.contains("    kind.world = cluster_instances[pulled.instance].world;"));
    }
    let scene = GeometryVariant::new(GeometryVariant::NORMAL | GeometryVariant::UV).compose_with(&scene_hooks()).unwrap().into_text();
    assert!(function(&scene, "project").contains("out.normal = world_normal(instance.world, in.normal);"));
    let defines = ["NORMAL", "KIND_VERTEX_INPUTS", "KIND_CASTER_VERTEX"].map(Define::on);
    for (name, text) in [
        ("caster", include_str!("../../../shaders/caster.wgsl")),
        ("local_caster", include_str!("../../../shaders/local_caster.wgsl")),
    ] {
        let caster = compose(name, text, &defines, &caster_hooks()).unwrap().into_text();
        let project = function(&caster, "project");
        assert!(project.contains("let world = kind.world;"), "{name}");
        // the cascades' normal bias; a local map has none, and hands the normal to a material's vertex code alone
        assert_eq!(project.contains("let normal = world_normal(world, in.normal);"), name == "caster", "{name}");
        assert_eq!(caster.contains("world_normal("), name == "caster", "{name}");
    }
}

/// An object-space normal map's frame (three flat columns, the geometry flags in the first's w: the variant has no
/// `flags` varying) is the cluster's own instance's: the template makes it of the kind's `world` and `tags`.
#[test]
fn an_object_space_normal_maps_frame_is_made_from_the_clusters_instance() {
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
        let project = function(text, "project");
        let instance = project.find("let instance = Instance(kind.world, kind.prev_world, kind.tags, kind.lightmap);").expect("the kind's");
        let frame = project.find("let object = object_frame(instance.world);").expect("the frame");
        assert!(instance < frame);
        assert!(project.contains("out.object_x = vec4f(object[0], f32(instance.tags.x));"));
        assert!(function(text, "kind_vertex").contains("kind.tags = vec4u(cluster_bin_flags((*in).kind_vertex_index), 0u, "));
    }
}

/// The review's K18 for clusters: the pull reads the pages' stored tangent (`STREAM_TANGENT`: octahedral as the
/// normal, the bitangent's sign in bit 16) and hands it over, so a `TANGENT` variant reads a tangent-space normal map
/// in the mesh's own frame; a block with no tangents hands 0, which the fragment stage shades in the derivatives'
/// frame. A bin's draw binds no tangent stream, so the variant declares no tangent input.
#[test]
fn a_cluster_hands_the_pages_stored_tangent_to_a_tangent_variant() {
    use GeometryVariant as V;
    let pull = function(PULL, "cluster_pull");
    assert!(pull.contains("if ((streams & STREAM_TANGENT) != 0u) {"));
    assert!(pull.contains("let tangent = cluster_field(v, streams, STREAM_TANGENT);"));
    assert!(pull.contains(
        "out.tangent = vec4f(cluster_octahedral(tangent), select(1.0, -1.0, (tangent & TANGENT_SIGN_BIT) != 0u));"
    ));
    for text in [SCENE, CASTER] {
        assert!(text.contains("    kind.tangent = pulled.tangent;"));
    }
    let hooks = scene_hooks();
    for bits in [
        V::NORMAL | V::UV | V::TANGENT,
        V::NORMAL | V::UV | V::TANGENT | V::MAPS,
        V::NORMAL | V::UV | V::TANGENT | V::NORMAL_MAP | V::TWO_SIDED | V::NORMAL_MAP_GREEN_DOWN | V::VERTEX_COLOR,
        V::NORMAL | V::UV | V::TANGENT | V::MAPS | V::NORMAL_MAP_OBJECT_SPACE,
    ] {
        let variant = V::new(bits);
        for (pass, text) in [
            ("geometry", variant.compose_with(&hooks).unwrap_or_else(|e| panic!("{variant:?}: {e}")).into_text()),
            ("colour", render_shader::colour::compose_with(variant, &hooks).unwrap_or_else(|e| panic!("{variant:?}: {e}")).into_text()),
        ] {
            if let Err(error) = module(&text) {
                panic!("{pass} {variant:?}: {error}");
            }
            assert!(!text.contains("@location(4) tangent"), "{pass} {variant:?}: a bin binds no tangent stream");
            assert!(text.contains("    out.tangent = world_tangent(instance.world, kind.tangent);"), "{pass} {variant:?}");
            let mapped = variant.has(V::NORMAL_MAP) && !variant.has(V::NORMAL_MAP_OBJECT_SPACE);
            let fragment = text.split("fn evaluate_surface(").nth(1).expect("the surface");
            assert_eq!(fragment.contains("if (dot(in.tangent.xyz, in.tangent.xyz) == 0.0) {"), mapped, "{pass} {variant:?}");
            assert_eq!(fragment.contains("normal = perturb_normal_mesh(in.normal, in.tangent"), mapped, "{pass} {variant:?}");
            assert_eq!(fragment.contains("normal = perturb_normal(normal, normal_texel"), mapped, "{pass} {variant:?}");
        }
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
        // the kind says what its vertex is, and writes no varying
        assert!(geometry.contains("    let kind = kind_vertex(&in);"));
        assert!(!geometry.contains("kind_varyings") && !geometry.contains("(*out)."));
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
        &["NORMAL"],
        &["NORMAL", "CUTOUT", "FRAGMENT"],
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
            // the caster places the pulled vertex by the cluster's own instance's matrix, as the scene passes do:
            // the worlds bound at the instance index are read by `kind_bound` alone, which the clusters do not call
            assert_eq!(composed.matches("worlds[in.instance]").count(), 1, "{name} {names:?}");
            assert_eq!(composed.matches("kind_bound(").count(), 1, "{name} {names:?}");
            assert!(!composed.contains("kind_hashed"), "{name} {names:?}");
            assert!(composed.contains("    kind.rest = pulled.position;"), "{name} {names:?}");
        }
    }
}

/// K29 (task D8b4): a hashed cutout's caster drawn by clusters hashes at the pulled position (the contract's
/// `rest`), not at the corner stream's `in.position` (zeros, the same for every corner): its holes stand still on
/// the surface. The variants the cascades and the local lights' maps draw a hashed bin with, in their templates.
#[test]
fn a_hashed_cutouts_caster_hashes_at_the_pulled_position() {
    let hooks = caster_hooks();
    let cascades: [&[&str]; 3] = [
        &["NORMAL", "CUTOUT", "HASHED", "FRAGMENT"],
        &["NORMAL", "CUTOUT", "TURN", "HASHED", "FRAGMENT"],
        &["NORMAL", "CUTOUT", "CLAMP", "HASHED", "FRAGMENT"],
    ];
    let local: [&[&str]; 3] = [
        &["NORMAL", "CUTOUT", "HASHED", "FRAGMENT"],
        &["NORMAL", "CUTOUT", "TURN", "HASHED", "FRAGMENT"],
        &["NORMAL", "CUTOUT", "HASHED", "FRAGMENT"],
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
            // the chunk hands the pulled position over, the template hashes at it, and the corner stream's
            // position is not what is hashed
            let at = |line: &str| composed.find(line).unwrap_or_else(|| panic!("{name} {names:?}: no `{line}`"));
            assert!(at("    kind.rest = pulled.position;") < at("    out.hashed_position = kind.rest;"), "{name} {names:?}");
            assert!(!composed.contains("out.hashed_position = in.position;"), "{name} {names:?}");
            assert!(composed.contains("hashed_cell(in.hashed_position"), "{name} {names:?}: the fragment's test");
        }
    }
}
