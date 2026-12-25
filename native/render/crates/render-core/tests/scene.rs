//! The scene store through the interface a host uses: `frame_begin` and `plan` of `render_core::frame`, and the
//! scene's public functions behind the `table_*`, `scene_reserve` and `log_ptr` exports. Rows are written the way the
//! TypeScript writer writes them (`common`): in place, with the dirty byte and the log (ruling R40).
//!
//! Handles (R6, R41), the log (R40), `prev_world` across frames (R36), and every table's memory and capacity (R38,
//! R44). What a refused `frame_begin` leaves is in `scene_refused.rs`, and what allocates in `scene_allocations.rs`:
//! each needs its own allocator.

mod common;

use common::*;
use render_abi::{drawable_flags, Drawable, PassRange, FAMILY};
use render_core::scene::handles::{generation_of, handle, index_of, LAST_GENERATION};
use render_core::{frame, frame_flags, plan_flags, scene, Capacities, Core, Status};

const LOG_ROWS: u32 = 64;

/// Capacities for `drawables` drawable rows (row 0 included) and the test's log.
fn drawables(rows: u32) -> Capacities {
    Capacities {
        drawables: rows,
        log_rows: LOG_ROWS,
        ..Capacities::default()
    }
}

/// A drawable as a writer creates it: a handle, then `world` and the live flag written.
fn create(core: &mut Core, value: f32) -> u32 {
    let handle = scene::try_alloc(&mut core.scene, DRAWABLE);
    assert_ne!(handle, 0, "no row left");
    write_world(core, handle, value, LOG_ROWS);
    write(
        core,
        DRAWABLE,
        Drawable::flags.index(),
        row(handle),
        drawable_flags::LIVE,
        group("FLAGS"),
        LOG_ROWS,
    );
    handle
}

/// One whole frame: `frame_begin`, `body` as the host's writes, `plan`.
fn frame(core: &mut Core, capacities: &Capacities, number: u32, body: impl FnOnce(&mut Core)) {
    assert_eq!(begin(core, capacities, number), Status::Ok);
    body(core);
    frame::plan(core);
}

// --- Handles ---------------------------------------------------------------------------------------------------------

#[test]
fn a_handle_is_a_row_and_a_generation_and_row_zero_is_never_handed_out() {
    let mut core = core();
    // nothing is reserved before the first frame: a create is refused, and counted
    assert_eq!(scene::try_alloc(&mut core.scene, DRAWABLE), 0);
    assert_eq!(diagnostics(&mut core).create_refused, 1);

    assert_eq!(begin(&mut core, &drawables(4), 1), Status::Ok);
    let handles: Vec<u32> = (0..3)
        .map(|_| scene::try_alloc(&mut core.scene, DRAWABLE))
        .collect();
    // a table of 4 rows holds 3 objects: rows 1 to 3, each at generation 0
    assert_eq!(handles, [1, 2, 3]);
    assert!(handles
        .iter()
        .all(|&h| generation_of(h) == 0 && index_of(h) == h));
    assert_eq!(handle(3, 5), (5 << 22) | 3);
    assert_eq!(
        (index_of(handle(3, 5)), generation_of(handle(3, 5))),
        (3, 5)
    );

    // the reserved rows are used up: the next create is refused, without growing anything
    let capacity = scene::capacity(&core.scene, DRAWABLE);
    assert_eq!(scene::try_alloc(&mut core.scene, DRAWABLE), 0);
    assert_eq!(scene::capacity(&core.scene, DRAWABLE), capacity);
    assert_eq!(diagnostics(&mut core).create_refused, 2);

    // a table without handles hands none out
    assert_eq!(scene::try_alloc(&mut core.scene, 7), 0);
    assert_eq!(scene::try_alloc(&mut core.scene, 0), 0);
    assert_eq!(scene::try_alloc(&mut core.scene, 99), 0);
}

