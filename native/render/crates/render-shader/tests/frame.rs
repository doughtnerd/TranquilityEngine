//! The frame's shaders by key (`render_shader::frame`, task D2's link), and the contract the later tasks fill, each
//! with one stand-in of its shape written here:
//!
//! - D3′ (a kind's vertex stage, vertex colours): the kind's hooks and the template's own bits, on the frame's real
//!   geometry and colour templates;
//! - D5a (a plugin file's shader text): a [`Plugin`] behind a feature, with module-scope code on the real templates
//!   and code of the vertex and surface halves on a template that holds the slots' contexts;
//! - D6 (a shader graph on the slot layer): a registered [`Shader`] whose code is the graph's;
//! - D18′ (hair, eye, skin, glass): a shading model's lighting code, for its model alone;
//! - D22 (a user's shader asset): a registered [`Shader`] with keywords.
//!
//! None of them names a pass: each is data handed to [`Shaders`], and the passes ask [`Shaders::compose`] with the
//! draw's key. The template that holds the slots' contexts is the composer's worked example (`common::def`), the
//! shape the geometry template takes when it moves (task D3′).

mod common;

use render_shader::context::ShadingModel;
use render_shader::fill::{Contribution, FillError};
use render_shader::frame::{
    model_bit, Code, FrameError, Module, Plugin, Request, Shader, Shaders, Template, CASTER,
    COLOUR, FIRST_SHADER_ID, GEOMETRY, LOCAL_CASTER, WORD_FEATURES, WORD_KEYWORDS, WORD_MODELS,
};
use render_shader::geometry::GeometryVariant;
use render_shader::key::ShaderKey;
use render_shader::kind::{Hook, Hooks};
use render_shader::{compose, Define, NoIncludes};

use common::validated;

fn key_of(shader: u32, word: usize, bits: u64) -> ShaderKey {
    let mut key = ShaderKey::new(shader);
    key.features[word] = bits;
    key
}

fn ask(
    shaders: &Shaders<'_>,
    template: &Template<'_>,
    defines: &[Define<'_>],
    hooks: &Hooks,
    key: &ShaderKey,
) -> Result<Module, FrameError> {
    shaders.compose(&Request {
        template,
        defines,
        hooks,
        key,
    })
}

/// The worked example's variant with every feature of its own on, asked of `shaders` with `key`.
fn lit(shaders: &Shaders<'_>, key: &ShaderKey) -> Result<Module, FrameError> {
    let def = common::def();
    let defines: Vec<Define<'static>> = common::FEATURES.iter().map(|n| Define::on(n)).collect();
    ask(shaders, &def.template(), &defines, &Hooks::NONE, key)
}

// ---------------------------------------------------------------------------------------------------------------------
// The four templates as they draw today.

/// A kind of the test's own (D3′'s shape): a stream of its own that moves the position.
const KIND: Hooks = Hooks::NONE
    .with(
        Hook::VertexInputs,
        "    @location(8) kind_offset: vec3f,\n    @location(9) kind_weight: f32,\n",
    )
    .with(
        Hook::Vertex,
        "fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.previous = (*in).position + (*in).kind_offset * 0.5;
    kind.position = (*in).position + (*in).kind_offset * (*in).kind_weight;
    return kind;
}
",
    );

