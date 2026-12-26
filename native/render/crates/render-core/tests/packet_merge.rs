//! The worker packet's merge (task B17; `api-and-models.md` section 10.7's round trip, its merged and resync cases):
//! page scene, `scene::packet::pack`, `scene::packet::merge`, `scene::packet::apply`, worker scene, compared column by
//! column for every table layout revision 6 packs (the row tables 1 to 5 and 14 to 16, and the frame's rows of tables
//! 6 to 9). Through the interface the two hosts use, with rows written as the TypeScript writer writes them (R40).
//!
//! The overlay's two lists (tables 17 and 18) are not packed (`scene::packet`'s doc: revision 6 has no count of
//! their filled rows); `overlay_lists_do_not_travel` pins that down.

mod common;

use common::*;
use render_abi::tables::section_flags;
use render_abi::{
    drawable_flags, packet_flags, Drawable, FrameSettings, PacketHeader, PacketSection, WireRecord,
    FAMILY,
};
use render_core::scene::handles::{generation_of, index_of};
use render_core::scene::packet;
use render_core::{frame, frame_flags, scene, Capacities, Core, Status};

const LOG_ROWS: u32 = 64;
/// Every row table revision 6 has.
const ROW_TABLES: [u32; 8] = [1, 2, 3, 4, 5, 14, 15, 16];
const VIS_SLOTS: u32 = 16;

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
        vis_slots: VIS_SLOTS,
        lights: 64,
        probes: 32,
        fog_volumes: 32,
        overlay_vertices: 64,
        overlay_ranges: 8,
        log_rows: LOG_ROWS,
        ..Capacities::default()
    }
}

/// Frame `number`'s settings: the view, pass and cascade counts change from frame to frame.
fn settings(number: u32, flags: u32) -> FrameSettings {
    FrameSettings {
        frame: number,
        flags,
        view_count: 1 + (number % 3) as u16,
        pass_count: 1 + (number % 5) as u16,
        cascade_count: (number % 4) as u16,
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

    fn below(&mut self, limit: u64) -> u64 {
        (self.next() >> 24) % limit
    }
}

fn ts_writes(table: u32, column: usize) -> bool {
    let c = &FAMILY.tables[table as usize - 1].columns[column];
    c.writer.ts_name() != "core" && c.name != "dirty" && c.name != "gen"
}

fn stride(table: u32, column: usize) -> usize {
    FAMILY.tables[table as usize - 1].columns[column].stride() as usize
}

/// The bytes of the first `rows` rows of column `column` of `table` (every reserved row for `None`).
fn column_bytes(core: &mut Core, table: u32, column: usize, rows: Option<usize>) -> Vec<u8> {
    let reserved = scene::capacity(&core.scene, table) as usize;
    let rows = rows.unwrap_or(reserved).min(reserved);
    let base = scene::column_ptr(&mut core.scene, table, column as u32);
    if base.is_null() {
        return Vec::new();
    }
    // SAFETY: the column holds `reserved` rows of its stride.
    unsafe { std::slice::from_raw_parts(base, rows * stride(table, column)) }.to_vec()
}

fn put(core: &mut Core, table: u32, column: usize, row: usize, bytes: &[u8]) {
    assert!((row as u32) < scene::capacity(&core.scene, table));
    assert_eq!(bytes.len(), stride(table, column));
    let base = scene::column_ptr(&mut core.scene, table, column as u32);
    // SAFETY: the row is inside the column.
    unsafe {
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), base.add(row * bytes.len()), bytes.len())
    };
}

