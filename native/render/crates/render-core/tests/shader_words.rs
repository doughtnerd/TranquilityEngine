//! A material's shader words in the four record-drawing passes (seam S0g; layout revision 12): a material row names
//! its shader (`Material.shader`), the keywords that are on (`Material.keywords`) and its shading model, the mesh
//! kinds carry them on their records, and the passes' keys hold them, so the row's draws are drawn with the module
//! the frame's composer gives for that shader. On the null device, through `frame::execute_frame_with`, with a kind
//! of the test's that holds one registered shader (`Kind::shaders`), the way the kind that holds the frame's
//! registered shaders will.
//!
//! The device keeps the text it was given for each module and each draw names its pipeline, so a draw's module is
//! read back: a row of shader 0 draws with the modules it drew with before, a row that names the registered shader
//! with modules of its own in the geometry and colour passes (the shader's code in the text, the keyword's branch
//! chosen) and in the three caster passes (the same: the caster templates hold the slots a shadow needs, seam S0h),
//! and a row that names a shader nobody registered is not drawn and its keys are counted failed.

mod gbuffer_host;
mod kinds_host;

use std::collections::HashSet;

use kinds_host::{Scene, CASCADE, COLOUR, GEOMETRY, POINT, SPOT};
use render_abi::tables::shading_model;
use render_core::passes::kinds::{And, BuiltIn, Kind, Kinds, Shaders};
use render_device::{PipelineId, ShaderId};
use render_shader::context::ShadingModel;
use render_shader::fill::Contribution;
use render_shader::frame::{Code, Shader};

/// Frames before the one asserted on: the pipelines are ready.
const WARM: usize = 8;

/// The four passes that draw records, by the label of their draws' device passes (the local maps' twice).
const PASSES: [&str; 5] = [GEOMETRY, COLOUR, CASCADE, SPOT, POINT];

/// The stand-in's id: past the built-in shaders, and no count of what was loaded.
const STAND_IN: u32 = 0x7374_616e;

static CODE: [Code<'static>; 1] = [Code::new(Contribution::new(
    "standIn",
    "fragment.definitions",
    "#ifdef KW_WARM\nconst STAND_IN_TINT: f32 = 2.0;\n#else\nconst STAND_IN_TINT: f32 = 1.0;\n#endif",
    &[],
))];

static SHADERS: [Shader<'static>; 1] = [Shader {
    id: STAND_IN,
    name: "shaders/standIn",
    model: ShadingModel::Default,
    keywords: &["KW_WARM"],
    code: &CODE,
}];

/// The kind that holds what is registered: one shader with one keyword. It draws nothing.
#[derive(Default)]
struct Registered;

impl Kind for Registered {
    const NAME: &'static str = "registered";

    fn shaders(&self) -> Option<Shaders<'_>> {
        Some(Shaders {
            shaders: &SHADERS,
            features: &[],
            plugins: &[],
        })
    }
}

type Table = render_core::kinds![Registered; BuiltIn];

/// What one frame's draws of a pass were drawn with.
#[derive(Default)]
struct Drawn {
    draws: usize,
    pipelines: HashSet<PipelineId>,
    modules: HashSet<ShaderId>,
    texts: HashSet<String>,
}

/// One more frame (the caster moves, so every shadow map it touches is drawn again), and what each of the five
/// device passes drew with.
fn frame_of(scene: &mut Scene, kinds: &mut Table) -> Vec<Drawn> {
    scene.device.inner.take_log();
    scene.frame(kinds);
    let log = scene.device.inner.log();
    PASSES
        .iter()
        .map(|label| {
            let mut drawn = Drawn::default();
            for pass in log.passes.iter().filter(|pass| pass.label == *label) {
                for draw in &pass.draws {
                    let module = scene.device.inner.pipeline(draw.pipeline).expect("a pipeline").shader;
                    drawn.draws += 1;
                    drawn.pipelines.insert(draw.pipeline);
                    drawn.modules.insert(module);
                    drawn.texts.insert(scene.device.module_text(draw.pipeline).to_owned());
                }
            }
            drawn
        })
        .collect()
}

/// Writes the row's shader words in a frame of its own, then draws until the pipelines are ready.
fn with_words(
    scene: &mut Scene,
    kinds: &mut Table,
    row: usize,
    shader: u32,
    keywords: u32,
    model: u8,
) -> Vec<Drawn> {
    scene.begin();
    scene.material_shader(row, shader, [keywords, 0], model);
    scene.end(kinds);
    for _ in 0..WARM {
        scene.frame(kinds);
    }
    frame_of(scene, kinds)
}

/// Whether every line of `plain` is in `text`, in its order: `text` is `plain` with lines added.
fn holds_in_order(text: &str, plain: &str) -> bool {
    let mut lines = text.lines();
    plain.lines().all(|line| lines.any(|other| other == line))
}

/// The pipelines failed since start, as `pipeline_stats` and the diagnostics record report them.
fn failed(scene: &Scene) -> u32 {
    scene.host.core.pipeline.pipelines.stats()[2]
}