#[test]
fn a_pool_refill_hands_out_what_is_reserved_and_no_more() {
    let mut core = core();
    assert_eq!(begin(&mut core, &drawables(6), 1), Status::Ok);
    let mut pool = [0u32; 8];
    // 5 rows can be handed out; the refill says how many it wrote and leaves the rest of the pool alone
    assert_eq!(scene::alloc_batch(&mut core.scene, DRAWABLE, &mut pool), 5);
    assert_eq!(pool, [1, 2, 3, 4, 5, 0, 0, 0]);
    assert_eq!(scene::alloc_batch(&mut core.scene, DRAWABLE, &mut pool), 0);
    // a short refill is not a refused create
    assert_eq!(diagnostics(&mut core).create_refused, 0);
    // handles waiting in a pool are not live rows
    frame::plan(&mut core);
    assert_eq!(diagnostics(&mut core).rows_live[DRAWABLE as usize], 0);
}

#[test]
fn freed_rows_are_handed_out_again_first_in_first_out_and_before_unused_rows() {
    let mut core = core();
    let capacities = drawables(8);
    let mut made = Vec::new();
    frame(&mut core, &capacities, 1, |core| {
        made = (0..4).map(|i| create(core, i as f32)).collect();
    });
    assert_eq!(diagnostics(&mut core).rows_live[DRAWABLE as usize], 4);

    // rows 3, then 1, then 4 are freed
    frame(&mut core, &capacities, 2, |core| {
        for at in [2, 0, 3] {
            scene::free(&mut core.scene, DRAWABLE, made[at]);
        }
    });
    assert_eq!(diagnostics(&mut core).rows_live[DRAWABLE as usize], 1);

    assert_eq!(begin(&mut core, &capacities, 3), Status::Ok);
    let again: Vec<u32> = (0..5)
        .map(|_| scene::try_alloc(&mut core.scene, DRAWABLE))
        .collect();
    // in the order they were freed, each one generation on; only then the rows never used (5 and 6)
    assert_eq!(
        again,
        [
            handle(3, 1),
            handle(1, 1),
            handle(4, 1),
            handle(5, 0),
            handle(6, 0)
        ]
    );
}

#[test]
fn a_free_takes_effect_at_plan_and_the_row_returns_to_the_supply_at_the_next_frame_begin() {
    let mut core = core();
    // one object fits
    let capacities = drawables(2);
    let mut first = 0;
    frame(&mut core, &capacities, 1, |core| first = create(core, 1.0));

    assert_eq!(begin(&mut core, &capacities, 2), Status::Ok);
    scene::free(&mut core.scene, DRAWABLE, first);
    // R41: until `plan` the row is as it was: still live, still at its generation, still written
    assert_eq!(
        read::<u16>(&mut core, DRAWABLE, Drawable::flags.index(), 1),
        drawable_flags::LIVE
    );
    assert_eq!(read::<u16>(&mut core, DRAWABLE, 1, 1), 0);
    assert_eq!(world(&mut core, first), matrix(1.0));
    // and a handle allocated in the same frame does not get the row
    assert_eq!(scene::try_alloc(&mut core.scene, DRAWABLE), 0);

    frame::plan(&mut core);
    // `plan` applied it: the generation is bumped, which is what makes the old handle stale, and `live` is cleared
    assert_eq!(read::<u16>(&mut core, DRAWABLE, 1, 1), 1);
    assert_eq!(
        read::<u16>(&mut core, DRAWABLE, Drawable::flags.index(), 1),
        0
    );
    assert_eq!(world(&mut core, first), matrix(0.0));
    assert_eq!(diagnostics(&mut core).rows_live[DRAWABLE as usize], 0);
    // the frame's stages are told which rows went
    // SAFETY: read inside the frame whose plan published it.
    assert_eq!(unsafe { core.frame.scene.written(DRAWABLE).freed() }, [1]);
    // still not in the supply: that is the next `frame_begin`'s
    assert_eq!(scene::try_alloc(&mut core.scene, DRAWABLE), 0);

    assert_eq!(begin(&mut core, &capacities, 3), Status::Ok);
    assert_eq!(scene::try_alloc(&mut core.scene, DRAWABLE), handle(1, 1));
}

