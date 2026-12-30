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
use render_shader::kind::{Hook, Hooks};
use render_shader::{compose, Define};

const RECORDS: &str = include_str!("../../../shaders/kinds/crowd_records.wgsl");
const PALETTE: &str = include_str!("../../../shaders/kinds/crowd_palette.wgsl");
const CULL: &str = include_str!("../../../shaders/kinds/crowd_cull.wgsl");
const PULL: &str = include_str!("../../../shaders/kinds/crowd_pull.wgsl");
const SCENE: &str = include_str!("../../../shaders/kinds/crowd_scene.wgsl");
const CASTER: &str = include_str!("../../../shaders/kinds/crowd_caster.wgsl");
const TIERS: [(&str, &str); 3] = [
    ("skinned", include_str!("../../../shaders/kinds/crowd_skinned.wgsl")),
    ("animated", include_str!("../../../shaders/kinds/crowd_animated.wgsl")),
    ("cards", include_str!("../../../shaders/kinds/crowd_cards.wgsl")),
];

const VERTEX_INPUTS: &str = "    @builtin(vertex_index) kind_vertex_index: u32,\n";

/// The text of function `name`, to the line of its closing brace.
fn function<'a>(text: &'a str, name: &str) -> &'a str {
    let start = text.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("{name} is in the text"));
    text[start..].split("\n}").next().expect("a function ends")
}

