//! The worker transport's packet (transport T2; `proof-layouts.md` section 5) through the interface its two hosts use:
//! the page's `frame_begin`, writes and `scene::packet::pack`; the worker's `scene::packet::frame_records`,
//! `frame_begin`, `scene::packet::apply` and `plan`. Rows are written the way the TypeScript writer writes them
//! (`common`): in place, with the dirty byte and the log (ruling R40).
//!
//! The reference in each test is a third core that the same host writes directly and plans: the worker's tables and
//! its plan's written rows must be that core's. What allocates is in `packet_allocations.rs`, which needs its own
//! allocator.

mod common;

use common::*;
use render_abi::tables::section_flags;
use render_abi::{
    drawable_flags, packet_flags, Drawable, PacketHeader, PacketSection, WireRecord, FAMILY,
};
use render_core::scene::handles::{generation_of, handle, index_of, LAST_GENERATION};
use render_core::scene::packet;
use render_core::{frame, frame_flags, scene, Capacities, Core, FrameSettings, Status};

const LOG_ROWS: u32 = 96;
/// The row tables: ids 1 to 5.
const ROW_TABLES: u32 = 5;

fn capacities() -> Capacities {
    Capacities {
        drawables: 256,
        batches: 64,
        meshes: 64,
        submeshes: 64,
        materials: 64,
        views: 4,
        passes: 8,
        cascades: 4,
        vis_slots: 32,
        log_rows: LOG_ROWS,
        ..Capacities::default()
    }
}

fn settings(number: u32, flags: u32) -> FrameSettings {
    FrameSettings {
        frame: number,
        flags,
        ..FrameSettings::default()
    }
}

/// A small generator with a fixed sequence for a seed (xorshift64*).
struct Random(u64);

impl Random {
    fn new(seed: u64) -> Self {
        Random(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }

    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    /// A number below `limit`.
    fn below(&mut self, limit: u64) -> u64 {
        (self.next() >> 24) % limit
    }
}

/// Whether TypeScript writes column `column` of table `table`.
fn ts_writes(table: u32, column: usize) -> bool {
    FAMILY.tables[table as usize - 1].columns[column]
        .writer
        .ts_name()
        != "core"
}

/// The bytes of column `column` of `table`, every reserved row.
fn column_bytes(core: &mut Core, table: u32, column: usize) -> Vec<u8> {
    let stride = FAMILY.tables[table as usize - 1].columns[column].stride() as usize;
    let rows = scene::capacity(&core.scene, table) as usize;
    let base = scene::column_ptr(&mut core.scene, table, column as u32);
    if base.is_null() {
        return Vec::new();
    }
    // SAFETY: the column holds `rows` rows of `stride` bytes.
    unsafe { std::slice::from_raw_parts(base, rows * stride) }.to_vec()
}

/// Writes `bytes` at row `row` of column `column`, without the dirty byte or the log.
fn put(core: &mut Core, table: u32, column: usize, row: usize, bytes: &[u8]) {
    let at = cell::<u8>(core, table, 0, row);
    let _ = at;
    let stride = FAMILY.tables[table as usize - 1].columns[column].stride() as usize;
    assert_eq!(bytes.len(), stride);
    let base = scene::column_ptr(&mut core.scene, table, column as u32);
    // SAFETY: `cell` checked the row, and the column's rows are `stride` bytes.
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), base.add(row * stride), stride) };
}

/// Sets `mask` in a row's dirty byte and logs the row, as a writer does after its values (R40).
fn mark(core: &mut Core, table: u32, row: usize, mask: u8) {
    // SAFETY: `cell` checks the row, and the log is `1 + LOG_ROWS` words.
    unsafe {
        let dirty = cell::<u8>(core, table, 0, row);
        let old = dirty.read();
        dirty.write(old | mask);
        if old == 0 {
            let log = scene::log_ptr(&mut core.scene, table).cast::<u32>();
            let count = log.read();
            if count < LOG_ROWS {
                log.add(1 + count as usize).write(row as u32);
            }
            log.write(count + 1);
        }
    }
}

/// A write of the dirty groups `mask` of a row: random bytes in every column of those groups that TypeScript
/// writes, then the dirty byte and the log.
fn write_groups(core: &mut Core, random: &mut Random, table: u32, row: usize, mask: u8) {
    let desc = &FAMILY.tables[table as usize - 1];
    for (column, c) in desc.columns.iter().enumerate() {
        let Some(group) = c.group else { continue };
        let bit = desc.groups.iter().position(|g| *g == group).unwrap();
        if mask & (1 << bit) == 0 || !ts_writes(table, column) {
            continue;
        }
        let bytes: Vec<u8> = (0..c.stride()).map(|_| random.next() as u8).collect();
        put(core, table, column, row, &bytes);
    }
    mark(core, table, row, mask);
}

/// A random mask of `table`'s dirty groups, never empty.
fn some_groups(random: &mut Random, table: u32) -> u8 {
    let groups = FAMILY.tables[table as usize - 1].groups.len() as u32;
    let all = (1u32 << groups) - 1;
    (1 + random.below(u64::from(all))) as u8
}

/// A host and its core: the handles it holds, written and not yet written.
struct Host {
    core: Core,
    random: Random,
    live: [Vec<u32>; ROW_TABLES as usize],
    pool: [Vec<u32>; ROW_TABLES as usize],
}

impl Host {
    fn new(seed: u64) -> Self {
        Host {
            core: core(),
            random: Random::new(seed),
            live: Default::default(),
            pool: Default::default(),
        }
    }

    /// One frame's writes: creates, writes of some groups, frees, in every row table. Two hosts of one seed make
    /// the same ones.
    fn writes(&mut self) {
        let Host {
            core,
            random,
            live,
            pool,
        } = self;
        for table in 1..=ROW_TABLES {
            let at = table as usize - 1;
            // now and then more creates than the log holds
            let burst = table == 1 && random.below(9) == 0;
            let creates = if burst { 110 } else { random.below(6) };
            for _ in 0..creates {
                let handle = scene::try_alloc(&mut core.scene, table);
                if handle == 0 {
                    break;
                }
                if random.below(6) == 0 {
                    // a handle waiting in the host's pool
                    pool[at].push(handle);
                } else {
                    let mask = some_groups(random, table);
                    write_groups(core, random, table, row(handle), mask);
                    live[at].push(handle);
                }
            }
            // a pooled handle gets its first write
            if !pool[at].is_empty() && random.below(3) == 0 {
                let handle = pool[at].remove(0);
                let mask = some_groups(random, table);
                write_groups(core, random, table, row(handle), mask);
                live[at].push(handle);
            }
            for _ in 0..random.below(9) {
                if live[at].is_empty() {
                    break;
                }
                let handle = live[at][random.below(live[at].len() as u64) as usize];
                let mask = some_groups(random, table);
                write_groups(core, random, table, row(handle), mask);
            }
            for _ in 0..random.below(4) {
                // mostly a written row, sometimes one never written
                let from = if random.below(5) == 0 {
                    &mut pool[at]
                } else {
                    &mut live[at]
                };
                if from.is_empty() {
                    continue;
                }
                let handle = from.swap_remove(random.below(from.len() as u64) as usize);
                scene::free(&mut core.scene, table, handle);
            }
        }
    }
}

