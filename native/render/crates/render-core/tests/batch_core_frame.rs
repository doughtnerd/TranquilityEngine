//! The lists under the core's own frame (task C7b's lists half; ADR 0834, layout revision 8): on a frame with
//! `frame_flags::CORE_FRAME`, a pass row of kind 7 (`PASS_KIND_GEOMETRY`, a view's geometry pass) is listed by the
//! view pass's rule, in the walk and in the lists made from last frame's, and the view passes are listed whatever
//! the hybrid switches say. Read as the geometry pass reads them: each pass row's span (`BatchOut::spans`), its rows
//! of table 10 and their entries of the instance streams, held against the rules written the slow way.

mod batch_host;

use batch_host::seeded::{assert_model, Seeded};
use batch_host::{Input, KIND_VIEW};
use render_abi::tables::pass_kind;
use render_core::batch::Writes;
use render_core::{frame_flags, Status};

const ROWS: u32 = 300;
const VIEW_PASSES: usize = 3;
const CORE: u32 = frame_flags::CORE_FRAME;

/// Pass row `pass` becomes a pass of kind `kind`, with its flags, view and layers.
fn set_kind(seeded: &mut Seeded, pass: usize, kind: u8) {
    let spec = &mut seeded.passes[pass];
    spec.kind = kind;
    let spec = *spec;
    seeded
        .host
        .pass(pass, kind, spec.flags, spec.view as u16, spec.layers);
}

/// Pass row `pass`'s span, as the geometry pass reads it, against the rows of table 10 it names: the same rows, back
/// to back, and their instances back to back from the span's first entry. Returns the span's instance count.
fn span_of(seeded: &mut Seeded, pass: usize) -> u32 {
    let span = seeded.host.core.frame.batch.spans()[pass];
    let ranges = seeded.host.ranges();
    let own: Vec<usize> = (0..ranges.len())
        .filter(|&at| ranges[at].pass == pass as u16)
        .collect();
    assert_eq!(own.len() as u32, span.ranges, "pass {pass}'s ranges");
    let mut next = span.first_instance;
    for (i, &at) in own.iter().enumerate() {
        assert_eq!(at as u32, span.first_range + i as u32, "pass {pass}'s rows");
        assert_eq!(ranges[at].first, next, "pass {pass}'s entries");
        next += ranges[at].count;
    }
    assert_eq!(
        next - span.first_instance,
        span.instances,
        "pass {pass}'s instances"
    );
    span.instances
}

#[test]
fn a_core_frame_lists_each_geometry_pass_by_the_view_rule_and_a_hybrid_frame_does_not() {
    let mut seeded = Seeded::new(5, ROWS, 6, VIEW_PASSES);
    for pass in 0..VIEW_PASSES {
        set_kind(&mut seeded, pass, pass_kind::GEOMETRY);
    }

    // the host's first frame is a hybrid one: its geometry passes list nothing, the casters pass lists
    seeded.host.plan();
    for pass in 0..VIEW_PASSES {
        assert_eq!(span_of(&mut seeded, pass), 0, "hybrid frame: pass {pass}");
    }
    assert!(span_of(&mut seeded, VIEW_PASSES) > 0, "the casters pass");

    // the core's frame lists them, by the view rule, with each pass's own flags, view and layers; with the hybrid
    // switches that leave a hybrid frame's views unlisted, too
    for flags in [
        CORE,
        CORE | frame_flags::CASCADES,
        CORE | frame_flags::CASCADES | frame_flags::CASTER_FEED,
        CORE | frame_flags::EXTRACTION,
    ] {
        assert_eq!(seeded.host.begin_with(flags), Status::Ok);
        seeded.new_inputs(0.25);
        seeded.host.plan();
        let compared = assert_model(&mut seeded, &format!("flags {flags:#x}"));
        assert!(compared > ROWS as usize, "{compared} instances compared");
        for pass in 0..VIEW_PASSES {
            assert!(
                span_of(&mut seeded, pass) > 0,
                "flags {flags:#x}: pass {pass}"
            );
        }
    }

    // and the next hybrid frame lists them no more
    seeded.host.begin();
    seeded.host.plan();
    for pass in 0..VIEW_PASSES {
        assert_eq!(span_of(&mut seeded, pass), 0, "hybrid again: pass {pass}");
    }
}