#[test]
fn a_stale_handle_frees_nothing_and_is_counted() {
    let mut core = core();
    let capacities = drawables(4);
    let mut old = 0;
    frame(&mut core, &capacities, 1, |core| old = create(core, 1.0));
    frame(&mut core, &capacities, 2, |core| {
        scene::free(&mut core.scene, DRAWABLE, old);
        // freed twice in a frame: the second is not queued
        scene::free(&mut core.scene, DRAWABLE, old);
    });
    assert_eq!(diagnostics(&mut core).stale_writes, 1);

    // the row is handed out again, one generation on
    assert_eq!(begin(&mut core, &capacities, 3), Status::Ok);
    let new = scene::try_alloc(&mut core.scene, DRAWABLE);
    assert_eq!((row(new), generation_of(new)), (row(old), 1));
    write_world(&mut core, new, 7.0, LOG_ROWS);
    // a free through the old handle does not free the new object
    scene::free(&mut core.scene, DRAWABLE, old);
    // nor does the null handle, a row the table does not have, or a table without handles
    scene::free(&mut core.scene, DRAWABLE, 0);
    scene::free(&mut core.scene, DRAWABLE, 4000);
    scene::free(&mut core.scene, 7, new);
    frame::plan(&mut core);
    assert_eq!(world(&mut core, new), matrix(7.0));
    assert_eq!(diagnostics(&mut core).rows_live[DRAWABLE as usize], 1);
    assert_eq!(diagnostics(&mut core).stale_writes, 4);

    // the writes the host's writer skipped are counted with them
    scene::stale(&mut core.scene, DRAWABLE, 3);
    scene::stale(&mut core.scene, 7, 100);
    assert_eq!(diagnostics(&mut core).stale_writes, 7);
}

#[test]
fn a_row_is_retired_when_its_generation_reaches_the_last() {
    let mut core = core();
    // one object fits, so every create takes the same row
    let capacities = drawables(2);
    for generation in 0..LAST_GENERATION {
        assert_eq!(
            begin(&mut core, &capacities, u32::from(generation)),
            Status::Ok
        );
        let handle = scene::try_alloc(&mut core.scene, DRAWABLE);
        assert_eq!((row(handle), generation_of(handle)), (1, generation));
        scene::free(&mut core.scene, DRAWABLE, handle);
        frame::plan(&mut core);
    }
    // its generation is now 1,023: the row is never handed out again, though the table has no other
    assert_eq!(read::<u16>(&mut core, DRAWABLE, 1, 1), LAST_GENERATION);
    assert_eq!(begin(&mut core, &capacities, 5000), Status::Ok);
    assert_eq!(scene::try_alloc(&mut core.scene, DRAWABLE), 0);
    // a larger table still has rows
    assert_eq!(begin(&mut core, &drawables(3), 5001), Status::Ok);
    assert_eq!(scene::try_alloc(&mut core.scene, DRAWABLE), handle(2, 0));
}

// --- The log ---------------------------------------------------------------------------------------------------------

#[test]
fn a_row_is_in_the_log_once_however_many_groups_are_written_and_plan_clears_the_log() {
    let mut core = core();
    let capacities = drawables(8);
    let (mut a, mut b) = (0, 0);
    frame(&mut core, &capacities, 1, |core| {
        a = create(core, 1.0);
        b = create(core, 2.0);
        // two rows, three writes each: the log holds each row once
        write_world(core, a, 3.0, LOG_ROWS);
        assert_eq!(logged(core, DRAWABLE), 2);
    });
    // a row written for the first time is read with every group
    assert_eq!(
        written(&core, DRAWABLE),
        [(1, all_groups()), (2, all_groups())]
    );
    assert!(!core.frame.scene.written(DRAWABLE).whole);
    // `plan` emptied the log and cleared the dirty bytes
    assert_eq!(logged(&mut core, DRAWABLE), 0);
    assert_eq!(read::<u8>(&mut core, DRAWABLE, 0, row(a)), 0);
    assert_eq!(read::<u8>(&mut core, DRAWABLE, 0, row(b)), 0);

    // the next frame writes two groups of one row: one entry, with both groups; the other row is not written
    frame(&mut core, &capacities, 2, |core| {
        write_world(core, b, 4.0, LOG_ROWS);
        write(
            core,
            DRAWABLE,
            Drawable::mesh.index(),
            row(b),
            9u32,
            group("MESH"),
            LOG_ROWS,
        );
        write_world(core, b, 5.0, LOG_ROWS);
        assert_eq!(logged(core, DRAWABLE), 1);
        assert_eq!(
            read::<u8>(core, DRAWABLE, 0, row(b)),
            group("TRANSFORM") | group("MESH")
        );
    });
    assert_eq!(
        written(&core, DRAWABLE),
        [(2, group("TRANSFORM") | group("MESH"))]
    );

    // and a frame that writes nothing has no written rows
    frame(&mut core, &capacities, 3, |_| {});
    assert_eq!(written(&core, DRAWABLE), []);
    assert_eq!(diagnostics(&mut core).log_overflows, 0);
}

