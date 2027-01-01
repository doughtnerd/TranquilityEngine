//! Task D6's goldens (milestone CM3): the slot code the host's shader-graph compiler gives for a graph of every target
//! (`src/engine/render/core/frame/graphPlacement/*.wgsl`, written and held by `graphPlacement.test.ts` beside it),
//! registered as a material's shader and composed into the frame's four templates over a spread of their variants,
//! with none and all of its keywords. Naga validates every text: a golden is code that draws, not only text that has
//! not changed.

mod common;

use std::fs;
use std::path::PathBuf;

use render_shader::context::ShadingModel;
use render_shader::decals::{self, DECALS};
use render_shader::fill::Contribution;
use render_shader::frame::{
    Code, Request, Shader, Shaders, Template, CASTER, COLOUR, GEOMETRY, LOCAL_CASTER, WORD_KEYWORDS,
};
use render_shader::geometry::GeometryVariant;
use render_shader::key::ShaderKey;
use render_shader::kind::{Hook, Hooks};
use render_shader::own::{layout, Field, Own, ValueType, VALUE_TYPES};
use render_shader::Define;

use common::validated;

/// A golden as its file gives it.
struct Golden {
    name: String,
    model: ShadingModel,
    keywords: Vec<String>,
    /// Its numbers, from byte 0 of the material's block.
    values: Vec<(String, ValueType)>,
    /// Each slot and its text.
    code: Vec<(String, String)>,
}

fn goldens() -> Vec<Golden> {
    let folder = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../src/engine/render/core/frame/graphPlacement");
    let mut paths: Vec<PathBuf> = fs::read_dir(&folder)
        .unwrap_or_else(|e| panic!("{}: {e}", folder.display()))
        .map(|entry| entry.unwrap().path())
        .collect();
    paths.sort();
    paths
        .iter()
        .map(|path| {
            let text = fs::read_to_string(path).unwrap().replace("\r\n", "\n");
            let mut golden = Golden {
                name: path.file_stem().unwrap().to_string_lossy().into_owned(),
                model: ShadingModel::Default,
                keywords: Vec::new(),
                values: Vec::new(),
                code: Vec::new(),
            };
            let mut bytes = 0;
            for line in text.lines() {
                if let Some(head) = line.strip_prefix("//@@ ") {
                    let (what, rest) = head.split_once(' ').unwrap_or((head, ""));
                    match what {
                        "model" => golden.model = model(rest),
                        "keywords" => golden.keywords = rest.split_whitespace().map(String::from).collect(),
                        "slot" => golden.code.push((rest.into(), String::new())),
                        "values" => bytes = rest.parse().unwrap(),
                        "value" => {
                            let (name, ty) = rest.split_once(' ').unwrap();
                            let ty = VALUE_TYPES.into_iter().find(|t| t.wgsl().0 == ty).expect("a value's type");
                            golden.values.push((name.into(), ty));
                        }
                        "refused" => {}
                        _ => panic!("{}: an unknown line {line}", golden.name),
                    }
                } else {
                    let (_, wgsl) = golden.code.last_mut().expect("a slot before its text");
                    wgsl.push_str(line);
                    wgsl.push('\n');
                }
            }
            // the bytes the host writes are the bytes the composer lays out
            assert_eq!(layout(golden.values.iter().map(|(_, ty)| *ty), |_| {}), bytes, "{}", golden.name);
            golden
        })
        .collect()
}

impl Golden {
    /// `template`'s text for `defines` with the keywords of `on`, the golden registered as a material's shader.
    fn compose(&self, template: &Template<'_>, defines: &[Define<'_>], on: u64) -> String {
        self.compose_for(&Hooks::NONE, template, defines, on)
    }

    /// [`Self::compose`] for the draws of the kind that fills `hooks`.
    fn compose_for(&self, hooks: &Hooks, template: &Template<'_>, defines: &[Define<'_>], on: u64) -> String {
        const ID: u32 = 0x6d79_636f;
        let keywords: Vec<&str> = self.keywords.iter().map(String::as_str).collect();
        let fields: Vec<Field<'_>> = self.values.iter().map(|(name, ty)| Field { name, ty: *ty }).collect();
        let own = Own { offset: 0, fields: &fields, textures: &[] };
        let code: Vec<Code<'_>> = self
            .code
            .iter()
            .map(|(slot, wgsl)| Code::new(Contribution::new("myco_graph", slot, wgsl, &[])).bringing(own))
            .collect();
        let shaders = Shaders {
            shaders: &[Shader { id: ID, name: &self.name, model: self.model, keywords: &keywords, code: &code }],
            features: &[],
            plugins: &[],
        };
        let mut key = ShaderKey::new(ID);
        key.features[WORD_KEYWORDS] = on;
        shaders
            .compose(&Request { template, defines, hooks, key: &key })
            .unwrap_or_else(|e| panic!("{} in {} {defines:?} with keywords {on:b}: {e}", self.name, template.name))
            .into_text()
    }
}