/// The page's frame: `frame_begin`, the writes, the packet.
fn page_frame(
    host: &mut Host,
    settings: &FrameSettings,
    writes: impl FnOnce(&mut Host),
) -> Vec<u8> {
    assert_eq!(
        frame::frame_begin(&mut host.core, &capacities(), settings),
        Status::Ok
    );
    writes(host);
    let mut out = vec![0u8; 1 << 20];
    let length = packet::pack(&mut host.core, &mut out) as usize;
    assert_ne!(length, 0, "the packet did not fit");
    out.truncate(length);
    out
}

/// The worker's frame: `frame_begin` with the packet's records, the packet, `plan`. Returns whether the packet was
/// applied.
fn worker_frame(core: &mut Core, bytes: &[u8]) -> bool {
    let (capacities, settings) = packet::frame_records(bytes).expect("a packet's frame records");
    assert_eq!(frame::frame_begin(core, &capacities, &settings), Status::Ok);
    let applied = packet::apply(core, bytes);
    frame::plan(core);
    applied
}

/// A core written directly: `frame_begin`, the writes, `plan`.
fn direct_frame(host: &mut Host, settings: &FrameSettings, writes: impl FnOnce(&mut Host)) {
    assert_eq!(
        frame::frame_begin(&mut host.core, &capacities(), settings),
        Status::Ok
    );
    writes(host);
    frame::plan(&mut host.core);
}

/// The rows the last scene stage read as written with their masks, and the rows it freed, each in row order; and
/// whether the table was read whole.
fn read_rows(core: &Core, table: u32) -> (Vec<(u32, u8)>, Vec<u32>, bool) {
    let mut rows = written(core, table);
    rows.sort_unstable();
    let published = core.frame.scene.written(table);
    // SAFETY: read between the stage that published it and the next `frame_begin`, with no free in between.
    let mut freed = unsafe { published.freed() }.to_vec();
    freed.sort_unstable();
    (rows, freed, published.whole)
}

/// The sections of a packet: each one's header.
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

/// Every column TypeScript writes, and `gen`, of every row table: the same bytes in both cores.
fn assert_host_columns_equal(a: &mut Core, b: &mut Core, what: &str) {
    for table in 1..=ROW_TABLES {
        let columns = FAMILY.tables[table as usize - 1].columns.len();
        for column in 1..columns {
            if column > 1 && !ts_writes(table, column) {
                continue;
            }
            let name = FAMILY.tables[table as usize - 1].columns[column].name;
            assert!(
                column_bytes(a, table, column) == column_bytes(b, table, column),
                "{what}: table {table} column {name} differs"
            );
        }
    }
}

/// Every column of tables 1 to 9, the core's own included: the same bytes in both cores.
fn assert_tables_equal(a: &mut Core, b: &mut Core, what: &str) {
    for table in 1..=9 {
        for column in 0..FAMILY.tables[table as usize - 1].columns.len() {
            let name = FAMILY.tables[table as usize - 1].columns[column].name;
            assert!(
                column_bytes(a, table, column) == column_bytes(b, table, column),
                "{what}: table {table} column {name} differs"
            );
        }
    }
}

/// What a worker's plan read is what the directly written core's read: the rows, their masks, the frees.
fn assert_plans_equal(worker: &mut Core, direct: &mut Core, what: &str) {
    for table in 1..=ROW_TABLES {
        assert_eq!(
            read_rows(worker, table),
            read_rows(direct, table),
            "{what}: table {table}'s written rows"
        );
    }
    let (w, d) = (diagnostics(worker), diagnostics(direct));
    assert_eq!(w.rows_live, d.rows_live, "{what}: live rows");
    assert_eq!(w.log_overflows, d.log_overflows, "{what}: log overflows");
}

// --- Random frames ---------------------------------------------------------------------------------------------------

/// The columns layout revision 2 added for TypeScript to write, by table and name. The packet's column lists are
/// read from the descriptors, so these travel without a line of the packet's code naming them.
const REVISION_2: [(u32, &str); 3] = [
    (DRAWABLE, "caster_batch"),
    (BATCH, "fade_batch"),
    (BATCH, "material_count"),
];

/// The index of the column of `table` named `name`.
fn column_named(table: u32, name: &str) -> usize {
    FAMILY.tables[table as usize - 1]
        .columns
        .iter()
        .position(|column| column.name == name)
        .unwrap_or_else(|| panic!("table {table} has no column {name}"))
}

#[test]
fn random_frames_through_a_packet_leave_the_worker_equal_to_a_core_written_directly() {
    for seed in [1u64, 2, 3, 4] {
        let mut page = Host::new(seed);
        let mut direct = Host::new(seed);
        let mut worker = core();
        let mut kinds = (0, 0, 0);
        let mut carried = [false; REVISION_2.len()];
        for number in 1..=60u32 {
            let flags = if number % 17 == 0 {
                frame_flags::FULL_RESYNC
            } else {
                0
            };
            let settings = settings(number, flags);
            let bytes = page_frame(&mut page, &settings, Host::writes);
            direct_frame(&mut direct, &settings, Host::writes);
            let what = format!("seed {seed} frame {number}");
            assert!(worker_frame(&mut worker, &bytes), "{what}: not applied");

            for section in &sections(&bytes)[1..] {
                if section.flags & section_flags::WHOLE != 0 {
                    kinds.0 += 1;
                } else if section.table == 1 {
                    kinds.1 += 1;
                } else {
                    kinds.2 += 1;
                }
            }
            // the page, which only packed, holds what a core written directly holds
            assert_host_columns_equal(&mut page.core, &mut direct.core, &what);
            for table in 1..=ROW_TABLES {
                assert_eq!(
                    read_rows(&page.core, table),
                    read_rows(&direct.core, table),
                    "{what}: the page's read of table {table}"
                );
            }
            // the worker holds it too, with what its own plan computed, and its plan read the same rows
            assert_tables_equal(&mut worker, &mut direct.core, &what);
            assert_plans_equal(&mut worker, &mut direct.core, &what);
            assert_eq!(diagnostics(&mut worker).stale_writes, 0, "{what}");
            // by name: the columns revision 2 added arrive with the page's values
            for (at, &(table, name)) in REVISION_2.iter().enumerate() {
                let column = column_named(table, name);
                assert!(ts_writes(table, column), "{name} is TypeScript's to write");
                let on_the_page = column_bytes(&mut page.core, table, column);
                assert!(
                    on_the_page == column_bytes(&mut worker, table, column),
                    "{what}: {name} did not travel"
                );
                carried[at] |= on_the_page.iter().any(|&byte| byte != 0);
            }
        }
        assert_eq!(carried, [true; REVISION_2.len()], "seed {seed}");
        // the frames held whole tables, drawable sections of several masks, and the other tables' sections
        assert!(kinds.0 > 0 && kinds.1 > 60 && kinds.2 > 0, "{kinds:?}");
    }
}

