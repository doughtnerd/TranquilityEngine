//! The tables layout revision 6 declared (14 to 18: lights, probes, fog volumes, the overlay's vertices and ranges)
//! through the interface a host uses, as `scene.rs` tests the first thirteen: `frame_begin` sizes them from
//! `Capacities`, `table_column_ptr` and `table_capacity` answer for them, the three row tables hand out handles and
//! keep a log each, a free takes effect at `plan`, and the diagnostics count their live rows. What allocates is in
//! `scene_revision6_allocations.rs`, which needs its own allocator.

mod common;

use common::*;
use render_abi::tables::light_flags;
use render_abi::{FogVolume, Light, OverlayRange, OverlayVertex, Probe, FAMILY};
use render_core::{frame, scene, Capacities, Status};

const LIGHT: u32 = 14;
const PROBE: u32 = 15;
const FOG_VOLUME: u32 = 16;
const OVERLAY_VERTEX: u32 = 17;
const OVERLAY_RANGE: u32 = 18;
const LOG_ROWS: u32 = 8;

fn capacities() -> Capacities {
    Capacities {
        drawables: 4,
        lights: 9,
        probes: 5,
        fog_volumes: 4,
        overlay_vertices: 300,
        overlay_ranges: 12,
        log_rows: LOG_ROWS,
        ..Capacities::default()
    }
}

/// Each of the three row tables' one dirty group, `ALL`, is bit 0.
fn all(table: u32) -> u8 {
    let desc = &FAMILY.tables[table as usize - 1];
    assert_eq!(desc.groups, ["ALL"]);
    1
}

#[test]
fn the_ids_are_the_layouts() {
    assert_eq!(Light::DESC.id, LIGHT);
    assert_eq!(Probe::DESC.id, PROBE);
    assert_eq!(FogVolume::DESC.id, FOG_VOLUME);
    assert_eq!(OverlayVertex::DESC.id, OVERLAY_VERTEX);
    assert_eq!(OverlayRange::DESC.id, OVERLAY_RANGE);
    // layout revision 7 added tables 19 (a row table) and 20 after these, layout revision 11 tables 21 to 31, 15 tables 32 and
    // 33
    assert_eq!(FAMILY.tables.len(), 33);
    assert_eq!(scene::TABLES, FAMILY.tables.len());
    assert_eq!(
        scene::ROW_TABLE_IDS[..8],
        [1, 2, 3, 4, 5, LIGHT, PROBE, FOG_VOLUME]
    );
    assert_eq!(scene::ROW_TABLE_IDS[8], 19);
}