#[test]
fn a_geometry_pass_lists_what_the_view_pass_of_its_view_and_layers_lists_whatever_the_hybrid_switches(
) {
    // pass 0 a view pass of view 0; pass 1 (view 1's in the seeded scene) its geometry pass, with the same view,
    // flags and layers; pass 2 the geometry pass of view 2
    let mut seeded = Seeded::new(17, ROWS, 6, VIEW_PASSES);
    let first = seeded.passes[0];
    seeded.passes[1] = first;
    seeded
        .host
        .pass(1, KIND_VIEW, first.flags, first.view as u16, first.layers);
    set_kind(&mut seeded, 1, pass_kind::GEOMETRY);
    set_kind(&mut seeded, 2, pass_kind::GEOMETRY);
    seeded.host.plan();
    // the cascades' switch alone leaves a hybrid frame's view passes unlisted; not the core's frame's
    for flags in [CORE, CORE | frame_flags::CASCADES] {
        assert_eq!(seeded.host.begin_with(flags), Status::Ok);
        seeded.new_inputs(0.2);
        seeded.host.plan();
        assert_model(&mut seeded, &format!("flags {flags:#x}"));
        let view = seeded.host.pass_lists(0);
        let geometry = seeded.host.pass_lists(1);
        assert!(!view.is_empty(), "flags {flags:#x}: the view pass lists");
        assert_eq!(
            geometry, view,
            "flags {flags:#x}: the geometry pass's ranges and instances"
        );
        assert!(
            span_of(&mut seeded, 2) > 0,
            "flags {flags:#x}: view 2's geometry pass"
        );
    }
}

#[test]
fn a_core_frames_geometry_lists_are_made_from_last_frames_and_a_steady_frame_writes_nothing() {
    let mut seeded = Seeded::new(23, ROWS, 6, VIEW_PASSES);
    for pass in 0..VIEW_PASSES {
        set_kind(&mut seeded, pass, pass_kind::GEOMETRY);
    }
    seeded.host.plan();
    assert_eq!(seeded.host.begin_with(CORE), Status::Ok);
    seeded.host.plan();
    assert_model(&mut seeded, "the first core frame");

    // a camera's frames: a few slots of each view with other inputs, then a few rows moved; the rules are asked
    // about those rows alone, in the passes that read them (a walk asks every row of every pass)
    let passes = VIEW_PASSES as u32 + 1;
    for frame in 0..6usize {
        assert_eq!(seeded.host.begin_with(CORE), Status::Ok);
        let mut asked_rows = 0;
        if frame % 2 == 0 {
            for at in 0..4usize {
                let (view, slot) = (at % VIEW_PASSES, at * 53 + frame);
                let input = Input::at(((at + frame) % 3) as u8).hidden((at % 2) as u8);
                seeded.inputs[view][slot] = input;
                seeded.host.input(view, slot as u32, input);
                // the view's pass, and the casters pass of view 0
                asked_rows += 2;
            }
        } else {
            asked_rows += seeded.move_rows(frame, 61) as u32 * passes;
        }
        seeded.host.plan();
        assert_model(&mut seeded, &format!("core frame {frame}"));
        let writes = seeded.host.core.frame.batch.writes;
        assert!(
            writes.asked > 0 && writes.asked <= asked_rows,
            "core frame {frame}: asked {} rows, at most {asked_rows} were changed",
            writes.asked
        );
        for pass in 0..VIEW_PASSES {
            assert!(
                span_of(&mut seeded, pass) > 0,
                "core frame {frame}: pass {pass}"
            );
        }
    }

    // the frame after the last move, a frame with nothing new (it clears the `changed` flags the last one set),
    // then another: the same lists, nothing written
    for what in [
        "the frame after a move",
        "a core frame with nothing new",
        "a steady core frame",
    ] {
        assert_eq!(seeded.host.begin_with(CORE), Status::Ok);
        seeded.host.plan();
        assert_model(&mut seeded, what);
    }
    assert_eq!(seeded.host.core.frame.batch.writes, Writes::default());
}
