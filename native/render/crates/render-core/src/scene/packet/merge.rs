//! The page's merge of a packet the worker has not taken into the next one (task B17; `api-and-models.md` section
//! 3.7: "One unread packet at most: a newer packet merges into it (masks OR, later values win)").
//!
//! [`merge`] reads two packets of this core's frames, the older and the newer, and writes one packet that, applied
//! once to a worker that holds the tables the older one was packed against, leaves its tables as the two applied in
//! order would: the values, the generations, which rows are live. Merging is associative: a run of packets merged
//! two at a time, in either grouping, applies to the same tables.
//!
//! # The merged packet
//!
//! - **The header**: the newer packet's frame; `packet_flags::MERGED`; `FULL_RESYNC` when either packet had it,
//!   and `NEW_PAGE` likewise.
//! - **The frame section**: the newer packet's `Capacities` and `FrameSettings`, with `frame_flags::FULL_RESYNC`
//!   added when the older packet's frame had it, so the worker's plan reads the tables whole as it would have.
//! - **A row table**, by what the two packets carry of it:
//!   - newer whole: the newer section, as it is (it holds every row);
//!   - older whole, newer rows: one whole section, the older one with the newer rows written over it (their state,
//!     their generation, the columns they carry), as long as the higher of its row count and the newer rows;
//!   - rows in both: one row for each row either names. A row only one names is that packet's. A row both name with
//!     written masks and the same generation is one object written twice: the masks OR-ed, each column of the OR-ed
//!     groups the newer packet's when it carries it and the older's otherwise. Any other row both name is the newer
//!     packet's, whole: a row freed (the newer packet's zero mask and generation), or one the page freed and handed
//!     out again (a newer generation, every group: [`super::apply`] takes it as a row of a table read whole). The
//!     sections are those [`super::pack`] writes: one a mask, the frees first, then the masks in ascending order;
//!     within one, the older packet's rows in its order, then the newer packet's own.
//! - **Tables 6 to 9** (and every other table without handles): the newer packet's sections. They are rewritten
//!   each frame, so the older ones are stale; a table the newer packet does not carry has no row this frame.
//!
//! # What the merge needs
//!
//! Both packets of this core's layout revision and sound against its tables, the newer one of a later frame, and a
//! row table's rows in sections as `pack` and `merge` write them (one mask a section, exactly that mask's columns;
//! a row at most once a table). The scratch is three `u32` a row of the largest row table, sized in [`reserve`]
//! (`super::reserve`): nothing here allocates.

use render_abi::tables::section_flags;
use render_abi::{
    frame_flags, packet_flags, FrameSettings, PacketHeader, PacketSection, Status, WireRecord,
    ABI_VERSION, FAMILY,
};

use super::super::storage::Store;
use super::{
    columns_of, get_u16, get_u32, pad4, row_slot, structure, Packet, SceneState, COLUMNS, DIRTY,
    rows_at, GEN, HEADER, MAGIC, ROW_TABLE_IDS, SECTION, SETTINGS_AT, TABLES,
};
use crate::Core;

/// No row: an entry of the scratch that names nothing.
const NONE: u32 = u32::MAX;
/// The sections one row table may have in a packet the merge takes: the frees, and one for each other mask.
const RUNS: usize = 257;
/// A row's place in a packet, in the scratch: its section's ordinal among the table's, above its index in it.
const INDEX_BITS: u32 = 22;
const INDEX_MASK: u32 = (1 << INDEX_BITS) - 1;
// a row's index fits below the section's ordinal, as it fits in a handle
const _: () = assert!(INDEX_BITS == super::super::handles::INDEX_BITS && RUNS < (1 << 10));

/// Every dirty group of each table, by id minus one: a live row's state in a whole section.
const ALL: [u8; TABLES] = {
    let mut all = [0; TABLES];
    let mut table = 0;
    while table < TABLES {
        all[table] = ((1u32 << FAMILY.tables[table].groups.len()) - 1) as u8;
        table += 1;
    }
    all
};

