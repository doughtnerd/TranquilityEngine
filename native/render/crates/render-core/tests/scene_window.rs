//! The write window (ruling R55): `frame_open` opens it at the host's first write after a `plan`, which may come
//! before `frame_begin`; it runs once a plan; `frame_begin` opens it only when nothing did; and a reserve that grows a
//! table keeps what the window wrote.

mod common;

use common::*;
use render_abi::{drawable_flags, Drawable};
use render_core::scene::handles::handle;
use render_core::{frame, scene, Capacities, Status};

const LOG_ROWS: u32 = 16;

fn capacities(drawables: u32, log_rows: u32) -> Capacities {
    Capacities {
        drawables,
        log_rows,
        ..Capacities::default()
    }
}

/// A frame of the old order: `frame_begin`, `body`, `plan`.
fn frame_with(
    core: &mut render_core::Core,
    c: &Capacities,
    number: u32,
    body: impl FnOnce(&mut render_core::Core),
) {
    assert_eq!(begin(core, c, number), Status::Ok);
    body(core);
    frame::plan(core);
}

/// A drawable made and written whole: its world matrix (every entry `value`) and its flags.
fn create(core: &mut render_core::Core, value: f32) -> u32 {
    let made = scene::try_alloc(&mut core.scene, DRAWABLE);
    assert_ne!(made, 0);
    write_world(core, made, value, LOG_ROWS);
    write_flags(core, made);
    made
}

fn write_flags(core: &mut render_core::Core, handle: u32) {
    write(
        core,
        DRAWABLE,
        Drawable::flags.index(),
        row(handle),
        drawable_flags::LIVE,
        group("FLAGS"),
        LOG_ROWS,
    );
}

#[test]
fn a_move_written_before_a_frame_begin_that_grows_the_table_and_the_log_is_read_with_the_frame_before_as_prev_world(
) {
    let mut core = core();
    let small = capacities(8, LOG_ROWS);
    let (mut moving, mut still) = (0, 0);
    frame_with(&mut core, &small, 1, |core| {
        moving = create(core, 1.0);
        still = create(core, 9.0);
    });

    // frame 2 opens at its first write, before `frame_begin`
    frame::frame_open(&mut core);
    // the copy of R36 is made at the open: the world the last plan read
    assert_eq!(prev_world(&mut core, moving), matrix(1.0));
    write_world(&mut core, moving, 2.0, LOG_ROWS);
    write_flags(&mut core, moving);
    assert_eq!(logged(&mut core, DRAWABLE), 1);
    let before = scene::column_ptr(&mut core.scene, DRAWABLE, 0);
    let log_before = scene::log_ptr(&mut core.scene, DRAWABLE);

    // a frame that grows the drawable table and the log: both move, with what the window wrote
    let large = capacities(64, 4 * LOG_ROWS);
    assert_eq!(begin(&mut core, &large, 2), Status::Ok);
    assert_eq!(scene::capacity(&core.scene, DRAWABLE), 64);
    assert_ne!(scene::column_ptr(&mut core.scene, DRAWABLE, 0), before);
    assert_ne!(scene::log_ptr(&mut core.scene, DRAWABLE), log_before);
    assert_eq!(logged(&mut core, DRAWABLE), 1);
    assert_eq!(world(&mut core, moving), matrix(2.0));
    // `frame_begin` did not open the window again: no second copy over the window's write
    assert_eq!(prev_world(&mut core, moving), matrix(1.0));
    assert_eq!(
        read::<u8>(&mut core, DRAWABLE, 0, row(moving)),
        group("TRANSFORM") | group("FLAGS")
    );

    frame::plan(&mut core);
    assert_eq!(
        written(&core, DRAWABLE),
        [(row(moving) as u32, group("TRANSFORM") | group("FLAGS"))]
    );
    assert_eq!(prev_world(&mut core, moving), matrix(1.0));
    assert_eq!(world(&mut core, moving), matrix(2.0));
    assert_eq!(world(&mut core, still), matrix(9.0));
    assert_eq!(diagnostics(&mut core).log_overflows, 0);
}

