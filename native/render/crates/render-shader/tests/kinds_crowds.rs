//! The crowds' WGSL compiles (task D8c′ of CM3; `native/render/shaders/kinds/crowd_*.wgsl`): the two kernels parse
//! and validate with naga with the entry points the crowds' pass specs name, and each tier's chunks compose into
//! every template that draws a kind's records (geometry, colour, the cascade caster and the local caster) and
//! validate there. The parts are joined as render-core's `crowds::kernels` joins them (render-core cannot be named
//! from here; its `crowds_wgsl.rs` holds the texts to the layout's constants).

use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::ShaderStage;
use render_shader::context::ShadingModel;
use render_shader::fill::Contribution;
use render_shader::frame::{self, Code, Request, Shader, Shaders, Template};
use render_shader::geometry::GeometryVariant;
use render_shader::key::ShaderKey;
use render_shader::kind::{Hook, Hooks, SlotFrame};
use render_shader::{compose, Define};

const RECORDS: &str = include_str!("../../../shaders/kinds/crowd_records.wgsl");
const PALETTE: &str = include_str!("../../../shaders/kinds/crowd_palette.wgsl");
const CULL: &str = include_str!("../../../shaders/kinds/crowd_cull.wgsl");
const PULL: &str = include_str!("../../../shaders/kinds/crowd_pull.wgsl");
const SLOTS: &str = include_str!("../../../shaders/kinds/crowd_slots.wgsl");
const SLOT_FRAME: SlotFrame = SlotFrame {
    position: "crowd_slots_position(vertex);",
    world: "crowd_slots_world(vertex);",
    previous: "crowd_slots_previous(vertex);",
    end: "crowd_slots_end(vertex);",
};
const SCENE: &str = include_str!("../../../shaders/kinds/crowd_scene.wgsl");
const CASTER: &str = include_str!("../../../shaders/kinds/crowd_caster.wgsl");
const TIERS: [(&str, &str); 3] = [
    ("skinned", include_str!("../../../shaders/kinds/crowd_skinned.wgsl")),
    ("animated", include_str!("../../../shaders/kinds/crowd_animated.wgsl")),
    ("cards", include_str!("../../../shaders/kinds/crowd_cards.wgsl")),
];

const VERTEX_INPUTS: &str = "    @builtin(vertex_index) kind_vertex_index: u32,\n";
const VARYINGS: &str = "    // (the crowds add no varying; `kind_varyings` rewrites the template's)\n";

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

#[test]
fn each_kernel_validates_and_has_its_entry_point() {
    for (entry, text) in [("palette", PALETTE), ("cull", CULL)] {
        let module = module(&[RECORDS, text].concat()).unwrap_or_else(|error| panic!("{entry}: {error}"));
        let points: Vec<_> = module.entry_points.iter().map(|p| (p.name.as_str(), p.stage)).collect();
        assert_eq!(points, [(entry, ShaderStage::Compute)]);
    }
}

#[test]
fn every_tiers_chunks_compose_into_the_scene_templates() {
    use GeometryVariant as V;
    for (tier, local) in TIERS {
        let hooks = Hooks::NONE
            .with(Hook::VertexInputs, VERTEX_INPUTS)
            .with(Hook::Vertex, chunk(&[RECORDS, PULL, local, SLOTS, SCENE]))
            .with(Hook::Varyings, VARYINGS);
        // a card has no tint, so no vertex colour
        let tint = if tier == "cards" { 0 } else { V::VERTEX_COLOR };
        for bits in [
            V::NORMAL | V::UV | tint,
            V::NORMAL | V::UV | tint | V::CUTOUT | V::BASE_COLOUR_MAP,
            V::NORMAL | V::UV | tint | V::CUTOUT | V::BASE_COLOUR_MAP | V::ALPHA_HASHED,
            V::NORMAL | V::UV | tint | V::MAPS | V::NORMAL_MAP_OBJECT_SPACE | V::CUTOUT | V::ALPHA_HASHED,
            V::NORMAL | V::UV | tint | V::MAPS | V::NORMAL_MAP_GREEN_DOWN | V::TWO_SIDED,
        ] {
            let variant = V::new(bits);
            let geometry = variant
                .compose_with(&hooks)
                .unwrap_or_else(|e| panic!("{tier} {variant:?}: {e}"))
                .into_text();
            assert!(geometry.contains("kind_varyings(in, instance, &out);"));
            if let Err(error) = module(&geometry) {
                panic!("{tier} geometry {variant:?}: {error}");
            }
            let colour = render_shader::colour::compose_with(variant, &hooks)
                .unwrap_or_else(|e| panic!("{tier} {variant:?}: {e}"))
                .into_text();
            if let Err(error) = module(&colour) {
                panic!("{tier} colour {variant:?}: {error}");
            }
        }
    }
}

