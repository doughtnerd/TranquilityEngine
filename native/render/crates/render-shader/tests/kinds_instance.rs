//! A kind that draws an instance of its own records binds one scene instance for all of them, so whatever the
//! templates read from `instances[...]` is not its instance's: `kind_varyings` writes each of those members again
//! (finding K14 of CM3). Held here for every define of the scene templates that makes such a member, for the clusters
//! and each tier of the crowds, whether or not the kind sets the define today: the list of members is read from the
//! template's own text, so one that a later define adds is asked for too.

use naga::valid::{Capabilities, ValidationFlags, Validator};
use render_shader::context::ShadingModel;
use render_shader::fill::Contribution;
use render_shader::frame::{self, Code, Request, Shader, Shaders};
use render_shader::geometry::GeometryVariant as V;
use render_shader::key::ShaderKey;
use render_shader::kind::{Hook, Hooks, SlotFrame};

const VERTEX_INPUTS: &str = "    @builtin(vertex_index) kind_vertex_index: u32,\n";
const VARYINGS: &str = "    // (the kind adds no varying)\n";

macro_rules! kinds {
    ($($part:literal),*) => {
        concat!($(include_str!(concat!("../../../shaders/kinds/", $part, ".wgsl"))),*)
    };
}

/// Each kind's name, its `kind/vertex` chunk as its `kernels` joins it, and its statements around a slot's code.
const KINDS: [(&str, &str, SlotFrame); 4] = [
    (
        "clusters",
        kinds!("clusters_pull", "clusters_slots", "clusters_scene"),
        SlotFrame {
            position: "cluster_slots_position(vertex);",
            world: "cluster_slots_world(vertex);",
            previous: "cluster_slots_previous(vertex);",
            end: "cluster_slots_end(vertex);",
        },
    ),
    ("skinned", kinds!("crowd_records", "crowd_pull", "crowd_skinned", "crowd_slots", "crowd_scene"), CROWD_FRAME),
    ("animated", kinds!("crowd_records", "crowd_pull", "crowd_animated", "crowd_slots", "crowd_scene"), CROWD_FRAME),
    ("cards", kinds!("crowd_records", "crowd_pull", "crowd_cards", "crowd_slots", "crowd_scene"), CROWD_FRAME),
];
const CROWD_FRAME: SlotFrame = SlotFrame {
    position: "crowd_slots_position(vertex);",
    world: "crowd_slots_world(vertex);",
    previous: "crowd_slots_previous(vertex);",
    end: "crowd_slots_end(vertex);",
};

/// Members of the varyings the template makes from the vertex alone (which `kind_vertex` gives) or from the slots
/// (whose statements the kind puts around): the rest are the bound instance's.
const OF_THE_VERTEX: [&str; 6] = ["uv", "uv2", "colour", "hashed_position", "own0", "own1"];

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

fn hooks(chunk: &'static str, frame: SlotFrame) -> Hooks {
    Hooks::NONE
        .with(Hook::VertexInputs, VERTEX_INPUTS)
        .with(Hook::Vertex, chunk)
        .with(Hook::Varyings, VARYINGS)
        .around_vertex_code(frame)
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

/// The members `prefix` is assigned on lines of `body`, by name.
fn assigned<'a>(body: &'a str, prefix: &str) -> Vec<&'a str> {
    body.lines()
        .filter_map(|line| line.trim().strip_prefix(prefix)?.split_once(" = "))
        .map(|(member, _)| member)
        .collect()
}

#[test]
fn a_kind_writes_every_varying_the_scene_templates_make_from_the_bound_instance() {
    let mut wrong = Vec::new();
    for (kind, chunk, frame) in KINDS {
        for (set, bits) in SETS {
            for (template, text) in [
                ("geometry", V::new(bits).compose_with(&hooks(chunk, frame))),
                ("colour", render_shader::colour::compose_with(V::new(bits), &hooks(chunk, frame))),
            ] {
                let text = text.unwrap_or_else(|e| panic!("{kind} {template} {set}: {e}")).into_text();
                if let Err(error) = check(&text) {
                    wrong.push(format!("{kind} {template} {set}: {error}"));
                    continue;
                }
                let (project, varyings) = (function(&text, "project"), function(&text, "kind_varyings"));
                let written = assigned(&varyings, "(*out).");
                for member in assigned(&project, "out.") {
                    if !OF_THE_VERTEX.contains(&member) && !written.contains(&member) {
                        wrong.push(format!("{kind} {template} {set}: `{member}` is the bound instance's"));
                    }
                }
                // what the template left there is the bound instance's: none of it is kept
                for line in varyings.lines() {
                    if line.split_once(" = ").is_some_and(|(_, value)| value.contains("(*out).")) {
                        wrong.push(format!("{kind} {template} {set}: keeps the template's in `{}`", line.trim()));
                    }
                }
                assert!(!varyings.contains("instance.world") && !varyings.contains("instance.tags"), "{kind} {set}");
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// The one member of the vertex context the template fills from the instance: the lightmap's rectangle, which neither
/// kind has (a lightmapped mesh draws plain, and no agent is lightmapped). A material's vertex code sees none, from
/// its first slot on.
#[test]
fn a_materials_vertex_code_sees_no_lightmap_rectangle_on_a_kind_of_its_own_records() {
    let code = [Code::new(Contribution::new("ember", "vertex.position", "vertex.uv += vertex.inst_st.zw;", &[]))];
    let shader = Shader { id: 9, name: "graphs/ember", model: ShadingModel::Default, keywords: &[], code: &code };
    let shaders = Shaders { shaders: &[shader], features: &[], plugins: &[] };
    let defines = V::new(V::NORMAL | V::UV).defines();
    let key = ShaderKey::new(9);
    for (kind, chunk, frame) in KINDS {
        let hooks = hooks(chunk, frame);
        for template in [&frame::GEOMETRY, &frame::COLOUR] {
            let request = Request { template, defines: &defines, hooks: &hooks, key: &key };
            let text = shaders.compose(&request).unwrap_or_else(|e| panic!("{kind}: {e}")).into_text();
            check(&text).unwrap_or_else(|e| panic!("{kind} {}: {e}", template.name));
            let slots = function(&text, "slots_vertex");
            let at = |call: &str| slots.find(call).unwrap_or_else(|| panic!("{kind} {}: {call}", template.name));
            assert!(at("vertex.inst_st = ") < at("myco_kind__vertex_position(&vertex);"));
            assert!(at("myco_kind__vertex_position(&vertex);") < at("ember__vertex_position(&vertex);"));
            let own = if kind == "clusters" { "cluster_slots_position" } else { "crowd_slots_position" };
            assert!(function(&text, own).contains("(*vertex).inst_st = vec4f(0.0);"), "{kind}");
        }
    }
}