#[test]
fn a_row_written_and_freed_in_one_frame_is_among_the_freed_not_the_written() {
    let mut core = core();
    let capacities = drawables(8);
    let (mut a, mut b) = (0, 0);
    frame(&mut core, &capacities, 1, |core| {
        a = create(core, 1.0);
        b = create(core, 2.0);
    });
    frame(&mut core, &capacities, 2, |core| {
        write_world(core, a, 3.0, LOG_ROWS);
        write_world(core, b, 4.0, LOG_ROWS);
        scene::free(&mut core.scene, DRAWABLE, a);
    });
    assert_eq!(written(&core, DRAWABLE), [(2, group("TRANSFORM"))]);
    // SAFETY: read inside the frame whose plan published it.
    assert_eq!(unsafe { core.frame.scene.written(DRAWABLE).freed() }, [1]);
}

#[test]
fn a_log_that_overflows_marks_its_table_written_whole_and_is_counted() {
    let mut core = core();
    // the log holds 2 rows
    let capacities = Capacities {
        drawables: 8,
        batches: 4,
        log_rows: 2,
        ..Capacities::default()
    };
    let write_one = |core: &mut Core, handle: u32, value: f32| {
        write(
            core,
            DRAWABLE,
            Drawable::world.index(),
            row(handle),
            matrix(value),
            group("TRANSFORM"),
            2,
        );
    };
    let mut made = Vec::new();
    assert_eq!(begin(&mut core, &capacities, 1), Status::Ok);
    for i in 0..5 {
        let handle = scene::try_alloc(&mut core.scene, DRAWABLE);
        write_one(&mut core, handle, i as f32);
        made.push(handle);
    }
    // a handle the host holds and has not written is not a row
    let unwritten = scene::try_alloc(&mut core.scene, DRAWABLE);
    assert_eq!(row(unwritten), 6);
    // the writer counted every row, though only two fitted
    assert_eq!(logged(&mut core, DRAWABLE), 5);
    frame::plan(&mut core);
    // every live row is read as written, with every group
    assert!(core.frame.scene.written(DRAWABLE).whole);
    assert_eq!(
        written(&core, DRAWABLE),
        (1..=5).map(|row| (row, all_groups())).collect::<Vec<_>>()
    );
    assert_eq!(diagnostics(&mut core).log_overflows, 1);
    assert_eq!(diagnostics(&mut core).rows_live[DRAWABLE as usize], 5);
    // the log and the dirty bytes are clear again, of the rows that did not fit too
    assert_eq!(logged(&mut core, DRAWABLE), 0);
    for &handle in &made {
        assert_eq!(read::<u8>(&mut core, DRAWABLE, 0, row(handle)), 0);
    }
    // the batch table's log did not overflow: it is not whole
    assert!(!core.frame.scene.written(BATCH).whole);

    // a log that is exactly full has not overflowed
    assert_eq!(begin(&mut core, &capacities, 2), Status::Ok);
    write_one(&mut core, made[0], 10.0);
    write_one(&mut core, made[3], 11.0);
    frame::plan(&mut core);
    assert!(!core.frame.scene.written(DRAWABLE).whole);
    assert_eq!(
        written(&core, DRAWABLE),
        [(1, group("TRANSFORM")), (4, group("TRANSFORM"))]
    );
    assert_eq!(diagnostics(&mut core).log_overflows, 1);

    // three rows the frame after: whole again, and the row freed this frame is not among them
    assert_eq!(begin(&mut core, &capacities, 3), Status::Ok);
    for at in [0, 1, 2] {
        write_one(&mut core, made[at], 20.0);
    }
    scene::free(&mut core.scene, DRAWABLE, made[1]);
    frame::plan(&mut core);
    assert_eq!(
        written(&core, DRAWABLE),
        [1, 3, 4, 5].map(|row| (row, all_groups()))
    );
    assert_eq!(diagnostics(&mut core).log_overflows, 2);
}

