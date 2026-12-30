//! The registry (seam S0h; `passes/kinds/registry.rs`), through its own interface: a shader and a plugin registered
//! from the boundary's word record, a feature's bit by name, and each refusal named and counted. What a registered
//! shader draws with is `tests/slots_drawn.rs`'.

mod registry_record;

use registry_record::{Entry, Record};
use render_core::passes::kinds::registry::{record, FEATURES_MOST, PLUGINS_MOST, SHADERS_MOST};
use render_core::passes::kinds::{BuiltIn, Kind, Kinds, Registry};
use render_shader::context::ShadingModel;
use render_shader::frame::{Request, CASTER, COLOUR, GEOMETRY, WORD_FEATURES, WORD_KEYWORDS};
use render_shader::geometry::GeometryVariant;
use render_shader::key::ShaderKey;
use render_shader::kind::Hooks;
use render_shader::own::ValueType;

const ID: u32 = 0x6772_6170;

fn graph() -> Record {
    Record::shader(ID, "graphs/ember", "ember")
        .model(ShadingModel::Default.id())
        .keyword("KW_WARM")
        .entry(Entry::new(
            "fragment.definitions",
            "#ifdef KW_WARM\nconst EMBER_GAIN: f32 = 2.0;\n#else\nconst EMBER_GAIN: f32 = 1.0;\n#endif",
        ))
        .entry(Entry::new("fragment.alpha", "surface.alpha *= EMBER_GAIN * 0.25;").source("ember.shadergraph.json", 7))
}

fn wind() -> Record {
    Record::plugin("WIND", "wind")
        .entry(Entry::new("vertex.definitions", "const WIND_REACH: f32 = 0.5;"))
        .entry(Entry::new("vertex.position", "vertex.pos_local.x += WIND_REACH;").layer(3))
}

/// The last refusal's words, and the count.
fn refused(registry: &Registry) -> (u32, String) {
    (registry.refusals().count(), registry.refusals().last().to_owned())
}

#[test]
fn a_shader_and_a_plugin_are_registered_from_their_records_and_compose() {
    let mut registry = Registry::default();
    assert!(registry.register(record::KIND_SHADER, &graph().bytes()), "{:?}", refused(&registry));
    assert!(registry.register(record::KIND_PLUGIN, &wind().bytes()), "{:?}", refused(&registry));
    assert_eq!(registry.counts(), [1, 1, 1]);
    assert_eq!(registry.refusals().count(), 0);

    // what the composer reads: the shader with its id, name, model, keyword and code; the plugin behind its feature
    let shaders = registry.shaders().expect("the registry answers for the frame's shaders");
    let shader = shaders.shader(ID).expect("registered");
    assert_eq!((shader.name, shader.model, shader.keywords), ("graphs/ember", ShadingModel::Default, &["KW_WARM"][..]));
    let alpha = &shader.code[1].contribution;
    assert_eq!(
        (alpha.owner, alpha.slot, alpha.source, alpha.line),
        ("ember", "fragment.alpha", "ember.shadergraph.json", 7)
    );
    assert_eq!(shaders.features, &["WIND"]);
    assert_eq!(shaders.plugins[0].feature, Some("WIND"));
    assert_eq!(shaders.plugins[0].code[1].contribution.layer, 3);

    // a key of the shader with its keyword and the plugin's feature composes with both codes, in every template
    let mut key = ShaderKey::new(ID);
    key.features[WORD_KEYWORDS] = 1;
    key.features[WORD_FEATURES] = 1;
    let defines = GeometryVariant::new(GeometryVariant::NORMAL | GeometryVariant::UV).defines();
    for template in [&GEOMETRY, &COLOUR] {
        let module = shaders
            .compose(&Request {
                template,
                defines: &defines,
                hooks: &Hooks::NONE,
                key: &key,
            })
            .expect("composes");
        let text = module.text();
        assert!(text.contains("const EMBER_GAIN: f32 = 2.0;"), "{}", template.name);
        assert!(text.contains("surface.alpha *= EMBER_GAIN * 0.25;"), "{}", template.name);
        assert!(text.contains("vertex.pos_local.x += WIND_REACH;"), "{}", template.name);
    }
    let caster = shaders
        .compose(&Request {
            template: &CASTER,
            defines: &[],
            hooks: &Hooks::NONE,
            key: &key,
        })
        .expect("composes");
    assert!(caster.text().contains("vertex.pos_local.x += WIND_REACH;"));

    // the same record again is registered already; the engine's table of kinds answers with the registry's lists
    assert!(registry.register(record::KIND_SHADER, &graph().bytes()));
    assert_eq!(registry.counts(), [1, 1, 1]);
    let mut kinds = BuiltIn::default();
    assert!(kinds.0.register(record::KIND_PLUGIN, &wind().bytes()));
    assert_eq!(Kinds::shaders(&kinds).features, &["WIND"]);
}

