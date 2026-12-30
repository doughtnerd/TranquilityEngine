//! Layout revision 11's tables in the worker packet (milestone CM3's seam S0a; ruling R105: the new row tables go in
//! the packet): the scene holds every one of tables 21 to 31, sized by its `Capacities` count, and the page's packet
//! carries each to the worker as it carries the tables before it: a row table's written rows (21, 23 to 26, 28, 30,
//! 31), a list's filled rows (22, 27, 29: the `FrameSettings` counts). Through the interface the two hosts use, with
//! rows written as the TypeScript writer writes them (R40): values in place, then the dirty byte and the log.

mod common;

use common::*;
use render_abi::{FrameSettings, PacketHeader, PacketSection, WireRecord, FAMILY};
use render_core::scene::packet;
use render_core::{frame, scene, Capacities, Core, Status};

const LOG_ROWS: u32 = 32;
/// Revision 11's row tables and lists, by id, and revision 15's row tables (32, the decals; 33, the field instances).
const ROW_TABLES: [u32; 10] = [21, 23, 24, 25, 26, 28, 30, 31, 32, 33];
const LISTS: [u32; 3] = [22, 27, 29];

fn capacities() -> Capacities {
    Capacities {
        drawables: 8,
        log_rows: LOG_ROWS,
        skin_instances: 8,
        morph_weights: 40,
        static_blocks: 8,
        cluster_models: 8,
        cluster_pages: 16,
        crowd_archetypes: 8,
        crowd_agents: 64,
        terrains: 4,
        terrain_patches: 48,
        terrain_details: 12,
        lightmaps: 4,
        decals: 8,
        field_instances: 8,
        ..Capacities::default()
    }
}

/// Frame `number`'s settings, with `rows` filled rows in each of the three lists.
fn settings(number: u32, flags: u32, rows: [u32; 3]) -> FrameSettings {
    FrameSettings {
        frame: number,
        flags,
        morph_weight_count: rows[0],
        crowd_agent_count: rows[1],
        terrain_patch_count: rows[2],
        ..FrameSettings::default()
    }
}

fn ts_writes(table: u32, column: usize) -> bool {
    let c = &FAMILY.tables[table as usize - 1].columns[column];
    c.writer.ts_name() != "core" && c.name != "dirty" && c.name != "gen"
}

fn stride(table: u32, column: usize) -> usize {
    FAMILY.tables[table as usize - 1].columns[column].stride() as usize
}

/// A byte that names its table, column, row and frame, so one value cannot pass for another.
fn byte(table: u32, column: usize, row: usize, frame: u32, at: usize) -> u8 {
    (table as usize * 31 + column * 7 + row * 3 + frame as usize * 11 + at) as u8 | 1
}

fn put(core: &mut Core, table: u32, column: usize, row: usize, frame: u32) {
    let size = stride(table, column);
    let base = scene::column_ptr(&mut core.scene, table, column as u32);
    assert!(!base.is_null(), "table {table} column {column}");
    assert!((row as u32) < scene::capacity(&core.scene, table));
    let bytes: Vec<u8> = (0..size).map(|at| byte(table, column, row, frame, at)).collect();
    // SAFETY: the row is inside the column.
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), base.add(row * size), size) };
}

fn get(core: &mut Core, table: u32, column: usize, row: usize) -> Vec<u8> {
    let size = stride(table, column);
    let base = scene::column_ptr(&mut core.scene, table, column as u32);
    assert!(!base.is_null(), "table {table} column {column}");
    // SAFETY: the row is inside the column.
    unsafe { std::slice::from_raw_parts(base.add(row * size), size) }.to_vec()
}

/// Every column TypeScript writes of row `row`, then the dirty byte (the one group, `ALL`) and the log.
fn write_row(core: &mut Core, table: u32, row: usize, frame: u32) {
    for column in 0..FAMILY.tables[table as usize - 1].columns.len() {
        if ts_writes(table, column) {
            put(core, table, column, row, frame);
        }
    }
    // SAFETY: the row is inside the table, and the log is `1 + LOG_ROWS` words.
    unsafe {
        let dirty = scene::column_ptr(&mut core.scene, table, 0).add(row);
        let old = dirty.read();
        dirty.write(old | 1);
        if old == 0 {
            let log = scene::log_ptr(&mut core.scene, table).cast::<u32>();
            assert!(!log.is_null(), "table {table} has no log");
            let count = log.read();
            log.add(1 + count as usize).write(row as u32);
            log.write(count + 1);
        }
    }
}