#[test]
fn a_material_rows_shader_draws_in_all_four_passes_with_modules_of_its_own() {
    let mut scene = Scene::new();
    let row = scene.shaded();
    let mut kinds: Table = And(Registered, BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }

    // the row with shader 0 (what the row's writer leaves): the built-in `lit`, as every row before revision 12
    let lit = frame_of(&mut scene, &mut kinds);
    for (label, drawn) in PASSES.iter().zip(&lit) {
        assert!(drawn.draws > 0, "{label} drew nothing");
        for text in &drawn.texts {
            assert!(!text.contains("STAND_IN_TINT"), "{label}");
        }
    }
    assert_eq!(failed(&scene), 0);

    // the row names the registered shader, its keyword on: in each pass the row's draws are still drawn, with
    // pipelines of the shader's own key
    let warm = with_words(&mut scene, &mut kinds, row, STAND_IN, 1, shading_model::DEFAULT);
    let mut warm_pipelines = Vec::new();
    for ((label, was), now) in PASSES.iter().zip(&lit).zip(&warm) {
        assert_eq!(now.draws, was.draws, "{label}: the row is drawn as often");
        let new: HashSet<_> = now.pipelines.difference(&was.pipelines).copied().collect();
        assert!(!new.is_empty(), "{label}: the row drew with a `lit` pipeline");
        let modules: Vec<_> = now.modules.difference(&was.modules).collect();
        let texts: Vec<_> = now.texts.difference(&was.texts).collect();
        if *label == GEOMETRY || *label == COLOUR {
            // every other row's draws (a shadow pass may draw the caster that moved alone): the pipelines of before
            assert!(now.pipelines.len() > new.len(), "{label}");
            // the scene templates hold the slot: a module no `lit` draw has, the shader's code in its text after
            // the template's own, with the keyword's branch
            assert_eq!((modules.len(), texts.len()), (1, 1), "{label}");
            let text = texts[0];
            assert!(text.contains("const STAND_IN_TINT: f32 = 2.0;"), "{label}");
            assert!(!text.contains("STAND_IN_TINT: f32 = 1.0"), "{label}");
            assert!(
                was.texts.iter().any(|plain| holds_in_order(text, plain)),
                "{label}: the template's text of the same variant with the slots' contexts and the shader's code"
            );
        } else {
            // the caster templates hold the module-scope slots too (seam S0h): modules of the shader's own, its
            // code in each text beside a `lit` caster's lines
            assert!(!modules.is_empty() && modules.len() == texts.len(), "{label}");
            for text in texts {
                assert!(text.contains("const STAND_IN_TINT: f32 = 2.0;"), "{label}");
                assert!(
                    was.texts.iter().any(|plain| holds_in_order(text, plain)),
                    "{label}: a `lit` caster's text with lines added"
                );
            }
        }
        warm_pipelines.push(new);
    }
    assert_eq!(failed(&scene), 0);

    // the keyword off: another key, so other pipelines again, and the other branch in the scene passes' text
    let cool = with_words(&mut scene, &mut kinds, row, STAND_IN, 0, shading_model::DEFAULT);
    for (at, ((label, was), now)) in PASSES.iter().zip(&lit).zip(&cool).enumerate() {
        assert_eq!(now.draws, was.draws, "{label}");
        let new: HashSet<_> = now.pipelines.difference(&was.pipelines).copied().collect();
        assert!(!new.is_empty(), "{label}");
        assert!(new.is_disjoint(&warm_pipelines[at]), "{label}: a keyword is a key of its own");
        if *label == GEOMETRY || *label == COLOUR {
            let texts: Vec<_> = now.texts.difference(&was.texts).collect();
            assert_eq!(texts.len(), 1, "{label}");
            assert!(texts[0].contains("const STAND_IN_TINT: f32 = 1.0;"), "{label}");
            assert!(!texts[0].contains("STAND_IN_TINT: f32 = 2.0"), "{label}");
        }
    }

    // a shading model the composer has is in the key too: pipelines of its own once more, of `lit`'s modules until
    // a model's code is registered (one text, one module)
    let unlit = with_words(&mut scene, &mut kinds, row, 0, 0, shading_model::UNLIT);
    for ((label, was), now) in PASSES.iter().zip(&lit).zip(&unlit) {
        assert_eq!(now.draws, was.draws, "{label}");
        assert!(now.pipelines.difference(&was.pipelines).count() > 0, "{label}");
        assert_eq!(now.modules, was.modules, "{label}");
    }
    assert_eq!(failed(&scene), 0);

    // a shader nobody registered: no module, in any pass (never the `lit` module that is there already); the row
    // is not drawn and its keys are counted failed
    let none = with_words(&mut scene, &mut kinds, row, STAND_IN + 1, 0, shading_model::DEFAULT);
    for ((label, was), now) in PASSES.iter().zip(&lit).zip(&none) {
        assert!(now.draws < was.draws, "{label}: the row was drawn");
        if *label == GEOMETRY || *label == COLOUR {
            assert!(now.draws > 0, "{label}: the other rows are drawn");
        }
        assert!(now.pipelines.is_subset(&was.pipelines), "{label}");
    }
    assert!(failed(&scene) >= 4, "one key at least in each of the four passes: {}", failed(&scene));

    // the row back at shader 0: `lit`'s pipelines, the ones of before
    let again = with_words(&mut scene, &mut kinds, row, 0, 0, shading_model::DEFAULT);
    for ((label, was), now) in PASSES.iter().zip(&lit).zip(&again) {
        assert_eq!(now.draws, was.draws, "{label}");
        assert_eq!(now.pipelines, was.pipelines, "{label}");
        assert_eq!(now.texts, was.texts, "{label}");
    }
}