#[test]
fn a_plugins_values_and_textures_are_declared_where_its_record_says() {
    let mut registry = Registry::default();
    let record = wind()
        .entry(Entry::new(
            "vertex.end",
            "vertex.pos_world.y += plugin.wind.reach.x * textureSampleLevel(wind_gusts, wind_gusts_sampler, vertex.uv, 0.0).r;",
        ))
        .values(992, &[("reach", ValueType::Vec4f), ("phase", ValueType::F32)])
        .texture("gusts", 9);
    assert!(registry.register(record::KIND_PLUGIN, &record.bytes()), "{:?}", refused(&registry));
    // the same values at another byte are another record: refused under the owner that has one
    let moved = wind().values(976, &[("reach", ValueType::Vec4f), ("phase", ValueType::F32)]);
    assert!(!registry.register(record::KIND_PLUGIN, &moved.bytes()));

    let shaders = registry.shaders().unwrap();
    let mut key = ShaderKey::default();
    key.features[WORD_FEATURES] = 1;
    let defines = GeometryVariant::new(GeometryVariant::NORMAL | GeometryVariant::UV).defines();
    let compose = |key: &ShaderKey| {
        let request = Request { template: &GEOMETRY, defines: &defines, hooks: &Hooks::NONE, key };
        shaders.compose(&request).expect("composes").into_text()
    };
    let text = compose(&key);
    for line in [
        "struct plugin_wind {",
        "    reach: vec4f,",
        "    phase: f32,",
        "    @size(992) before_: vec4f,",
        "    @align(16) @size(32) wind: plugin_wind,",
        "@group(1) @binding(9) var<uniform> plugin: plugin_values;",
        "@group(1) @binding(20) var wind_gusts: texture_2d<f32>;",
        "@group(1) @binding(21) var wind_gusts_sampler: sampler;",
    ] {
        assert!(text.lines().any(|found| found == line), "{line}");
    }
    assert!(!compose(&ShaderKey::default()).contains("plugin_wind"));
}

#[test]
fn a_features_bit_is_its_names_for_good() {
    let mut registry = Registry::default();
    assert_eq!(registry.feature("LIGHTMAP"), Some(0));
    assert_eq!(registry.feature("WIND"), Some(1));
    // a plugin registered behind a feature that has a bit takes that bit; one behind a new name the next
    assert!(registry.register(record::KIND_PLUGIN, &wind().bytes()));
    assert!(registry.register(
        record::KIND_PLUGIN,
        &Record::plugin("SNOW", "snow")
            .entry(Entry::new("fragment.definitions", "const SNOW: f32 = 1.0;"))
            .bytes()
    ));
    assert_eq!(
        [registry.feature("LIGHTMAP"), registry.feature("WIND"), registry.feature("SNOW")],
        [Some(0), Some(1), Some(2)]
    );
    // a name no shader can test, and a 65th feature: refused, named, counted
    assert_eq!(registry.feature("not a name"), None);
    assert!(refused(&registry).1.contains("`not a name`"));
    for at in 3..FEATURES_MOST {
        assert_eq!(registry.feature(&format!("F{at}")), Some(at as u32));
    }
    let before = registry.refusals().count();
    assert_eq!(registry.feature("ONE_MORE"), None);
    let (count, words) = refused(&registry);
    assert_eq!(count, before + 1);
    assert!(words.contains("`ONE_MORE`") && words.contains("64"), "{words}");
    // and a plugin behind one more is refused with its feature's name, nothing kept of it
    assert!(!registry.register(
        record::KIND_PLUGIN,
        &Record::plugin("ONE_MORE", "late")
            .entry(Entry::new("fragment.definitions", "const LATE: f32 = 1.0;"))
            .bytes()
    ));
    assert!(refused(&registry).1.contains("plugin `late`"), "{}", refused(&registry).1);
    assert_eq!(registry.counts(), [0, 2, FEATURES_MOST]);
}

