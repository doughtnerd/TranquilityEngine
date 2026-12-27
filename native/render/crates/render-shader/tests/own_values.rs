//! The values and textures the owners of code bring (`render_shader::own`, task D5a, ruling R122), through the
//! composer: one block for all the owners a key selects, each at the byte its record says, their textures at their
//! slots, in the frame's four templates; naga takes each text and its layout says where the values are.

mod common;

use render_shader::context::ShadingModel;
use render_shader::fill::Contribution;
use render_shader::frame::{
    model_bit, Code, FrameError, Module, Plugin, Request, Shader, Shaders, Template, CASTER,
    COLOUR, GEOMETRY, LOCAL_CASTER, WORD_FEATURES,
};
use render_shader::geometry::{bind, GeometryVariant};
use render_shader::key::ShaderKey;
use render_shader::kind::Hooks;
use render_shader::own::{Field, Own, OwnError, OwnTexture, ValueType, VALUE_TYPES};
use render_shader::Define;

use common::validated;

const EMBER: u32 = 0x656d_6265;

const fn field(name: &'static str, ty: ValueType) -> Field<'static> {
    Field { name, ty }
}

/// A shader's values from the block's first byte, its texture in slot 4.
const EMBER_OWN: Own<'static> = Own {
    offset: 0,
    fields: &[
        field("gain", ValueType::F32),
        field("tint", ValueType::Vec3f),
    ],
    textures: &[OwnTexture { name: "ramp", slot: 4 }],
};
/// A plugin's from the block's end, its texture in slot 9.
const WIND_OWN: Own<'static> = Own {
    offset: 992,
    fields: &[
        field("reach", ValueType::Vec4f),
        field("phase", ValueType::F32),
    ],
    textures: &[OwnTexture { name: "gusts", slot: 9 }],
};
/// Another's below it, of every type a value may have.
const DUST_OWN: Own<'static> = Own {
    offset: 720,
    fields: &[
        field("a", ValueType::F32),
        field("b", ValueType::I32),
        field("c", ValueType::U32),
        field("d", ValueType::Vec2f),
        field("e", ValueType::Vec3f),
        field("f", ValueType::Vec4f),
        field("g", ValueType::Vec2i),
        field("h", ValueType::Vec4i),
        field("i", ValueType::Vec4u),
        field("j", ValueType::Mat3x3f),
        field("k", ValueType::Mat4x4f),
    ],
    textures: &[],
};

const EMBER_ALPHA: Contribution<'static> = Contribution::new(
    "ember",
    "fragment.alpha",
    "surface.alpha *= plugin.ember.gain * textureSampleLevel(ember_ramp, ember_ramp_sampler, surface.uv, 0.0).r * plugin.ember.tint.x;",
    &[],
);
const WIND_VERTEX: Contribution<'static> = Contribution::new(
    "wind-field",
    "vertex.position",
    "vertex.pos_local += plugin.wind_field.reach.xyz * plugin.wind_field.phase * textureSampleLevel(wind_field_gusts, wind_field_gusts_sampler, vertex.uv, 0.0).rgb;",
    &[],
);
const DUST_BEGIN: Contribution<'static> = Contribution::new(
    "dust",
    "fragment.definitions",
    "fn dust_of() -> f32 {\n    return plugin.dust.a + f32(plugin.dust.b) + plugin.dust.k[3].w;\n}",
    &[],
);

