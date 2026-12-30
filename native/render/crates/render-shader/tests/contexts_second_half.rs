//! Task D3′'s part A (milestone CM3, step 2; rulings R119 to R121): the contexts' second half. A registered shader's
//! code reads the second UV set, the tangent, the instance's lightmap rectangle and the view's time and size, and
//! passes two varyings of its own from the vertex stage to the fragment stage, in the frame's four templates (the view
//! values in the two scene templates, which alone have a `view`). Every text naga validates; the varyings are at
//! the locations R119 gives them, declared only where the code names them; a variant with no code is what it was.

mod common;

use render_shader::context::{uses_own_varyings, writes_own_varying, ShadingModel, OWN_VARYINGS, SURFACE, VERTEX};
use render_shader::fill::Contribution;
use render_shader::frame::{Code, Plugin, Request, Shader, Shaders, Template, CASTER, COLOUR, GEOMETRY, LOCAL_CASTER};
use render_shader::geometry::{varying, GeometryVariant};
use render_shader::key::ShaderKey;
use render_shader::kind::Hooks;
use render_shader::Define;

use common::validated;

/// Vertex code that writes the own varyings from the second half's fields.
const VERTEX_END: &str = "vertex.own0 = vec4f(vertex.uv2, vertex.inst_st.xy);
vertex.own1 = vertex.tangent + vec4f(vertex.inst_st.zw, 0.0, 0.0);";
/// Fragment code that reads them.
const FRAGMENT_BEGIN: &str =
    "surface.alpha = surface.alpha * (1.0 + surface.own0.x + surface.own1.w + surface.uv2.y + surface.tangent.x);";
/// Fragment code that names no own varying.
const PLAIN: &str = "surface.alpha = surface.alpha * (1.0 + surface.uv2.y + surface.tangent.x);";
/// Fragment code reading the view's values, the scene templates' alone (`TEMPLATE_*` keeps it from the casters).
const VIEW_READ: &str = "#if defined(TEMPLATE_GEOMETRY) || defined(TEMPLATE_COLOUR)
surface.alpha = surface.alpha * (view.time + view.size.x / view.size.y + f32(view.dither));
#endif";

/// The scene variants: none, all, each stream alone and together, with a cutout and the crossfade.
fn scene() -> Vec<Vec<Define<'static>>> {
    use GeometryVariant as V;
    [
        0,
        V::ALL_BITS,
        V::UV2,
        V::TANGENT,
        V::NORMAL | V::UV | V::UV2 | V::TANGENT | V::NORMAL_MAP,
        V::NORMAL | V::UV | V::CUTOUT | V::BASE_COLOUR_MAP | V::FADE | V::UV2,
        V::NORMAL | V::TANGENT | V::VERTEX_COLOR,
    ]
    .into_iter()
    .map(|bits| V::new(bits).defines().to_vec())
    .collect()
}

/// The casters' names, with `ATTRIBUTES` and the streams a pass names with it (D5a sets the bit).
const CASTER_SETS: [&[&str]; 6] = [
    &[],
    &["NORMAL", "CUTOUT", "FRAGMENT"],
    &["NORMAL", "ATTRIBUTES", "UV", "TANGENT"],
    &["NORMAL", "CUTOUT", "FRAGMENT", "ATTRIBUTES", "UV2", "TANGENT"],
    &["ATTRIBUTES", "UV", "UV2", "CUTOUT", "TURN", "CLAMP", "FADE", "FRAGMENT"],
    &["ATTRIBUTES", "UV2"],
];
const LOCAL_SETS: [&[&str]; 5] = [
    &[],
    &["NORMAL", "CUTOUT", "FRAGMENT"],
    &["NORMAL", "ATTRIBUTES", "UV", "TANGENT"],
    &["NORMAL", "CUTOUT", "TURN", "FADE", "POINT", "OVER", "FRAGMENT", "ATTRIBUTES", "UV2", "TANGENT"],
    &["ATTRIBUTES", "UV", "UV2", "CUTOUT", "POINT", "FRAGMENT"],
];