#[test]
fn the_default_key_composes_every_scene_variant_to_composer_v0s_bytes_with_and_without_a_kind() {
    let mut count = 0;
    for variant in GeometryVariant::all() {
        let key = key_of(0, 0, u64::from(variant.bits()));
        for hooks in [Hooks::NONE, KIND] {
            let geometry =
                ask(&Shaders::BUILTIN, &GEOMETRY, &variant.defines(), &hooks, &key).unwrap();
            assert_eq!(
                geometry.text(),
                variant.compose_with(&hooks).unwrap().text(),
                "{variant:?}"
            );
            let colour = ask(&Shaders::BUILTIN, &COLOUR, &variant.defines(), &hooks, &key).unwrap();
            assert_eq!(
                colour.text(),
                render_shader::colour::compose_with(variant, &hooks)
                    .unwrap()
                    .text(),
                "{variant:?}"
            );
            assert_eq!(Shaders::BUILTIN.identity(&key), 0);
            count += 1;
        }
    }
    assert_eq!(count, 2 * GeometryVariant::all().count());
    // D3′'s shape: a kind's vertex stage over vertex colours is a module naga takes
    let variant = GeometryVariant::new(
        GeometryVariant::NORMAL | GeometryVariant::UV | GeometryVariant::VERTEX_COLOR,
    );
    let key = key_of(0, 0, u64::from(variant.bits()));
    let module = ask(&Shaders::BUILTIN, &COLOUR, &variant.defines(), &KIND, &key).unwrap();
    assert!(module.text().contains("kind_vertex("));
    validated("colour with a kind", module.text());
}

#[test]
fn a_caster_composes_to_composer_v0s_bytes_for_every_set_of_its_names() {
    for (template, names) in [
        (
            &CASTER,
            &["NORMAL", "CUTOUT", "CLAMP", "FADE", "TURN", "FRAGMENT"][..],
        ),
        (
            &LOCAL_CASTER,
            &["NORMAL", "CUTOUT", "FADE", "TURN", "POINT", "OVER", "FRAGMENT"][..],
        ),
    ] {
        for set in 0..1u32 << names.len() {
            let defines: Vec<Define<'_>> = names
                .iter()
                .enumerate()
                .filter(|(at, _)| set & (1 << at) != 0)
                .map(|(_, name)| Define::on(name))
                .collect();
            let module = ask(
                &Shaders::BUILTIN,
                template,
                &defines,
                &Hooks::NONE,
                &ShaderKey::new(0),
            )
            .unwrap();
            let v0 = compose(template.name, template.source, &defines, &NoIncludes).unwrap();
            assert_eq!(module.text(), v0.text(), "{} {set:#b}", template.name);
            assert_eq!(module.hash(), v0.hash());
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// D5a: a plugin file's shader text.

const WET_HELPERS: Contribution<'static> = Contribution {
    owner: "wetness",
    slot: "fragment.definitions",
    wgsl: "fn wetness_amount(height: f32) -> f32 {\n    return clamp(1.0 - height * 0.1, 0.0, 1.0);\n}",
    reads: &[],
    layer: 0,
    source: "plugins/wetness/wetness.wgsl",
    line: 4,
};
const WET_SURFACE: Contribution<'static> = Contribution {
    owner: "wetness",
    slot: "fragment.beforeLights",
    wgsl: "let wet = wetness_amount(surface.pos_w.y);
surface.albedo *= 1.0 - 0.4 * wet;
#ifdef PUDDLES
surface.roughness = mix(surface.roughness, 0.05, wet);
#endif
surface.reflectivity = max(surface.reflectivity, vec3f(0.02 * wet));",
    reads: &[],
    layer: 0,
    source: "plugins/wetness/wetness.wgsl",
    line: 20,
};
const WET_VERTEX: Contribution<'static> = Contribution {
    owner: "wetness",
    slot: "vertex.world",
    wgsl: "vertex.pos_world.y -= 0.001;",
    reads: &[],
    layer: 0,
    source: "plugins/wetness/wetness.wgsl",
    line: 40,
};

const FEATURES: &[&str] = &["WETNESS", "PUDDLES"];
const WETNESS: u64 = 1;
const PUDDLES: u64 = 2;