fn compose(
    shaders: &Shaders<'_>,
    template: &Template<'_>,
    defines: &[Define<'_>],
    key: &ShaderKey,
) -> Result<Module, FrameError> {
    shaders.compose(&Request {
        template,
        defines,
        hooks: &Hooks::NONE,
        key,
    })
}

/// Each template with a variant whose vertex and fragment stages hold the slots.
fn templates() -> [(&'static Template<'static>, Vec<Define<'static>>); 4] {
    let scene =
        GeometryVariant::new(GeometryVariant::NORMAL | GeometryVariant::UV | GeometryVariant::CUTOUT)
            .defines()
            .to_vec();
    let on = |names: &[&'static str]| names.iter().map(|name| Define::on(name)).collect();
    [
        (&GEOMETRY, scene.clone()),
        (&COLOUR, scene),
        (&CASTER, on(&["NORMAL", "CUTOUT", "FRAGMENT"])),
        (&LOCAL_CASTER, on(&["NORMAL", "CUTOUT", "FRAGMENT"])),
    ]
}

fn key(shader: u32, features: u64) -> ShaderKey {
    let mut key = ShaderKey::new(shader);
    key.features[WORD_FEATURES] = features;
    key
}

/// Where naga puts each member of the block at group 1, binding 9, and that struct's bytes.
fn block(module: &naga::Module) -> (Vec<(String, u32)>, u32) {
    let (_, block) = module
        .global_variables
        .iter()
        .find(|(_, var)| {
            var.binding.as_ref().is_some_and(|b| {
                (b.group, b.binding) == (bind::GROUP_MATERIAL, bind::MATERIAL_VALUES)
            })
        })
        .expect("the block");
    let naga::TypeInner::Struct { members, span } = &module.types[block.ty].inner else {
        panic!("a struct");
    };
    let members = members
        .iter()
        .map(|m| (m.name.clone().unwrap(), m.offset))
        .collect();
    (members, *span)
}

#[test]
fn a_shaders_and_two_plugins_values_are_one_block_each_at_its_byte_in_all_four_templates() {
    let ember = [Code::new(EMBER_ALPHA).bringing(EMBER_OWN)];
    let wind = [Code::new(WIND_VERTEX).bringing(WIND_OWN)];
    let dust = [Code::new(DUST_BEGIN).bringing(DUST_OWN)];
    assert_eq!((EMBER_OWN.bytes(), WIND_OWN.bytes(), DUST_OWN.bytes()), (32, 32, 224));
    let shaders = Shaders {
        shaders: &[Shader {
            id: EMBER,
            name: "graphs/ember",
            model: ShadingModel::Default,
            keywords: &[],
            code: &ember,
        }],
        features: &["WIND", "DUST"],
        plugins: &[
            Plugin { feature: Some("WIND"), code: &wind },
            Plugin { feature: Some("DUST"), code: &dust },
        ],
    };
    for (template, defines) in templates() {
        // all three: naga's layout has each at the byte its record says
        let module = compose(&shaders, template, &defines, &key(EMBER, 0b11)).unwrap();
        let parsed = validated(template.name, module.text());
        let (members, span) = block(&parsed);
        assert_eq!(
            members,
            [("ember".into(), 0), ("dust".into(), 720), ("wind_field".into(), 992)],
            "{}",
            template.name
        );
        assert_eq!(span, 1024, "{}", template.name);
        for (name, binding) in [
            ("ember_ramp", bind::own_texture(4)),
            ("ember_ramp_sampler", bind::own_sampler(4)),
            ("wind_field_gusts", bind::own_texture(9)),
            ("wind_field_gusts_sampler", bind::own_sampler(9)),
        ] {
            let found = parsed
                .global_variables
                .iter()
                .find(|(_, var)| var.name.as_deref() == Some(name))
                .and_then(|(_, var)| var.binding.clone())
                .unwrap_or_else(|| panic!("{}: {name}", template.name));
            assert_eq!((found.group, found.binding), (bind::GROUP_MATERIAL, binding), "{name}");
        }
        // the declarations are the composer's in the line map
        let at = module.text().lines().position(|l| l.contains("var<uniform> plugin:")).unwrap();
        assert_eq!(module.source_line(at as u32 + 1).unwrap().module, "composer/own");

        // one plugin alone keeps its byte; the shader alone holds no more than its own
        let module = compose(&shaders, template, &defines, &key(0, 0b01)).unwrap();
        let parsed = validated(template.name, module.text());
        let (members, _) = block(&parsed);
        assert_eq!(members.last(), Some(&("wind_field".into(), 992)), "{}", template.name);
        let module = compose(&shaders, template, &defines, &key(EMBER, 0)).unwrap();
        assert_eq!(block(&validated(template.name, module.text())), (vec![("ember".into(), 0)], 32));
        // nothing selected: no declaration, the default key's module
        let module = compose(&shaders, template, &defines, &key(0, 0)).unwrap();
        assert_eq!(
            module.text(),
            compose(&Shaders::BUILTIN, template, &defines, &key(0, 0)).unwrap().text()
        );
    }
}

#[test]
fn an_owners_struct_has_the_bytes_its_fields_are_written_at() {
    // naga's offsets of a struct with every type are `own::layout`'s, which the host's writer mirrors
    let dust = [Code::new(DUST_BEGIN).bringing(DUST_OWN)];
    let shaders = Shaders {
        shaders: &[],
        features: &[],
        plugins: &[Plugin { feature: None, code: &dust }],
    };
    let (template, defines) = &templates()[0];
    let module = compose(&shaders, template, defines, &key(0, 0)).unwrap();
    let parsed = validated("dust", module.text());
    let members = parsed
        .types
        .iter()
        .find(|(_, ty)| ty.name.as_deref() == Some("plugin_dust"))
        .map(|(_, ty)| match &ty.inner {
            naga::TypeInner::Struct { members, .. } => {
                members.iter().map(|m| m.offset).collect::<Vec<_>>()
            }
            _ => panic!("a struct"),
        })
        .unwrap();
    let mut offsets = Vec::new();
    render_shader::own::layout(DUST_OWN.fields.iter().map(|f| f.ty), |at| offsets.push(at));
    assert_eq!(members, offsets);
    assert_eq!(DUST_OWN.fields.len(), VALUE_TYPES.len(), "every type is laid out here");
}

#[test]
fn a_moved_value_or_slot_is_another_module_and_an_owner_with_no_code_placed_declares_nothing() {
    let identity = |own: Own<'static>| {
        let code = [Code::new(WIND_VERTEX).bringing(own)];
        let plugins = [Plugin { feature: None, code: &code }];
        let shaders = Shaders { shaders: &[], features: &[], plugins: &plugins };
        shaders.identity(&key(0, 0))
    };
    let ids = [
        identity(Own::NONE),
        identity(WIND_OWN),
        identity(Own { offset: 976, ..WIND_OWN }),
        identity(Own { textures: &[OwnTexture { name: "gusts", slot: 8 }], ..WIND_OWN }),
        identity(Own { fields: &[Field { name: "reach", ty: ValueType::Vec4i }], ..WIND_OWN }),
    ];
    for (at, id) in ids.iter().enumerate() {
        assert!(*id != 0 && !ids[..at].contains(id), "{at}");
    }

    // a hair plugin on a default surface: none of its code, none of its values
    let hair = [Code::of(DUST_BEGIN, model_bit(ShadingModel::Hair)).bringing(DUST_OWN)];
    let shaders = Shaders {
        shaders: &[],
        features: &[],
        plugins: &[Plugin { feature: None, code: &hair }],
    };
    let (template, defines) = &templates()[1];
    assert!(!compose(&shaders, template, defines, &key(0, 0)).unwrap().text().contains("plugin_dust"));
    assert!(compose(&shaders, template, defines, &key(3, 0)).unwrap().text().contains("plugin_dust"));
}

/// What composing `codes` (one featureless plugin each) into the geometry template is refused for.
fn refused(codes: &[Code<'static>]) -> OwnError {
    let codes: Vec<[Code<'static>; 1]> = codes.iter().map(|code| [*code]).collect();
    let plugins: Vec<Plugin<'_>> = codes.iter().map(|code| Plugin { feature: None, code }).collect();
    let shaders = Shaders { shaders: &[], features: &[], plugins: &plugins };
    let (template, defines) = &templates()[0];
    match compose(&shaders, template, defines, &key(0, 0)) {
        Err(FrameError::Own(error)) => error,
        other => panic!("{other:?}"),
    }
}

#[test]
fn places_that_meet_or_are_none_and_a_binding_declared_by_hand_are_refused_by_name() {
    let wind = |own| Code::new(WIND_VERTEX).bringing(own);
    let dust = |own| Code::new(DUST_BEGIN).bringing(own);
    let words = refused(&[wind(WIND_OWN), dust(Own { offset: 784, ..DUST_OWN })]).to_string();
    assert_eq!(words, "dust and wind-field have the same bytes of the material");
    let words = refused(&[
        wind(WIND_OWN),
        dust(Own { textures: &[OwnTexture { name: "motes", slot: 9 }], ..DUST_OWN }),
    ])
    .to_string();
    assert_eq!(words, "dust and wind-field have the same texture slot of the material");
    // the owners' names are one once a `-` is a `_`
    let twin = Contribution::new("wind_field", "fragment.definitions", "const TWIN: f32 = 1.0;", &[]);
    let words = refused(&[wind(WIND_OWN), Code::new(twin).bringing(EMBER_OWN)]).to_string();
    assert_eq!(words, "wind_field and wind-field have the same name of the material");

    for (own, names) in [
        (Own { offset: 1000, ..WIND_OWN }, "byte 1000"),
        (Own { offset: 1008, ..WIND_OWN }, "byte 1008"),
        (Own { textures: &[OwnTexture { name: "gusts", slot: 3 }], ..WIND_OWN }, "slot 3"),
        (Own { textures: &[OwnTexture { name: "gusts", slot: 12 }], ..WIND_OWN }, "slot 12"),
        (Own { textures: &[OwnTexture { name: "reach", slot: 9 }], ..WIND_OWN }, "`reach`"),
        (Own { fields: &[Field { name: "two words", ty: ValueType::F32 }], ..WIND_OWN }, "`two words`"),
    ] {
        let words = refused(&[wind(own)]).to_string();
        assert!(words.starts_with("wind-field: ") && words.contains(names), "{words}");
    }

    // a text that declares the block or a taken slot itself: WebGPU gives an entry point one variable a binding
    for (text, binding) in [
        ("@group(1) @binding(9) var<uniform> graph: vec4f;", 9),
        ("@group(1) @binding(20) var graph_map: texture_2d<f32>;", 20),
        ("@group(1) @binding(21) var graph_sampler: sampler;", 21),
    ] {
        let graph = Code::new(Contribution::new("graph", "fragment.definitions", text, &[]));
        assert_eq!(
            refused(&[graph, wind(WIND_OWN)]),
            OwnError::Declared { owner: "graph".into(), other: "wind-field".into(), binding }
        );
    }
}