fn write_list(core: &mut Core, table: u32, rows: u32, frame: u32) {
    for row in 0..rows as usize {
        for column in 0..FAMILY.tables[table as usize - 1].columns.len() {
            put(core, table, column, row, frame);
        }
    }
}

fn sections(bytes: &[u8]) -> Vec<PacketSection> {
    let header = PacketHeader::decode(bytes).unwrap();
    assert_eq!(header.byte_length as usize, bytes.len());
    let mut at = PacketHeader::STRIDE as usize;
    let mut out = Vec::new();
    for _ in 0..header.section_count {
        let section = PacketSection::decode(&bytes[at..]).unwrap();
        at += section.byte_length as usize;
        out.push(section);
    }
    assert_eq!(at, bytes.len());
    out
}

fn pack(core: &mut Core) -> Vec<u8> {
    let mut out = vec![0u8; 1 << 20];
    let length = packet::pack(core, &mut out) as usize;
    assert_ne!(length, 0, "the packet did not fit");
    out.truncate(length);
    out
}

/// The worker's frame: `frame_begin` with the packet's records, the packet, `plan`.
fn worker_frame(core: &mut Core, bytes: &[u8]) {
    let (capacities, settings) = packet::frame_records(bytes).expect("frame records");
    assert_eq!(frame::frame_begin(core, &capacities, &settings), Status::Ok);
    assert!(packet::apply(core, bytes), "the worker refused the packet");
    frame::plan(core);
}

#[test]
fn the_scene_holds_every_table_of_revision_11_sized_by_its_capacity() {
    let mut core = core();
    assert_eq!(begin(&mut core, &capacities(), 1), Status::Ok);
    let c = capacities();
    for (table, rows) in [
        (21, c.skin_instances),
        (22, c.morph_weights),
        (23, c.static_blocks),
        (24, c.cluster_models),
        (25, c.cluster_pages),
        (26, c.crowd_archetypes),
        (27, c.crowd_agents),
        (28, c.terrains),
        (29, c.terrain_patches),
        (30, c.terrain_details),
        (31, c.lightmaps),
        (32, c.decals),
        (33, c.field_instances),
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
        }
        // the row tables have handles and a log; the lists, rewritten whole, have neither
        let row_table = ROW_TABLES.contains(&table);
        assert_eq!(scene::ROW_TABLE_IDS.contains(&table), row_table, "table {table}");
        assert_eq!(!scene::log_ptr(&mut core.scene, table).is_null(), row_table, "table {table}");
    }
    // with no capacity, a table of revision 11 or 15 holds nothing: today's frame
    let mut idle = render_core::Core::new(&[], clock).unwrap();
    assert_eq!(begin(&mut idle, &Capacities { drawables: 8, ..Capacities::default() }, 1), Status::Ok);
    for table in 21..=33 {
        assert_eq!(scene::capacity(&idle.scene, table), 0, "table {table}");
    }
}

