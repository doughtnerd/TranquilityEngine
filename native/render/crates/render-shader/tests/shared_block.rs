//! A material whose shader is the eye, a shader graph or a shader asset, drawn with a plugin that has values and a
//! texture of its own (the register's X9): the host's own code for each (the goldens `hairSkinEye.test.ts` and
//! `graphPlacement.test.ts` hold) and the plugin's compose into one module with the one block at binding 9, the
//! shader's values from its first byte and the plugin's at its end. Naga takes each text in the four templates, for a
//! mesh, each tier of a crowd and the clusters, whose own statements stand around the shader's vertex code.

mod common;

use render_shader::context::ShadingModel;
use render_shader::fill::Contribution;
use render_shader::frame::{
    Code, Plugin, Request, Shader, Shaders, Template, CASTER, COLOUR, GEOMETRY, LOCAL_CASTER, WORD_FEATURES,
};
use render_shader::geometry::{bind, GeometryVariant};
use render_shader::key::ShaderKey;
use render_shader::kind::{Hook, Hooks, SlotFrame};
use render_shader::own::{Field, Own, OwnTexture, ValueType, VALUE_TYPES};
use render_shader::Define;

use common::validated;

const EYE: &str = include_str!("../../../testdata/shaders/hair-skin-eye/eye.txt");
const GRAPH: &str = include_str!("../../../../../src/engine/render/core/frame/graphPlacement/lit.wgsl");
const ASSET: &str = include_str!("../../../../../src/engine/render/core/frame/graphPlacement/asset.wgsl");
/// A graph with no vertex code.
const SURFACE: &str = include_str!("../../../../../src/engine/render/core/frame/graphPlacement/cutout.wgsl");
/// An asset and a Custom Function that declare the composer's names and the templates' as their own.
const NAMES: &str = include_str!("../../../../../src/engine/render/core/frame/graphPlacement/names-asset.wgsl");
const FUNCTION: &str = include_str!("../../../../../src/engine/render/core/frame/graphPlacement/names-function.wgsl");

const GUST: Own<'static> = Own {
    offset: 1008,
    fields: &[Field { name: "level", ty: ValueType::F32 }],
    textures: &[OwnTexture { name: "map", slot: 9 }],
};
const GUST_CODE: [Code<'static>; 1] = [Code::new(Contribution::new(
    "gust",
    "fragment.alpha",
    "surface.alpha *= plugin.gust.level * textureSampleLevel(gust_map, gust_map_sampler, surface.uv, 0.0).r;",
    &[],
))
.bringing(GUST)];

fn value_type(name: &str) -> ValueType {
    VALUE_TYPES
        .into_iter()
        .find(|ty| ty.wgsl().0 == name)
        .unwrap_or_else(|| panic!("no value type {name}"))
}

/// A golden's values and its code, slot by slot.
type Parts = (Vec<(String, ValueType)>, Vec<(String, String)>);

fn eye() -> Parts {
    let text = EYE.replace("\r\n", "\n");
    let mut parts = text.split("//@@ ");
    let values = parts.next().unwrap().lines().find_map(|line| line.strip_prefix("values")).expect("its values");
    let values = values
        .split_whitespace()
        .map(|value| value.split_once(':').unwrap())
        .map(|(name, ty)| (name.into(), value_type(ty)))
        .collect();
    let code = parts.map(|part| part.split_once('\n').unwrap()).map(|(slot, wgsl)| (slot.into(), wgsl.into())).collect();
    (values, code)
}

fn graph(text: &str) -> Parts {
    let text = text.replace("\r\n", "\n");
    let mut parts = text.split("//@@ slot ");
    let values = parts
        .next()
        .unwrap()
        .lines()
        .filter_map(|line| line.strip_prefix("//@@ value ")?.split_once(' '))
        .map(|(name, ty)| (name.into(), value_type(ty)))
        .collect();
    let code = parts.map(|part| part.split_once('\n').unwrap()).map(|(slot, wgsl)| (slot.into(), wgsl.into())).collect();
    (values, code)
}

/// The four templates with a cutout's variant, which has every stage and the alpha the plugin writes.
fn templates() -> [(&'static Template<'static>, Vec<Define<'static>>); 4] {
    use GeometryVariant as V;
    let scene = V::new(V::NORMAL | V::UV | V::CUTOUT).defines().to_vec();
    let caster = ["NORMAL", "CUTOUT", "FRAGMENT"].map(Define::on).to_vec();
    [(&GEOMETRY, scene.clone()), (&COLOUR, scene), (&CASTER, caster.clone()), (&LOCAL_CASTER, caster)]
}

fn chunk(parts: &[&str]) -> &'static str {
    Box::leak(parts.concat().into_boxed_str())
}

const VERTEX_INPUTS: &str = "    @builtin(vertex_index) kind_vertex_index: u32,\n";
const VARYINGS: &str = "    // (no varying more; `kind_varyings` rewrites the template's)\n";

const SKINNED: &str = include_str!("../../../shaders/kinds/crowd_skinned.wgsl");
const ANIMATED: &str = include_str!("../../../shaders/kinds/crowd_animated.wgsl");
const CARDS: &str = include_str!("../../../shaders/kinds/crowd_cards.wgsl");