#[test]
fn a_full_resync_reads_every_live_row_as_written_without_counting_an_overflow() {
    let mut core = core();
    let capacities = drawables(8);
    let mut made = Vec::new();
    frame(&mut core, &capacities, 1, |core| {
        made = (0..3).map(|i| create(core, i as f32)).collect();
    });
    frame(&mut core, &capacities, 2, |_| {});
    assert_eq!(written(&core, DRAWABLE), []);

    // nothing is written in the resync frame, and every live row is read
    assert_eq!(
        begin_with(&mut core, &capacities, 3, frame_flags::FULL_RESYNC),
        Status::Ok
    );
    let summary = *frame::plan(&mut core);
    assert_ne!(summary.flags & plan_flags::FULL_RESYNC_DONE, 0);
    assert!(core.frame.scene.written(DRAWABLE).whole);
    assert_eq!(
        written(&core, DRAWABLE),
        [1, 2, 3].map(|row| (row, all_groups()))
    );
    assert_eq!(diagnostics(&mut core).log_overflows, 0);

    // the frame after is an ordinary one
    frame(&mut core, &capacities, 4, |core| {
        write_world(core, made[1], 9.0, LOG_ROWS)
    });
    assert_eq!(written(&core, DRAWABLE), [(2, group("TRANSFORM"))]);
    assert!(!core.frame.scene.written(DRAWABLE).whole);
}

#[test]
fn every_row_table_has_its_own_log() {
    let mut core = core();
    let capacities = Capacities {
        drawables: 4,
        batches: 4,
        meshes: 4,
        submeshes: 4,
        materials: 4,
        log_rows: 4,
        ..Capacities::default()
    };
    assert_eq!(begin(&mut core, &capacities, 1), Status::Ok);
    let mut logs = Vec::new();
    for table in 1..=5 {
        let log = scene::log_ptr(&mut core.scene, table);
        assert!(!log.is_null(), "table {table}");
        logs.push(log);
        let handle = scene::try_alloc(&mut core.scene, table);
        assert_eq!(handle, 1);
        // each of tables 2 to 5 has one group, bit 0, on every column the host writes
        let column = FAMILY.tables[table as usize - 1]
            .columns
            .iter()
            .position(|column| column.group.is_some())
            .unwrap();
        write(&mut core, table, column, 1, 0u8, 1, 4);
    }
    logs.dedup();
    assert_eq!(logs.len(), 5);
    // a table that is not a row table has no log
    for table in [0, 6, 7, 10, 13, 14] {
        assert!(scene::log_ptr(&mut core.scene, table).is_null());
    }
    frame::plan(&mut core);
    for table in 1..=5u32 {
        assert_eq!(written(&core, table).len(), 1, "table {table}");
        assert_eq!(diagnostics(&mut core).rows_live[table as usize], 1);
    }
}

// --- prev_world (R36) ------------------------------------------------------------------------------------------------

#[test]
fn prev_world_is_the_world_of_the_frame_before() {
    let mut core = core();
    let capacities = drawables(8);
    let (mut moving, mut still) = (0, 0);

    // frame 1: both are created. A row created this frame has no frame before: `prev_world = world`.
    frame(&mut core, &capacities, 1, |core| {
        moving = create(core, 1.0);
        still = create(core, 50.0);
    });
    assert_eq!(prev_world(&mut core, moving), matrix(1.0));
    assert_eq!(prev_world(&mut core, still), matrix(50.0));

    // frame 2: one moves. In its plan `world` is this frame's and `prev_world` is frame 1's.
    frame(&mut core, &capacities, 2, |core| {
        write_world(core, moving, 2.0, LOG_ROWS)
    });
    assert_eq!(world(&mut core, moving), matrix(2.0));
    assert_eq!(prev_world(&mut core, moving), matrix(1.0));

    // frame 3: it moves again. `frame_begin` took frame 2's `world` before this frame's write replaced it.
    frame(&mut core, &capacities, 3, |core| {
        assert_eq!(prev_world(core, moving), matrix(2.0));
        write_world(core, moving, 3.0, LOG_ROWS);
    });
    assert_eq!(world(&mut core, moving), matrix(3.0));
    assert_eq!(prev_world(&mut core, moving), matrix(2.0));

    // frame 4: it stops. It did not move since frame 3, so the two are equal.
    frame(&mut core, &capacities, 4, |_| {});
    assert_eq!(world(&mut core, moving), matrix(3.0));
    assert_eq!(prev_world(&mut core, moving), matrix(3.0));
    // the one that never moved kept both
    assert_eq!(world(&mut core, still), matrix(50.0));
    assert_eq!(prev_world(&mut core, still), matrix(50.0));
}