#[test]
fn a_packet_carries_each_new_table_to_the_worker() {
    let mut page = core();
    let mut worker = core();
    let rows = [9, 33, 17];
    assert_eq!(
        frame::frame_begin(&mut page, &capacities(), &settings(1, 0, rows)),
        Status::Ok
    );
    // two rows of each row table, the second written, the first allocated and left alone
    let mut handles = Vec::new();
    for &table in &ROW_TABLES {
        let skipped = scene::try_alloc(&mut page.scene, table);
        let handle = scene::try_alloc(&mut page.scene, table);
        assert!(skipped != 0 && handle != 0, "table {table} gave no handle");
        write_row(&mut page, table, row(handle), 1);
        handles.push((table, row(skipped), row(handle)));
    }
    for (&table, &filled) in LISTS.iter().zip(&rows) {
        write_list(&mut page, table, filled, 1);
    }
    let bytes = pack(&mut page);
    let carried: Vec<u32> = sections(&bytes)[1..].iter().map(|s| s.table).collect();
    for table in ROW_TABLES.iter().chain(&LISTS) {
        assert!(carried.contains(table), "the packet has no section of table {table}: {carried:?}");
    }
    // the row tables' sections hold the written row, the lists' the filled rows
    for s in &sections(&bytes)[1..] {
        if ROW_TABLES.contains(&s.table) {
            assert_eq!(s.rows, 1, "table {}", s.table);
        }
        if let Some(at) = LISTS.iter().position(|&t| t == s.table) {
            assert_eq!(s.rows, rows[at], "table {}", s.table);
        }
    }

    worker_frame(&mut worker, &bytes);
    for &(table, skipped, written) in &handles {
        for column in 0..FAMILY.tables[table as usize - 1].columns.len() {
            if !ts_writes(table, column) {
                continue;
            }
            let expected: Vec<u8> = (0..stride(table, column))
                .map(|at| byte(table, column, written, 1, at))
                .collect();
            assert_eq!(get(&mut worker, table, column, written), expected, "table {table} column {column}");
            assert!(
                get(&mut worker, table, column, skipped).iter().all(|&b| b == 0),
                "table {table} column {column}: a row nobody wrote travelled"
            );
        }
    }
    for (&table, &filled) in LISTS.iter().zip(&rows) {
        for row in 0..filled as usize {
            for column in 0..FAMILY.tables[table as usize - 1].columns.len() {
                let expected: Vec<u8> = (0..stride(table, column))
                    .map(|at| byte(table, column, row, 1, at))
                    .collect();
                assert_eq!(get(&mut worker, table, column, row), expected, "list {table} row {row}");
            }
        }
    }

    // the next frame writes none of the row tables: no section of theirs; the lists travel with their new counts
    let rows = [2, 0, 5];
    assert_eq!(
        frame::frame_begin(&mut page, &capacities(), &settings(2, 0, rows)),
        Status::Ok
    );
    for (&table, &filled) in LISTS.iter().zip(&rows) {
        write_list(&mut page, table, filled, 2);
    }
    let bytes = pack(&mut page);
    let carried: Vec<(u32, u32)> = sections(&bytes)[1..].iter().map(|s| (s.table, s.rows)).collect();
    assert!(carried.iter().all(|(t, _)| !ROW_TABLES.contains(t)), "{carried:?}");
    assert!(carried.contains(&(22, 2)) && carried.contains(&(29, 5)), "{carried:?}");
    assert!(!carried.iter().any(|&(t, _)| t == 27), "an empty list sends no section: {carried:?}");
    worker_frame(&mut worker, &bytes);
    let expected: Vec<u8> = (0..4).map(|at| byte(22, 0, 1, 2, at)).collect();
    assert_eq!(get(&mut worker, 22, 0, 1), expected);
    // the row tables keep what the first packet gave them
    for &(table, _, written) in &handles {
        let expected: Vec<u8> = (0..stride(table, 2)).map(|at| byte(table, 2, written, 1, at)).collect();
        assert_eq!(get(&mut worker, table, 2, written), expected, "table {table}");
    }
}

/// The worker's live rows of `table`, as its diagnostics count them.
fn live(core: &mut Core, table: u32) -> u32 {
    let rows = diagnostics(core);
    [rows.rows_live, rows.rows_live_high, rows.rows_live_top].as_flattened()[table as usize]
}

