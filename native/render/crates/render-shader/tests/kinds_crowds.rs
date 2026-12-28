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
            .with(Hook::Vertex, chunk(&[RECORDS, PULL, local, SCENE]))
            .with(Hook::Varyings, VARYINGS);
        // a card has no tint, so no vertex colour
        let tint = if tier == "cards" { 0 } else { V::VERTEX_COLOR };
        for bits in [
            V::NORMAL | V::UV | tint,
            V::NORMAL | V::UV | tint | V::CUTOUT | V::BASE_COLOUR_MAP,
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

/// Ruling R132: a kind that makes the vertex itself composes a material's surface code to what it composed, and none
/// of its vertex slots'.
#[test]
fn a_tier_composes_a_materials_surface_code_unchanged_and_no_vertex_code() {
    const SURFACE: [Code<'static>; 2] = [
        Code::new(Contribution::new("ember", "vertex.definitions", "fn ember_gain(a: f32) -> f32 {\n    return a * 0.5;\n}", &[])),
        Code::new(Contribution::new("ember", "albedoBlock", "surface.alpha = ember_gain(surface.alpha) + surface.own0.x;", &[])),
    ];
    const VERTEX: Code<'static> = Code::new(Contribution::new(
        "ember",
        "vertex.position",
        "vertex.pos_local.x += ember_gain(1.0);\nvertex.own0 = vec4f(vertex.pos_local, 1.0);",
        &[],
    ));
    let shader = |code| Shader { id: 9, name: "graphs/ember", model: ShadingModel::Default, keywords: &[], code };
    let [both, surface] = [[SURFACE[0], VERTEX, SURFACE[1]].to_vec(), SURFACE.to_vec()];
    let scene = GeometryVariant::new(GeometryVariant::NORMAL | GeometryVariant::UV | GeometryVariant::CUTOUT).defines();
    let caster = ["NORMAL", "CUTOUT", "FRAGMENT"].map(Define::on);
    for (tier, local) in TIERS {
        let chunks = Hooks::NONE
            .with(Hook::VertexInputs, VERTEX_INPUTS)
            .with(Hook::Vertex, chunk(&[RECORDS, PULL, local, SCENE]))
            .with(Hook::Varyings, VARYINGS)
            .with(Hook::CasterVertex, chunk(&[RECORDS, PULL, local, CASTER]));
        let hooks = chunks.without_vertex_code();
        for (template, defines) in [
            (&frame::GEOMETRY, &scene[..]),
            (&frame::COLOUR, &scene[..]),
            (&frame::CASTER, &caster[..]),
            (&frame::LOCAL_CASTER, &caster[..]),
        ] {
            let without = coded(&shader(&surface), template, defines, &hooks, tier);
            assert!(without.contains("surface.own0.x;"), "{tier} {}", template.name);
            // surface code alone: the text a kind that takes vertex code has
            assert_eq!(without, coded(&shader(&surface), template, defines, &chunks, tier), "{tier} {}", template.name);
            // with vertex code: the same text, where a kind that takes it holds the code
            assert_eq!(coded(&shader(&both), template, defines, &hooks, tier), without, "{tier} {}", template.name);
            assert!(coded(&shader(&both), template, defines, &chunks, tier).contains("vertex.pos_local.x += ember_gain(1.0);"));
        }
    }
}

#[test]
fn every_tiers_chunks_compose_into_the_caster_templates() {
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
            }
        }
    }
}