// --- One frame, by hand ----------------------------------------------------------------------------------------------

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

/// A page and a worker after one frame that created `count` drawables.
fn page_and_worker(count: u32) -> (Host, Core, Vec<u32>) {
    let mut page = Host::new(0);
    let mut worker = core();
    let mut handles = Vec::new();
    let bytes = page_frame(&mut page, &settings(1, 0), |host| {
        for i in 0..count {
            handles.push(create(&mut host.core, i as f32));
        }
    });
    assert!(worker_frame(&mut worker, &bytes));
    (page, worker, handles)
}

#[test]
fn moved_rows_travel_as_one_section_with_the_transform_columns_only() {
    let (mut page, mut worker, handles) = page_and_worker(40);
    let bytes = page_frame(&mut page, &settings(2, 0), |host| {
        for &handle in handles.iter().rev().step_by(2) {
            write_world(&mut host.core, handle, 7.0, LOG_ROWS);
        }
    });
    let all = sections(&bytes);
    // the frame section, then the drawables' one
    assert_eq!(all.len(), 2);
    assert_eq!((all[0].table, all[0].flags), (0, section_flags::WHOLE));
    let moved = &all[1];
    assert_eq!((moved.table, moved.rows, moved.flags), (1, 20, 0));
    // `gen` (column 1) and `world`
    assert_eq!(moved.column_mask, (1 << 1) | (1 << Drawable::world.index()));
    // header, indices, dirty bytes, generations, matrices
    assert_eq!(moved.byte_length, 24 + 20 * 4 + 20 + 40 + 20 * 64);

    assert!(worker_frame(&mut worker, &bytes));
    // the worker's plan read the rows in the page's order, each with the page's mask
    let expected: Vec<(u32, u8)> = handles
        .iter()
        .rev()
        .step_by(2)
        .map(|&handle| (index_of(handle), group("TRANSFORM")))
        .collect();
    assert_eq!(written(&worker, DRAWABLE), expected);
    assert_eq!(written(&page.core, DRAWABLE), expected);
    for (i, &handle) in handles.iter().enumerate() {
        let moved = (handles.len() - 1 - i) % 2 == 0;
        let value = if moved { 7.0 } else { i as f32 };
        assert_eq!(world(&mut worker, handle), matrix(value));
        // R36 on the worker: the matrix of the frame before, copied by the worker's own `frame_begin`
        assert_eq!(prev_world(&mut worker, handle), matrix(i as f32));
    }
}

#[test]
fn a_table_whose_log_overflowed_travels_whole_and_the_worker_reads_it_whole() {
    let (mut page, mut worker, handles) = page_and_worker(40);
    let mut direct = Host::new(0);
    direct_frame(&mut direct, &settings(1, 0), |host| {
        for i in 0..40 {
            create(&mut host.core, i as f32);
        }
    });

    // more rows written than the log holds, one freed in the same frame
    let writes = |host: &mut Host| {
        for i in 0..LOG_ROWS + 20 {
            create(&mut host.core, 100.0 + i as f32);
        }
        scene::free(&mut host.core.scene, DRAWABLE, handles[3]);
    };
    let bytes = page_frame(&mut page, &settings(2, 0), writes);
    direct_frame(&mut direct, &settings(2, 0), writes);

    let all = sections(&bytes);
    assert_eq!(all.len(), 2);
    let whole = &all[1];
    assert_eq!((whole.table, whole.flags), (1, section_flags::WHOLE));
    // every row below the high-water mark, row 0 included
    assert_eq!(whole.rows, 1 + 40 + LOG_ROWS + 20);

    assert!(worker_frame(&mut worker, &bytes));
    let (rows, freed, was_whole) = read_rows(&worker, DRAWABLE);
    assert!(was_whole);
    assert_eq!(rows.len() as u32, 40 - 1 + LOG_ROWS + 20);
    assert!(rows.iter().all(|&(_, mask)| mask == all_groups()));
    assert_eq!(freed, [index_of(handles[3])]);
    assert_tables_equal(&mut worker, &mut direct.core, "whole");
    assert_plans_equal(&mut worker, &mut direct.core, "whole");
    assert_eq!(diagnostics(&mut worker).log_overflows, 1);
    assert_eq!(diagnostics(&mut worker).stale_writes, 0);
}

