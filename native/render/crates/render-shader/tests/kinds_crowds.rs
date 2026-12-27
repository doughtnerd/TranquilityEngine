//! The crowds' WGSL compiles (task D8c′ of CM3; `native/render/shaders/kinds/crowd_*.wgsl`): the two kernels parse
//! and validate with naga with the entry points the crowds' pass specs name, and each tier's chunks compose into
//! every template that draws a kind's records (geometry, colour, the cascade caster and the local caster) and
//! validate there. The parts are joined as render-core's `crowds::kernels` joins them (render-core cannot be named
//! from here; its `crowds_wgsl.rs` holds the texts to the layout's constants).

use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::ShaderStage;
use render_shader::geometry::GeometryVariant;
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
