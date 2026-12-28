//! A kind that draws an instance of its own records binds one scene instance for all of them, so whatever the
//! templates read from `instances[...]` is not its instance's (finding K14 of CM3). Since the vertex seam (CM3 wave
//! 3) the kind says once what its vertex is (`KindVertex`, `render_shader::kind`) and **the template reads nothing of
//! the bound instance under a kind**: every varying is made from the kind's vertex and the slots' result, and the
//! kind writes none of them. Held here for every define of the scene templates that makes a varying, for the clusters
//! and each tier of the crowds, whether or not the kind sets the define today.

use naga::valid::{Capabilities, ValidationFlags, Validator};
use render_shader::context::ShadingModel;
use render_shader::fill::Contribution;
use render_shader::frame::{self, Code, Request, Shader, Shaders};
use render_shader::geometry::GeometryVariant as V;
use render_shader::key::ShaderKey;
use render_shader::kind::{Hook, Hooks};

const VERTEX_INPUTS: &str = "    @builtin(vertex_index) kind_vertex_index: u32,\n";

macro_rules! kinds {
    ($($part:literal),*) => {
        concat!($(include_str!(concat!("../../../shaders/kinds/", $part, ".wgsl"))),*)
    };
}

/// Each kind's name and its `kind/vertex` chunk as its `kernels` joins it.
const KINDS: [(&str, &str); 4] = [
    ("clusters", kinds!("clusters_pull", "clusters_scene")),
    ("skinned", kinds!("crowd_records", "crowd_pull", "crowd_skinned", "crowd_scene")),
    ("animated", kinds!("crowd_records", "crowd_pull", "crowd_animated", "crowd_scene")),
    ("cards", kinds!("crowd_records", "crowd_pull", "crowd_cards", "crowd_scene")),
];

/// The defines that change what the vertex stage makes, in the sets a variant may have.
const SETS: [(&str, u16); 8] = [
    ("plain", V::NORMAL | V::UV),
    ("coloured", V::NORMAL | V::UV | V::VERTEX_COLOR),
    ("faded", V::NORMAL | V::UV | V::FADE),
    ("tangents", V::NORMAL | V::UV | V::TANGENT | V::UV2 | V::MAPS),
    ("hashed", V::NORMAL | V::UV | V::CUTOUT | V::BASE_COLOUR_MAP | V::ALPHA_HASHED),
    ("object space", V::NORMAL | V::UV | V::MAPS | V::NORMAL_MAP_OBJECT_SPACE),
    ("object space, faded", V::NORMAL | V::UV | V::MAPS | V::NORMAL_MAP_OBJECT_SPACE | V::FADE),
    ("object space, hashed", V::NORMAL | V::UV | V::MAPS | V::CUTOUT | V::NORMAL_MAP_OBJECT_SPACE | V::ALPHA_HASHED),
];

fn hooks(chunk: &'static str) -> Hooks {
    Hooks::NONE.with(Hook::VertexInputs, VERTEX_INPUTS).with(Hook::Vertex, chunk)
}

fn check(text: &str) -> Result<(), String> {
    let module = naga::front::wgsl::parse_str(text).map_err(|e| e.emit_to_string(text))?;
    Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .map_err(|e| format!("{e:?}"))?;
    Ok(())
}

/// The text of function `name`, to the line of its closing brace, without comments.
fn function(text: &str, name: &str) -> String {
    let start = text.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("{name} is in the text"));
    let body = text[start..].split("\n}").next().expect("a function ends");
    body.lines().filter(|line| !line.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n")
}