#[test]
fn a_log_the_window_wrote_past_stays_an_overflow_when_frame_begin_makes_it_longer() {
    let mut core = core();
    let small = capacities(64, LOG_ROWS);
    let mut made = Vec::new();
    frame_with(&mut core, &small, 1, |core| {
        for i in 0..24 {
            made.push(create(core, i as f32));
        }
    });
    // the first frame wrote 24 rows in a log of 16: one overflow already
    assert_eq!(diagnostics(&mut core).log_overflows, 1);

    // the window writes more rows than the log it knows of holds: the writer counts the rest
    frame::frame_open(&mut core);
    for &handle in &made[..20] {
        write_world(&mut core, handle, 5.0, LOG_ROWS);
    }
    assert_eq!(logged(&mut core, DRAWABLE), 20);
    // a frame whose log holds them all: the rows the writer skipped were never in the log, so it is read whole
    assert_eq!(
        begin(&mut core, &capacities(64, 4 * LOG_ROWS), 2),
        Status::Ok
    );
    frame::plan(&mut core);
    assert!(core.frame.scene.written(DRAWABLE).whole);
    assert_eq!(written(&core, DRAWABLE).len(), 24);
    assert_eq!(diagnostics(&mut core).log_overflows, 2);

    // and the longer log is the host's from that frame on
    frame::frame_open(&mut core);
    for &handle in &made[..20] {
        write_world(&mut core, handle, 6.0, 4 * LOG_ROWS);
    }
    assert_eq!(
        begin(&mut core, &capacities(64, 4 * LOG_ROWS), 3),
        Status::Ok
    );
    frame::plan(&mut core);
    assert!(!core.frame.scene.written(DRAWABLE).whole);
    assert_eq!(written(&core, DRAWABLE).len(), 20);
    assert_eq!(diagnostics(&mut core).log_overflows, 2);
}

#[test]
fn the_window_opens_once_a_plan() {
    let mut core = core();
    let c = capacities(8, LOG_ROWS);
    let (mut moving, mut leaving) = (0, 0);
    frame_with(&mut core, &c, 1, |core| {
        moving = create(core, 1.0);
        leaving = create(core, 5.0);
    });
    frame_with(&mut core, &c, 2, |core| {
        write_world(core, moving, 2.0, LOG_ROWS);
        scene::free(&mut core.scene, DRAWABLE, leaving);
    });

    frame::frame_open(&mut core);
    assert_eq!(prev_world(&mut core, moving), matrix(2.0));
    // the row the last plan freed is back in the supply
    let reused = scene::try_alloc(&mut core.scene, DRAWABLE);
    assert_eq!(reused, handle(row(leaving) as u32, 1));
    write_world(&mut core, moving, 3.0, LOG_ROWS);

    // a second open, and then `frame_begin`: no second copy, and the supply is as it was
    frame::frame_open(&mut core);
    assert_eq!(prev_world(&mut core, moving), matrix(2.0));
    assert_eq!(begin(&mut core, &c, 3), Status::Ok);
    assert_eq!(prev_world(&mut core, moving), matrix(2.0));
    assert_eq!(scene::try_alloc(&mut core.scene, DRAWABLE), handle(3, 0));

    frame::plan(&mut core);
    assert_eq!(prev_world(&mut core, moving), matrix(2.0));
    assert_eq!(world(&mut core, moving), matrix(3.0));

    // the next plan's window opens again
    frame::frame_open(&mut core);
    assert_eq!(prev_world(&mut core, moving), matrix(3.0));
}

#[test]
fn a_frame_the_host_skips_leaves_prev_world_the_last_planned_and_its_writes_are_read_by_the_next() {
    let mut core = core();
    let c = capacities(8, LOG_ROWS);
    let (mut moving, mut other) = (0, 0);
    frame_with(&mut core, &c, 1, |core| {
        moving = create(core, 1.0);
        other = create(core, 7.0);
    });
    frame_with(&mut core, &c, 2, |core| {
        write_world(core, moving, 2.0, LOG_ROWS)
    });

    // frame 3: the window opens at a write, and the host runs no core frame (no `frame_begin`, no `plan`)
    frame::frame_open(&mut core);
    write_world(&mut core, moving, 3.0, LOG_ROWS);
    write_world(&mut core, other, 8.0, LOG_ROWS);

    // frame 4: the window is still open; another write, then a frame
    frame::frame_open(&mut core);
    assert_eq!(prev_world(&mut core, moving), matrix(2.0));
    write_world(&mut core, moving, 4.0, LOG_ROWS);
    assert_eq!(begin(&mut core, &c, 4), Status::Ok);
    frame::plan(&mut core);
    // `prev_world` is the world of the last frame the core planned, not the skipped frame's
    assert_eq!(prev_world(&mut core, moving), matrix(2.0));
    assert_eq!(world(&mut core, moving), matrix(4.0));
    // the skipped frame's writes are read
    let transform = group("TRANSFORM");
    let mut got = written(&core, DRAWABLE);
    got.sort();
    let mut want = vec![
        (row(moving) as u32, transform),
        (row(other) as u32, transform),
    ];
    want.sort();
    assert_eq!(got, want);
    assert_eq!(world(&mut core, other), matrix(8.0));
}