/// A crowd's tier, whose vertex is `tier`'s, as render-core's `crowds::kernels` joins its parts.
fn crowd(tier: &str) -> Hooks {
    const RECORDS: &str = include_str!("../../../shaders/kinds/crowd_records.wgsl");
    const PULL: &str = include_str!("../../../shaders/kinds/crowd_pull.wgsl");
    const SLOTS: &str = include_str!("../../../shaders/kinds/crowd_slots.wgsl");
    const SCENE: &str = include_str!("../../../shaders/kinds/crowd_scene.wgsl");
    const CAST: &str = include_str!("../../../shaders/kinds/crowd_caster.wgsl");
    Hooks::NONE
        .with(Hook::VertexInputs, VERTEX_INPUTS)
        .with(Hook::Vertex, chunk(&[RECORDS, PULL, tier, SLOTS, SCENE]))
        .with(Hook::Varyings, VARYINGS)
        .with(Hook::CasterVertex, chunk(&[RECORDS, PULL, tier, SLOTS, CAST]))
        .around_vertex_code(SlotFrame {
            position: "crowd_slots_position(vertex);",
            world: "crowd_slots_world(vertex);",
            previous: "crowd_slots_previous(vertex);",
            end: "crowd_slots_end(vertex);",
        })
}

/// The clusters, as render-core's `clusters::kernels` joins their parts.
fn clusters() -> Hooks {
    const PULL: &str = include_str!("../../../shaders/kinds/clusters_pull.wgsl");
    const SLOTS: &str = include_str!("../../../shaders/kinds/clusters_slots.wgsl");
    const SCENE: &str = include_str!("../../../shaders/kinds/clusters_scene.wgsl");
    const CAST: &str = include_str!("../../../shaders/kinds/clusters_caster.wgsl");
    Hooks::NONE
        .with(Hook::VertexInputs, VERTEX_INPUTS)
        .with(Hook::Vertex, chunk(&[PULL, SLOTS, SCENE]))
        .with(Hook::Varyings, VARYINGS)
        .with(Hook::CasterVertex, chunk(&[PULL, SLOTS, CAST]))
        .around_vertex_code(SlotFrame {
            position: "cluster_slots_position(vertex);",
            world: "cluster_slots_world(vertex);",
            previous: "cluster_slots_previous(vertex);",
            end: "cluster_slots_end(vertex);",
        })
}

/// The members of the block at group 1, binding 9, each with its byte, and the struct's bytes.
fn block(module: &naga::Module) -> (Vec<(String, u32)>, u32) {
    let at = |var: &naga::GlobalVariable| var.binding.as_ref().map(|b| (b.group, b.binding));
    let mut blocks = module
        .global_variables
        .iter()
        .filter(|(_, var)| at(var) == Some((bind::GROUP_MATERIAL, bind::MATERIAL_VALUES)));
    let (_, block) = blocks.next().expect("the block");
    assert!(blocks.next().is_none(), "one block");
    let naga::TypeInner::Struct { members, span } = &module.types[block.ty].inner else {
        panic!("a struct");
    };
    (members.iter().map(|m| (m.name.clone().unwrap(), m.offset)).collect(), *span)
}

#[test]
fn an_eye_and_a_graph_have_one_block_with_a_plugins_on_a_mesh_a_crowd_and_the_clusters() {
    let kinds = [
        ("mesh", Hooks::NONE),
        ("crowd's skinned tier", crowd(SKINNED)),
        ("crowd's animated tier", crowd(ANIMATED)),
        ("crowd's cards", crowd(CARDS)),
        ("clusters", clusters()),
    ];
    for (name, owner, model, (values, code)) in [
        ("eye", "eye", ShadingModel::Eye, eye()),
        ("graph", "myco_graph", ShadingModel::Default, graph(GRAPH)),
        ("asset", "myco_graph", ShadingModel::Default, graph(ASSET)),
        ("surface graph", "myco_graph", ShadingModel::Default, graph(SURFACE)),
        ("asset of the core's names", "myco_graph", ShadingModel::Default, graph(NAMES)),
        ("function of the core's names", "myco_graph", ShadingModel::Default, graph(FUNCTION)),
    ] {
        let fields: Vec<Field<'_>> = values.iter().map(|(name, ty)| Field { name, ty: *ty }).collect();
        assert!(!fields.is_empty(), "{name} has values");
        let own = Own { offset: 0, fields: &fields, textures: &[] };
        let code: Vec<Code<'_>> = code
            .iter()
            .map(|(slot, wgsl)| Code::new(Contribution::new(owner, slot, wgsl, &[])).bringing(own))
            .collect();
        const ID: u32 = 0x6d79_636f;
        let shaders = Shaders {
            shaders: &[Shader { id: ID, name, model, keywords: &[], code: &code }],
            features: &["GUST"],
            plugins: &[Plugin { feature: Some("GUST"), code: &GUST_CODE }],
        };
        let mut key = ShaderKey::new(ID);
        key.features[WORD_FEATURES] = 1;
        for (kind, hooks) in &kinds {
            for (template, defines) in templates() {
                let label = format!("{name} on a {kind} in {}", template.name);
                let text = shaders
                    .compose(&Request { template, defines: &defines, hooks, key: &key })
                    .unwrap_or_else(|e| panic!("{label}: {e}"))
                    .into_text();
                let module = validated(&label, &text);
                assert_eq!(block(&module), (vec![(owner.into(), 0), ("gust".into(), GUST.offset)], 1024), "{label}");
                assert!(text.contains("surface.alpha *= plugin.gust.level"), "{label}");
            }
        }
    }
}