#[test]
fn a_resync_empties_every_row_table_the_page_holds_no_row_of() {
    let every = scene::ROW_TABLE_IDS;
    let full = Capacities {
        batches: 8,
        meshes: 8,
        submeshes: 8,
        materials: 8,
        lights: 8,
        probes: 8,
        fog_volumes: 8,
        lod_groups: 8,
        ..capacities()
    };
    let resync = render_core::frame_flags::FULL_RESYNC;
    // a page with the tables' rows reserved and none handed out, and one whose tables have no row at all
    let none = Capacities { log_rows: LOG_ROWS, ..Capacities::default() };
    for (what, capacities) in [("no row handed out", &full), ("no row reserved", &none)] {
        let mut page = core();
        let mut worker = core();
        assert_eq!(frame::frame_begin(&mut page, &full, &settings(1, 0, [0; 3])), Status::Ok);
        for &table in &every {
            let handle = scene::try_alloc(&mut page.scene, table);
            write_row(&mut page, table, row(handle), 1);
        }
        let bytes = pack(&mut page);
        worker_frame(&mut worker, &bytes);
        for &table in &every {
            assert_eq!(live(&mut worker, table), 1, "table {table}");
        }

        // the page is made again, and what it held is gone from the World by then
        let mut page = core();
        assert_eq!(frame::frame_begin(&mut page, capacities, &settings(2, resync, [0; 3])), Status::Ok);
        let bytes = pack(&mut page);
        worker_frame(&mut worker, &bytes);
        for &table in &every {
            assert_eq!(live(&mut worker, table), 0, "{what}: table {table} keeps a row of the page before");
            // SAFETY: read after the plan that published it, before anything is freed again.
            let freed = unsafe { worker.frame.scene.written(table).freed() }.to_vec();
            assert_eq!(freed, [1], "{what}: table {table}: the worker's stages hear of the free");
        }

        // a merge onto that resync holds the rows written after it
        let mut page = core();
        assert_eq!(frame::frame_begin(&mut page, &full, &settings(3, resync, [0; 3])), Status::Ok);
        let older = pack(&mut page);
        assert_eq!(frame::frame_begin(&mut page, &full, &settings(4, 0, [0; 3])), Status::Ok);
        for &table in &every {
            let handle = scene::try_alloc(&mut page.scene, table);
            write_row(&mut page, table, row(handle), 4);
        }
        let newer = pack(&mut page);
        let mut out = vec![0u8; 1 << 21];
        let length = packet::merge(&mut page, &older, &newer, &mut out) as usize;
        assert_ne!(length, 0, "the merge failed");
        worker_frame(&mut worker, &out[..length]);
        for &table in &every {
            assert_eq!(live(&mut worker, table), 1, "{what}: merged: table {table}");
        }
    }
}

#[test]
fn merged_packets_carry_each_new_table() {
    let mut page = core();
    let mut worker = core();
    // frame 1 writes the first half of the row tables, frame 2 the rest; the merge carries both, and frame 2's lists
    assert_eq!(
        frame::frame_begin(&mut page, &capacities(), &settings(1, 0, [4, 4, 4])),
        Status::Ok
    );
    let mut written = Vec::new();
    for &table in &ROW_TABLES[..4] {
        let handle = scene::try_alloc(&mut page.scene, table);
        write_row(&mut page, table, row(handle), 1);
        written.push((table, row(handle), 1));
    }
    for &table in &LISTS {
        write_list(&mut page, table, 4, 1);
    }
    let older = pack(&mut page);
    assert_eq!(
        frame::frame_begin(&mut page, &capacities(), &settings(2, 0, [3, 6, 1])),
        Status::Ok
    );
    for &table in &ROW_TABLES[4..] {
        let handle = scene::try_alloc(&mut page.scene, table);
        write_row(&mut page, table, row(handle), 2);
        written.push((table, row(handle), 2));
    }
    for (&table, filled) in LISTS.iter().zip([3, 6, 1]) {
        write_list(&mut page, table, filled, 2);
    }
    let newer = pack(&mut page);
    let mut out = vec![0u8; 1 << 21];
    let length = packet::merge(&mut page, &older, &newer, &mut out) as usize;
    assert_ne!(length, 0, "the merge failed");
    out.truncate(length);
    let carried: Vec<u32> = sections(&out)[1..].iter().map(|s| s.table).collect();
    for table in ROW_TABLES.iter().chain(&LISTS) {
        assert!(carried.contains(table), "the merge has no section of table {table}: {carried:?}");
    }
    worker_frame(&mut worker, &out);
    for &(table, row, frame) in &written {
        for column in 0..FAMILY.tables[table as usize - 1].columns.len() {
            if !ts_writes(table, column) {
                continue;
            }
            let expected: Vec<u8> = (0..stride(table, column))
                .map(|at| byte(table, column, row, frame, at))
                .collect();
            assert_eq!(get(&mut worker, table, column, row), expected, "table {table} column {column}");
        }
    }
    // the lists are the newer frame's
    let expected: Vec<u8> = (0..stride(27, 0)).map(|at| byte(27, 0, 5, 2, at)).collect();
    assert_eq!(get(&mut worker, 27, 0, 5), expected);
}