/// The merge's scratch, by row: where each row is in the older and in the newer packet ([`NONE`] when it is in
/// neither, which it is again after each table), and the merged rows sorted by mask.
#[derive(Debug, Default)]
pub(super) struct Scratch {
    older: alloc::vec::Vec<u32>,
    newer: alloc::vec::Vec<u32>,
    sorted: alloc::vec::Vec<u32>,
}

impl Scratch {
    /// Makes room for row tables of `rows` rows. Never shrinks.
    pub(super) fn reserve(&mut self, rows: u32) -> Status {
        let rows = rows as usize;
        if self.older.len() >= rows {
            return Status::Ok;
        }
        for list in [&mut self.older, &mut self.newer, &mut self.sorted] {
            let more = rows - list.len();
            if list.try_reserve_exact(more).is_err() {
                return Status::MemoryRefused;
            }
            list.resize(rows, NONE);
        }
        Status::Ok
    }
}

/// One section of written or freed rows of a row table.
#[derive(Clone, Copy)]
struct Run {
    /// Where the section starts in its packet.
    at: usize,
    rows: usize,
    /// The dirty mask every row of it has.
    mask: u8,
    column_mask: u32,
}

impl Run {
    const EMPTY: Run = Run {
        at: 0,
        rows: 0,
        mask: 0,
        column_mask: 0,
    };

    #[inline]
    fn row(&self, bytes: &[u8], i: usize) -> usize {
        get_u32(bytes, self.at + SECTION + 4 * i) as usize
    }

    /// Where the columns start: `gen` first.
    #[inline]
    fn columns_at(&self) -> usize {
        self.at + SECTION + 4 * self.rows + pad4(self.rows)
    }

    #[inline]
    fn generation(&self, bytes: &[u8], i: usize) -> u16 {
        get_u16(bytes, self.columns_at() + 2 * i)
    }
}

/// A row table's sections of written and freed rows in one packet.
struct Runs {
    list: [Run; RUNS],
    count: usize,
}

impl Runs {
    fn new() -> Self {
        Runs {
            list: [Run::EMPTY; RUNS],
            count: 0,
        }
    }

    fn iter(&self) -> impl Iterator<Item = &Run> {
        self.list[..self.count].iter()
    }
}

/// What a packet carries of one row table.
enum Part {
    /// Its whole section: where it starts, and its header.
    Whole(usize, PacketSection),
    /// Sections of rows, in the [`Runs`] given (none when the table had no row written).
    Rows,
}

/// The columns of a section of rows of table `table` (0-based) with dirty mask `mask`, as `pack` writes it.
#[inline]
fn run_columns(table: usize, mask: u8) -> u32 {
    (1 << GEN)
        | if mask == 0 {
            0
        } else {
            columns_of(table, mask)
        }
}

/// What a packet of `count` sections, its structure checked, carries of row table `table` (0-based); its sections
/// of rows into `runs`. Nothing when they are not as the merge needs them.
fn part(packet: &[u8], count: u16, table: usize, runs: &mut Runs) -> Option<Part> {
    runs.count = 0;
    let mut whole = None;
    let mut at = rows_at(packet);
    for _ in 1..count {
        let section = PacketSection::decode(&packet[at..]).ok()?;
        if section.table as usize == table + 1 {
            if whole.is_some() {
                return None;
            }
            if section.flags & section_flags::WHOLE != 0 {
                if runs.count > 0 {
                    return None;
                }
                whole = Some((at, section));
            } else if section.rows > 0 {
                if runs.count == RUNS {
                    return None;
                }
                let rows = section.rows as usize;
                let dirty_at = at + SECTION + 4 * rows;
                let dirty = &packet[dirty_at..dirty_at + rows];
                let mask = dirty[0];
                let one_mask = dirty.iter().all(|&byte| byte == mask);
                if !one_mask
                    || mask & !ALL[table] != 0
                    || section.column_mask != run_columns(table, mask)
                {
                    return None;
                }
                runs.list[runs.count] = Run {
                    at,
                    rows,
                    mask,
                    column_mask: section.column_mask,
                };
                runs.count += 1;
            }
        }
        at += section.byte_length as usize;
    }
    Some(match whole {
        Some((at, section)) => Part::Whole(at, section),
        None => Part::Rows,
    })
}

