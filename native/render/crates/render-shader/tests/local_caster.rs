//! Tasks C7a and D9s: the local lights' caster shader (`native/render/shaders/local_caster.wgsl`), as the composer reads
//! it and as naga validates it, in every variant the local shadow pass asks for: every map holds its casters' projected
//! depth and nothing else, whether a spot light's or a point light's face.

use naga::valid::{Capabilities, ValidationFlags, Validator};
use render_shader::{compose, Define, NoIncludes};

fn source() -> String {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../shaders/local_caster.wgsl"
    );
    std::fs::read_to_string(path).expect("native/render/shaders/local_caster.wgsl")
}

/// The names the pass defines for each variant (`passes/shadows/caster.rs` `defines`): FRAGMENT with CUTOUT or FADE.
const NAMES: [&str; 5] = ["NORMAL", "CUTOUT", "FADE", "TURN", "HASHED"];

fn variants() -> Vec<Vec<&'static str>> {
    (0..(1u32 << NAMES.len()))
        .map(|mask| {
            let mut names: Vec<&str> = NAMES
                .iter()
                .enumerate()
                .filter(|(at, _)| mask & (1 << at) != 0)
                .map(|(_, name)| *name)
                .collect();
            if names.contains(&"CUTOUT") || names.contains(&"FADE") {
                names.push("FRAGMENT");
            }
            names
        })
        .collect()
}

#[test]
fn every_variant_composes_and_naga_validates_it_and_writes_the_projected_depth_alone() {
    for names in variants() {
        let defines: Vec<Define<'_>> = names.iter().map(|name| Define::on(name)).collect();
        let composed = compose("local_caster", &source(), &defines, &NoIncludes)
            .unwrap_or_else(|e| panic!("{names:?}: {e}"));
        let text = composed.text();
        let module = naga::front::wgsl::parse_str(text)
            .unwrap_or_else(|e| panic!("{names:?}: {}", e.emit_to_string(text)));
        Validator::new(ValidationFlags::all(), Capabilities::all())
            .validate(&module)
            .unwrap_or_else(|e| panic!("{names:?}: {e:?}"));
        // a fragment stage only to discard, which gives nothing back: no colour, no depth of its own
        let fragments: Vec<_> = module
            .entry_points
            .iter()
            .filter(|entry| entry.stage == naga::ShaderStage::Fragment)
            .collect();
        assert_eq!(fragments.len(), usize::from(names.contains(&"FRAGMENT")), "{names:?}");
        assert!(fragments.iter().all(|entry| entry.function.result.is_none()), "{names:?}");
        // and no layer of a map is read: a mover's nearer depth is the depth test's
        assert!(
            !text.contains("textureLoad") && !text.contains("texture_depth"),
            "{names:?}"
        );
    }
}
