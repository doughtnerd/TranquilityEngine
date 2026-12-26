//! The composer's link (task D2): every module the four record-drawing passes hand the device is one the frame's
//! composer (`render_shader::frame`) gives for the pass's template, on the null device, with a kind of the test
//! host's that adds casters beside the engine's kinds (`kinds_host::Extra`).
//!
//! The device keeps the text it was given for each pipeline; each draw's is compared with what the composer gives
//! for the pass's template, the chunks of one of the frame's kinds and one set of the template's names. The scene
//! passes' text is what it was before the link; the casters' is the composer's (before the link their own resolver
//! wrote it, with an empty line in the place of each line a conditional cut).

mod gbuffer_host;
mod kinds_host;

use std::collections::HashSet;

use kinds_host::{Extra, Scene, CASCADE, COLOUR, GEOMETRY, POINT, SPOT};
use render_core::passes::kinds::{And, BuiltIn, Kinds};
use render_shader::frame::{Request, Shaders, Template, CASTER, LOCAL_CASTER};
use render_shader::geometry::GeometryVariant;
use render_shader::key::ShaderKey;
use render_shader::kind::Hooks;
use render_shader::Define;

/// Frames before the one asserted on: the pipelines are ready.
const WARM: usize = 8;

/// The chunks of every kind of the table, and no chunk.
fn hooks_of<K: Kinds>(kinds: &K) -> Vec<Hooks> {
    let mut out = vec![Hooks::NONE];
    for key in 0..=u8::MAX {
        let hooks = kinds.hooks(key);
        if !hooks.is_empty() && !out.iter().any(|other| other.hash() == hooks.hash()) {
            out.push(hooks);
        }
    }
    out
}

fn compose(template: &Template<'_>, defines: &[Define<'_>], hooks: &Hooks) -> String {
    Shaders::BUILTIN
        .compose(&Request {
            template,
            defines,
            hooks,
            key: &ShaderKey::new(0),
        })
        .unwrap_or_else(|e| panic!("{}: {e}", template.name))
        .into_text()
}

/// Every module the composer gives for a caster template: each set of its names, each kind's chunks.
fn caster_modules(template: &Template<'_>, names: &[&str], hooks: &[Hooks]) -> HashSet<String> {
    let mut out = HashSet::new();
    for hooks in hooks {
        for set in 0..1u32 << names.len() {
            let defines: Vec<Define<'_>> = names
                .iter()
                .enumerate()
                .filter(|(at, _)| set & (1 << at) != 0)
                .map(|(_, name)| Define::on(name))
                .collect();
            out.insert(compose(template, &defines, hooks));
        }
    }
    out
}

#[test]
fn every_module_of_the_four_passes_is_the_composers() {
    let mut scene = Scene::new();
    let mut kinds: render_core::kinds![Extra; BuiltIn] = And(
        Extra {
            made: scene.made,
            ..Extra::default()
        },
        BuiltIn::default(),
    );
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    scene.device.inner.take_log();
    scene.frame(&mut kinds);
    let log = scene.device.inner.log();
    let hooks = hooks_of(&kinds);

    // the casters: the cascades', then the local maps' in a spot and a point row
    let cascade = caster_modules(
        &CASTER,
        &["NORMAL", "CUTOUT", "CLAMP", "FADE", "TURN", "FRAGMENT"],
        &hooks,
    );
    let local = caster_modules(
        &LOCAL_CASTER,
        &["NORMAL", "CUTOUT", "FADE", "TURN", "POINT", "OVER", "FRAGMENT"],
        &hooks,
    );
    for (label, modules) in [(CASCADE, &cascade), (SPOT, &local), (POINT, &local)] {
        let mut draws = 0;
        for pass in log.passes.iter().filter(|pass| pass.label == label) {
            for draw in &pass.draws {
                let text = scene.device.module_text(draw.pipeline);
                assert!(
                    modules.contains(text),
                    "{label}: a module the composer does not give:\n{text}"
                );
                draws += 1;
            }
        }
        assert!(draws > 0, "{label} drew nothing");
    }

    // the scene passes: the template's variant the key's number repeats, with one of the kinds' chunks
    for (label, template) in [
        (GEOMETRY, &render_shader::frame::GEOMETRY),
        (COLOUR, &render_shader::frame::COLOUR),
    ] {
        let mut draws = 0;
        for pass in log.passes.iter().filter(|pass| pass.label == label) {
            for draw in &pass.draws {
                let text = scene.device.module_text(draw.pipeline);
                let key = scene
                    .host
                    .core
                    .pipeline
                    .pipelines
                    .key_of(draw.pipeline)
                    .expect("a key");
                let low = (render_core::pipeline::keys::local(key) & 0x3ff) as u16;
                let found = [low, low | GeometryVariant::FADE].iter().any(|&bits| {
                    let variant = GeometryVariant::new(bits);
                    hooks
                        .iter()
                        .any(|hooks| compose(template, &variant.defines(), hooks) == text)
                });
                assert!(found, "{label}: a module the composer does not give");
                draws += 1;
            }
        }
        assert!(draws > 0, "{label} drew nothing");
    }
}