#[test]
fn a_row_freed_by_a_plan_is_reused_from_the_next_open_and_never_in_the_frame_it_was_freed() {
    let mut core = core();
    // two objects and a third row's room: a row never used is there to tell from a reused one
    let c = capacities(4, LOG_ROWS);
    let (mut kept, mut leaving) = (0, 0);
    frame_with(&mut core, &c, 1, |core| {
        kept = create(core, 1.0);
        leaving = create(core, 2.0);
    });

    frame::frame_open(&mut core);
    scene::free(&mut core.scene, DRAWABLE, leaving);
    // R41: not in the frame it was freed
    assert_eq!(scene::try_alloc(&mut core.scene, DRAWABLE), handle(3, 0));
    assert_eq!(begin(&mut core, &c, 2), Status::Ok);
    assert_eq!(scene::try_alloc(&mut core.scene, DRAWABLE), 0);
    frame::plan(&mut core);
    // nor after its plan, until the window opens
    assert_eq!(scene::try_alloc(&mut core.scene, DRAWABLE), 0);

    // the next open, before `frame_begin`: the row is in the supply, one generation on
    frame::frame_open(&mut core);
    assert_eq!(
        scene::try_alloc(&mut core.scene, DRAWABLE),
        handle(row(leaving) as u32, 1)
    );
    assert_eq!(begin(&mut core, &c, 3), Status::Ok);
    frame::plan(&mut core);
    assert_eq!(world(&mut core, kept), matrix(1.0));
}

#[test]
fn a_row_written_and_freed_in_one_window_is_not_read_as_written_and_starts_clean() {
    let mut core = core();
    let c = capacities(4, LOG_ROWS);
    let mut gone = 0;
    frame_with(&mut core, &c, 1, |core| gone = create(core, 1.0));

    // the window: a live row moves, then is freed (nothing takes its move back); a fresh row is written and freed
    frame::frame_open(&mut core);
    write_world(&mut core, gone, 2.0, LOG_ROWS);
    write_flags(&mut core, gone);
    scene::free(&mut core.scene, DRAWABLE, gone);
    let fresh = scene::try_alloc(&mut core.scene, DRAWABLE);
    write_world(&mut core, fresh, 3.0, LOG_ROWS);
    scene::free(&mut core.scene, DRAWABLE, fresh);
    assert_eq!(logged(&mut core, DRAWABLE), 2);
    assert_eq!(begin(&mut core, &c, 2), Status::Ok);
    frame::plan(&mut core);

    // neither is live, nor read as written; both are among the freed
    assert_eq!(written(&core, DRAWABLE), []);
    // SAFETY: read inside the frame whose plan published it.
    let mut freed = unsafe { core.frame.scene.written(DRAWABLE).freed() }.to_vec();
    freed.sort();
    assert_eq!(freed, [row(gone) as u32, row(fresh) as u32]);
    assert_eq!(diagnostics(&mut core).rows_live[DRAWABLE as usize], 0);
    assert_eq!(logged(&mut core, DRAWABLE), 0);

    // reused, each row starts clean: no matrix, no flags, no dirty group, and its first write makes it live
    frame::frame_open(&mut core);
    for _ in 0..2 {
        let again = scene::try_alloc(&mut core.scene, DRAWABLE);
        assert!(again == handle(row(gone) as u32, 1) || again == handle(row(fresh) as u32, 1));
        let at = row(again);
        assert_eq!(read::<u8>(&mut core, DRAWABLE, 0, at), 0);
        assert_eq!(world(&mut core, again), matrix(0.0));
        assert_eq!(prev_world(&mut core, again), matrix(0.0));
        assert_eq!(
            read::<u16>(&mut core, DRAWABLE, Drawable::flags.index(), at),
            0
        );
        write_world(&mut core, again, 4.0, LOG_ROWS);
    }
    assert_eq!(begin(&mut core, &c, 3), Status::Ok);
    frame::plan(&mut core);
    assert_eq!(written(&core, DRAWABLE).len(), 2);
    assert_eq!(diagnostics(&mut core).rows_live[DRAWABLE as usize], 2);
}

#[test]
fn a_host_that_never_calls_frame_open_sees_the_order_it_had() {
    let mut core = core();
    let c = capacities(8, LOG_ROWS);
    let mut moving = 0;
    frame_with(&mut core, &c, 1, |core| moving = create(core, 1.0));
    frame_with(&mut core, &c, 2, |core| {
        write_world(core, moving, 2.0, LOG_ROWS)
    });
    // `frame_begin` opens the window: the copy is made there
    assert_eq!(prev_world(&mut core, moving), matrix(1.0));
    assert_eq!(begin(&mut core, &c, 3), Status::Ok);
    assert_eq!(prev_world(&mut core, moving), matrix(2.0));
    frame::plan(&mut core);
}