#[test]
fn prev_world_follows_a_table_written_whole() {
    let mut core = core();
    // the log holds one row, so two writes overflow it
    let capacities = Capacities {
        drawables: 8,
        log_rows: 1,
        ..Capacities::default()
    };
    let write_one = |core: &mut Core, handle: u32, value: f32| {
        write(
            core,
            DRAWABLE,
            Drawable::world.index(),
            row(handle),
            matrix(value),
            group("TRANSFORM"),
            1,
        );
    };
    assert_eq!(begin(&mut core, &capacities, 1), Status::Ok);
    let a = scene::try_alloc(&mut core.scene, DRAWABLE);
    let b = scene::try_alloc(&mut core.scene, DRAWABLE);
    write_one(&mut core, a, 1.0);
    write_one(&mut core, b, 2.0);
    frame::plan(&mut core);
    // both were created, though only one was in the log
    assert_eq!(prev_world(&mut core, a), matrix(1.0));
    assert_eq!(prev_world(&mut core, b), matrix(2.0));

    assert_eq!(begin(&mut core, &capacities, 2), Status::Ok);
    write_one(&mut core, a, 3.0);
    write_one(&mut core, b, 4.0);
    frame::plan(&mut core);
    assert_eq!(prev_world(&mut core, a), matrix(1.0));
    assert_eq!(prev_world(&mut core, b), matrix(2.0));

    assert_eq!(begin(&mut core, &capacities, 3), Status::Ok);
    assert_eq!(prev_world(&mut core, a), matrix(3.0));
    assert_eq!(prev_world(&mut core, b), matrix(4.0));
}

// --- Every table's memory (R38, R44) ---------------------------------------------------------------------------------

#[test]
fn the_scene_holds_every_table_at_the_capacity_the_frame_asked_for() {
    let mut core = core();
    // before the first frame no table has a row
    for table in 0..=14 {
        assert_eq!(scene::capacity(&core.scene, table), 0);
        assert!(scene::column_ptr(&mut core.scene, table, 0).is_null());
    }

    let capacities = Capacities {
        drawables: 100,
        batches: 20,
        meshes: 10,
        submeshes: 12,
        materials: 6,
        views: 3,
        passes: 5,
        cascades: 4,
        vis_slots: 70,
        instances: 900,
        ranges: 33,
        casters: 44,
        arena_bytes: 0,
        log_rows: 16,
        ..Capacities::default()
    };
    assert_eq!(begin(&mut core, &capacities, 1), Status::Ok);
    // by table id: the row tables and the record tables by their own counts, the lists by R44
    let rows = [0, 100, 20, 10, 12, 6, 3 * 70, 3, 5, 4, 33, 44, 44, 900];
    for (table, &rows) in rows.iter().enumerate().skip(1) {
        let table = table as u32;
        assert_eq!(scene::capacity(&core.scene, table), rows, "table {table}");
        let desc = &FAMILY.tables[table as usize - 1];
        let first = scene::column_ptr(&mut core.scene, table, 0) as usize;
        for (column, layout) in desc.columns.iter().enumerate() {
            let base = scene::column_ptr(&mut core.scene, table, column as u32) as usize;
            // each column is where the layout rule puts it, which is where the host's views look
            assert_eq!(
                (base - first) as u64,
                desc.column_offset(column, rows),
                "table {table} column {}",
                layout.name
            );
            assert_eq!(base % layout.base_align() as usize, 0);
        }
        // and there is no column past the last
        assert!(scene::column_ptr(&mut core.scene, table, desc.columns.len() as u32).is_null());
    }
    assert_eq!(scene::capacity(&core.scene, 14), 0);

    // a frame that asks for less keeps what it has: a table never shrinks
    assert_eq!(begin(&mut core, &Capacities::default(), 2), Status::Ok);
    assert_eq!(scene::capacity(&core.scene, 1), 100);
    assert_eq!(scene::capacity(&core.scene, 6), 210);
    let memory = diagnostics(&mut core).memory_bytes;
    assert!(memory as u64 >= Drawable::block_bytes(100));
    // nor does it grow again at the same capacities
    let grows = diagnostics(&mut core).grow_count;
    assert_eq!(begin(&mut core, &capacities, 3), Status::Ok);
    assert_eq!(diagnostics(&mut core).grow_count, grows);
    assert_eq!(diagnostics(&mut core).memory_bytes, memory);
}