#[test]
fn each_refusal_is_named_and_counted_and_keeps_nothing() {
    let mut registry = Registry::default();
    let mut count = 0;
    let mut refuse = |registry: &mut Registry, kind: u32, bytes: Vec<u8>, names: &[&str]| {
        assert!(!registry.register(kind, &bytes), "{names:?} was registered");
        count += 1;
        let (counted, words) = refused(registry);
        assert_eq!(counted, count, "{words}");
        for name in names {
            assert!(words.contains(name), "`{name}` is not in: {words}");
        }
        assert_eq!(registry.counts(), [0, 0, 0], "{words}");
    };
    let shader = |slot: &str, text: &str| Record::shader(ID, "graphs/ember", "ember").entry(Entry::new(slot, text));

    // a slot the contract does not have; a lighting slot's code that does not say what it reads; a layer's slot
    refuse(&mut registry, record::KIND_SHADER, shader("fragment.nowhere", "x").bytes(), &["shader", "graphs/ember", "`fragment.nowhere`", "no such slot"]);
    refuse(&mut registry, record::KIND_SHADER, shader("irradiance", "env.env_irradiance *= 0.5;").bytes(), &["`irradiance`", "reads `env_irradiance` without listing it"]);
    refuse(
        &mut registry,
        record::KIND_PLUGIN,
        Record::plugin("COAT", "coat").entry(Entry::new("clearcoatNormal", "return value;")).bytes(),
        &["plugin `coat`", "`clearcoatNormal`", "the layer's task"],
    );
    // code that does not compose: a field the slot's context does not have, an owner twice in a slot
    refuse(
        &mut registry,
        record::KIND_SHADER,
        Record::shader(ID, "graphs/ember", "ember")
            .entry(Entry::new("fragment.alpha", "surface.alpha *= 0.5;").reads("no_such_field"))
            .bytes(),
        &["graphs/ember", "does not compose", "no_such_field"],
    );
    refuse(
        &mut registry,
        record::KIND_SHADER,
        Record::shader(ID, "graphs/ember", "ember")
            .entry(Entry::new("fragment.alpha", "surface.alpha *= 0.5;"))
            .entry(Entry::new("fragment.alpha", "surface.alpha *= 0.25;"))
            .bytes(),
        &["graphs/ember", "does not compose", "fragment.alpha"],
    );
    // code that does not compose only under a name a caster defines (`TEMPLATE_*` keeps it from the scene's), in each
    // caster: said now, and not when a shadow first asks for it; `solid` is a caster whose code reads the attributes
    let caster_text = |template: &str, name: &str, solid: bool| {
        let and = if solid { " && !defined(CUTOUT)" } else { "" };
        format!("#if defined({template}) && defined({name}){and}\n#if EMBER_NOWHERE > 1\n#endif\n#endif\nvertex.pos_local.x += 0.0;")
    };
    let shared = ["CUTOUT", "TURN", "HASHED", "FADE", "FRAGMENT", "NORMAL", "ATTRIBUTES", "UV", "UV2", "TANGENT"];
    for (template, own) in [("TEMPLATE_CASTER", &["CLAMP"][..]), ("TEMPLATE_LOCAL_CASTER", &["POINT", "OVER"])] {
        for name in shared.iter().chain(own) {
            let text = caster_text(template, name, false);
            refuse(&mut registry, record::KIND_SHADER, shader("vertex.position", &text).bytes(), &["graphs/ember", "does not compose", "EMBER_NOWHERE"]);
        }
        for name in ["NORMAL", "ATTRIBUTES", "UV", "UV2", "TANGENT"] {
            let text = caster_text(template, name, true);
            refuse(&mut registry, record::KIND_SHADER, shader("vertex.position", &text).bytes(), &["graphs/ember", "does not compose", "EMBER_NOWHERE"]);
        }
    }
    // a built-in's id, a model that is none, a keyword and an owner that are no names, a plugin with no code
    refuse(&mut registry, record::KIND_SHADER, Record::shader(3, "graphs/low", "low").bytes(), &["shader 3", "built-in"]);
    refuse(&mut registry, record::KIND_SHADER, Record::shader(ID, "graphs/ember", "ember").model(40).bytes(), &["shading model 40"]);
    refuse(&mut registry, record::KIND_SHADER, Record::shader(ID, "graphs/ember", "ember").keyword("KW WARM").bytes(), &["`KW WARM`"]);
    refuse(
        &mut registry,
        record::KIND_SHADER,
        Record::shader(ID, "graphs/ember", "9 lives").entry(Entry::new("fragment.alpha", "surface.alpha *= 0.5;")).bytes(),
        &["graphs/ember", "does not compose"],
    );
    refuse(&mut registry, record::KIND_PLUGIN, Record::plugin("WIND", "wind").bytes(), &["plugin `wind`", "no code"]);
    // a record that is none: another version, the other kind, cut short, text outside it
    let mut other = graph().bytes();
    other[0] = 9;
    refuse(&mut registry, record::KIND_SHADER, other, &["version 9", "version 2"]);
    let mut old = graph().bytes();
    old[0] = 1;
    refuse(&mut registry, record::KIND_SHADER, old, &["version 1", "version 2"]);
    // values and textures of its own that have no place in a material, or are not what the record says they are
    let own = || wind().values(1008, &[("reach", ValueType::Vec4f)]);
    for (record, names) in [
        (own().values(1000, &[("reach", ValueType::F32)]), &["byte 1000"][..]),
        (own().values(1008, &[("reach", ValueType::Mat3x3f)]), &["48 bytes", "byte 1008"]),
        (own().values_bytes(32), &["32 bytes", "they take 16"]),
        (own().value_of("sway", 11), &["`sway`", "type 11"]),
        (own().values(1008, &[("two words", ValueType::F32)]), &["`two words`"]),
        (own().texture("gusts", 3), &["`gusts`", "slot 3"]),
        (own().texture("reach", 9), &["`reach`"]),
    ] {
        let names: Vec<&str> = ["plugin `wind`"].into_iter().chain(names.iter().copied()).collect();
        refuse(&mut registry, record::KIND_PLUGIN, record.bytes(), &names);
    }
    let many = (0..9).fold(own(), |record, at| record.texture(&format!("t{at}"), 4 + at));
    refuse(&mut registry, record::KIND_PLUGIN, many.bytes(), &["plugin `wind`", "9 textures", "8"]);
    refuse(&mut registry, record::KIND_PLUGIN, graph().bytes(), &["kind 0", "plugin"]);
    let whole = graph().bytes();
    refuse(&mut registry, record::KIND_SHADER, whole[..whole.len() - 1].to_vec(), &["cut short"]);
    refuse(&mut registry, record::KIND_SHADER, whole[..20].to_vec(), &["cut short"]);
    refuse(&mut registry, record::KIND_SHADER, Vec::new(), &["cut short"]);
}