#[test]
fn a_freed_row_and_its_reuse_cross_in_two_packets_and_the_old_handle_is_stale_on_the_worker() {
    let (mut page, mut worker, handles) = page_and_worker(3);
    let old = handles[1];

    let bytes = page_frame(&mut page, &settings(2, 0), |host| {
        scene::free(&mut host.core.scene, DRAWABLE, old);
    });
    // the free is a row with a zero mask and no column but `gen`
    let all = sections(&bytes);
    assert_eq!(all.len(), 2);
    assert_eq!((all[1].rows, all[1].column_mask), (1, 1 << 1));
    assert!(worker_frame(&mut worker, &bytes));
    let (rows, freed, _) = read_rows(&worker, DRAWABLE);
    assert!(rows.is_empty());
    assert_eq!(freed, [index_of(old)]);
    assert_eq!(diagnostics(&mut worker).rows_live[DRAWABLE as usize], 2);
    // the row is zero and its generation bumped, as on the page
    assert_eq!(world(&mut worker, old), matrix(0.0));
    let gen = |core: &mut Core| read::<u16>(core, DRAWABLE, 1, row(old));
    assert_eq!((gen(&mut page.core), gen(&mut worker)), (1, 1));

    // the next frame hands the row out again, at the new generation
    let mut new = 0;
    let bytes = page_frame(&mut page, &settings(3, 0), |host| {
        new = create(&mut host.core, 9.0);
    });
    assert_eq!((index_of(new), generation_of(new)), (index_of(old), 1));
    assert!(worker_frame(&mut worker, &bytes));
    assert_eq!(
        written(&worker, DRAWABLE),
        [(index_of(new), all_groups())],
        "a row created again is read with every group"
    );
    assert_eq!(world(&mut worker, new), matrix(9.0));
    assert_eq!(prev_world(&mut worker, new), matrix(9.0));
    assert_eq!(diagnostics(&mut worker).rows_live[DRAWABLE as usize], 3);
    assert_eq!(diagnostics(&mut worker).stale_writes, 0);

    // the worker's own table refuses the old handle, and takes the new one
    scene::free(&mut worker.scene, DRAWABLE, old);
    assert_eq!(diagnostics(&mut worker).stale_writes, 1);
    scene::free(&mut worker.scene, DRAWABLE, new);
    assert_eq!(diagnostics(&mut worker).stale_writes, 1);
}

#[test]
fn a_row_of_another_generation_is_refused_and_counted_and_a_full_resync_brings_the_worker_back() {
    let (mut page, mut worker, handles) = page_and_worker(3);
    let old = handles[1];

    // the packet that carries the free never reaches the worker
    let _lost = page_frame(&mut page, &settings(2, 0), |host| {
        scene::free(&mut host.core.scene, DRAWABLE, old);
    });
    let mut new = 0;
    let bytes = page_frame(&mut page, &settings(3, 0), |host| {
        new = create(&mut host.core, 9.0);
        write_world(&mut host.core, handles[0], 5.0, LOG_ROWS);
    });
    assert_eq!(index_of(new), index_of(old));
    assert!(worker_frame(&mut worker, &bytes));
    // the worker's row is still the old generation's: the write is refused, the other row's is taken
    assert_eq!(diagnostics(&mut worker).stale_writes, 1);
    assert_eq!(world(&mut worker, old), matrix(1.0));
    assert_eq!(read::<u16>(&mut worker, DRAWABLE, 1, row(old)), 0);
    assert_eq!(world(&mut worker, handles[0]), matrix(5.0));
    assert_eq!(
        written(&worker, DRAWABLE),
        [(index_of(handles[0]), group("TRANSFORM"))]
    );

    // a full resync replaces the worker's rows with the page's
    let bytes = page_frame(&mut page, &settings(4, frame_flags::FULL_RESYNC), |_| {});
    assert!(worker_frame(&mut worker, &bytes));
    assert_eq!(read::<u16>(&mut worker, DRAWABLE, 1, row(new)), 1);
    assert_eq!(world(&mut worker, new), matrix(9.0));
    assert_host_columns_equal(&mut worker, &mut page.core, "after the resync");
    assert_eq!(
        read_rows(&worker, DRAWABLE),
        read_rows(&page.core, DRAWABLE)
    );
    assert_eq!(diagnostics(&mut worker).stale_writes, 1);
}

#[test]
fn a_full_resync_fills_a_new_worker() {
    let (mut page, _, handles) = page_and_worker(30);
    let _ = page_frame(&mut page, &settings(2, 0), |host| {
        for &handle in &handles[10..20] {
            scene::free(&mut host.core.scene, DRAWABLE, handle);
        }
    });
    // a worker made now has seen neither frame
    let mut worker = core();
    let bytes = page_frame(&mut page, &settings(3, frame_flags::FULL_RESYNC), |host| {
        write_world(&mut host.core, handles[0], 4.0, LOG_ROWS);
        scene::free(&mut host.core.scene, DRAWABLE, handles[29]);
    });
    assert!(worker_frame(&mut worker, &bytes));
    assert_host_columns_equal(&mut worker, &mut page.core, "a new worker");
    assert_eq!(
        read_rows(&worker, DRAWABLE).0,
        read_rows(&page.core, DRAWABLE).0
    );
    assert_eq!(diagnostics(&mut worker).rows_live[DRAWABLE as usize], 19);
    assert_eq!(diagnostics(&mut worker).stale_writes, 0);

    // and the frames after it are ordinary ones: a freed row's reuse arrives at the page's generation
    let mut new = 0;
    let bytes = page_frame(&mut page, &settings(4, 0), |host| {
        new = create(&mut host.core, 6.0);
    });
    assert_eq!(generation_of(new), 1);
    assert!(worker_frame(&mut worker, &bytes));
    assert_eq!(world(&mut worker, new), matrix(6.0));
    assert_eq!(diagnostics(&mut worker).stale_writes, 0);
    assert_host_columns_equal(&mut worker, &mut page.core, "the frame after");
}

#[test]
fn a_full_resync_from_a_page_made_anew_frees_the_rows_the_worker_holds_above_the_pages_mark() {
    // the worker holds 40 drawables of a page that is then made anew (its core disposed and made again)
    let (_, mut worker, old) = page_and_worker(40);
    assert_eq!(diagnostics(&mut worker).rows_live[DRAWABLE as usize], 40);

    // the new page has handed out 5 rows: its whole table ends at row 6, below 35 rows the worker holds live
    let mut page = Host::new(0);
    let mut handles = Vec::new();
    let bytes = page_frame(&mut page, &settings(2, frame_flags::FULL_RESYNC), |host| {
        for i in 0..5 {
            handles.push(create(&mut host.core, 100.0 + i as f32));
        }
    });
    let drawables = sections(&bytes)[1];
    assert_eq!((drawables.table, drawables.rows), (DRAWABLE, 6));
    assert!(worker_frame(&mut worker, &bytes));

    // the worker's live rows are the page's and no others, and its plan freed the rest
    let (rows, freed, whole) = read_rows(&worker, DRAWABLE);
    assert!(whole);
    assert_eq!(rows, read_rows(&page.core, DRAWABLE).0);
    assert_eq!(
        freed,
        old[5..].iter().map(|&h| index_of(h)).collect::<Vec<_>>()
    );
    assert_eq!(diagnostics(&mut worker).rows_live[DRAWABLE as usize], 5);
    assert_eq!(diagnostics(&mut worker).stale_writes, 0);
    for &handle in &handles {
        assert_eq!(world(&mut worker, handle), world(&mut page.core, handle));
    }

    // a row above the old mark that the new page hands out later arrives as any new row does
    let mut new = 0;
    let bytes = page_frame(&mut page, &settings(3, 0), |host| {
        new = create(&mut host.core, 7.0);
    });
    assert_eq!((index_of(new), generation_of(new)), (6, 0));
    assert!(worker_frame(&mut worker, &bytes));
    assert_eq!(world(&mut worker, new), matrix(7.0));
    assert_eq!(read::<u16>(&mut worker, DRAWABLE, 1, row(new)), 0);
    assert_eq!(diagnostics(&mut worker).rows_live[DRAWABLE as usize], 6);
    assert_eq!(diagnostics(&mut worker).stale_writes, 0);
    assert_eq!(
        read_rows(&worker, DRAWABLE).0,
        read_rows(&page.core, DRAWABLE).0
    );
}