#[test]
fn a_table_that_grows_keeps_its_rows() {
    let mut core = core();
    let mut made = Vec::new();
    frame(&mut core, &drawables(4), 1, |core| {
        made = (0..3).map(|i| create(core, 10.0 + i as f32)).collect();
    });
    frame(&mut core, &drawables(4), 2, |core| {
        write_world(core, made[0], 20.0, LOG_ROWS)
    });

    // a much larger table: the block moves, and every column's rows move with it
    assert_eq!(begin(&mut core, &drawables(4000), 3), Status::Ok);
    assert_eq!(scene::capacity(&core.scene, DRAWABLE), 4000);
    assert_eq!(world(&mut core, made[0]), matrix(20.0));
    // (and the copy of R36 was made in the new block: frame 2's world is frame 3's `prev_world`)
    assert_eq!(prev_world(&mut core, made[0]), matrix(20.0));
    assert_eq!(world(&mut core, made[2]), matrix(12.0));
    assert_eq!(
        read::<u16>(&mut core, DRAWABLE, Drawable::flags.index(), 3),
        drawable_flags::LIVE
    );
    // the rows added are zero, and can be handed out
    assert_eq!(world(&mut core, 3999), matrix(0.0));
    assert_eq!(scene::try_alloc(&mut core.scene, DRAWABLE), 4);
    frame::plan(&mut core);
    assert_eq!(diagnostics(&mut core).rows_live[DRAWABLE as usize], 3);
}

#[test]
fn scene_reserve_grows_one_table_ahead_of_a_load() {
    let mut core = core();
    assert_eq!(begin(&mut core, &drawables(4), 1), Status::Ok);
    for _ in 0..3 {
        assert_ne!(scene::try_alloc(&mut core.scene, DRAWABLE), 0);
    }
    assert_eq!(scene::try_alloc(&mut core.scene, DRAWABLE), 0);
    frame::plan(&mut core);

    assert_eq!(
        scene::reserve_rows(&mut core.scene, DRAWABLE, 20_000),
        Status::Ok
    );
    assert_eq!(scene::capacity(&core.scene, DRAWABLE), 20_000);
    // the rows are there to be handed out at once, and the log is where it was
    assert_eq!(scene::try_alloc(&mut core.scene, DRAWABLE), 4);
    assert!(!scene::log_ptr(&mut core.scene, DRAWABLE).is_null());
    // a list can be reserved too, and a table that does not exist cannot
    assert_eq!(scene::reserve_rows(&mut core.scene, 13, 500), Status::Ok);
    assert_eq!(scene::capacity(&core.scene, 13), 500);
    assert_eq!(
        scene::reserve_rows(&mut core.scene, 0, 1),
        Status::BadArgument
    );
    // (the first id past the tables the layout declares; 14 to 18 are revision 6's, which the scene holds)
    assert_eq!(
        scene::reserve_rows(&mut core.scene, FAMILY.tables.len() as u32 + 1, 1),
        Status::BadArgument
    );
    // the frame after asks for less and keeps it
    assert_eq!(begin(&mut core, &drawables(4), 2), Status::Ok);
    assert_eq!(scene::capacity(&core.scene, DRAWABLE), 20_000);
}