/// Writes each row's place in `runs` into `places`. False for a row outside the table or named twice.
fn locate(bytes: &[u8], runs: &Runs, reserved: usize, places: &mut [u32]) -> bool {
    for (k, run) in runs.iter().enumerate() {
        for i in 0..run.rows {
            let row = run.row(bytes, i);
            if row == 0 || row >= reserved || places[row] != NONE {
                return false;
            }
            places[row] = ((k as u32) << INDEX_BITS) | i as u32;
        }
    }
    true
}

/// Puts back [`NONE`] for every row of `runs` inside the table, whether [`locate`] got to it or not.
fn clear(bytes: &[u8], runs: &Runs, reserved: usize, places: &mut [u32]) {
    for run in runs.iter() {
        for i in 0..run.rows {
            let row = run.row(bytes, i);
            if row != 0 && row < reserved {
                places[row] = NONE;
            }
        }
    }
}

/// A row's mask and generation in a packet, from its place.
#[inline]
fn entry(bytes: &[u8], runs: &Runs, place: u32) -> (u8, u16) {
    let run = &runs.list[(place >> INDEX_BITS) as usize];
    (
        run.mask,
        run.generation(bytes, (place & INDEX_MASK) as usize),
    )
}

/// The mask of a row both packets name: one object written in both keeps both masks; anything else is the newer
/// packet's row (a free, or a row freed and handed out again).
#[inline]
fn both((older, older_gen): (u8, u16), (newer, newer_gen): (u8, u16)) -> u8 {
    if older != 0 && newer != 0 && older_gen == newer_gen {
        older | newer
    } else {
        newer
    }
}

/// The two packets of one row table, as [`part`] read them, with the scratch.
struct Pair<'a> {
    older: &'a [u8],
    older_runs: &'a Runs,
    newer: &'a [u8],
    newer_runs: &'a Runs,
}

impl Pair<'_> {
    /// Each merged row with its mask, in the order the sections list them: the older packet's rows, then the newer
    /// packet's own.
    fn each(&self, at_older: &[u32], at_newer: &[u32], mut visit: impl FnMut(usize, u8)) {
        for run in self.older_runs.iter() {
            for i in 0..run.rows {
                let row = run.row(self.older, i);
                let mine = (run.mask, run.generation(self.older, i));
                let mask = match at_newer[row] {
                    NONE => mine.0,
                    place => both(mine, entry(self.newer, self.newer_runs, place)),
                };
                visit(row, mask);
            }
        }
        for run in self.newer_runs.iter() {
            for i in 0..run.rows {
                let row = run.row(self.newer, i);
                if at_older[row] == NONE {
                    visit(row, run.mask);
                }
            }
        }
    }
}