/// `packet`, a resync, as the page's feed sends it while the worker has applied none of this page module's packets
/// (`worker/packetFeed.ts`): flagged `NEW_PAGE`.
fn of_a_new_page(mut packet: Vec<u8>) -> Vec<u8> {
    let mut header = PacketHeader::decode(&packet).unwrap();
    header.flags |= packet_flags::NEW_PAGE;
    header.encode_into(&mut packet).unwrap();
    packet
}

#[test]
fn a_row_of_a_new_page_has_no_previous_matrix_of_the_object_that_had_it() {
    let (mut old_page, mut worker, old) = page_and_worker(4);
    // the page is made again, and hands the same rows to other objects, at the same generations
    let mut page = Host::new(0);
    let mut new = Vec::new();
    let bytes = page_frame(&mut page, &settings(2, frame_flags::FULL_RESYNC), |host| {
        for i in 0..2 {
            new.push(create(&mut host.core, 50.0 + i as f32));
        }
    });
    assert_eq!(new[..], old[..2]);
    assert!(worker_frame(&mut worker, &of_a_new_page(bytes)));
    for (i, &handle) in new.iter().enumerate() {
        assert_eq!(world(&mut worker, handle), matrix(50.0 + i as f32));
        assert_eq!(
            prev_world(&mut worker, handle),
            matrix(50.0 + i as f32),
            "the drawable of the page before is no part of this one's motion"
        );
    }
    let live = diagnostics(&mut worker).rows_live[DRAWABLE as usize];
    assert_eq!(live, 2, "each row is live once, and the others are gone");
    assert_eq!(diagnostics(&mut worker).stale_writes, 0);

    // the frame after is an ordinary one: a row that moves has its motion
    let bytes = page_frame(&mut page, &settings(3, 0), |host| {
        write_world(&mut host.core, new[0], 60.0, LOG_ROWS);
    });
    assert!(worker_frame(&mut worker, &bytes));
    assert_eq!(world(&mut worker, new[0]), matrix(60.0));
    assert_eq!(prev_world(&mut worker, new[0]), matrix(50.0));

    // and a resync of the page the worker knows keeps the motion of what moved in it
    let bytes = page_frame(&mut page, &settings(4, frame_flags::FULL_RESYNC), |host| {
        write_world(&mut host.core, new[0], 70.0, LOG_ROWS);
    });
    assert!(worker_frame(&mut worker, &bytes));
    assert_eq!(prev_world(&mut worker, new[0]), matrix(60.0));
    // (the page that died sends nothing more)
    let _ = &mut old_page;
}

#[test]
fn a_row_the_worker_retired_is_a_new_pages_to_use() {
    // a page that made and freed objects until the first row's generations ran out
    let mut page = Host::new(0);
    let mut worker = core();
    for number in 1..=LAST_GENERATION as u32 * 2 {
        let bytes = page_frame(&mut page, &settings(number, 0), |host| {
            match host.live[0].pop() {
                Some(handle) => scene::free(&mut host.core.scene, DRAWABLE, handle),
                None => {
                    let handle = create(&mut host.core, 1.0);
                    host.live[0].push(handle);
                }
            }
        });
        assert!(worker_frame(&mut worker, &bytes));
    }
    assert_eq!(
        read::<u16>(&mut worker, DRAWABLE, 1, 1),
        LAST_GENERATION,
        "row 1 is retired"
    );

    let mut page = Host::new(0);
    let mut first = 0;
    let bytes = page_frame(&mut page, &settings(5000, frame_flags::FULL_RESYNC), |host| {
        first = create(&mut host.core, 2.0);
    });
    assert_eq!((index_of(first), generation_of(first)), (1, 0));
    assert!(worker_frame(&mut worker, &of_a_new_page(bytes)));
    assert_eq!(world(&mut worker, first), matrix(2.0));
    assert_eq!(diagnostics(&mut worker).rows_live[DRAWABLE as usize], 1);
    assert_eq!(diagnostics(&mut worker).stale_writes, 0);
}

#[test]
fn a_merged_packet_of_a_new_page_still_says_so() {
    let (_, mut worker, old) = page_and_worker(3);
    let mut page = Host::new(0);
    let mut new = 0;
    let bytes = page_frame(&mut page, &settings(2, frame_flags::FULL_RESYNC), |host| {
        new = create(&mut host.core, 50.0);
    });
    let older = of_a_new_page(bytes);
    let newer = page_frame(&mut page, &settings(3, 0), |host| {
        write_world(&mut host.core, new, 51.0, LOG_ROWS);
    });
    let mut merged = vec![0u8; 1 << 20];
    let length = packet::merge(&mut page.core, &older, &newer, &mut merged) as usize;
    assert_ne!(length, 0, "the merge failed");
    merged.truncate(length);
    assert_eq!(new, old[0]);
    assert!(worker_frame(&mut worker, &merged));
    assert_eq!(prev_world(&mut worker, new), matrix(51.0));
}

