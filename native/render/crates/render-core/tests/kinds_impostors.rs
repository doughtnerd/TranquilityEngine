//! A model's impostor cards in the frame (task D14 part 2 of CM3; `passes/kinds/impostors.rs`), on the null device
//! through the frame's own `execute_frame_with` with the engine's table of kinds: read from the module each draw's
//! pipeline was made of, and from the draws each pass made.
//!
//! - A batch flagged `IMPOSTOR` is drawn in the geometry pass and in the colour pass with the impostor kind's
//!   chunks (the card, the three views, the dithered coverage); the same batch without the flag is drawn as the
//!   mesh it carries.
//! - It casts nothing, in the cascades or in a local map; the same batch without the flag casts.
//!
//! What the chunks compute is `render-shader/tests/kinds_impostors.rs`'; what the host writes is
//! `src/engine/render/core/frame/impostorRows.test.ts`'.

mod gbuffer_host;
mod kinds_host;

use gbuffer_host::common;
use kinds_host::{cube_at, Scene, CASCADE, COLOUR, GEOMETRY, POINT, SPOT};
use render_abi::tables::{batch_flags, drawable_flags, material_flags, material_surface, surface_flags};
use render_abi::{Batch, Drawable};
use render_core::passes::kinds::{BuiltIn, Kinds};

/// Frames before the ones asserted on: the pipelines are ready.
const WARM: usize = 8;

/// The modules of the draws of `label`'s passes in the next `frames` frames.
fn drawn(scene: &mut Scene, kinds: &mut BuiltIn, label: &str, frames: usize) -> Vec<String> {
    let mut out = Vec::new();
    for _ in 0..frames {
        scene.device.inner.take_log();
        scene.frame(kinds);
        let log = scene.device.inner.log();
        for draw in log.passes.iter().filter(|pass| pass.label == label).flat_map(|pass| pass.draws.iter()) {
            out.push(scene.device.module_text(draw.pipeline).to_owned());
        }
    }
    out
}

/// Whether a module was composed with the impostor kind's chunks.
fn of_impostors(text: &str) -> bool {
    text.contains("fn impostor_card(") && text.contains("fn kind_keeps(") && text.contains("impostor_blend")
}

const LABELS: [&str; 5] = [GEOMETRY, COLOUR, CASCADE, SPOT, POINT];

/// The scene, and the scene with one batch more of its first cube (an opaque, casting, double-sided material; the
/// batch instanced and fading as the host makes an impostor's, with `bits` more) and one drawable of it that casts,
/// beside the mover: the draws of each of [`LABELS`] in two frames, before and after.
fn with_batch(bits: u16) -> [(Vec<String>, Vec<String>); 5] {
    let mut scene = Scene::new();
    let mut kinds = BuiltIn::default();
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    let before = LABELS.map(|label| drawn(&mut scene, &mut kinds, label, 2));

    scene.begin();
    let material = scene.host.material(material_surface::OPAQUE, material_flags::CASTS | material_flags::DOUBLE_SIDED);
    scene.host.material_surface_flags(material, surface_flags::CORE_COMPOSES);
    let batch = scene.host.batch(scene.made.first.1, material);
    let log_rows = scene.host.capacities.log_rows;
    let flags = batch_flags::LIVE | batch_flags::THIN | batch_flags::FADE | bits;
    common::write(&mut scene.host.core, Batch::DESC.id, Batch::flags.index(), common::row(batch), flags, 1, log_rows);
    let drawable = scene.host.drawable(batch, cube_at([0.5, 0.0, 0.5], 1.0));
    let casts = drawable_flags::LIVE | drawable_flags::VISIBLE | drawable_flags::CAST_SHADOW;
    let group = common::group("FLAGS");
    common::write(&mut scene.host.core, Drawable::DESC.id, Drawable::flags.index(), common::row(drawable), casts, group, log_rows);
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    let mut at = 0;
    let out = before.map(|before| {
        let now = drawn(&mut scene, &mut kinds, LABELS[at], 2);
        at += 1;
        (before, now)
    });
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
    out
}

#[test]
fn an_impostor_batch_is_drawn_with_the_kinds_chunks_in_both_scene_passes() {
    let flagged = with_batch(batch_flags::IMPOSTOR);
    let plain = with_batch(0);
    for (at, label) in [(0, GEOMETRY), (1, COLOUR)] {
        // the scene has no impostor
        assert!(!flagged[at].0.iter().any(|text| of_impostors(text)), "{label}");
        // one draw more a frame, and it is the card's, with the kind's chunks
        let (before, now) = &flagged[at];
        assert_eq!(now.len(), before.len() + 2, "{label}: the card's one draw a frame");
        assert_eq!(now.iter().filter(|text| of_impostors(text)).count(), 2, "{label}");
        // the same batch without the flag: one draw more a frame, as the mesh it carries
        let (before, now) = &plain[at];
        assert_eq!(now.len(), before.len() + 2, "{label}: the cube's one draw a frame");
        assert!(!now.iter().any(|text| of_impostors(text)), "{label}");
    }
}

#[test]
fn an_impostor_batch_casts_nothing() {
    let flagged = with_batch(batch_flags::IMPOSTOR);
    let plain = with_batch(0);
    for (at, label) in [(2, CASCADE), (3, SPOT), (4, POINT)] {
        let (before, now) = &plain[at];
        assert!(now.len() > before.len(), "{label}: the cube casts ({} draws, {} before)", now.len(), before.len());
        let (before, now) = &flagged[at];
        assert_eq!(now.len(), before.len(), "{label}: the card casts nothing");
        assert!(!now.iter().any(|text| text.contains("impostor_")), "{label}");
    }
}