#[test]
fn a_plugins_code_is_placed_for_the_keys_that_have_its_feature() {
    let code = [
        Code::new(WET_HELPERS),
        Code::new(WET_SURFACE),
        Code::new(WET_VERTEX),
    ];
    let shaders = Shaders {
        shaders: &[],
        features: FEATURES,
        plugins: &[Plugin {
            feature: Some("WETNESS"),
            code: &code,
        }],
    };
    // a key without the feature: the template alone, the default key's module
    let plain = lit(&shaders, &ShaderKey::new(0)).unwrap();
    assert_eq!(
        plain.text(),
        lit(&Shaders::BUILTIN, &ShaderKey::new(0)).unwrap().text()
    );
    assert_eq!(shaders.identity(&ShaderKey::new(0)), 0);
    // with it: both halves' code, each in its own function, called at its slot
    let wet_key = key_of(0, WORD_FEATURES, WETNESS);
    let wet = lit(&shaders, &wet_key).unwrap();
    validated("wetness", wet.text());
    assert!(wet.text().contains("    wetness__vertex_world(&vertex);\n"));
    assert!(wet
        .text()
        .contains("    wetness__fragment_beforeLights(&surface);\n"));
    assert!(wet
        .text()
        .contains("fn wetness__fragment_beforeLights(surface: ptr<function, SurfaceCtx>) {\n"));
    assert!(!wet.text().contains("0.05"), "PUDDLES is off");
    // the plugin's own conditional follows the key, and its lines keep their numbers
    let puddles_key = key_of(0, WORD_FEATURES, WETNESS | PUDDLES);
    let puddles = lit(&shaders, &puddles_key).unwrap();
    validated("puddles", puddles.text());
    for (module, expect) in [(&wet, 25u32), (&puddles, 25)] {
        let out = module
            .text()
            .lines()
            .position(|l| l.contains("surface.reflectivity = max(surface.reflectivity"))
            .unwrap() as u32
            + 1;
        let at = module.source_line(out).unwrap();
        assert_eq!(
            (at.module, at.line),
            ("plugins/wetness/wetness.wgsl", expect)
        );
    }
    let out = puddles
        .text()
        .lines()
        .position(|l| l.contains("0.05"))
        .unwrap() as u32
        + 1;
    assert_eq!(puddles.source_line(out).unwrap().line, 23);
    // three keys, three modules
    let ids = [
        shaders.identity(&ShaderKey::new(0)),
        shaders.identity(&wet_key),
        shaders.identity(&puddles_key),
    ];
    assert!(ids[0] != ids[1] && ids[1] != ids[2] && ids[0] != ids[2]);
    // a bit past the frame's features, and a plugin behind a feature the frame does not have, are refused
    assert_eq!(
        lit(&shaders, &key_of(0, WORD_FEATURES, 1 << 5)).unwrap_err(),
        FrameError::UnknownFeature(5)
    );
    let unnamed = Shaders {
        features: &[],
        ..shaders
    };
    assert_eq!(
        lit(&unnamed, &ShaderKey::new(0)).unwrap_err(),
        FrameError::UnnamedFeature("WETNESS".into())
    );
}

/// A template that holds no context of the slots: a marker with nothing in scope for it.
const BARE: Template<'static> = Template {
    name: "bare",
    source: "//@slot fragment.definitions\n@fragment\nfn fragment() -> @location(0) vec4f {\n    //@slot fragment.beforeLights\n    return vec4f(1.0);\n}\n",
    library: render_shader::frame::Library::Modules(&[]),
};