/// The merged sections of rows of row table `table` (0-based) when neither packet carries it whole.
fn merge_rows(
    out: &mut Packet,
    store: &Store,
    table: usize,
    pair: &Pair,
    scratch: &mut Scratch,
) -> Option<()> {
    let Scratch {
        older: at_older,
        newer: at_newer,
        sorted,
    } = scratch;

    // how many rows each merged mask has, then the rows sorted by mask (a counting sort, stable)
    let mut counts = [0u32; 256];
    pair.each(at_older, at_newer, |_, mask| counts[mask as usize] += 1);
    let mut starts = [0u32; 256];
    let mut total = 0;
    for (start, &count) in starts.iter_mut().zip(&counts) {
        *start = total;
        total += count;
    }
    let mut next = starts;
    pair.each(at_older, at_newer, |row, mask| {
        sorted[next[mask as usize] as usize] = row as u32;
        next[mask as usize] += 1;
    });

    // each mask's section: header, rows, dirty bytes; its columns after, all at zero until written
    let mut cursors = [0usize; 256];
    for mask in 0..256 {
        let rows = counts[mask] as usize;
        if rows == 0 {
            continue;
        }
        let columns = run_columns(table, mask as u8);
        let mut length = SECTION + 4 * rows + pad4(rows);
        for column in GEN..store.columns() {
            if columns & (1 << column) != 0 {
                length += pad4(rows * store.stride(column));
            }
        }
        let begin = out.at;
        let section = out.span(begin, length)?;
        section.fill(0);
        let start = starts[mask] as usize;
        let indices = &mut section[SECTION..SECTION + 4 * rows];
        for (index, &row) in indices
            .as_chunks_mut::<4>()
            .0
            .iter_mut()
            .zip(&sorted[start..])
        {
            *index = row.to_le_bytes();
        }
        section[SECTION + 4 * rows..SECTION + 5 * rows].fill(mask as u8);
        cursors[mask] = begin + SECTION + 4 * rows + pad4(rows);
        out.close(table as u32 + 1, rows as u32, columns, length, 0)?;
    }

    // the values, a column at a time: the newer packet's when it carries the column for the row, else the older's
    let mut older_cursors = [0usize; RUNS];
    let mut newer_cursors = [0usize; RUNS];
    for (cursor, run) in older_cursors.iter_mut().zip(pair.older_runs.iter()) {
        *cursor = run.columns_at();
    }
    for (cursor, run) in newer_cursors.iter_mut().zip(pair.newer_runs.iter()) {
        *cursor = run.columns_at();
    }
    let mut older_bases = [usize::MAX; RUNS];
    let mut newer_bases = [usize::MAX; RUNS];
    for column in GEN..store.columns() {
        let stride = store.stride(column);
        let bases = |runs: &Runs, cursors: &mut [usize; RUNS], bases: &mut [usize; RUNS]| {
            for (k, run) in runs.iter().enumerate() {
                if run.column_mask & (1 << column) != 0 {
                    bases[k] = cursors[k];
                    cursors[k] += pad4(run.rows * stride);
                } else {
                    bases[k] = usize::MAX;
                }
            }
        };
        bases(pair.older_runs, &mut older_cursors, &mut older_bases);
        bases(pair.newer_runs, &mut newer_cursors, &mut newer_bases);
        for mask in 0..256 {
            let rows = counts[mask] as usize;
            if rows == 0 || run_columns(table, mask as u8) & (1 << column) == 0 {
                continue;
            }
            let base = cursors[mask];
            cursors[mask] += pad4(rows * stride);
            let start = starts[mask] as usize;
            for (j, &row) in sorted[start..start + rows].iter().enumerate() {
                let row = row as usize;
                let from = |place: u32, bases: &[usize; RUNS]| match place {
                    NONE => None,
                    place => match bases[(place >> INDEX_BITS) as usize] {
                        usize::MAX => None,
                        base => Some(base + (place & INDEX_MASK) as usize * stride),
                    },
                };
                let value = match from(at_newer[row], &newer_bases) {
                    Some(at) => &pair.newer[at..at + stride],
                    None => {
                        let at = from(at_older[row], &older_bases)?;
                        &pair.older[at..at + stride]
                    }
                };
                out.bytes[base + j * stride..base + (j + 1) * stride].copy_from_slice(value);
            }
        }
    }
    Some(())
}