/// `shader`'s module in `template` for a kind of `hooks`, which naga takes.
fn coded(shader: &Shader<'_>, template: &Template<'_>, defines: &[Define<'_>], hooks: &Hooks, label: &str) -> String {
    let shaders = Shaders { shaders: &[*shader], features: &[], plugins: &[] };
    let key = ShaderKey::new(shader.id);
    let text = shaders
        .compose(&Request { template, defines, hooks, key: &key })
        .unwrap_or_else(|e| panic!("{label} {}: {e}", template.name))
        .into_text();
    if let Err(error) = module(&text) {
        panic!("{label} {}: {error}", template.name);
    }
    text
}

/// Ruling R132 as amended: a tier's modules hold a material's vertex code between the crowd's own statements, whatever
/// layer its owner gives it, and naga takes them; surface code alone composes to what it would with none.
#[test]
fn a_tier_runs_a_materials_vertex_code_between_its_own_statements() {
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
    for (tier, local) in TIERS {
        let chunks = Hooks::NONE
            .with(Hook::VertexInputs, VERTEX_INPUTS)
            .with(Hook::Vertex, chunk(&[RECORDS, PULL, local, SLOTS, SCENE]))
            .with(Hook::Varyings, VARYINGS)
            .with(Hook::CasterVertex, chunk(&[RECORDS, PULL, local, SLOTS, CASTER]));
        let hooks = chunks.around_vertex_code(SLOT_FRAME);
        for (template, defines) in [
            (&frame::GEOMETRY, &scene[..]),
            (&frame::COLOUR, &scene[..]),
            (&frame::CASTER, &caster[..]),
            (&frame::LOCAL_CASTER, &caster[..]),
        ] {
            let without = coded(&shader(&surface), template, defines, &hooks, tier);
            assert!(without.contains("surface.own0.x;"), "{tier} {}", template.name);
            // surface code alone: none of the crowd's statements
            assert_eq!(without, coded(&shader(&surface), template, defines, &chunks, tier), "{tier} {}", template.name);
            assert!(!without.contains("fn crowd_slots"), "{tier} {}", template.name);
            // with vertex code: the calls of the slots' function, in order
            let text = coded(&shader(&both), template, defines, &hooks, tier);
            let calls: Vec<&str> = text.lines().filter_map(|line| line.trim().strip_suffix("(&vertex);")).collect();
            let scene = [frame::GEOMETRY.name, frame::COLOUR.name].contains(&template.name);
            let mut expected = vec!["myco_kind__vertex_position", "ember__vertex_position", "myco_kind__vertex_world", "ember__vertex_world"];
            if scene {
                expected.extend(["myco_kind__previousPosition", "ember__previousPosition"]);
            }
            expected.extend(["ember__vertex_end", "myco_kind__vertex_end"]);
            assert_eq!(calls, expected, "{tier} {}", template.name);
            // what they do: the agent's matrix first, the crowd's place last
            for line in ["(*vertex).pos_world = (crowd_world * vec4f((*vertex).pos_local, 1.0)).xyz;", "(*vertex).pos_world = crowd_place;"] {
                assert!(text.contains(line), "{tier} {}: {line}", template.name);
            }
        }
    }
}

/// A graph whose vertex stage reads world positions and normals (the host's own code for one, D6's golden): on a crowd
/// `mycoWorldMatrix` is the agent's matrix in all four templates, and a mesh's modules are those of the code without
/// the kind's branch, but for that branch's empty lines.
#[test]
fn a_graphs_world_matrix_is_the_agents_on_a_crowd_and_the_instances_on_a_mesh() {
    const BRANCH: &str = "#if defined(KIND_WORLD)\n  return kind_world();\n#elif defined(TEMPLATE_CASTER)";
    let golden = include_str!("../../../../../src/engine/render/core/frame/graphPlacement/builtins.wgsl").replace("\r\n", "\n");
    let without = golden.replace(BRANCH, "#if defined(TEMPLATE_CASTER)");
    let [golden, without] = [&golden, &without].map(|text| {
        let slots = text.split("//@@ slot ").skip(1).map(|part| part.split_once('\n').expect("a slot's name, then its text"));
        slots.map(|(slot, wgsl)| Code::new(Contribution::new("graph", slot, wgsl, &[]))).collect::<Vec<_>>()
    });
    let shader = |code| Shader { id: 9, name: "graphs/builtins", model: ShadingModel::Default, keywords: &[], code };
    let scene = GeometryVariant::new(GeometryVariant::NORMAL | GeometryVariant::UV).defines();
    let caster = ["NORMAL", "CUTOUT", "FRAGMENT"].map(Define::on);
    for (template, defines, own) in [
        (&frame::GEOMETRY, &scene[..], "instances[instance].world"),
        (&frame::COLOUR, &scene[..], "instances[instance].world"),
        (&frame::CASTER, &caster[..], "worlds[instance]"),
        (&frame::LOCAL_CASTER, &caster[..], "worlds[instance]"),
    ] {
        let matrix = |of: &str| format!("fn mycoWorldMatrix(instance: u32) -> mat4x4f {{\n  return {of};\n}}");
        // a slot's code keeps its line numbers: a directive, and a line of a branch not taken, is an empty line
        let coded = |code, hooks: &Hooks, label: &str| {
            let text = coded(&shader(code), template, defines, hooks, label);
            text.lines().filter(|line| !line.is_empty()).collect::<Vec<_>>().join("\n")
        };
        let mesh = coded(&golden, &Hooks::NONE, "mesh");
        assert!(mesh.contains(&matrix(own)) && !mesh.contains("kind_world"), "{}", template.name);
        assert_eq!(mesh, coded(&without, &Hooks::NONE, "mesh"), "{}", template.name);
        for (tier, local) in TIERS {
            let hooks = Hooks::NONE
                .with(Hook::VertexInputs, VERTEX_INPUTS)
                .with(Hook::Vertex, chunk(&[RECORDS, PULL, local, SLOTS, SCENE]))
                .with(Hook::Varyings, VARYINGS)
                .with(Hook::CasterVertex, chunk(&[RECORDS, PULL, local, SLOTS, CASTER]))
                .around_vertex_code(SLOT_FRAME);
            let text = coded(&golden, &hooks, tier);
            assert!(text.contains(&matrix("kind_world()")), "{tier} {}", template.name);
            assert!(text.contains("fn kind_world() -> mat4x4f {\n    return crowd_world;\n}"), "{tier} {}", template.name);
        }
    }
}

#[test]
fn every_tiers_chunks_compose_into_the_caster_templates() {
    let cascades: [&[&str]; 4] = [
        &["NORMAL"],
        &["NORMAL", "CUTOUT", "TURN", "FRAGMENT"],
        &["NORMAL", "CLAMP"],
        &["NORMAL", "CUTOUT", "HASHED", "FRAGMENT"],
    ];
    let local: [&[&str]; 4] = [
        &["NORMAL"],
        &["NORMAL", "POINT", "OVER", "FRAGMENT"],
        &["NORMAL", "CUTOUT", "POINT", "FRAGMENT"],
        &["NORMAL", "CUTOUT", "HASHED", "POINT", "FRAGMENT"],
    ];
    for (tier, vertex) in TIERS {
        let hooks = Hooks::NONE
            .with(Hook::VertexInputs, VERTEX_INPUTS)
            .with(Hook::CasterVertex, chunk(&[RECORDS, PULL, vertex, SLOTS, CASTER]));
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
                    .unwrap_or_else(|e| panic!("{tier} {name} {names:?}: {e}"))
                    .into_text();
                if let Err(error) = module(&composed) {
                    panic!("{tier} {name} {names:?}: {error}");
                }
            }
        }
    }
}
