//! Task D6's goldens (milestone CM3): the slot code the host's shader-graph compiler gives for a graph of every target
//! (`src/engine/render/core/frame/graphPlacement/*.wgsl`, written and held by `graphPlacement.test.ts` beside it),
//! registered as a material's shader and composed into the frame's four templates over a spread of their variants,
//! with none and all of its keywords. Naga validates every text: a golden is code that draws, not only text that has
//! not changed.

mod common;

use std::fs;
use std::path::PathBuf;

use render_shader::context::ShadingModel;
use render_shader::fill::Contribution;
use render_shader::frame::{
    Code, Request, Shader, Shaders, Template, CASTER, COLOUR, GEOMETRY, LOCAL_CASTER, WORD_KEYWORDS,
};
use render_shader::geometry::GeometryVariant;
use render_shader::key::ShaderKey;
use render_shader::kind::Hooks;
use render_shader::Define;

use common::validated;

/// A golden as its file gives it.
struct Golden {
    name: String,
    model: ShadingModel,
    keywords: Vec<String>,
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
                code: Vec::new(),
            };
            for line in text.lines() {
                if let Some(head) = line.strip_prefix("//@@ ") {
                    let (what, rest) = head.split_once(' ').unwrap_or((head, ""));
                    match what {
                        "model" => golden.model = model(rest),
                        "keywords" => golden.keywords = rest.split_whitespace().map(String::from).collect(),
                        "slot" => golden.code.push((rest.into(), String::new())),
                        "values" | "refused" => {}
                        _ => panic!("{}: an unknown line {line}", golden.name),
                    }
                } else {
                    let (_, wgsl) = golden.code.last_mut().expect("a slot before its text");
                    wgsl.push_str(line);
                    wgsl.push('\n');
                }
            }
            golden
        })
        .collect()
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

/// The scene variants: a mesh with no normals or UVs, the usual one, a cutout, every bit.
fn scene() -> Vec<Vec<Define<'static>>> {
    use GeometryVariant as V;
    [
        0,
        V::NORMAL | V::UV,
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
    &["NORMAL", "CUTOUT", "TURN", "FADE", "POINT", "OVER", "FRAGMENT"],
];

fn names(sets: &[&[&'static str]]) -> Vec<Vec<Define<'static>>> {
    sets.iter()
        .map(|set| set.iter().map(|name| Define::on(name)).collect())
        .collect()
}

#[test]
fn every_golden_composes_into_the_four_templates_and_validates() {
    const ID: u32 = 0x6d79_636f;
    let goldens = goldens();
    assert!(goldens.len() >= 12, "a golden a target, and more");
    let templates: [(&Template<'_>, Vec<Vec<Define<'static>>>); 4] = [
        (&GEOMETRY, scene()),
        (&COLOUR, scene()),
        (&CASTER, names(&CASTER_SETS)),
        (&LOCAL_CASTER, names(&LOCAL_SETS)),
    ];
    for golden in &goldens {
        let keywords: Vec<&str> = golden.keywords.iter().map(String::as_str).collect();
        let code: Vec<Code<'_>> = golden
            .code
            .iter()
            .map(|(slot, wgsl)| Code::new(Contribution::new("graph", slot, wgsl, &[])))
            .collect();
        let registered = [Shader {
            id: ID,
            name: &golden.name,
            model: golden.model,
            keywords: &keywords,
            code: &code,
        }];
        let shaders = Shaders {
            shaders: &registered,
            features: &[],
            plugins: &[],
        };
        let moves = golden.code.iter().any(|(slot, _)| slot == "vertex.position");
        for (template, variants) in &templates {
            for defines in variants {
                for on in [0, (1u64 << keywords.len()) - 1] {
                    let mut key = ShaderKey::new(ID);
                    key.features[WORD_KEYWORDS] = on;
                    let label = format!("{} in {} {defines:?} with keywords {on:b}", golden.name, template.name);
                    let text = shaders
                        .compose(&Request {
                            template,
                            defines,
                            hooks: &Hooks::NONE,
                            key: &key,
                        })
                        .unwrap_or_else(|e| panic!("{label}: {e}"))
                        .into_text();
                    validated(&label, &text);
                    // the displacement reaches every pass, the shadows' too
                    assert_eq!(text.contains("graph__vertex_position(&vertex);"), moves, "{label}");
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