fn model(name: &str) -> ShadingModel {
    match name {
        "default" => ShadingModel::Default,
        "unlit" => ShadingModel::Unlit,
        "hair" => ShadingModel::Hair,
        "skin" => ShadingModel::Skin,
        "eye" => ShadingModel::Eye,
        "subsurface" => ShadingModel::Subsurface,
        "sprite" => ShadingModel::Sprite,
        _ => panic!("no shading model {name}"),
    }
}

/// The scene variants: a mesh with no normals or UVs, the usual one, one with tangents, a cutout, every bit.
fn scene() -> Vec<Vec<Define<'static>>> {
    use GeometryVariant as V;
    [
        0,
        V::NORMAL | V::UV,
        V::NORMAL | V::UV | V::TANGENT,
        V::NORMAL | V::UV | V::CUTOUT,
        V::NORMAL | V::UV | V::VERTEX_COLOR | V::TWO_SIDED,
        V::ALL_BITS,
    ]
    .into_iter()
    .map(|bits| V::new(bits).defines().to_vec())
    .collect()
}

const CASTER_SETS: [&[&str]; 5] = [
    &[],
    &["NORMAL"],
    &["NORMAL", "CUTOUT", "FRAGMENT"],
    &["NORMAL", "ATTRIBUTES", "UV", "TANGENT"],
    &["NORMAL", "CUTOUT", "TURN", "CLAMP", "FADE", "FRAGMENT"],
];
const LOCAL_SETS: [&[&str]; 5] = [
    &[],
    &["NORMAL"],
    &["NORMAL", "CUTOUT", "FRAGMENT"],
    &["NORMAL", "ATTRIBUTES", "UV", "TANGENT"],
    &["NORMAL", "CUTOUT", "TURN", "FADE", "FRAGMENT"],
];