#[test]
fn the_frame_tables_travel_whole() {
    let mut page = Host::new(0);
    let mut worker = core();
    let frame_settings = FrameSettings {
        frame: 1,
        view_count: 2,
        pass_count: 3,
        cascade_count: 1,
        ..FrameSettings::default()
    };
    // the rows each of tables 6 to 9 and 20 holds this frame: the view inputs are a block of `vis_slots` rows a
    // view, and the views' parameters a row a view (layout revision 7)
    let frame_tables = [6, 7, 8, 9, 20u32];
    let rows = [2 * 32, 2, 3, 1, 2];
    let bytes = page_frame(&mut page, &frame_settings, |host| {
        for (table, rows) in frame_tables.into_iter().zip(rows) {
            let desc = &FAMILY.tables[table as usize - 1];
            for (column, c) in desc.columns.iter().enumerate() {
                if !ts_writes(table, column) || c.name == "dirty" {
                    continue;
                }
                for row in 0..rows {
                    let bytes: Vec<u8> =
                        (0..c.stride()).map(|_| host.random.next() as u8).collect();
                    put(&mut host.core, table, column, row, &bytes);
                }
            }
        }
    });
    let all = sections(&bytes);
    let tables: Vec<(u32, u32, u32)> = all.iter().map(|s| (s.table, s.rows, s.flags)).collect();
    let whole = section_flags::WHOLE;
    assert_eq!(
        tables,
        [
            (0, 0, whole),
            (6, 64, whole),
            (7, 2, whole),
            (8, 3, whole),
            (9, 1, whole),
            (20, 2, whole)
        ]
    );

    // the worker's frame is the page's: its capacities and its settings
    let (capacities_read, settings_read) = packet::frame_records(&bytes).unwrap();
    assert_eq!(capacities_read.vis_slots, 32);
    assert_eq!((settings_read.view_count, settings_read.pass_count), (2, 3));
    assert_eq!(
        frame::frame_begin(&mut worker, &capacities_read, &settings_read),
        Status::Ok
    );
    assert!(packet::apply(&mut worker, &bytes));
    for table in frame_tables {
        for column in 0..FAMILY.tables[table as usize - 1].columns.len() {
            if ts_writes(table, column) {
                assert!(
                    column_bytes(&mut worker, table, column)
                        == column_bytes(&mut page.core, table, column),
                    "table {table} column {column}"
                );
            }
        }
    }
}

/// Random bytes in every column TypeScript writes of rows `0..rows` of the list or table `table`, without the dirty
/// byte or the log.
fn fill_rows(host: &mut Host, table: u32, rows: usize) {
    let desc = &FAMILY.tables[table as usize - 1];
    for (column, c) in desc.columns.iter().enumerate() {
        if !ts_writes(table, column) || c.name == "dirty" {
            continue;
        }
        for row in 0..rows {
            let bytes: Vec<u8> = (0..c.stride()).map(|_| host.random.next() as u8).collect();
            put(&mut host.core, table, column, row, &bytes);
        }
    }
}

#[test]
fn revision_7s_tables_travel_the_lod_groups_as_rows_and_the_overlay_and_view_parameters_by_their_counts(
) {
    const OVERLAY_VERTEX: u32 = 17;
    const OVERLAY_RANGE: u32 = 18;
    const LOD_GROUP: u32 = 19;
    const VIEW_PARAMS: u32 = 20;
    let caps = Capacities {
        overlay_vertices: 16,
        overlay_ranges: 8,
        lod_groups: 8,
        ..capacities()
    };
    let frame_settings = |number: u32, vertices: u32, ranges: u32| FrameSettings {
        frame: number,
        view_count: 2,
        overlay_vertex_count: vertices,
        overlay_range_count: ranges,
        ..FrameSettings::default()
    };
    let mut page = Host::new(5);
    let mut worker = core();
    let mut groups = Vec::new();

    for (number, vertices, ranges) in [(1u32, 5u32, 3u32), (2, 2, 0)] {
        let settings = frame_settings(number, vertices, ranges);
        assert_eq!(
            frame::frame_begin(&mut page.core, &caps, &settings),
            Status::Ok
        );
        // three groups the first frame; one of them written again, one freed the second
        if number == 1 {
            for _ in 0..3 {
                let handle = scene::try_alloc(&mut page.core.scene, LOD_GROUP);
                assert_ne!(handle, 0);
                let Host { core, random, .. } = &mut page;
                write_groups(core, random, LOD_GROUP, row(handle), 1);
                groups.push(handle);
            }
        } else {
            let Host { core, random, .. } = &mut page;
            write_groups(core, random, LOD_GROUP, row(groups[1]), 1);
            scene::free(&mut page.core.scene, LOD_GROUP, groups[2]);
        }
        fill_rows(&mut page, OVERLAY_VERTEX, vertices as usize);
        fill_rows(&mut page, OVERLAY_RANGE, ranges as usize);
        fill_rows(&mut page, VIEW_PARAMS, 2);
        let mut bytes = vec![0u8; 1 << 16];
        let length = packet::pack(&mut page.core, &mut bytes) as usize;
        assert_ne!(length, 0);
        bytes.truncate(length);

        // the sections: the groups as rows, the three lists whole at the frame's counts
        let all = sections(&bytes);
        let of = |table: u32| -> Vec<(u32, u32)> {
            all.iter()
                .filter(|s| s.table == table)
                .map(|s| (s.rows, s.flags))
                .collect()
        };
        let whole = section_flags::WHOLE;
        if number == 1 {
            assert_eq!(of(LOD_GROUP), [(3, 0)]);
            assert_eq!(of(OVERLAY_RANGE), [(3, whole)]);
        } else {
            // the free (a zero mask), then the write
            assert_eq!(of(LOD_GROUP), [(1, 0), (1, 0)]);
            assert_eq!(of(OVERLAY_RANGE), []);
        }
        assert_eq!(of(OVERLAY_VERTEX), [(vertices, whole)]);
        assert_eq!(of(VIEW_PARAMS), [(2, whole)]);

        // the worker's tables are the page's
        assert!(worker_frame(&mut worker, &bytes), "frame {number}");
        for table in [OVERLAY_VERTEX, OVERLAY_RANGE, VIEW_PARAMS] {
            let desc = &FAMILY.tables[table as usize - 1];
            let rows = match table {
                OVERLAY_VERTEX => vertices,
                OVERLAY_RANGE => ranges,
                _ => 2,
            } as usize;
            for (column, c) in desc.columns.iter().enumerate() {
                if ts_writes(table, column) {
                    let length = rows * c.stride() as usize;
                    assert!(
                        column_bytes(&mut worker, table, column)[..length]
                            == column_bytes(&mut page.core, table, column)[..length],
                        "frame {number}: table {table} column {}",
                        c.name
                    );
                }
            }
        }
        for column in 1..FAMILY.tables[LOD_GROUP as usize - 1].columns.len() {
            if column == 1 || ts_writes(LOD_GROUP, column) {
                assert!(
                    column_bytes(&mut worker, LOD_GROUP, column)
                        == column_bytes(&mut page.core, LOD_GROUP, column),
                    "frame {number}: table 19 column {column}"
                );
            }
        }
        assert_eq!(
            read_rows(&worker, LOD_GROUP),
            read_rows(&page.core, LOD_GROUP),
            "frame {number}: table 19's written and freed rows"
        );
    }
}