/// The dirty byte and the log, as a writer sets them after its values (R40).
fn mark(core: &mut Core, table: u32, row: usize, mask: u8) {
    // SAFETY: the row is inside the table, and the log is `1 + LOG_ROWS` words.
    unsafe {
        let dirty = scene::column_ptr(&mut core.scene, table, 0).add(row);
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

fn all_of(table: u32) -> u8 {
    ((1u32 << FAMILY.tables[table as usize - 1].groups.len()) - 1) as u8
}

/// Random bytes in every column TypeScript writes of the groups in `mask`, then the dirty byte and the log.
fn write_groups(core: &mut Core, random: &mut Random, table: u32, row: usize, mask: u8) {
    let desc = &FAMILY.tables[table as usize - 1];
    for (column, c) in desc.columns.iter().enumerate() {
        if !ts_writes(table, column) {
            continue;
        }
        let in_mask = match c.group {
            Some(group) => {
                let bit = desc.groups.iter().position(|g| *g == group).unwrap();
                mask & (1 << bit) != 0
            }
            // a column of no group travels with every write
            None => true,
        };
        if in_mask {
            let bytes: Vec<u8> = (0..c.stride()).map(|_| random.next() as u8).collect();
            put(core, table, column, row, &bytes);
        }
    }
    mark(core, table, row, mask);
}

/// The rows each of tables 6 to 9 holds in a frame of `settings`.
fn frame_rows(table: u32, settings: &FrameSettings) -> usize {
    match table {
        6 => settings.view_count as usize * VIS_SLOTS as usize,
        7 => settings.view_count as usize,
        8 => settings.pass_count as usize,
        9 => settings.cascade_count as usize,
        _ => 0,
    }
}

/// The page: its core, and the handles it holds, written and not.
struct Page {
    core: Core,
    random: Random,
    live: Vec<Vec<u32>>,
    pool: Vec<Vec<u32>>,
    /// Rows freed and rows created, by table, since the test last took them.
    freed: Vec<(u32, u32)>,
    created: Vec<(u32, u32, u16)>,
}

impl Page {
    fn new(seed: u64) -> Self {
        Page {
            core: core(),
            random: Random::new(seed),
            live: vec![Vec::new(); ROW_TABLES.len()],
            pool: vec![Vec::new(); ROW_TABLES.len()],
            freed: Vec::new(),
            created: Vec::new(),
        }
    }

    fn create(&mut self, at: usize, written: bool) {
        let table = ROW_TABLES[at];
        let handle = scene::try_alloc(&mut self.core.scene, table);
        if handle == 0 {
            return;
        }
        if written {
            let mask = all_of(table);
            write_groups(&mut self.core, &mut self.random, table, row(handle), mask);
            self.live[at].push(handle);
            self.created
                .push((table, index_of(handle), generation_of(handle)));
        } else {
            self.pool[at].push(handle);
        }
    }

    /// One frame's random edits in every row table (create, change, free; a freed row is created again from the next
    /// frame on, the supply handing freed rows out first), and the frame's rows of tables 6 to 9.
    fn edits(&mut self, settings: &FrameSettings) {
        for (at, &table) in ROW_TABLES.iter().enumerate() {
            let burst = at == 0 && self.random.below(13) == 0;
            let creates = if burst {
                LOG_ROWS + 10
            } else {
                self.random.below(5) as u32
            };
            for _ in 0..creates {
                let written = self.random.below(6) != 0;
                self.create(at, written);
            }
            if !self.pool[at].is_empty() && self.random.below(3) == 0 {
                let handle = self.pool[at].remove(0);
                let mask = 1 + self.random.below(u64::from(all_of(table))) as u8;
                write_groups(&mut self.core, &mut self.random, table, row(handle), mask);
                self.live[at].push(handle);
                self.created
                    .push((table, index_of(handle), generation_of(handle)));
            }
            for _ in 0..self.random.below(8) {
                if self.live[at].is_empty() {
                    break;
                }
                let handle = self.live[at][self.random.below(self.live[at].len() as u64) as usize];
                let mask = 1 + self.random.below(u64::from(all_of(table))) as u8;
                write_groups(&mut self.core, &mut self.random, table, row(handle), mask);
            }
            for _ in 0..self.random.below(4) {
                let from = if self.random.below(5) == 0 {
                    &mut self.pool[at]
                } else {
                    &mut self.live[at]
                };
                if from.is_empty() {
                    continue;
                }
                let handle = from.swap_remove(self.random.below(from.len() as u64) as usize);
                scene::free(&mut self.core.scene, table, handle);
                self.freed.push((table, index_of(handle)));
            }
        }
        for table in 6..=9u32 {
            for column in 0..FAMILY.tables[table as usize - 1].columns.len() {
                if !ts_writes(table, column) {
                    continue;
                }
                for row in 0..frame_rows(table, settings) {
                    let bytes: Vec<u8> = (0..stride(table, column))
                        .map(|_| self.random.next() as u8)
                        .collect();
                    put(&mut self.core, table, column, row, &bytes);
                }
            }
        }
    }

    /// The page's frame: `frame_begin`, `writes`, the packet.
    fn frame(&mut self, settings: &FrameSettings, writes: impl FnOnce(&mut Page)) -> Vec<u8> {
        assert_eq!(
            frame::frame_begin(&mut self.core, &capacities(), settings),
            Status::Ok
        );
        writes(self);
        let mut out = vec![0u8; 1 << 20];
        let length = packet::pack(&mut self.core, &mut out) as usize;
        assert_ne!(length, 0, "the packet did not fit");
        out.truncate(length);
        out
    }

    /// The page's merge of `older` and `newer`.
    fn merge(&mut self, older: &[u8], newer: &[u8]) -> Vec<u8> {
        let mut out = vec![0u8; 1 << 21];
        let length = packet::merge(&mut self.core, older, newer, &mut out) as usize;
        assert_ne!(length, 0, "the merge failed");
        out.truncate(length);
        out
    }
}

/// The worker's frame: `frame_begin` with the packet's records, the packet, `plan`.
fn worker_frame(core: &mut Core, bytes: &[u8]) -> bool {
    let (capacities, settings) = packet::frame_records(bytes).expect("frame records");
    assert_eq!(frame::frame_begin(core, &capacities, &settings), Status::Ok);
    let applied = packet::apply(core, bytes);
    frame::plan(core);
    applied
}

fn header(bytes: &[u8]) -> PacketHeader {
    PacketHeader::decode(bytes).unwrap()
}

fn sections(bytes: &[u8]) -> Vec<PacketSection> {
    let header = header(bytes);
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

/// The scene of `a` is the scene of `b`: of every row table, `dirty`, `gen` and every column TypeScript writes, every
/// row; the live rows; of tables 6 to 9, every column TypeScript writes, the frame's rows.
fn assert_scenes_equal(a: &mut Core, b: &mut Core, settings: &FrameSettings, what: &str) {
    for &table in &ROW_TABLES {
        let desc = &FAMILY.tables[table as usize - 1];
        for column in 0..desc.columns.len() {
            if column > 1 && !ts_writes(table, column) {
                continue;
            }
            assert!(
                column_bytes(a, table, column, None) == column_bytes(b, table, column, None),
                "{what}: table {table} column {} differs",
                desc.columns[column].name
            );
        }
    }
    for table in 6..=9u32 {
        let desc = &FAMILY.tables[table as usize - 1];
        let rows = Some(frame_rows(table, settings));
        for column in 0..desc.columns.len() {
            if ts_writes(table, column) {
                assert!(
                    column_bytes(a, table, column, rows) == column_bytes(b, table, column, rows),
                    "{what}: table {table} column {} differs",
                    desc.columns[column].name
                );
            }
        }
    }
    let (da, db) = (diagnostics(a), diagnostics(b));
    for &table in &ROW_TABLES {
        let live = |d: &render_abi::Diagnostics| match table {
            0..=15 => d.rows_live[table as usize],
            _ => d.rows_live_high[table as usize - 16],
        };
        assert_eq!(live(&da), live(&db), "{what}: table {table}'s live rows");
    }
}

// --- Section 10.7's round trip: property runs --------------------------------------------------------------------------

/// Seeded random edits; packets merged in runs of one to six, folded left (`((a b) c) d`) for one worker and right
/// (`a (b (c d))`) for another, while a third worker applies every packet. After each run all three workers hold the
/// page's scene. Some frames are full resyncs and some overflow the drawables' log, so runs merge whole tables with
/// rows, rows with whole tables, and resyncs.
#[test]
fn merged_runs_of_random_edits_apply_to_the_scene_of_every_packet_applied_in_order() {
    let (mut merges, mut recreated, mut whole_older, mut runs_merged) = (0u32, 0, 0, 0);
    // (seeds 7 and 8 since layout revision 11: its batch, mesh and material columns draw more of each seed's numbers,
    // which moved the runs, and six seeds no longer opened more than three runs on a packet with a whole table)
    for seed in [1u64, 2, 3, 4, 5, 6, 7, 8] {
        let mut page = Page::new(seed);
        let merges_before = merges;
        let mut each = core();
        let mut left = core();
        let mut right = core();
        let mut run: Vec<Vec<u8>> = Vec::new();
        let mut length = 1;
        // rows freed in this run, and whether any was created again in it
        let mut freed_in_run: Vec<(u32, u32)> = Vec::new();
        for number in 1..=90u32 {
            let flags = if number % 23 == 0 {
                frame_flags::FULL_RESYNC
            } else {
                0
            };
            let frame_settings = settings(number, flags);
            let bytes = page.frame(&frame_settings, |page| page.edits(&frame_settings));
            for &(table, row, _) in &page.created {
                recreated += u32::from(freed_in_run.contains(&(table, row)) && !run.is_empty());
            }
            freed_in_run.append(&mut page.freed);
            page.created.clear();
            let what = format!("seed {seed} frame {number}");

            assert!(worker_frame(&mut each, &bytes), "{what}: each");
            assert_scenes_equal(&mut each, &mut page.core, &frame_settings, &what);

            if !run.is_empty() {
                let whole = sections(&run[0])[1..]
                    .iter()
                    .any(|s| s.table == 1 && s.flags & section_flags::WHOLE != 0);
                whole_older += u32::from(whole);
            }
            run.push(bytes);
            if run.len() < length {
                continue;
            }
            let (folded_left, folded_right) = if run.len() == 1 {
                (run[0].clone(), run[0].clone())
            } else {
                runs_merged += 1;
                let mut l = run[0].clone();
                for later in &run[1..] {
                    l = page.merge(&l, later);
                    merges += 1;
                }
                let mut r = run[run.len() - 1].clone();
                for earlier in run[..run.len() - 1].iter().rev() {
                    r = page.merge(earlier, &r);
                    merges += 1;
                }
                (l, r)
            };
            let merged = run.len() > 1;
            for packet in [&folded_left, &folded_right] {
                let h = header(packet);
                assert_eq!(h.frame, number, "{what}: the newest frame");
                assert_eq!(h.flags & packet_flags::MERGED != 0, merged, "{what}");
                // the full resync of any packet of the run is kept
                let resync = run
                    .iter()
                    .any(|p| header(p).flags & packet_flags::FULL_RESYNC != 0);
                assert_eq!(h.flags & packet_flags::FULL_RESYNC != 0, resync, "{what}");
                assert_eq!(
                    packet::frame_records(packet).unwrap().1.flags & frame_flags::FULL_RESYNC != 0,
                    resync,
                    "{what}"
                );
            }
            // the two groupings hold the same rows: the same length
            assert_eq!(folded_left.len(), folded_right.len(), "{what}");
            assert!(worker_frame(&mut left, &folded_left), "{what}: left");
            assert!(worker_frame(&mut right, &folded_right), "{what}: right");
            assert_scenes_equal(
                &mut left,
                &mut page.core,
                &frame_settings,
                &format!("{what} left"),
            );
            assert_scenes_equal(
                &mut right,
                &mut page.core,
                &frame_settings,
                &format!("{what} right"),
            );
            assert_scenes_equal(
                &mut left,
                &mut each,
                &frame_settings,
                &format!("{what} left, each"),
            );
            for worker in [&mut left, &mut right, &mut each] {
                let d = diagnostics(worker);
                assert_eq!((d.stale_writes, d.packets_dropped), (0, 0), "{what}");
            }
            run.clear();
            freed_in_run.clear();
            length = 1 + page.random.below(6) as usize;
        }
        let d = diagnostics(&mut page.core);
        assert_eq!(d.packets_dropped, 0, "seed {seed}");
        assert_eq!(
            d.packets_merged,
            merges - merges_before,
            "seed {seed}: one a merge"
        );
    }
    // the runs held rows freed and created again, and older packets with a whole table
    assert!(runs_merged > 100, "{runs_merged}");
    assert!(recreated > 20, "{recreated}");
    assert!(whole_older > 3, "{whole_older}");
}

// --- Merged by hand ----------------------------------------------------------------------------------------------------

/// A drawable as a writer creates it: a handle, then `world` and the live flag written.
fn create(core: &mut Core, value: f32) -> u32 {
    let handle = scene::try_alloc(&mut core.scene, DRAWABLE);
    assert_ne!(handle, 0);
    write_world(core, handle, value, LOG_ROWS);
    write_flags(core, handle, drawable_flags::LIVE);
    handle
}

fn write_flags(core: &mut Core, handle: u32, flags: u16) {
    write(
        core,
        DRAWABLE,
        Drawable::flags.index(),
        row(handle),
        flags,
        group("FLAGS"),
        LOG_ROWS,
    );
}

fn flags_of(core: &mut Core, handle: u32) -> u16 {
    read(core, DRAWABLE, Drawable::flags.index(), row(handle))
}

/// A page and a worker after one frame that created `count` drawables.
fn page_and_worker(count: u32) -> (Page, Core, Vec<u32>) {
    let mut page = Page::new(0);
    let mut worker = core();
    let mut handles = Vec::new();
    let bytes = page.frame(&settings(1, 0), |page| {
        for i in 0..count {
            handles.push(create(&mut page.core, i as f32));
        }
    });
    assert!(worker_frame(&mut worker, &bytes));
    (page, worker, handles)
}

#[test]
fn two_merged_packets_or_the_masks_and_keep_the_later_values() {
    let (mut page, mut worker, h) = page_and_worker(6);
    let a = page.frame(&settings(2, 0), |page| {
        write_world(&mut page.core, h[0], 10.0, LOG_ROWS);
        write_world(&mut page.core, h[1], 11.0, LOG_ROWS);
    });
    let b = page.frame(&settings(3, 0), |page| {
        write_flags(&mut page.core, h[0], drawable_flags::LIVE | 0x100);
        write_world(&mut page.core, h[1], 21.0, LOG_ROWS);
        write_world(&mut page.core, h[2], 22.0, LOG_ROWS);
    });
    let merged = page.merge(&a, &b);
    let all = sections(&merged);
    // the frame section, then the drawables: a section for TRANSFORM (rows 1 and 2) and one for both groups (row 0)
    let (transform, flags) = (group("TRANSFORM"), group("FLAGS"));
    let drawables: Vec<(u32, u32)> = all[1..]
        .iter()
        .filter(|s| s.table == DRAWABLE)
        .map(|s| (s.rows, s.column_mask))
        .collect();
    let columns = |groups: &[&str]| -> u32 {
        let mut mask = 1 << 1;
        for (column, c) in Drawable::DESC.columns.iter().enumerate() {
            if c.writer.ts_name() != "core" && c.group.is_some_and(|g| groups.contains(&g)) {
                mask |= 1 << column;
            }
            if c.writer.ts_name() != "core" && c.group.is_none() && column > 1 {
                mask |= 1 << column;
            }
        }
        mask
    };
    // the masks in ascending order: TRANSFORM alone is below TRANSFORM | FLAGS
    let expected = vec![
        (2, columns(&["TRANSFORM"])),
        (1, columns(&["TRANSFORM", "FLAGS"])),
    ];
    assert_eq!(drawables, expected);
    assert_eq!(header(&merged).flags, packet_flags::MERGED);
    assert_eq!(header(&merged).frame, 3);

    assert!(worker_frame(&mut worker, &merged));
    assert_eq!(world(&mut worker, h[0]), matrix(10.0));
    assert_eq!(flags_of(&mut worker, h[0]), drawable_flags::LIVE | 0x100);
    assert_eq!(world(&mut worker, h[1]), matrix(21.0));
    assert_eq!(world(&mut worker, h[2]), matrix(22.0));
    // the worker's plan read each row once, with the masks OR-ed
    let mut read = written(&worker, DRAWABLE);
    read.sort_unstable();
    assert_eq!(
        read,
        [
            (index_of(h[0]), transform | flags),
            (index_of(h[1]), transform),
            (index_of(h[2]), transform)
        ]
    );
    assert_scenes_equal(&mut worker, &mut page.core, &settings(3, 0), "two merged");
    assert_eq!(diagnostics(&mut page.core).packets_merged, 1);
}

#[test]
fn a_row_freed_then_created_again_arrives_as_the_new_row_not_as_the_old_one_changed() {
    let (mut page, mut worker, h) = page_and_worker(3);
    let a = page.frame(&settings(2, 0), |page| {
        scene::free(&mut page.core.scene, DRAWABLE, h[1]);
    });
    let mut new = 0;
    let b = page.frame(&settings(3, 0), |page| {
        new = create(&mut page.core, 9.0);
    });
    // the supply handed the freed row out again, one generation on
    assert_eq!((index_of(new), generation_of(new)), (index_of(h[1]), 1));
    let merged = page.merge(&a, &b);
    assert!(worker_frame(&mut worker, &merged));

    assert_eq!(read::<u16>(&mut worker, DRAWABLE, 1, row(new)), 1);
    assert_eq!(world(&mut worker, new), matrix(9.0));
    // a row written for the first time: `prev_world` is its world (R36), not the old row's
    assert_eq!(prev_world(&mut worker, new), matrix(9.0));
    assert_eq!(written(&worker, DRAWABLE), [(index_of(new), all_groups())]);
    assert_eq!(diagnostics(&mut worker).stale_writes, 0);
    assert_scenes_equal(
        &mut worker,
        &mut page.core,
        &settings(3, 0),
        "created again",
    );
    // the old handle is stale on the worker, the new one is not
    scene::free(&mut worker.scene, DRAWABLE, h[1]);
    assert_eq!(diagnostics(&mut worker).stale_writes, 1);
    scene::free(&mut worker.scene, DRAWABLE, new);
    assert_eq!(diagnostics(&mut worker).stale_writes, 1);
}

#[test]
fn a_row_created_then_freed_inside_a_merge_never_lives_on_the_worker() {
    let (mut page, mut worker, _) = page_and_worker(3);
    let mut new = 0;
    let a = page.frame(&settings(2, 0), |page| {
        new = create(&mut page.core, 5.0);
    });
    let b = page.frame(&settings(3, 0), |page| {
        scene::free(&mut page.core.scene, DRAWABLE, new);
    });
    let merged = page.merge(&a, &b);
    // one row: the free, a zero mask and `gen` only
    let drawables: Vec<(u32, u32)> = sections(&merged)[1..]
        .iter()
        .filter(|s| s.table == DRAWABLE)
        .map(|s| (s.rows, s.column_mask))
        .collect();
    assert_eq!(drawables, [(1, 1 << 1)]);
    assert!(worker_frame(&mut worker, &merged));
    assert!(written(&worker, DRAWABLE).is_empty());
    assert_eq!(diagnostics(&mut worker).rows_live[DRAWABLE as usize], 3);
    assert_eq!(read::<u16>(&mut worker, DRAWABLE, 1, row(new)), 1);
    assert_eq!(diagnostics(&mut worker).stale_writes, 0);
    assert_scenes_equal(
        &mut worker,
        &mut page.core,
        &settings(3, 0),
        "created and freed",
    );
}

#[test]
fn a_merge_after_a_resync_fills_a_new_worker() {
    let (mut page, _, h) = page_and_worker(20);
    let resync = page.frame(&settings(2, frame_flags::FULL_RESYNC), |page| {
        write_world(&mut page.core, h[0], 3.0, LOG_ROWS);
    });
    let mut created = Vec::new();
    let b = page.frame(&settings(3, 0), |page| {
        scene::free(&mut page.core.scene, DRAWABLE, h[4]);
        write_world(&mut page.core, h[5], 7.0, LOG_ROWS);
        created.push(create(&mut page.core, 8.0));
    });
    let c = page.frame(&settings(4, 0), |page| {
        // past the whole section's last row
        for i in 0..5 {
            created.push(create(&mut page.core, 30.0 + i as f32));
        }
        write_flags(&mut page.core, h[6], 0);
    });
    let first_two = page.merge(&resync, &b);
    let left = page.merge(&first_two, &c);
    let last_two = page.merge(&b, &c);
    let right = page.merge(&resync, &last_two);
    for (name, merged) in [("left", &left), ("right", &right)] {
        let h = header(merged);
        assert_eq!(
            h.flags,
            packet_flags::MERGED | packet_flags::FULL_RESYNC,
            "{name}"
        );
        // every row table whole
        let drawables = sections(merged)[1];
        assert_eq!(
            (drawables.table, drawables.flags),
            (DRAWABLE, section_flags::WHOLE)
        );
        assert_eq!(
            drawables.rows,
            1 + 20 + 5,
            "{name}: the section reaches the newest row"
        );
        let mut worker = core();
        assert!(worker_frame(&mut worker, merged), "{name}");
        assert_scenes_equal(&mut worker, &mut page.core, &settings(4, 0), name);
        assert_eq!(diagnostics(&mut worker).stale_writes, 0);
    }
    assert_eq!(left, right, "the two groupings make the same bytes here");
}

// --- Resync and refusals -----------------------------------------------------------------------------------------------

#[test]
fn a_worker_that_missed_packets_is_brought_to_the_pages_scene_by_a_resync() {
    for missed in [1u32, 3, 8] {
        let mut page = Page::new(u64::from(missed));
        let mut worker = core();
        let mut number = 1;
        for _ in 0..5 {
            let s = settings(number, 0);
            let bytes = page.frame(&s, |page| page.edits(&s));
            assert!(worker_frame(&mut worker, &bytes));
            number += 1;
        }
        // the worker misses `missed` packets: frees, creations, rows created again
        for _ in 0..missed {
            let s = settings(number, 0);
            let _lost = page.frame(&s, |page| page.edits(&s));
            number += 1;
        }
        let s = settings(number, frame_flags::FULL_RESYNC);
        let bytes = page.frame(&s, |page| page.edits(&s));
        assert!(worker_frame(&mut worker, &bytes));
        let what = format!("{missed} missed");
        assert_scenes_equal(&mut worker, &mut page.core, &s, &what);

        // and the frames after it are ordinary ones
        for _ in 0..5 {
            number += 1;
            let s = settings(number, 0);
            let bytes = page.frame(&s, |page| page.edits(&s));
            assert!(worker_frame(&mut worker, &bytes));
            assert_scenes_equal(&mut worker, &mut page.core, &s, &what);
        }
    }
}

#[test]
fn a_merge_that_cannot_be_made_drops_both_packets_and_the_page_resyncs() {
    let mut page = Page::new(7);
    let mut worker = core();
    let s1 = settings(1, 0);
    let first = page.frame(&s1, |page| page.edits(&s1));
    assert!(worker_frame(&mut worker, &first));
    let s2 = settings(2, 0);
    let a = page.frame(&s2, |page| page.edits(&s2));
    let s3 = settings(3, 0);
    let b = page.frame(&s3, |page| page.edits(&s3));

    let dropped = |page: &mut Page| diagnostics(&mut page.core).packets_dropped;
    // a buffer one byte short of the merged packet
    let fits = page.merge(&a, &b);
    let mut short = vec![0u8; fits.len() - 1];
    assert_eq!(packet::merge(&mut page.core, &a, &b, &mut short), 0);
    assert_eq!(dropped(&mut page), 2);
    // the newer packet given first
    let mut out = vec![0u8; 1 << 21];
    assert_eq!(packet::merge(&mut page.core, &b, &a, &mut out), 0);
    assert_eq!(dropped(&mut page), 4);
    // a packet of another layout revision (the header's `abi_version`, after its record header and `magic`)
    let mut other = b.clone();
    other[8] ^= 1;
    assert_eq!(packet::merge(&mut page.core, &a, &other, &mut out), 0);
    assert_eq!(dropped(&mut page), 6);
    // only the merge that worked counts as merged
    assert_eq!(diagnostics(&mut page.core).packets_merged, 1);

    // the page sends neither and resyncs: the worker that missed both holds the page's scene
    let s4 = settings(4, frame_flags::FULL_RESYNC);
    let resync = page.frame(&s4, |page| page.edits(&s4));
    assert!(worker_frame(&mut worker, &resync));
    assert_scenes_equal(&mut worker, &mut page.core, &s4, "after the resync");
    assert_eq!(diagnostics(&mut worker).packets_dropped, 0);
}

#[test]
fn a_packet_applied_twice_is_harmless() {
    let mut page = Page::new(3);
    let mut worker = core();
    // a worker that applies each packet once
    let mut once = core();
    let mut kept = Vec::new();
    for number in 1..=12u32 {
        let s = settings(number, 0);
        kept.push(page.frame(&s, |page| page.edits(&s)));
    }
    let mut merged = kept[6].clone();
    for later in &kept[7..] {
        merged = page.merge(&merged, later);
    }
    // the first six one by one, then the last six merged
    for (name, bytes) in [("packet 6", &kept[5]), ("the merged packet", &merged)] {
        if name == "packet 6" {
            for earlier in &kept[..5] {
                assert!(worker_frame(&mut worker, earlier));
                assert!(worker_frame(&mut once, earlier));
            }
        }
        assert!(worker_frame(&mut worker, bytes), "{name}");
        assert!(worker_frame(&mut once, bytes), "{name}");
        // the host begins the packet's frame again from its records and applies it again, after the plan: its frees
        // find their rows freed at the page's generation already, and do nothing
        let frees = sections(bytes)[1..]
            .iter()
            .any(|s| s.flags == 0 && s.column_mask == 1 << 1);
        assert!(frees, "{name} frees rows");
        let stale = diagnostics(&mut worker).stale_writes;
        assert!(worker_frame(&mut worker, bytes), "{name}: again");
        assert_eq!(
            diagnostics(&mut worker).stale_writes,
            stale,
            "{name}: again"
        );
        // and twice inside one frame
        let (capacities, s) = packet::frame_records(bytes).unwrap();
        assert_eq!(frame::frame_begin(&mut worker, &capacities, &s), Status::Ok);
        assert!(packet::apply(&mut worker, bytes), "{name}: a third time");
        assert!(packet::apply(&mut worker, bytes), "{name}: a fourth time");
        frame::plan(&mut worker);
        assert_scenes_equal(&mut worker, &mut once, &s, name);
        assert_eq!(diagnostics(&mut worker).packets_dropped, 0, "{name}");
    }
    assert_scenes_equal(&mut worker, &mut page.core, &settings(12, 0), "the page");

    // a packet of another frame than the one begun is refused, as before
    assert_eq!(
        frame::frame_begin(&mut worker, &capacities(), &settings(40, 0)),
        Status::Ok
    );
    assert!(!packet::apply(&mut worker, &merged));
    frame::plan(&mut worker);
    assert_eq!(diagnostics(&mut worker).packets_dropped, 1);
}

#[test]
fn overlay_lists_do_not_travel() {
    let mut page = Page::new(1);
    let s = settings(1, 0);
    let bytes = page.frame(&s, |page| {
        for table in [17u32, 18] {
            for column in 0..FAMILY.tables[table as usize - 1].columns.len() {
                if ts_writes(table, column) {
                    put(
                        &mut page.core,
                        table,
                        column,
                        1,
                        &vec![0xAB; stride(table, column)],
                    );
                }
            }
        }
    });
    assert!(sections(&bytes)
        .iter()
        .all(|s| s.table != 17 && s.table != 18));
    let mut worker = core();
    assert!(worker_frame(&mut worker, &bytes));
    for table in [17u32, 18] {
        for column in 0..FAMILY.tables[table as usize - 1].columns.len() {
            assert!(column_bytes(&mut worker, table, column, None)
                .iter()
                .all(|&b| b == 0));
        }
    }
}