#[test]
fn the_frames_templates_take_a_plugins_code_and_a_template_with_no_contexts_refuses_all_but_module_scope_code_by_name(
) {
    let variant = GeometryVariant::new(GeometryVariant::NORMAL | GeometryVariant::UV);
    let helpers = [Code::new(WET_HELPERS)];
    let shaders = Shaders {
        shaders: &[],
        features: FEATURES,
        plugins: &[Plugin {
            feature: Some("WETNESS"),
            code: &helpers,
        }],
    };
    let key = {
        let mut key = key_of(0, WORD_FEATURES, WETNESS);
        key.features[0] = u64::from(variant.bits());
        key
    };
    for template in [&GEOMETRY, &COLOUR] {
        let module = ask(&shaders, template, &variant.defines(), &Hooks::NONE, &key).unwrap();
        assert!(module.text().contains("fn wetness_amount("));
        validated(template.name, module.text());
    }
    let all = [Code::new(WET_HELPERS), Code::new(WET_SURFACE)];
    let shaders = Shaders {
        plugins: &[Plugin {
            feature: Some("WETNESS"),
            code: &all,
        }],
        ..shaders
    };
    // the frame's templates hold the surface's context where the slot is (seam S0h): the code is called there
    for template in [&GEOMETRY, &COLOUR] {
        let module = ask(&shaders, template, &variant.defines(), &Hooks::NONE, &key).unwrap();
        assert!(
            module
                .text()
                .contains("        wetness__fragment_beforeLights(&surface);\n"),
            "{}",
            template.name
        );
        validated(template.name, module.text());
    }
    // a template with a marker and no context takes the module-scope code and refuses the rest by name
    let bare = ask(
        &Shaders {
            plugins: &[Plugin {
                feature: Some("WETNESS"),
                code: &helpers,
            }],
            ..shaders
        },
        &BARE,
        &[],
        &Hooks::NONE,
        &key,
    )
    .unwrap();
    assert!(bare.text().contains("fn wetness_amount("));
    assert_eq!(
        ask(&shaders, &BARE, &[], &Hooks::NONE, &key).unwrap_err(),
        FrameError::NoContexts {
            owner: "wetness".into(),
            slot: "fragment.beforeLights".into(),
            template: "bare".into(),
        }
    );
}

// ---------------------------------------------------------------------------------------------------------------------
// D6: a shader graph on the slot layer. The graph's compiler gives one function body a slot.

const LAVA: u32 = 0x6c61_7661;
const LAVA_CODE: [Code<'static>; 2] = [
    Code::new(Contribution {
        owner: "graph",
        slot: "albedoBlock",
        wgsl: "let n0 = sin(surface.pos_w.x * 3.0) * 0.5 + 0.5;\nsurface.albedo = mix(vec3f(0.1, 0.0, 0.0), vec3f(1.0, 0.4, 0.0), n0);",
        reads: &[],
        layer: 0,
        source: "graphs/lava.shadergraph.json",
        line: 1,
    }),
    Code::new(Contribution {
        owner: "graph",
        slot: "fragment.beforeLights",
        wgsl: "surface.emissive = surface.albedo * 2.0;",
        reads: &[],
        layer: 0,
        source: "graphs/lava.shadergraph.json",
        line: 3,
    }),
];

#[test]
fn a_graphs_shader_is_a_registered_shader_whose_code_fills_the_surface_slots() {
    let graph = Shader {
        id: LAVA,
        name: "graphs/lava",
        model: ShadingModel::Default,
        keywords: &[],
        code: &LAVA_CODE,
    };
    assert!(graph.id >= FIRST_SHADER_ID);
    let shaders = Shaders {
        shaders: &[graph],
        features: &[],
        plugins: &[],
    };
    let module = lit(&shaders, &ShaderKey::new(LAVA)).unwrap();
    validated("lava", module.text());
    assert!(module.text().contains("    graph__albedoBlock(&surface);\n"));
    // the built-in shader's draws are what they were, and a module of their own
    let default = lit(&shaders, &ShaderKey::new(0)).unwrap();
    assert_eq!(
        default.text(),
        lit(&Shaders::BUILTIN, &ShaderKey::new(0)).unwrap().text()
    );
    assert_eq!(shaders.identity(&ShaderKey::new(0)), 0);
    assert_ne!(shaders.identity(&ShaderKey::new(LAVA)), 0);
    // a shader nobody registered is refused by its id; so is a keyword of a shader that has none
    assert_eq!(
        lit(&Shaders::BUILTIN, &ShaderKey::new(LAVA)).unwrap_err(),
        FrameError::UnknownShader(LAVA)
    );
    assert_eq!(Shaders::BUILTIN.identity(&ShaderKey::new(LAVA)), 0);
    assert_eq!(
        lit(&shaders, &key_of(LAVA, WORD_KEYWORDS, 1)).unwrap_err(),
        FrameError::UnknownKeyword {
            shader: LAVA,
            bit: 0
        }
    );
}