#[test]
fn frame_begin_sizes_tables_14_to_18_from_the_capacities_and_the_columns_are_where_the_layout_rule_puts_them(
) {
    let mut core = core();
    for table in LIGHT..=OVERLAY_RANGE {
        assert_eq!(scene::capacity(&core.scene, table), 0);
        assert!(scene::column_ptr(&mut core.scene, table, 0).is_null());
    }
    assert_eq!(begin(&mut core, &capacities(), 1), Status::Ok);
    for (table, rows) in [
        (LIGHT, 9),
        (PROBE, 5),
        (FOG_VOLUME, 4),
        (OVERLAY_VERTEX, 300),
        (OVERLAY_RANGE, 12),
    ] {
        assert_eq!(scene::capacity(&core.scene, table), rows, "table {table}");
        let desc = &FAMILY.tables[table as usize - 1];
        let first = scene::column_ptr(&mut core.scene, table, 0) as usize;
        for (column, layout) in desc.columns.iter().enumerate() {
            let base = scene::column_ptr(&mut core.scene, table, column as u32) as usize;
            assert_eq!(
                (base - first) as u64,
                desc.column_offset(column, rows),
                "table {table} column {}",
                layout.name
            );
            assert_eq!(base % layout.base_align() as usize, 0);
        }
        assert!(scene::column_ptr(&mut core.scene, table, desc.columns.len() as u32).is_null());
        // the row tables have a log; the overlay's lists, rewritten whole, have none
        let row_table = table <= FOG_VOLUME;
        assert_eq!(
            !scene::log_ptr(&mut core.scene, table).is_null(),
            row_table,
            "table {table}"
        );
    }
    // a table past the last declared one (20 from layout revision 7, 31 from 11, 33 from 15) does not exist
    assert_eq!(scene::capacity(&core.scene, 34), 0);
    assert!(scene::column_ptr(&mut core.scene, 34, 0).is_null());
    assert!(scene::log_ptr(&mut core.scene, 34).is_null());
    assert_eq!(
        scene::reserve_rows(&mut core.scene, 34, 1),
        Status::BadArgument
    );

    // what the plan publishes holds them, an accessor a table
    frame::plan(&mut core);
    let out = core.frame.scene;
    assert_eq!(out.lights().capacity(), 9);
    assert_eq!(out.probes().capacity(), 5);
    assert_eq!(out.fog_volumes().capacity(), 4);
    assert_eq!(out.overlay_vertices().capacity(), 300);
    assert_eq!(out.overlay_ranges().capacity(), 12);
    assert_eq!(out.rows(OVERLAY_RANGE), 12);

    // a frame that asks for less keeps them; scene_reserve grows one ahead of a load
    assert_eq!(begin(&mut core, &Capacities::default(), 2), Status::Ok);
    assert_eq!(scene::capacity(&core.scene, LIGHT), 9);
    assert_eq!(scene::reserve_rows(&mut core.scene, LIGHT, 64), Status::Ok);
    assert_eq!(scene::capacity(&core.scene, LIGHT), 64);
    assert_eq!(
        scene::reserve_rows(&mut core.scene, OVERLAY_VERTEX, 1000),
        Status::Ok
    );
    assert_eq!(scene::capacity(&core.scene, OVERLAY_VERTEX), 1000);
}

#[test]
fn a_table_the_frame_gives_no_row_has_no_log_until_it_has_rows() {
    let mut core = core();
    let none = Capacities {
        drawables: 4,
        log_rows: LOG_ROWS,
        ..Capacities::default()
    };
    assert_eq!(begin(&mut core, &none, 1), Status::Ok);
    for table in [LIGHT, PROBE, FOG_VOLUME] {
        assert!(
            scene::log_ptr(&mut core.scene, table).is_null(),
            "table {table}"
        );
        assert_eq!(scene::try_alloc(&mut core.scene, table), 0);
    }
    frame::plan(&mut core);
    // the first rows come from `scene_reserve`: the log is the one the host was told of, so a write before the next
    // `frame_begin` is read
    assert_eq!(scene::reserve_rows(&mut core.scene, LIGHT, 4), Status::Ok);
    assert!(!scene::log_ptr(&mut core.scene, LIGHT).is_null());
    assert_eq!(begin(&mut core, &none, 2), Status::Ok);
    let light = scene::try_alloc(&mut core.scene, LIGHT);
    assert_ne!(light, 0);
    write(
        &mut core,
        LIGHT,
        Light::flags.index(),
        row(light),
        light_flags::LIVE,
        all(LIGHT),
        LOG_ROWS,
    );
    frame::plan(&mut core);
    assert_eq!(written(&core, LIGHT), vec![(row(light) as u32, 1)]);
}