#[test]
fn under_a_kind_of_its_own_records_no_varying_is_made_from_the_bound_instance() {
    let mut wrong = Vec::new();
    for (kind, chunk) in KINDS {
        for (set, bits) in SETS {
            for (template, text) in [
                ("geometry", V::new(bits).compose_with(&hooks(chunk))),
                ("colour", render_shader::colour::compose_with(V::new(bits), &hooks(chunk))),
            ] {
                let what = format!("{kind} {template} {set}");
                let text = text.unwrap_or_else(|e| panic!("{what}: {e}")).into_text();
                if let Err(error) = check(&text) {
                    wrong.push(format!("{what}: {error}"));
                    continue;
                }
                // the bound instance is read in one place, `kind_bound`, which a kind of its own records never calls
                assert_eq!(text.matches("instances[in.instance]").count(), 1, "{what}");
                assert!(function(&text, "kind_bound").contains("instances[in.instance]"), "{what}");
                assert_eq!(text.matches("kind_bound(").count(), 1, "{what}: the kind reads the bound instance");
                // the template's instance is the kind's, and the entry points hand `project` a side, not an instance
                let project = function(&text, "project");
                assert!(project.contains("let kind = kind_vertex(&in);"), "{what}");
                assert!(project.contains("let instance = Instance(kind.world, kind.prev_world, kind.tags);"), "{what}");
                for entry in ["vertex_all", "vertex_plain", "vertex_mirrored"] {
                    assert!(!function(&text, entry).contains("instance"), "{what}: {entry}");
                }
                // the kind writes no varying: it has no `kind_varyings`, and names no member of the stage's output
                assert!(!text.contains("kind_varyings") && !text.contains("(*out)."), "{what}");
                // what has no place in a plain mesh's vertex comes from the struct
                if bits & V::ALPHA_HASHED != 0 {
                    assert!(project.contains("out.hashed_position = kind.rest;"), "{what}");
                    assert!(!project.contains("out.hashed_position = in.position;"), "{what}");
                }
                if bits & V::TANGENT != 0 {
                    assert!(project.contains("out.tangent = world_tangent(instance.world, kind.tangent);"), "{what}");
                    assert!(!text.contains("@location(4) tangent"), "{what}: no stream is bound for it");
                    let vertex_stage = [&project, &function(&text, "kind_bound"), &function(&text, "kind_vertex")];
                    assert!(vertex_stage.iter().all(|part| !part.contains("in.tangent")), "{what}");
                }
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// The one member of the vertex context the template fills from the instance's tags: the lightmap's rectangle. It is
/// the kind's own statement (`KindVertex.tags`, z and w), read once, before any slot, and nothing zeroes it
/// afterwards: a cluster hands its instance's rectangle, a crowd says it has none.
#[test]
fn a_materials_vertex_code_sees_the_lightmap_rectangle_its_kind_hands() {
    let code = [Code::new(Contribution::new("ember", "vertex.position", "vertex.uv += vertex.inst_st.zw;", &[]))];
    let shader = Shader { id: 9, name: "graphs/ember", model: ShadingModel::Default, keywords: &[], code: &code };
    let shaders = Shaders { shaders: &[shader], features: &[], plugins: &[] };
    let defines = V::new(V::NORMAL | V::UV).defines();
    let key = ShaderKey::new(9);
    for (kind, chunk) in KINDS {
        let hooks = hooks(chunk);
        for template in [&frame::GEOMETRY, &frame::COLOUR] {
            let what = format!("{kind} {}", template.name);
            let request = Request { template, defines: &defines, hooks: &hooks, key: &key };
            let text = shaders.compose(&request).unwrap_or_else(|e| panic!("{what}: {e}")).into_text();
            check(&text).unwrap_or_else(|e| panic!("{what}: {e}"));
            let slots = function(&text, "slots_vertex");
            let at = |call: &str| slots.find(call).unwrap_or_else(|| panic!("{what}: {call}"));
            let filled = "vertex.inst_st = vec4f(unpack2x16unorm(instance.tags.z), unpack2x16unorm(instance.tags.w));";
            assert!(at(filled) < at("ember__vertex_position(&vertex);"), "{what}");
            // filled once, from the kind's tags: no statement of a kind's stands in the slots any more
            assert_eq!(text.matches("inst_st = ").count(), 1, "{what}: the rectangle is written again");
            assert!(!text.contains("myco_kind__"), "{what}");
            let own = function(&text, "kind_vertex");
            if kind == "clusters" {
                assert!(own.contains("let rectangle = cluster_instances[pulled.instance].scale_offset;"), "{what}");
                assert!(own.contains("pack2x16unorm(rectangle.xy)") && own.contains("pack2x16unorm(rectangle.zw));"), "{what}");
            } else {
                assert!(own.contains("kind.tags = vec4u(crowd_bin_flags((*in).kind_vertex_index), 0u, 0u, 0u);"), "{what}");
            }
        }
    }
}