// ---------------------------------------------------------------------------------------------------------------------
// D18′: a shading model's lighting code.

const HAIR_SPECULAR: Contribution<'static> = Contribution {
    owner: "hair",
    slot: "directSpecular",
    wgsl: "let shift = gbuffer.params[0].x;\nlet t = normalize(gbuffer.normal_w + light.dir * shift);\ntotals.specular += light.color * light.ndl * pow(max(dot(t, gbuffer.view_dir), 0.0), 1.0 / max(gbuffer.roughness, 0.01));",
    reads: &["params", "normal_w", "view_dir", "roughness", "dir", "color", "ndl", "specular"],
    layer: 0,
    source: "models/hair.wgsl",
    line: 1,
};

#[test]
fn a_shading_models_lighting_code_runs_for_its_model_alone_and_under_a_switch_where_a_variant_shades_several(
) {
    let hair = [Code::of(HAIR_SPECULAR, model_bit(ShadingModel::Hair))];
    let shaders = Shaders {
        shaders: &[],
        features: &[],
        plugins: &[Plugin {
            feature: None,
            code: &hair,
        }],
    };
    // the built-in `hair` shader (id 3) shades the hair model: the code is called straight
    let single = lit(&shaders, &ShaderKey::new(3)).unwrap();
    validated("hair", single.text());
    assert!(single
        .text()
        .contains("        hair__directSpecular(&gbuffer, &pixel, &light, &totals);\n"));
    // the default model's draws have none of it
    let default = lit(&shaders, &ShaderKey::new(0)).unwrap();
    assert!(!default.text().contains("hair__"));
    assert_eq!(shaders.identity(&ShaderKey::new(0)), 0);
    // a material of the lit shader whose row says hair: the key's model word
    let by_word = key_of(0, WORD_MODELS, u64::from(model_bit(ShadingModel::Hair)));
    assert!(lit(&shaders, &by_word)
        .unwrap()
        .text()
        .contains("        hair__directSpecular("));
    // a variant that shades several (a resolve pass): the pixel's model chooses
    let both = key_of(
        0,
        WORD_MODELS,
        u64::from(model_bit(ShadingModel::Hair) | model_bit(ShadingModel::Default)),
    );
    let many = lit(&shaders, &both).unwrap();
    validated("hair and default", many.text());
    assert!(many.text().contains(
        "        if (gbuffer.shading_model == SHADING_MODEL_HAIR) { hair__directSpecular(&gbuffer, &pixel, &light, &totals); }\n"
    ));
    let ids = [
        shaders.identity(&ShaderKey::new(3)),
        shaders.identity(&both),
    ];
    assert!(ids[0] != 0 && ids[1] != 0 && ids[0] != ids[1]);
    // lighting code reads only what a G-buffer could hold, and says what it reads
    let reads_surface = Contribution {
        wgsl: "totals.specular *= surface.ndv;",
        reads: &["specular", "ndv"],
        ..HAIR_SPECULAR
    };
    let code = [Code::of(reads_surface, model_bit(ShadingModel::Hair))];
    let refused = Shaders {
        plugins: &[Plugin {
            feature: None,
            code: &code,
        }],
        ..shaders
    };
    assert!(matches!(
        lit(&refused, &ShaderKey::new(3)).unwrap_err(),
        FrameError::Fill(FillError::ReadsOutside { name, .. }) if name == "ndv"
    ));
    // code for one model in a surface slot has no G-buffer to switch on where several are shaded
    let surface = Contribution {
        slot: "fragment.beforeLights",
        wgsl: "surface.roughness = 0.3;",
        reads: &[],
        ..HAIR_SPECULAR
    };
    let code = [Code::of(surface, model_bit(ShadingModel::Hair))];
    let surface_only = Shaders {
        plugins: &[Plugin {
            feature: None,
            code: &code,
        }],
        ..shaders
    };
    validated(
        "hair's surface",
        lit(&surface_only, &ShaderKey::new(3)).unwrap().text(),
    );
    assert_eq!(
        lit(&surface_only, &both).unwrap_err(),
        FrameError::ModelOutsideLighting {
            owner: "hair".into(),
            slot: "fragment.beforeLights".into(),
        }
    );
    // a model word bit no model has
    assert_eq!(
        lit(&shaders, &key_of(0, WORD_MODELS, 1 << 7)).unwrap_err(),
        FrameError::UnknownModel(7)
    );
}