// --- Packets the worker must not take --------------------------------------------------------------------------------

/// Where `PacketHeader.abi_version` is: after the record's 4-byte header and `magic`.
const ABI_VERSION_AT: usize = 8;

#[test]
fn a_packet_of_another_layout_version_is_dropped_and_counted() {
    let (mut page, mut worker, handles) = page_and_worker(8);
    let mut bytes = page_frame(&mut page, &settings(2, 0), |host| {
        write_world(&mut host.core, handles[2], 3.0, LOG_ROWS);
    });
    assert_eq!(
        bytes[ABI_VERSION_AT..ABI_VERSION_AT + 4],
        render_abi::ABI_VERSION.to_le_bytes()
    );
    let good = bytes.clone();
    bytes[ABI_VERSION_AT] ^= 1;

    // such a packet gives the host no frame records, and a host that begins the frame anyway gets nothing applied
    assert!(packet::frame_records(&bytes).is_none());
    let (capacities, settings) = packet::frame_records(&good).unwrap();
    assert_eq!(
        frame::frame_begin(&mut worker, &capacities, &settings),
        Status::Ok
    );
    assert!(!packet::apply(&mut worker, &bytes));
    frame::plan(&mut worker);
    // counted as a dropped packet (layout revision 6), not as a stale write
    assert_eq!(diagnostics(&mut worker).packets_dropped, 1);
    assert_eq!(diagnostics(&mut worker).stale_writes, 0);
    assert!(written(&worker, DRAWABLE).is_empty());
    assert_eq!(world(&mut worker, handles[2]), matrix(2.0));

    // the same bytes with the version put back are applied
    assert_eq!(
        frame::frame_begin(&mut worker, &capacities, &settings),
        Status::Ok
    );
    assert!(packet::apply(&mut worker, &good));
    frame::plan(&mut worker);
    assert_eq!(world(&mut worker, handles[2]), matrix(3.0));
    assert_eq!(diagnostics(&mut worker).packets_dropped, 1);
    assert_eq!(diagnostics(&mut worker).stale_writes, 0);
}

#[test]
fn a_packet_is_applied_to_its_own_frame_only() {
    let (mut page, mut worker, handles) = page_and_worker(8);
    let bytes = page_frame(&mut page, &settings(2, 0), |host| {
        write_world(&mut host.core, handles[2], 3.0, LOG_ROWS);
    });
    // the worker began another frame: the `prev_world` copy of the packet's frame was not made
    assert_eq!(
        frame::frame_begin(&mut worker, &capacities(), &settings(7, 0)),
        Status::Ok
    );
    assert!(!packet::apply(&mut worker, &bytes));
    frame::plan(&mut worker);
    assert_eq!(world(&mut worker, handles[2]), matrix(2.0));
    assert_eq!(diagnostics(&mut worker).packets_dropped, 1);
    assert_eq!(diagnostics(&mut worker).stale_writes, 0);
}

#[test]
fn a_packet_that_does_not_fit_is_not_written() {
    let (mut page, _, handles) = page_and_worker(8);
    let writes = |host: &mut Host| {
        for &handle in &handles {
            write_world(&mut host.core, handle, 3.0, LOG_ROWS);
        }
    };
    assert_eq!(
        frame::frame_begin(&mut page.core, &capacities(), &settings(2, 0)),
        Status::Ok
    );
    writes(&mut page);
    let mut out = vec![0xAAu8; 4096];
    // the frame section, then one section of 8 rows: indices, dirty bytes, generations, matrices
    // (the frame section's 660 bytes became 668 when layout revision 7 grew `Capacities` by two words, and 712 when
    // layout revision 11 grew it by eleven, 716 and 720 when layout revision 15 did by one twice)
    let needed = 720 + 24 + 8 * 4 + 8 + 16 + 8 * 64;
    assert_eq!(packet::pack(&mut page.core, &mut out[..needed - 1]), 0);

    // the frame's rows were read all the same: the page resyncs on its next frame, and that packet fits
    let bytes = page_frame(&mut page, &settings(3, frame_flags::FULL_RESYNC), |_| {});
    let whole = &sections(&bytes)[1];
    assert_eq!((whole.table, whole.rows), (1, 9));
    let mut worker = core();
    assert!(worker_frame(&mut worker, &bytes));
    assert_eq!(world(&mut worker, handles[5]), matrix(3.0));

    // and a frame of the same writes fits in exactly the bytes it needs
    assert_eq!(
        frame::frame_begin(&mut page.core, &capacities(), &settings(4, 0)),
        Status::Ok
    );
    writes(&mut page);
    assert_eq!(
        packet::pack(&mut page.core, &mut out[..needed]) as usize,
        needed
    );
    assert!(out[needed..].iter().all(|&byte| byte == 0xAA));
}

/// Row 0 of every column of the row tables is the null handle's: nothing writes it, so it is zero. A write one row
/// past the end of a column lands on row 0 of the next one.
fn assert_row_zero_untouched(core: &mut Core, what: &str) {
    for table in 1..=ROW_TABLES {
        let desc = &FAMILY.tables[table as usize - 1];
        for (column, c) in desc.columns.iter().enumerate() {
            let bytes = column_bytes(core, table, column);
            assert!(
                bytes[..c.stride() as usize].iter().all(|&byte| byte == 0),
                "{what}: row 0 of table {table} column {} was written",
                c.name
            );
        }
    }
}

/// The core's own columns of the row tables: what no packet may write.
fn core_columns(core: &mut Core) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    for table in 1..=ROW_TABLES {
        for column in 2..FAMILY.tables[table as usize - 1].columns.len() {
            if !ts_writes(table, column) {
                out.push(column_bytes(core, table, column));
            }
        }
    }
    out
}