#[test]
fn lights_probes_and_fog_volumes_are_row_tables_with_handles_a_log_and_frees_at_plan() {
    let mut core = core();
    let capacities = capacities();
    assert_eq!(begin(&mut core, &capacities, 1), Status::Ok);
    for table in [LIGHT, PROBE, FOG_VOLUME] {
        // row 0 is the null handle's: the first handle is row 1, generation 0
        let first = scene::try_alloc(&mut core.scene, table);
        assert_eq!(first, 1, "table {table}");
        let mut pool = [0u32; 2];
        assert_eq!(scene::alloc_batch(&mut core.scene, table, &mut pool), 2);
        assert_eq!(pool, [2, 3]);
    }
    // the fog volume table holds four rows, row 0 the null handle's: the three above are all it has
    assert_eq!(scene::try_alloc(&mut core.scene, FOG_VOLUME), 0);

    // a write of each through its own log
    write(
        &mut core,
        LIGHT,
        Light::importance.index(),
        1,
        2.5f32,
        all(LIGHT),
        LOG_ROWS,
    );
    write(
        &mut core,
        LIGHT,
        Light::flags.index(),
        1,
        light_flags::LIVE,
        all(LIGHT),
        LOG_ROWS,
    );
    write(
        &mut core,
        PROBE,
        Probe::priority.index(),
        2,
        7i32,
        all(PROBE),
        LOG_ROWS,
    );
    write(
        &mut core,
        FOG_VOLUME,
        FogVolume::falloff.index(),
        1,
        1.0f32,
        all(FOG_VOLUME),
        LOG_ROWS,
    );
    assert_eq!(logged(&mut core, LIGHT), 1, "a row is in the log once");
    assert_eq!(logged(&mut core, PROBE), 1);
    assert_eq!(logged(&mut core, FOG_VOLUME), 1);
    frame::plan(&mut core);
    // the logs were read, each into its own table's written rows, and emptied
    assert_eq!(written(&core, LIGHT), vec![(1, 1)]);
    assert_eq!(written(&core, PROBE), vec![(2, 1)]);
    assert_eq!(written(&core, FOG_VOLUME), vec![(1, 1)]);
    for table in [LIGHT, PROBE, FOG_VOLUME] {
        assert_eq!(logged(&mut core, table), 0);
    }
    assert_eq!(
        read::<f32>(&mut core, LIGHT, Light::importance.index(), 1),
        2.5
    );
    // a list is no row table: it has no written rows
    assert_eq!(core.frame.scene.written(OVERLAY_VERTEX).count(), 0);

    // the diagnostics count each row table's live (written) rows: 14 and 15 in `rows_live`, 16 in `rows_live_high`
    let d = diagnostics(&mut core);
    assert_eq!(d.rows_live[LIGHT as usize], 1);
    assert_eq!(d.rows_live[PROBE as usize], 1);
    assert_eq!(d.rows_live_high[(FOG_VOLUME - 16) as usize], 1);
    assert_eq!(d.rows_live_high[1..], [0; 15]);

    // a free takes effect at plan: the generation is bumped and the row is zero
    assert_eq!(begin(&mut core, &capacities, 2), Status::Ok);
    scene::free(&mut core.scene, LIGHT, 1);
    frame::plan(&mut core);
    assert_eq!(read::<u16>(&mut core, LIGHT, Light::gen.index(), 1), 1);
    assert_eq!(
        read::<f32>(&mut core, LIGHT, Light::importance.index(), 1),
        0.0
    );
    assert_eq!(diagnostics(&mut core).rows_live[LIGHT as usize], 0);
    // a stale write is counted for a row table; the lists have no handles, so nothing for them
    let stale = diagnostics(&mut core).stale_writes;
    scene::stale(&mut core.scene, PROBE, 2);
    scene::stale(&mut core.scene, OVERLAY_RANGE, 5);
    assert_eq!(diagnostics(&mut core).stale_writes, stale + 2);

    // the freed row returns to the supply at the next frame, with its new generation
    assert_eq!(begin(&mut core, &capacities, 3), Status::Ok);
    assert_eq!(
        scene::try_alloc(&mut core.scene, LIGHT),
        scene::handles::handle(1, 1)
    );
}

#[test]
fn a_light_log_that_overflows_reads_the_light_table_whole_and_is_counted() {
    let mut core = core();
    let capacities = Capacities {
        lights: 8,
        log_rows: 2,
        ..Capacities::default()
    };
    assert_eq!(begin(&mut core, &capacities, 1), Status::Ok);
    for _ in 0..3 {
        let light = scene::try_alloc(&mut core.scene, LIGHT);
        write(
            &mut core,
            LIGHT,
            Light::flags.index(),
            row(light),
            light_flags::LIVE,
            all(LIGHT),
            2,
        );
    }
    frame::plan(&mut core);
    let written = core.frame.scene.written(LIGHT);
    assert!(written.whole);
    assert_eq!(written.count(), 3);
    assert_eq!(diagnostics(&mut core).log_overflows, 1);
}