#[test]
fn a_stage_gets_its_list_as_columns_of_the_rows_it_writes() {
    let mut core = core();
    let capacities = Capacities {
        ranges: 7,
        casters: 9,
        instances: 11,
        ..Capacities::default()
    };
    // before a plan published the tables there is no list to write
    assert!(core.frame.scene.pass_ranges(1).is_none());
    assert_eq!(begin(&mut core, &capacities, 1), Status::Ok);
    frame::plan(&mut core);

    let out = core.frame.scene;
    assert_eq!(
        [out.rows(10), out.rows(11), out.rows(12), out.rows(13)],
        [7, 9, 9, 11]
    );
    // each list for as many rows as it was reserved for, and no more (R44)
    assert!(out.pass_ranges(7).is_some() && out.pass_ranges(8).is_none());
    assert!(out.casters(9).is_some() && out.casters(10).is_none());
    assert!(out.moved(9).is_some() && out.moved(10).is_none());
    assert!(out.instances(11).is_some() && out.instances(12).is_none());

    // the stage writes 5 ranges: its slices are 5 rows long, and they are the host's columns
    let ranges = out.pass_ranges(5).unwrap();
    assert_eq!(ranges.capacity(), 5);
    // SAFETY: the only slice of the column, used inside the frame that published the list.
    let first = unsafe { ranges.column_mut(PassRange::first) };
    assert_eq!(first.len(), 5);
    for (row, value) in first.iter_mut().enumerate() {
        *value = 100 + row as u32;
    }
    for row in 0..5 {
        assert_eq!(
            read::<u32>(&mut core, 10, PassRange::first.index(), row),
            100 + row as u32
        );
    }
    // a list of no rows is an accessor with empty columns
    let none = out.instances(0).unwrap();
    assert_eq!(none.capacity(), 0);

    // the row tables are published whole
    assert_eq!(out.drawables().capacity(), 0);
    assert_eq!(begin(&mut core, &drawables(6), 2), Status::Ok);
    let made = create(&mut core, 4.0);
    frame::plan(&mut core);
    let table = core.frame.scene.drawables();
    assert_eq!(table.capacity(), 6);
    // SAFETY: the only slice of the column, used inside the frame that published the table.
    assert_eq!(
        unsafe { table.column(Drawable::world) }[row(made)],
        matrix(4.0)
    );
}

/// The wave 3 review, finding 9: a `scene_reserve` after `plan` moves a table, its log and its list of written rows,
/// so what that plan published must not name them any longer. A pass that draws after it (`execute_seam`) reads what
/// the frame context holds: it has to find nothing, not the freed blocks.
#[test]
fn what_a_plan_published_is_empty_once_the_scene_reserves_again() {
    let mut core = core();
    let capacities = Capacities {
        ranges: 7,
        ..drawables(6)
    };
    assert_eq!(begin(&mut core, &capacities, 1), Status::Ok);
    let made = create(&mut core, 4.0);
    frame::plan(&mut core);

    // published: the table, the written row, the list
    let out = core.frame.scene;
    assert_eq!(out.rows(DRAWABLE), 6);
    assert_eq!(out.drawables().capacity(), 6);
    assert_eq!(written(&core, DRAWABLE).len(), 1);
    assert!(out.pass_ranges(7).is_some());

    // the host reserves ahead of a load, after the plan: the drawable table moves to a larger block
    assert_eq!(
        scene::reserve_rows(&mut core.scene, DRAWABLE, 200_000),
        Status::Ok
    );
    // what was published answers as empty, the copy a stage took before the call too
    for out in [out, core.frame.scene] {
        assert_eq!(out.rows(DRAWABLE), 0);
        assert_eq!(out.rows(10), 0);
        assert_eq!(out.drawables().capacity(), 0);
        assert_eq!(out.batches().capacity(), 0);
        assert_eq!(out.written(DRAWABLE).count(), 0);
        assert!(out.pass_ranges(1).is_none());
        assert_eq!(out.pass_ranges(0).unwrap().capacity(), 0);
    }
    // a table that does not exist reserves nothing and leaves what is published alone
    assert_eq!(begin(&mut core, &capacities, 2), Status::Ok);
    frame::plan(&mut core);
    // (the first id past the tables the layout declares; 14 to 18 are revision 6's, which the scene holds)
    assert_eq!(
        scene::reserve_rows(&mut core.scene, FAMILY.tables.len() as u32 + 1, 1),
        Status::BadArgument
    );
    assert_eq!(core.frame.scene.rows(DRAWABLE), 200_000);

    // the next plan publishes again, with the row where the table now is
    let table = core.frame.scene.drawables();
    // SAFETY: the only slice of the column, used inside the frame that published the table.
    assert_eq!(
        unsafe { table.column(Drawable::world) }[row(made)],
        matrix(4.0)
    );
    // and a `frame_begin` is a reserve too: the frame before's tables are not this frame's
    assert_eq!(begin(&mut core, &capacities, 3), Status::Ok);
    assert_eq!(core.frame.scene.rows(DRAWABLE), 0);
}