// ---------------------------------------------------------------------------------------------------------------------
// D22: a user's shader asset: its own function at module scope, called from a surface slot, with keywords.

const RIM: u32 = 0x7269_6d00;
const RIM_CODE: [Code<'static>; 2] = [
    Code::new(Contribution {
        owner: "asset",
        slot: "fragment.definitions",
        wgsl: "struct MycoSurface {\n    color: vec3f,\n    emissive: vec3f,\n}\nfn user_surface(normal: vec3f, view_dir: vec3f) -> MycoSurface {\n    var out: MycoSurface;\n    out.color = vec3f(0.2, 0.3, 0.8);\n#ifdef KW_RIM\n    out.emissive = vec3f(pow(1.0 - max(dot(normal, view_dir), 0.0), 3.0));\n#endif\n    return out;\n}",
        reads: &[],
        layer: 0,
        source: "shaders/rim.shader.json",
        line: 12,
    }),
    Code::new(Contribution {
        owner: "asset",
        slot: "fragment.beforeLights",
        wgsl: "let user = user_surface(surface.normal_w, surface.view_dir);\nsurface.albedo = user.color;\nsurface.emissive = user.emissive;",
        reads: &[],
        layer: 0,
        source: "shaders/rim.shader.json",
        line: 1,
    }),
];

#[test]
fn a_shader_assets_keywords_are_bits_of_its_key() {
    let asset = Shader {
        id: RIM,
        name: "shaders/rim",
        model: ShadingModel::Default,
        keywords: &["KW_RIM", "KW_PULSE"],
        code: &RIM_CODE,
    };
    let shaders = Shaders {
        shaders: &[asset],
        features: &[],
        plugins: &[],
    };
    let off = lit(&shaders, &ShaderKey::new(RIM)).unwrap();
    let on = lit(&shaders, &key_of(RIM, WORD_KEYWORDS, 1)).unwrap();
    validated("rim off", off.text());
    validated("rim on", on.text());
    assert!(!off.text().contains("out.emissive = vec3f(pow("));
    assert!(on.text().contains("out.emissive = vec3f(pow("));
    assert_ne!(
        shaders.identity(&ShaderKey::new(RIM)),
        shaders.identity(&key_of(RIM, WORD_KEYWORDS, 1))
    );
    // an error in the asset's text is named by the asset's file and line
    let out = on
        .text()
        .lines()
        .position(|l| l.contains("out.emissive = vec3f(pow("))
        .unwrap() as u32
        + 1;
    let at = on.source_line(out).unwrap();
    assert_eq!((at.module, at.line), ("shaders/rim.shader.json", 20));
    // a keyword past the asset's list
    assert_eq!(
        lit(&shaders, &key_of(RIM, WORD_KEYWORDS, 1 << 2)).unwrap_err(),
        FrameError::UnknownKeyword {
            shader: RIM,
            bit: 2
        }
    );
}

#[test]
fn a_recorded_key_reads_back_whole() {
    let mut key = ShaderKey::new(RIM);
    key.features = [0x1234_5678_9abc_def0, 1, u64::MAX, 0x21];
    assert_eq!(ShaderKey::from_bytes(&key.bytes()), key);
}
