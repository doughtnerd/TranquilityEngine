//! The engine's ported plugins (task D5a; `src/engine/render/core/plugins/`) through the composer: the WGSL the host
//! registers, read out of its own file, in the frame's four templates and through naga, with its values and texture
//! where a registration puts the first plugin's (the block's end, slot 9).

mod common;

use render_shader::fill::Contribution;
use render_shader::frame::{Code, Plugin, Request, Shaders, CASTER, COLOUR, GEOMETRY, LOCAL_CASTER, WORD_FEATURES};
use render_shader::geometry::GeometryVariant;
use render_shader::key::ShaderKey;
use render_shader::kind::Hooks;
use render_shader::own::{Field, Own, OwnTexture, ValueType};
use render_shader::Define;

use common::validated;

const CLOUD_SHADOW: &str = include_str!("../../../../../src/engine/render/core/plugins/cloudShadow.ts");

/// The text of the WGSL template literal `const <name> = /* wgsl */ ...` in `file`.
fn wgsl<'a>(file: &'a str, name: &str) -> &'a str {
    let head = format!("const {name} = /* wgsl */ `");
    let from = file.find(&head).unwrap_or_else(|| panic!("no {name}")) + head.len();
    let text = &file[from..];
    &text[..text.find('`').expect("the literal ends")]
}

#[test]
fn the_cloud_shadow_reads_its_map_in_the_colour_pass_and_changes_no_other() {
    let own = Own {
        offset: 992,
        fields: &[
            Field { name: "map", ty: ValueType::Vec4f },
            Field { name: "sun", ty: ValueType::Vec4f },
        ],
        textures: &[OwnTexture { name: "light", slot: 9 }],
    };
    let code = [
        Code::new(Contribution::new("cloud_shadow", "fragment.definitions", wgsl(CLOUD_SHADOW, "DEFINITIONS"), &[])).bringing(own),
        Code::new(Contribution::new("cloud_shadow", "fragment.beforeLights", wgsl(CLOUD_SHADOW, "BEFORE_LIGHTS"), &[])).bringing(own),
    ];
    let plugins = [Plugin { feature: Some("PLUGIN_cloud_shadow"), code: &code }];
    let shaders = Shaders { shaders: &[], features: &["PLUGIN_cloud_shadow"], plugins: &plugins };
    let mut key = ShaderKey::default();
    key.features[WORD_FEATURES] = 1;
    let scene = GeometryVariant::new(GeometryVariant::NORMAL | GeometryVariant::UV).defines().to_vec();
    let caster = vec![Define::on("NORMAL"), Define::on("CUTOUT"), Define::on("FRAGMENT")];
    for (template, defines, reads) in [
        (&GEOMETRY, &scene, false),
        (&COLOUR, &scene, true),
        (&CASTER, &caster, false),
        (&LOCAL_CASTER, &caster, false),
    ] {
        let request = Request { template, defines, hooks: &Hooks::NONE, key: &key };
        let module = shaders.compose(&request).unwrap_or_else(|error| panic!("{}: {error}", template.name));
        validated(template.name, module.text());
        assert_eq!(module.text().contains("textureSampleLevel(cloud_shadow_light,"), reads, "{}", template.name);
    }
}