#[test]
fn an_id_names_one_shader_for_good_and_a_full_table_is_said() {
    let mut registry = Registry::default();
    assert!(registry.register(record::KIND_SHADER, &graph().bytes()));
    assert!(registry.register(record::KIND_PLUGIN, &wind().bytes()));
    // the same id with other code, the same owner with other code: refused, the first kept
    let changed = Record::shader(ID, "graphs/ember", "ember").entry(Entry::new("fragment.alpha", "surface.alpha = 1.0;"));
    assert!(!registry.register(record::KIND_SHADER, &changed.bytes()));
    assert!(refused(&registry).1.contains("registered with other code"), "{}", refused(&registry).1);
    let moved = Record::plugin("WIND", "wind").entry(Entry::new("vertex.position", "vertex.pos_local.y += 1.0;"));
    assert!(!registry.register(record::KIND_PLUGIN, &moved.bytes()));
    assert!(refused(&registry).1.contains("plugin `wind` is registered with other code"));
    assert_eq!(registry.shaders().unwrap().shader(ID).unwrap().code.len(), 2);

    // the tables' ends
    for at in 1..SHADERS_MOST as u32 {
        let name = format!("graphs/n{at}");
        assert!(registry.register(record::KIND_SHADER, &Record::shader(ID + at, &name, "n").bytes()), "{at}");
    }
    let before = registry.refusals().count();
    assert!(!registry.register(record::KIND_SHADER, &Record::shader(ID - 1, "graphs/last", "n").bytes()));
    let (count, words) = refused(&registry);
    assert_eq!(count, before + 1);
    assert!(words.contains("graphs/last") && words.contains("256"), "{words}");
    for at in 1..PLUGINS_MOST {
        let owner = format!("p{at}");
        let plugin = Record::plugin("", &owner).entry(Entry::new("fragment.top", &format!("const P{at}: f32 = 1.0;")));
        assert!(registry.register(record::KIND_PLUGIN, &plugin.bytes()), "{at}: {}", refused(&registry).1);
    }
    let plugin = Record::plugin("", "last").entry(Entry::new("fragment.top", "const LAST: f32 = 1.0;"));
    assert!(!registry.register(record::KIND_PLUGIN, &plugin.bytes()));
    assert!(refused(&registry).1.contains("plugin `last`") && refused(&registry).1.contains("64"));
    assert_eq!(registry.counts(), [SHADERS_MOST, PLUGINS_MOST, 1]);
}