fn names(sets: &[&[&'static str]]) -> Vec<Vec<Define<'static>>> {
    sets.iter()
        .map(|set| set.iter().map(|name| Define::on(name)).collect())
        .collect()
}

/// The lit template reads its normal map in the mesh's own frame where the mesh has tangents and vertex normals, and in
/// the screen derivatives' otherwise (`geometry.wgsl`, `perturb_normal_mesh`): a graph's normal takes the same one.
#[test]
fn a_graphs_normal_map_is_read_in_the_meshs_own_frame_where_it_has_tangents() {
    use GeometryVariant as V;
    let goldens = goldens();
    let mapped: Vec<&Golden> = goldens
        .iter()
        .filter(|golden| golden.code.iter().any(|(slot, wgsl)| slot == "albedoBlock" && wgsl.contains("surface.normal_w = ")))
        .collect();
    let names: Vec<&str> = mapped.iter().map(|golden| golden.name.as_str()).collect();
    assert_eq!(names, ["asset", "decal", "hair", "lit", "skin"]);
    for golden in mapped {
        for template in [&GEOMETRY, &COLOUR] {
            for (bits, mesh) in [
                (V::NORMAL | V::UV, false),
                (V::UV | V::TANGENT, false),
                (V::NORMAL | V::UV | V::TANGENT, true),
                (V::NORMAL | V::UV | V::TANGENT | V::TWO_SIDED, true),
            ] {
                let text = golden.compose(template, &V::new(bits).defines().to_vec(), 0);
                let label = format!("{} in {} {bits:#x}", golden.name, template.name);
                assert_eq!(text.contains("return mycoMeshNormal(n, tangent, across, mapped);"), mesh, "{label}");
                assert_eq!(text.contains("mycoFaceNormal(mycoTangentFrame("), !mesh, "{label}");
                // which face it is, is asked of the derivatives on a two-sided surface alone
                let asks = text.contains("let across = mycoTangentFrame(");
                assert_eq!(asks, mesh && bits & V::TWO_SIDED != 0, "{label}");
            }
        }
    }
}

/// The register's K33: a kind that hands its own tangents hands 0 for a mesh without, which a graph's normal map
/// reads in the derivatives' frame, as the template's own does (`KIND_OWN_TANGENT`). A kind whose draws bind the
/// mesh's stream (a skin's) is a mesh with tangents, and its graph takes the mesh's frame with no such question.
#[test]
fn a_graphs_normal_map_asks_for_a_missing_tangent_of_a_kind_that_hands_its_own_alone() {
    use GeometryVariant as V;
    const BOUND: &str = "fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    return kind_bound(*in);
}
";
    const OWN: &str = "#define KIND_OWN_TANGENT
fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.tangent = vec4f(0.0);
    return kind;
}
";
    let goldens = goldens();
    let lit = goldens.iter().find(|golden| golden.name == "lit").expect("the lit target's golden");
    for template in [&GEOMETRY, &COLOUR] {
        for sides in [0, V::TWO_SIDED] {
            let defines = V::new(V::NORMAL | V::UV | V::TANGENT | sides).defines();
            for (chunk, own) in [(OWN, true), (BOUND, false)] {
                let label = format!("{} own {own} sides {sides:#x}", template.name);
                let text = lit.compose_for(&Hooks::NONE.with(Hook::Vertex, chunk), template, &defines, 0);
                validated(&label, &text);
                let asks = "return select(mycoMeshNormal(n, tangent, across, mapped), mycoFaceNormal(screen * mapped), \
                            dot(tangent.xyz, tangent.xyz) == 0.0);";
                assert_eq!(text.contains(asks), own, "{label}");
                assert_eq!(text.contains("return mycoMeshNormal(n, tangent, across, mapped);"), !own, "{label}");
            }
        }
    }
}

#[test]
fn every_golden_composes_into_the_four_templates_and_validates() {
    let goldens = goldens();
    assert!(goldens.len() >= 12, "a golden a target, and more");
    let templates: [(&Template<'_>, Vec<Vec<Define<'static>>>); 4] = [
        (&GEOMETRY, scene()),
        (&COLOUR, scene()),
        (&CASTER, names(&CASTER_SETS)),
        (&LOCAL_CASTER, names(&LOCAL_SETS)),
    ];
    for golden in &goldens {
        let moves = golden.code.iter().any(|(slot, _)| slot == "vertex.position");
        for (template, variants) in &templates {
            for defines in variants {
                for on in [0, (1u64 << golden.keywords.len()) - 1] {
                    let label = format!("{} in {} {defines:?} with keywords {on:b}", golden.name, template.name);
                    let text = golden.compose(template, defines, on);
                    validated(&label, &text);
                    // the displacement reaches every pass, the shadows' too
                    assert_eq!(text.contains("myco_graph__vertex_position(&vertex);"), moves, "{label}");
                }
            }
        }
        // what the fragment stage reads of the vertex stage, the vertex stage writes
        let own: String = golden.code.iter().map(|(_, wgsl)| wgsl.as_str()).collect();
        for lane in ["own0", "own1"] {
            assert_eq!(own.contains(&format!("surface.{lane}")), own.contains(&format!("vertex.{lane}")), "{}", golden.name);
        }
    }
}

/// A decal's template takes the same code (task K83): every graph, a decal graph or not, is a module of it that
/// validates, with its surface run once, and with no displacement: the box is the projection.
#[test]
fn every_golden_composes_into_the_decals_template_and_validates() {
    let goldens = goldens();
    for golden in &goldens {
        for on in [0, (1u64 << golden.keywords.len()) - 1] {
            let label = format!("{} on a decal with keywords {on:b}", golden.name);
            let text = golden.compose(&DECALS, &decals::DEFINES, on);
            let module = validated(&label, &text);
            for entry in [decals::VERTEX, decals::FRAGMENT] {
                assert!(module.entry_points.iter().any(|point| point.name == entry), "{label}: {entry}");
            }
            assert!(!text.contains("myco_graph__vertex_position"), "{label}");
            assert_eq!(text.matches("myco_graph__albedoBlock(&surface);").count(), 1, "{label}");
        }
    }
}

/// What a decal's template is told beside the surface: a graph's opacities and occlusion, and whether it makes a
/// normal. The surfaces' templates, which have no name for it, are told none of it.
#[test]
fn a_decal_is_told_a_graphs_opacities_its_occlusion_and_its_normal_alone() {
    let goldens = goldens();
    let of = |name: &str| goldens.iter().find(|golden| golden.name == name).expect("a golden");
    let text = of("decal").compose(&DECALS, &decals::DEFINES, 0);
    assert!(text.contains("decal_opacity = clamp(vec3f(mOut_baseColorOpacity, mOut_normalOpacity, mOut_maskOpacity), vec3f(0.0), vec3f(1.0));"));
    assert!(text.contains("surface.occlusion = clamp(mOut_decalAo, 0.0, 1.0);"));
    assert!(text.contains("decal_has_normal = 1.0;"));
    // a graph of a surface is laid over whole, and one with no normal leaves the surface's
    for (name, normal) in [("lit", true), ("unlit", false)] {
        let text = of(name).compose(&DECALS, &decals::DEFINES, 0);
        assert_eq!(text.contains("decal_has_normal = 1.0;"), normal, "{name}");
        assert!(!text.contains("decal_opacity = "), "{name}");
    }
    let text = of("decal").compose(&GEOMETRY, &GeometryVariant::new(GeometryVariant::UV).defines(), 0);
    assert!(!text.contains("decal_opacity") && !text.contains("decal_has_normal"));
}