/// A tier's hooks, as render-core's `tier_hooks` fills them.
fn tier_hooks(local: &str) -> Hooks {
    Hooks::NONE
        .with(Hook::VertexInputs, VERTEX_INPUTS)
        .with(Hook::Vertex, chunk(&[RECORDS, PULL, local, SCENE]))
        .with(Hook::CasterVertex, chunk(&[RECORDS, PULL, local, CASTER]))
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
        let hooks = tier_hooks(local);
        // a card has no tint, so no vertex colour
        let tint = if tier == "cards" { 0 } else { V::VERTEX_COLOR };
        for bits in [
            V::NORMAL | V::UV | tint,
            V::NORMAL | V::UV | tint | V::CUTOUT | V::BASE_COLOUR_MAP,
            V::NORMAL | V::UV | tint | V::CUTOUT | V::BASE_COLOUR_MAP | V::ALPHA_HASHED,
            V::NORMAL | V::UV | tint | V::MAPS | V::NORMAL_MAP_OBJECT_SPACE | V::CUTOUT | V::ALPHA_HASHED,
            V::NORMAL | V::UV | tint | V::MAPS | V::NORMAL_MAP_GREEN_DOWN | V::TWO_SIDED,
            // the bake's tangents (the review's K18): a tangent-space normal map in the model's own frame
            V::NORMAL | V::UV | tint | V::MAPS | V::TANGENT,
            V::NORMAL | V::UV | tint | V::NORMAL_MAP | V::TANGENT | V::TWO_SIDED | V::NORMAL_MAP_GREEN_DOWN,
        ] {
            let variant = V::new(bits);
            let geometry = variant
                .compose_with(&hooks)
                .unwrap_or_else(|e| panic!("{tier} {variant:?}: {e}"))
                .into_text();
            // the tier says what its vertex is, and writes no varying
            assert!(geometry.contains("    let kind = kind_vertex(&in);"), "{tier} {variant:?}");
            assert!(!geometry.contains("kind_varyings") && !geometry.contains("(*out)."), "{tier} {variant:?}");
            if bits & V::ALPHA_HASHED != 0 {
                // the rest position: what a hashed cutout hashes, so its texels stay on a limb that moves
                assert!(geometry.contains("    kind.rest = crowd_rest(corner);"), "{tier} {variant:?}");
                assert!(geometry.contains("    out.hashed_position = kind.rest;"), "{tier} {variant:?}");
            }
            if bits & V::TANGENT != 0 {
                tangents_of_a_tier(tier, &geometry);
            }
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

/// What a `TANGENT` variant of a tier's scene module holds (the review's K18 for crowds): no tangent input (a crowd
/// binds no stream), the varying from the tier's own tangent, and in the fragment stage the model's frame where the
/// vertex has a tangent, the derivatives' where it has none. The skinned tier reads the bake's tangents and turns
/// them with the joints; the other two hand none.
fn tangents_of_a_tier(tier: &str, geometry: &str) {
    assert!(!geometry.contains("@location(4) tangent"), "{tier}: a crowd binds no tangent stream");
    assert!(geometry.contains("    kind.tangent = local.tangent;"), "{tier}");
    assert!(geometry.contains("    out.tangent = world_tangent(instance.world, kind.tangent);"), "{tier}");
    let local = function(geometry, "crowd_local");
    let reads = local.contains("let tangent_at = crowd_bake[corner.part + BAKE_PART_TANGENT];");
    assert_eq!(reads, tier == "skinned", "{tier}");
    if reads {
        assert!(local.contains("tangent = vec4f(crowd_baked3(at + tangent_at), crowd_baked(at + tangent_at + 3u));"));
        assert!(local.contains(
            "vec4f(dot(row0.xyz, tangent.xyz), dot(row1.xyz, tangent.xyz), dot(row2.xyz, tangent.xyz), tangent.w)"
        ));
    } else {
        assert!(!local.contains("tangent") || local.contains("vec4f(0.0)"), "{tier}");
    }
    let fragment = geometry.split("fn evaluate_surface(").nth(1).expect("the surface");
    let none = fragment.find("if (dot(in.tangent.xyz, in.tangent.xyz) == 0.0) {").expect("the test for no tangent");
    let derivatives = fragment.find("normal = perturb_normal(normal, normal_texel").expect("the derivatives' frame");
    let own = fragment.find("normal = perturb_normal_mesh(in.normal, in.tangent").expect("the model's frame");
    assert!(none < derivatives && derivatives < own, "{tier}");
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

/// Ruling R132 (kept by R134): a tier's modules run a material's vertex code on the agent's vertex, shown the agent's
/// matrix, and **one place** of each template, straight after the slots, takes the crowd's position, normal and
/// motion again, whatever layer the code's owner gives it; naga takes the modules. No statement of the kind's stands
/// in the slots, and surface code alone has none of this.
#[test]
fn a_tier_runs_a_materials_vertex_code_and_the_template_takes_the_crowds_vertex_again_in_one_place() {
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
        let hooks = tier_hooks(local);
        for (template, defines) in [
            (&frame::GEOMETRY, &scene[..]),
            (&frame::COLOUR, &scene[..]),
            (&frame::CASTER, &caster[..]),
            (&frame::LOCAL_CASTER, &caster[..]),
        ] {
            let what = format!("{tier} {}", template.name);
            let without = coded(&shader(&surface), template, defines, &hooks, tier);
            assert!(without.contains("surface.own0.x;"), "{what}");
            // surface code alone: no vertex slots, so nothing to take again, and no matrix to show
            assert!(!without.contains("fn slots_vertex") && !without.contains("kind_world"), "{what}");
            // with vertex code: the calls of the slots' function are the owner's alone, in order
            let text = coded(&shader(&both), template, defines, &hooks, tier);
            let calls: Vec<&str> = text.lines().filter_map(|line| line.trim().strip_suffix("(&vertex);")).collect();
            let scene = [frame::GEOMETRY.name, frame::COLOUR.name].contains(&template.name);
            let mut expected = vec!["ember__vertex_position", "ember__vertex_world"];
            if scene {
                expected.push("ember__previousPosition");
            }
            expected.push("ember__vertex_end");
            assert_eq!(calls, expected, "{what}");
            assert!(!text.contains("myco_kind"), "{what}");
            // the code is shown the agent's matrix: the slots' world position is by the kind's `world`
            let project = function(&text, "project");
            let slots = function(&text, "slots_vertex");
            let (matrix, called) = if scene {
                ("let instance = Instance(kind.world, kind.prev_world, kind.tags, kind.lightmap);", "var slots = slots_vertex(in, kind, instance);")
            } else {
                ("let world = kind.world;", "var slots = slots_vertex(in, world, kind);")
            };
            let at = |line: &str| project.find(line).unwrap_or_else(|| panic!("{what}: no `{line}`"));
            assert!(at(matrix) < at(called), "{what}");
            let by = if scene { "instance.world" } else { "world" };
            assert!(slots.contains(&format!("vertex.pos_world = ({by} * vec4f(vertex.pos_local, 1.0)).xyz;")), "{what}");
            // the one place: straight after the slots, before anything reads their result
            let mut wins = vec![
                "slots.pos_world = (kind.world * vec4f(kind.position, 1.0)).xyz;",
                "slots.normal = world_normal(kind.world, kind.normal);",
            ];
            if scene {
                wins.push("slots.prev_world = (kind.prev_world * vec4f(kind.previous, 1.0)).xyz;");
            }
            let first_read = project
                .match_indices("slots.")
                .map(|(place, _)| place)
                .find(|&place| !wins.iter().any(|line| project[place..].starts_with(line)))
                .expect("the slots' result is read");
            for line in &wins {
                assert!(at(called) < at(line) && at(line) < first_read, "{what}: `{line}`");
                assert_eq!(text.matches(line).count(), 1, "{what}: `{line}`");
            }
            // nothing else writes what the slots left of the position, the normal and the motion
            for member in ["slots.pos_world = ", "slots.normal = ", "slots.prev_world = "] {
                assert_eq!(text.matches(member).count(), usize::from(scene || member != "slots.prev_world = "), "{what}");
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
        // the template declares `kind_world()` for the kind, and sets it from the kind's vertex before the slots
        let set = if own == "worlds[instance]" { "kind_shown_world = world;" } else { "kind_shown_world = instance.world;" };
        for (tier, local) in TIERS {
            let text = coded(&golden, &tier_hooks(local), tier);
            assert!(text.contains(&matrix("kind_world()")), "{tier} {}", template.name);
            assert!(text.contains("fn kind_world() -> mat4x4f {\n    return kind_shown_world;\n}"), "{tier} {}", template.name);
            let project = function(&text, "project");
            let at = |line: &str| project.find(line).unwrap_or_else(|| panic!("{tier} {}: no `{line}`", template.name));
            assert!(at("let kind = kind_vertex(&in);") < at(set) && at(set) < at("slots_vertex(in, "), "{tier} {}", template.name);
            // the tier's chunk declares none of it
            assert_eq!(text.matches("fn kind_world(").count(), 1, "{tier} {}", template.name);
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
            .with(Hook::CasterVertex, chunk(&[RECORDS, PULL, vertex, CASTER]));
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
                // the caster places the agent's vertex by the agent's matrix, as the scene passes do: the worlds
                // bound at the instance index are read by `kind_bound` alone, which a crowd does not call
                let what = format!("{tier} {name} {names:?}");
                assert!(composed.contains("    kind.world = crowd_turn(crowd_yaw(corner, false), "), "{what}");
                assert_eq!(composed.matches("worlds[in.instance]").count(), 1, "{what}");
                assert_eq!(composed.matches("kind_bound(").count(), 1, "{what}");
                // a hashed cutout's shadow is hashed where its surface is: at the rest position
                assert!(!composed.contains("kind_hashed"), "{what}");
                assert_eq!(
                    composed.contains("    out.hashed_position = kind.rest;"),
                    names.contains(&"HASHED"),
                    "{what}"
                );
                assert!(composed.contains("    kind.rest = crowd_rest(corner);"), "{what}");
            }
        }
    }
}