fn names(sets: &[&[&'static str]]) -> Vec<Vec<Define<'static>>> {
    sets.iter()
        .map(|set| set.iter().map(|name| Define::on(name)).collect())
        .collect()
}

/// `template`'s text for each variant with `code` (one owner's, every key).
fn compose(template: &Template<'_>, variants: &[Vec<Define<'static>>], code: &[Code<'_>]) -> Vec<String> {
    let shaders = Shaders {
        shaders: &[],
        features: &[],
        plugins: &[Plugin { feature: None, code }],
    };
    variants
        .iter()
        .map(|defines| {
            shaders
                .compose(&Request {
                    template,
                    defines,
                    hooks: &Hooks::NONE,
                    key: &ShaderKey::new(0),
                })
                .unwrap_or_else(|e| panic!("{} {defines:?}: {e}", template.name))
                .into_text()
        })
        .collect()
}

fn has(defines: &[Define<'_>], name: &str) -> bool {
    defines.iter().any(|d| d.name == name)
}

#[test]
fn the_contexts_hold_the_second_half_under_the_frozen_names() {
    for (name, ty) in [
        ("uv2", "vec2f"),
        ("tangent", "vec4f"),
        ("own0", "vec4f"),
        ("own1", "vec4f"),
        ("inst_st", "vec4f"),
    ] {
        assert_eq!(VERTEX.field(name).map(|f| f.ty), Some(ty), "VertexCtx.{name}");
    }
    for (name, ty) in [("uv2", "vec2f"), ("tangent", "vec4f"), ("own0", "vec4f"), ("own1", "vec4f")] {
        assert_eq!(SURFACE.field(name).map(|f| f.ty), Some(ty), "SurfaceCtx.{name}");
    }
    assert_eq!(
        (varying::UV2, varying::TANGENT, varying::OWN0, varying::OWN1, varying::KIND_FIRST),
        (9, 10, 11, 12, 13)
    );
}

#[test]
fn the_composer_declares_the_own_varyings_where_the_code_names_them() {
    assert!(uses_own_varyings("vertex.own0 = vec4f(1.0);"));
    assert!(uses_own_varyings("let a = (*surface).own1.x;"));
    assert!(uses_own_varyings("let a = surface . own1;"));
    assert!(!uses_own_varyings("// surface.own0 is not read"));
    assert!(!uses_own_varyings("let own0 = 1.0;"), "a name of the code's own");
    assert!(!uses_own_varyings("surface.own01 = 1.0;"));
    assert!(!uses_own_varyings("surface.uv2.x;"));
    assert!(OWN_VARYINGS.starts_with("SLOTS"), "the hybrid resolver never takes it");
}

#[test]
fn every_template_takes_the_second_half_and_the_varyings_ride_their_locations() {
    let own = [
        Code::new(Contribution::new("d3", "vertex.end", VERTEX_END, &[])),
        Code::new(Contribution::new("d3", "fragment.begin", FRAGMENT_BEGIN, &[])),
    ];
    let plain = [Code::new(Contribution::new("d3", "fragment.begin", PLAIN, &[]))];
    let templates: [(&Template<'_>, Vec<Vec<Define<'static>>>); 4] = [
        (&GEOMETRY, scene()),
        (&COLOUR, scene()),
        (&CASTER, names(&CASTER_SETS)),
        (&LOCAL_CASTER, names(&LOCAL_SETS)),
    ];
    let mut texts = 0;
    for (template, variants) in &templates {
        let scene_template = template.name == GEOMETRY.name || template.name == COLOUR.name;
        for (code, names_own) in [(&own[..], true), (&plain[..], false)] {
            for (text, defines) in compose(template, variants, code).iter().zip(variants) {
                let label = format!("{} {defines:?} own {names_own}", template.name);
                validated(&label, text);
                texts += 1;
                // the own varyings: declared, at 11 and 12, exactly where the code names them
                assert_eq!(text.contains("@location(11) own0: vec4f"), names_own, "{label}");
                assert_eq!(text.contains("@location(12) own1: vec4f"), names_own, "{label}");
                // the streams' varyings: in the scene templates under their bits; in the casters under ATTRIBUTES,
                // for a cutout's surface slots
                let carried = |bit: &str| {
                    has(defines, bit)
                        && (scene_template
                            || (has(defines, "ATTRIBUTES") && has(defines, "CUTOUT")))
                };
                assert_eq!(text.contains("@location(9) uv2: vec2f"), carried("UV2"), "{label}");
                assert_eq!(text.contains("@location(10) tangent: vec4f"), carried("TANGENT"), "{label}");
                // the streams' inputs: at 4 and 5 under their bits (the casters' under ATTRIBUTES)
                let input = |bit: &str| has(defines, bit) && (scene_template || has(defines, "ATTRIBUTES"));
                assert_eq!(text.contains("@location(5) uv2: vec2f"), input("UV2"), "{label}");
                assert_eq!(text.contains("@location(4) tangent: vec4f"), input("TANGENT"), "{label}");
                // the lightmap rectangle is the record's in the scene templates' vertex slots (a caster's record has
                // none); only the first code has a vertex slot
                assert_eq!(
                    text.contains("vertex.inst_st = instance.lightmap;"),
                    scene_template && names_own,
                    "{label}"
                );
            }
        }
    }
    assert_eq!(texts, 2 * (2 * 7 + CASTER_SETS.len() + LOCAL_SETS.len()));
}

#[test]
fn an_own_varying_is_written_by_an_assignment_or_an_address_and_not_by_a_read() {
    for (text, lanes) in [
        ("vertex.own0 = vec4f(1.0);", [true, false]),
        ("(*vertex).own1.xy *= 2.0;", [false, true]),
        ("vertex . own0 [ 1 ]\n    = 1.0;", [true, false]),
        ("vertex.own1.w /* one */ += 1.0;", [false, true]),
        ("pack(&vertex.own0, &(*vertex).own1);", [true, true]),
        ("let a = vertex.own0;\nvertex.own1 = a;", [false, true]),
        ("let a = vertex.own0.x == 1.0 && vertex.own1.x <= 2.0 || vertex.own0.y != 0.0;", [false, false]),
        ("// vertex.own0 = vec4f(1.0);\n/* vertex.own1 = vec4f(1.0); */", [false, false]),
        ("vertex.own01 = 1.0; own0 = 1.0; vertex.uv = vertex.own1.xy / vertex.own0.xy;", [false, false]),
    ] {
        assert_eq!([0, 1].map(|lane| writes_own_varying(text, lane)), lanes, "{text}");
    }
}

/// `own0` and `own1` are one value each in a module: two owners that write one are refused, both named.
#[test]
fn an_own_varying_has_one_writer_in_a_module() {
    const GRAPH: [Code<'static>; 2] = [
        Code::new(Contribution::new("graph", "vertex.position", "vertex.own0 = vec4f(vertex.pos_local, 1.0);", &[])),
        Code::new(Contribution::new("graph", "fragment.begin", "surface.alpha *= surface.own0.x;", &[])),
    ];
    let ask = |template: &Template<'_>, plugin: Code<'static>| {
        let shader = Shader { id: 9, name: "graphs/graph", model: ShadingModel::Default, keywords: &[], code: &GRAPH };
        let code = [plugin];
        let shaders = Shaders { shaders: &[shader], features: &[], plugins: &[Plugin { feature: None, code: &code }] };
        shaders
            .compose(&Request { template, defines: &[], hooks: &Hooks::NONE, key: &ShaderKey::new(9) })
            .map(|module| module.into_text())
            .map_err(|error| error.to_string())
    };
    let plugin = |slot, text| Code::new(Contribution::new("gust", slot, text, &[]));
    for template in [&GEOMETRY, &COLOUR, &CASTER, &LOCAL_CASTER] {
        for (slot, text) in [
            ("vertex.end", "vertex.own0 = vec4f(0.0);"),
            ("vertex.world", "vertex.own0.w += 1.0;"),
            ("vertex.definitions", "fn gust_keep(v: ptr<function, VertexCtx>) {\n    (*v).own0 = vec4f(0.0);\n}"),
        ] {
            let error = ask(template, plugin(slot, text)).unwrap_err();
            assert!(["graph", "gust", "`vertex.own0`"].iter().all(|name| error.contains(name)), "{}: {error}", template.name);
        }
        // the other lane, and a read of the graph's
        for text in ["vertex.own1 = vec4f(0.0);", "vertex.pos_world.y += vertex.own0.w;"] {
            validated(template.name, &ask(template, plugin("vertex.end", text)).unwrap());
        }
    }
}

/// A cutout's code runs in the casters over a surface whose albedo is white, as a mesh with no vertex colours has it:
/// alpha made from a vertex colour is not 0 in the shadow alone.
#[test]
fn a_casters_surface_is_white_before_the_first_surface_slot() {
    let code = [Code::new(Contribution::new("d3", "fragment.begin", "surface.alpha *= surface.albedo.r;", &[]))];
    for (template, sets) in [(&CASTER, names(&CASTER_SETS)), (&LOCAL_CASTER, names(&LOCAL_SETS))] {
        for (text, defines) in compose(template, &sets, &code).iter().zip(&sets) {
            let label = format!("{} {defines:?}", template.name);
            validated(&label, text);
            let white = text.find("surface.albedo = vec3f(1.0);");
            let call = text.find("d3__fragment_begin(&surface);");
            assert_eq!(call.is_some(), has(defines, "CUTOUT"), "{label}");
            assert_eq!(white.is_some(), call.is_some(), "{label}: set where a surface is");
            assert!(white <= call, "{label}: set before the code");
        }
    }
}

#[test]
fn the_scene_templates_give_a_shader_the_views_time_and_size() {
    let code = [Code::new(Contribution::new("d3", "fragment.begin", VIEW_READ, &[]))];
    for template in [&GEOMETRY, &COLOUR] {
        for (text, defines) in compose(template, &scene(), &code).iter().zip(scene()) {
            validated(&format!("{} {defines:?}", template.name), text);
            assert!(text.contains("    time: f32,\n    size: vec2f,\n"), "{}", template.name);
        }
    }
    // the casters take the code and leave the view's lines out (their group 0 is the light's record)
    for (template, sets) in [(&CASTER, names(&CASTER_SETS)), (&LOCAL_CASTER, names(&LOCAL_SETS))] {
        for (text, defines) in compose(template, &sets, &code).iter().zip(&sets) {
            validated(&format!("{} {defines:?}", template.name), text);
            assert!(!text.contains("view.time"), "{}", template.name);
        }
    }
}

#[test]
fn a_variant_with_no_code_declares_none_of_it() {
    let shaders = Shaders::BUILTIN;
    for defines in scene() {
        for template in [&GEOMETRY, &COLOUR] {
            let text = shaders
                .compose(&Request {
                    template,
                    defines: &defines,
                    hooks: &Hooks::NONE,
                    key: &ShaderKey::new(0),
                })
                .unwrap()
                .into_text();
            validated(&format!("{} {defines:?}", template.name), &text);
            for absent in ["own0", "time: f32", "inst_st", "VertexCtx"] {
                assert!(!text.contains(absent), "{} {defines:?}: {absent}", template.name);
            }
            // the dither's index is declared only where the crossfade or a hashed cutout reads it
            let read = has(&defines, "FADE") || has(&defines, "ALPHA_HASHED");
            assert_eq!(text.contains("dither: u32"), read, "{defines:?}");
        }
    }
}