/// The older packet's whole section of row table `table` (0-based) at `at`, with the newer packet's rows written
/// over it: one whole section.
fn merge_whole(
    out: &mut Packet,
    store: &Store,
    table: usize,
    reserved: usize,
    (older, at, whole): (&[u8], usize, &PacketSection),
    (newer, runs): (&[u8], &Runs),
) -> Option<()> {
    let columns = (1 << DIRTY) | (1 << GEN) | COLUMNS[table].ts;
    if whole.column_mask != columns {
        return None;
    }
    let older_rows = whole.rows as usize;
    let mut rows = older_rows;
    for run in runs.iter() {
        for i in 0..run.rows {
            let row = run.row(newer, i);
            if row == 0 || row >= reserved {
                return None;
            }
            rows = rows.max(row + 1);
        }
    }
    let mut length = SECTION;
    for column in 0..store.columns() {
        if columns & (1 << column) != 0 {
            length += pad4(rows * store.stride(column));
        }
    }
    let begin = out.at;
    out.span(begin, length)?;

    // the older section's columns, each as long as the merged one: the rows past the older mark were never handed
    // out when it was packed, so they are zero there (no state, generation 0)
    let mut bases = [0usize; 32];
    let (mut from, mut to) = (at + SECTION, begin + SECTION);
    for (column, base) in bases.iter_mut().enumerate().take(store.columns()) {
        if columns & (1 << column) == 0 {
            continue;
        }
        let stride = store.stride(column);
        let (kept, padded) = (older_rows * stride, pad4(rows * stride));
        out.bytes[to..to + kept].copy_from_slice(&older[from..from + kept]);
        out.bytes[to + kept..to + padded].fill(0);
        *base = to;
        from += pad4(older_rows * stride);
        to += padded;
    }

    // the newer rows over them, in the packet's order
    for run in runs.iter() {
        let state = if run.mask == 0 { 0 } else { ALL[table] };
        for i in 0..run.rows {
            out.bytes[bases[DIRTY] + run.row(newer, i)] = state;
        }
        let mut cursor = run.columns_at();
        for (column, &base) in bases.iter().enumerate().take(store.columns()).skip(GEN) {
            if run.column_mask & (1 << column) == 0 {
                continue;
            }
            let stride = store.stride(column);
            for i in 0..run.rows {
                let row = run.row(newer, i);
                let value = &newer[cursor + i * stride..cursor + (i + 1) * stride];
                let into = base + row * stride;
                out.bytes[into..into + stride].copy_from_slice(value);
            }
            cursor += pad4(run.rows * stride);
        }
    }
    out.close(
        table as u32 + 1,
        rows as u32,
        columns,
        length,
        section_flags::WHOLE,
    )
}

/// Copies the section at `at` of `packet` into `out` as it is.
fn copy_section(out: &mut Packet, packet: &[u8], at: usize, section: &PacketSection) -> Option<()> {
    let length = section.byte_length as usize;
    let begin = out.at;
    out.span(begin, length)?
        .copy_from_slice(&packet[at..at + length]);
    out.at += length;
    out.sections += 1;
    Some(())
}

/// One row table of the merged packet.
fn merge_table(
    out: &mut Packet,
    state: &mut SceneState,
    slot: usize,
    (older, older_count): (&[u8], u16),
    (newer, newer_count): (&[u8], u16),
    runs: (&mut Runs, &mut Runs),
) -> Option<()> {
    let table = ROW_TABLE_IDS[slot] as usize - 1;
    let (older_runs, newer_runs) = runs;
    let older_part = part(older, older_count, table, older_runs)?;
    let newer_part = part(newer, newer_count, table, newer_runs)?;
    let SceneState {
        stores,
        rows,
        packets,
        ..
    } = state;
    let store = &stores[table];
    let reserved = store.rows().min(rows[slot].handles.rows()) as usize;
    match (older_part, newer_part) {
        (_, Part::Whole(at, section)) => copy_section(out, newer, at, &section),
        (Part::Whole(at, section), Part::Rows) => merge_whole(
            out,
            store,
            table,
            reserved,
            (older, at, &section),
            (newer, newer_runs),
        ),
        (Part::Rows, Part::Rows) => {
            let scratch = &mut packets.scratch;
            if reserved > scratch.older.len() {
                return None;
            }
            let located = locate(older, older_runs, reserved, &mut scratch.older)
                && locate(newer, newer_runs, reserved, &mut scratch.newer);
            let pair = Pair {
                older,
                older_runs,
                newer,
                newer_runs,
            };
            let merged = if located {
                merge_rows(out, store, table, &pair, scratch)
            } else {
                None
            };
            // the scratch names no row again, whatever happened
            clear(older, older_runs, reserved, &mut scratch.older);
            clear(newer, newer_runs, reserved, &mut scratch.newer);
            merged
        }
    }
}