#[test]
fn truncated_and_corrupted_packets_are_refused_or_applied_inside_the_tables() {
    // packets of three kinds from one page: rows of several masks with frees, a whole table (frame 7 writes more
    // rows than the log holds, whatever the seed draws), a full resync
    // the seed: one whose draws leave the page's drawables below the table's end (the assertion on `mark` below);
    // the draws cover every material column, so a new column moves the sequence (13 since `field_shape`, 12 since
    // `f0_factor`, 11 before)
    let mut page = Host::new(13);
    let mut packets = Vec::new();
    for number in 1..=12u32 {
        let flags = if number == 12 {
            frame_flags::FULL_RESYNC
        } else {
            0
        };
        packets.push(page_frame(&mut page, &settings(number, flags), |host| {
            host.writes();
            if number == 7 {
                for i in 0..LOG_ROWS + 4 {
                    let handle = create(&mut host.core, i as f32);
                    host.live[DRAWABLE as usize - 1].push(handle);
                }
            }
        }));
    }
    let whole_drawables = |bytes: &Vec<u8>| {
        sections(bytes)[1..]
            .iter()
            .any(|s| s.table == DRAWABLE && s.flags & section_flags::WHOLE != 0)
    };
    assert!(whole_drawables(&packets[6]) && whole_drawables(&packets[11]));
    // the page's drawables end well below the table's last row, so a damaged row index can name a row the page has
    // never handed out: the resync at the end has to free what such a packet made live
    let mark = sections(&packets[11])[1].rows;
    assert!(
        mark > LOG_ROWS && mark < capacities().drawables - 8,
        "{mark}"
    );

    // the resync that brings each damaged worker back
    let resync = page_frame(&mut page, &settings(13, frame_flags::FULL_RESYNC), |_| {});

    // several seeds: each draws other damage
    for seed in DAMAGE_SEEDS {
        damaged_rounds(&packets, &resync, &mut page, mark, seed);
    }
}

/// The seeds [`damaged_rounds`] runs. What three of them found in a packet `apply` took:
/// - 99, round 1178: a header whose flags gained `MERGED` and two bits no flag names, so a drawable's row of another
///   generation was taken as one handed out again and its `prev_world` written;
/// - 99, from round 1: whole tables' generations past the last a handle can hold, taken as they came; one row so
///   taken (146) retired at its next free, and the resync could not bring it back;
/// - 1145, round 561: flags of exactly `MERGED`, the first cause without the unknown bits.
///
/// The draws follow the packets' lengths, so a layout revision moves them. 21 stands for the 8 before layout revision 15:
/// of the seeds 1 to 150 over its packets, 8 is the one whose damage names no row past the mark (the others, 1 to 20).
const DAMAGE_SEEDS: [u64; 8] = [99, 1145, 1, 2, 3, 5, 13, 21];

/// 4000 damaged copies of `packets`, drawn from `seed`, applied to a new worker, then `resync`.
fn damaged_rounds(packets: &[Vec<u8>], resync: &[u8], page: &mut Host, mark: u32, seed: u64) {
    let mut random = Random::new(seed);
    let mut worker = core();
    let (mut dropped, mut applied) = (0, 0);
    let mut above_the_mark = 0;
    for round in 0..4000u32 {
        let good = &packets[random.below(packets.len() as u64) as usize];
        let mut bytes = good.clone();
        match random.below(4) {
            // cut short
            0 => bytes.truncate(random.below(bytes.len() as u64) as usize),
            // a few bytes changed
            1 => {
                for _ in 0..1 + random.below(6) {
                    let at = random.below(bytes.len() as u64) as usize;
                    bytes[at] = random.next() as u8;
                }
            }
            // a word of the first kilobyte or so (the headers, the indices) replaced by a large or a small number
            2 => {
                let at = 4 * random.below((bytes.len() as u64 / 4).min(400)) as usize;
                let value = match random.below(4) {
                    0 => u32::MAX,
                    1 => random.below(1 << 22) as u32,
                    2 => random.below(300) as u32,
                    _ => random.next() as u32,
                };
                bytes[at..at + 4].copy_from_slice(&value.to_le_bytes());
            }
            // a row index of a section of written rows sent out of its table, or to another row
            _ => {
                let mut at = PacketHeader::STRIDE as usize;
                for section in sections(good) {
                    if section.table != 0 && section.flags == 0 && section.rows > 0 {
                        let row = random.below(u64::from(section.rows)) as usize;
                        let index = at + PacketSection::STRIDE as usize + 4 * row;
                        let value = [0, 255, 256, 257, 4_000_000, u32::MAX]
                            [random.below(6) as usize]
                            .wrapping_add(random.below(3) as u32);
                        bytes[index..index + 4].copy_from_slice(&value.to_le_bytes());
                        break;
                    }
                    at += section.byte_length as usize;
                }
            }
        }

        // the host begins the frame the good packet names, then applies what arrived
        let (capacities, settings) = packet::frame_records(good).unwrap();
        assert_eq!(
            frame::frame_begin(&mut worker, &capacities, &settings),
            Status::Ok
        );
        let before = core_columns(&mut worker);
        let (stale, refused) = {
            let d = diagnostics(&mut worker);
            (d.stale_writes, d.packets_dropped)
        };
        let was_applied = packet::apply(&mut worker, &bytes);
        let what = format!("seed {seed} round {round}");
        let after = diagnostics(&mut worker);
        if was_applied {
            applied += 1;
            assert_eq!(after.packets_dropped, refused, "{what}");
        } else {
            dropped += 1;
            assert_eq!(after.packets_dropped, refused + 1, "{what}");
            assert_eq!(after.stale_writes, stale, "{what}");
        }
        // no row holds a generation no handle can have
        for table in 1..=ROW_TABLES {
            let gens = column_bytes(&mut worker, table, 1);
            let past = gens
                .as_chunks::<2>()
                .0
                .iter()
                .position(|g| u16::from_le_bytes(*g) > LAST_GENERATION);
            assert_eq!(past, None, "{what}: table {table}'s generations");
        }
        assert!(before == core_columns(&mut worker), "{what}: a core column");
        assert_row_zero_untouched(&mut worker, &what);
        frame::plan(&mut worker);
        assert_row_zero_untouched(&mut worker, &what);
        above_the_mark += written(&worker, DRAWABLE)
            .iter()
            .filter(|(row, _)| *row >= mark)
            .count();
    }
    // both happened: packets refused whole, and packets taken with their bad rows skipped
    assert!(
        dropped > 500 && applied > 500,
        "seed {seed}: {dropped} {applied}"
    );

    // and the damage made rows live that the page has never handed out
    assert!(above_the_mark > 0, "seed {seed}");

    // a worker that took all that is brought back by a resync like any other: its live rows are the page's
    assert!(worker_frame(&mut worker, resync), "seed {seed}");
    assert_eq!(
        read_rows(&worker, DRAWABLE).0,
        read_rows(&page.core, DRAWABLE).0,
        "seed {seed}"
    );
    for table in 1..=ROW_TABLES {
        assert_eq!(
            diagnostics(&mut worker).rows_live[table as usize],
            diagnostics(&mut page.core).rows_live[table as usize],
            "seed {seed}: table {table}'s live rows after the resync"
        );
    }
    let _ = handle(1, 0);
}