fn merge_into(state: &mut SceneState, older: &[u8], newer: &[u8], out: &mut [u8]) -> Option<usize> {
    let older_header = structure(state, older)?;
    let newer_header = structure(state, newer)?;
    // the newer packet is of a later frame (frame numbers wrap)
    if (newer_header.frame.wrapping_sub(older_header.frame) as i32) <= 0 {
        return None;
    }
    let older = &older[..older_header.byte_length as usize];
    let newer = &newer[..newer_header.byte_length as usize];

    // the frame section: the newer packet's, its frame records with it, with the older frame's full resync kept
    let rows_from = rows_at(newer);
    let mut packet = Packet {
        bytes: out,
        at: HEADER,
        sections: 0,
    };
    packet
        .span(HEADER, rows_from - HEADER)?
        .copy_from_slice(&newer[HEADER..rows_from]);
    let older_settings = FrameSettings::decode(&older[SETTINGS_AT..]).ok()?;
    let mut settings = FrameSettings::decode(&newer[SETTINGS_AT..]).ok()?;
    settings.flags |= older_settings.flags & frame_flags::FULL_RESYNC;
    settings
        .encode_into(packet.span(SETTINGS_AT, FrameSettings::STRIDE as usize)?)
        .ok()?;
    packet.at = rows_from;
    packet.sections += 1;

    let mut older_runs = Runs::new();
    let mut newer_runs = Runs::new();
    for slot in 0..ROW_TABLE_IDS.len() {
        merge_table(
            &mut packet,
            state,
            slot,
            (older, older_header.section_count),
            (newer, newer_header.section_count),
            (&mut older_runs, &mut newer_runs),
        )?;
    }

    // the tables rewritten each frame: the newer packet's
    let mut at = rows_from;
    for _ in 1..newer_header.section_count {
        let section = PacketSection::decode(&newer[at..]).ok()?;
        if row_slot(section.table).is_none() {
            copy_section(&mut packet, newer, at, &section)?;
        }
        at += section.byte_length as usize;
    }

    let length = packet.at;
    let header = PacketHeader {
        magic: MAGIC,
        abi_version: ABI_VERSION,
        frame: newer_header.frame,
        flags: ((older_header.flags | newer_header.flags)
            & (packet_flags::FULL_RESYNC | packet_flags::NEW_PAGE))
            | packet_flags::MERGED,
        section_count: packet.sections,
        reserved: 0,
        byte_length: u32::try_from(length).ok()?,
    };
    header.encode_into(packet.span(0, HEADER)?).ok()?;
    Some(length)
}

/// `packet_merge` (class A0; an export for the coordinator to add): merges `older`, a packet of this core the worker
/// has not taken, and `newer`, a packet of a later frame, into `out`. Returns the merged packet's length in bytes,
/// and counts the older packet in `Diagnostics.packets_merged`.
///
/// Returns 0 when the two cannot be merged: either packet of another layout revision or not sound against this
/// core's tables, `newer` not of a later frame than `older`, or the merged packet longer than `out`. Both packets
/// are then counted in `Diagnostics.packets_dropped`, the page sends neither, and its next frame asks for
/// `frame_flags::FULL_RESYNC`. A merged packet is at most `older.len() + newer.len()` bytes plus, for each row table
/// written in both, `24 + 3 × (columns + 1)` for each dirty mask the merge makes that neither packet had (at most the
/// masks of the table's groups); a whole table, the older whole section stretched to the newer packet's highest row.
///
/// Called on the page, right after `packet_pack` wrote `newer`, before anything is written again: it reads this
/// core's tables only for their sizes. Allocates nothing.
pub fn merge(core: &mut Core, older: &[u8], newer: &[u8], out: &mut [u8]) -> u32 {
    let length = merge_into(&mut core.scene, older, newer, out);
    let counts = &mut core.scene.packets;
    match length.and_then(|length| u32::try_from(length).ok()) {
        Some(length) => {
            counts.merged = counts.merged.saturating_add(1);
            length
        }
        None => {
            counts.dropped = counts.dropped.saturating_add(2);
            0
        }
    }
}
