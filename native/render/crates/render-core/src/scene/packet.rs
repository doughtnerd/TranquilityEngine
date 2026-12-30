//! The worker transport's packet (transport T2; `api-and-models.md` section 3.7, `proof-layouts.md` section 5):
//! [`pack`] on the page reads the frame's written rows into one packet, and [`apply`] in the worker writes them into
//! the worker core's tables, so its `plan` sees the rows, masks and values a core written directly would.
//!
//! # A frame through a packet
//!
//! On the page: `frame_begin`, the host's writes, then [`pack`] **in place of `plan`**. `pack` runs the scene's own
//! stage ([`super::run`]: the frees, the logs, the dirty bytes) and no other, so the page pays for no cull and no
//! batching, then writes what that stage read. In the worker: the host reads the packet's frame records
//! ([`frame_records`], [`settings_records`]), calls `frame_begin` with them (which is where the worker's `prev_world` copy of ruling R36
//! happens, before this frame's values arrive), copies the packet into its frame arena, calls [`apply`], then `plan`.
//! One packet is one frame: a worker plans once for each packet it applies.
//!
//! # The format (`proof-layouts.md` section 5, with the choices marked (P8) there)
//!
//! Every number is little-endian, and every part starts on a multiple of 4 bytes from the packet's start.
//!
//! - `PacketHeader`, a wire record.
//! - The frame section: a `PacketSection` with `table = 0`, flagged `WHOLE`, then the page's `Capacities` and
//!   `FrameSettings` records ([`CAPACITIES_AT`], [`SETTINGS_AT`]), then the frame records the settings say follow them
//!   (`FrameSettings.frame_record_bytes`; [`records`]), padded to 4.
//! - For each row table (1 to 5, then 14 to 16, the LOD groups' 19 and layout revision 11's object kinds' 21, 23 to 26,
//!   28, 30 and 31, and revision 15's decals' 32: the scene's `ROW_TABLE_IDS`, in that order),
//!   sections of written rows: the `PacketSection`, `row_index: u32[rows]`,
//!   `dirty: u8[rows]` padded to 4, then for each column of `column_mask`, in declaration order, `rows` values padded
//!   to 4. The rows of one section share one dirty mask, so a table has a section for each mask written, and a
//!   section's columns are exactly the columns of its mask's groups. `gen` (column 1) is in every such section: the
//!   row's generation at the end of the page's frame. A row with a zero mask is a row the page freed this frame.
//! - A row table read whole (its log overflowed, or the frame is a full resync) is one section flagged `WHOLE`:
//!   every row below the page's high-water mark, no indices, the columns `dirty` (every group for a live row, 0 for
//!   any other), `gen`, and every column TypeScript writes. The page holds no row at or above that mark, so the
//!   worker frees any it holds live there. A table the page has handed out no row of is such a section of 0 rows, its
//!   header alone: a full resync has a section of **every** row table, so the worker keeps no row of a page before
//!   this one (task FX20).
//! - The tables TypeScript rewrites each frame ([`frame_rows`]): the view inputs and the view, pass and cascade rows
//!   (tables 6 to 9), then the overlay's two lists (17 and 18: `FrameSettings.overlay_vertex_count` and
//!   `overlay_range_count` rows, the rows the editor filled, layout revision 7) and the views' parameters (20:
//!   `view_count` rows, revision 7), then layout revision 11's three lists (22 the morph weights, 27 the crowd agents, 29
//!   the terrain patches: `FrameSettings.morph_weight_count`, `crowd_agent_count` and `terrain_patch_count` rows). One
//!   `WHOLE` section each, the frame's rows of every column TypeScript writes; a
//!   table with no row this frame has no section. The merge takes the later packet's sections of these whole
//!   ([`merge`]).
//!
//! The columns come from the family's descriptors, read into tables of numbers when this compiles: a descriptor read
//! at run time would keep every column's name and documentation in the module.
//!
//! # Merging (task B17)
//!
//! When the worker has not taken the last packet, the page merges it into the next one ([`merge`], in `merge.rs`):
//! the merged packet, applied once, leaves the worker's tables as the two applied in order would, and carries
//! `packet_flags::MERGED`. One kind of row only a merged packet carries: a row the page freed and handed out again
//! between the worker's packets. It arrives as a written row of a newer generation than the worker's, and [`apply`]
//! takes the page's generation and makes the row fresh again, so the worker's plan reads it as any row written for
//! the first time: every group, and for a drawable `prev_world = world` (R36), written by the plan, not the packet.
//! A table read whole brings such a row too (an older whole packet with newer rows merged over it, or the resync
//! after a packet that was lost), and [`apply`] takes it the same way. Its free is not among the frees the worker's
//! plan reports: the plan reports the row as one that holds another object now (`Written::renewed`, task FX28), and
//! the stages that keep something by a row from frame to frame forget it for these as for the freed ones: the LOD
//! groups' levels and crossfades, how a caster moved and the place it stood in.
//!
//! # A new page (task FX20)
//!
//! A page whose module died starts again on an empty one, whose handles count from the first row at generation 0: its
//! rows name other objects than the ones the worker holds under the same rows and generations. The page's host flags
//! its resync `packet_flags::NEW_PAGE` until the worker has applied one, and [`apply`] then takes no row of it for the
//! object it held there: every generation is the packet's, a row retired here is in use again, and every live row is
//! fresh again (as a merged packet's re-used row is), so a drawable has no previous matrix of another's. The plan
//! that reads it is told (`SceneOut::new_page`), and forgets what it kept from frame to frame by row and by view key,
//! which name other objects and cameras now: the LOD levels and crossfades (task FX23), the views' occlusion back-off
//! and how each caster moved (task FX25). A resync without the flag is of the same objects, whose history is kept.
//!
//! # What a packet cannot do to the worker
//!
//! [`apply`] checks the whole packet's structure before it writes a byte: the header's magic, layout version, frame
//! and flags (a bit `packet_flags` does not name refuses it), and each section's table, column mask, row count and length against the worker's own tables. A packet that
//! fails is dropped whole and counted in `Diagnostics.packets_dropped` (layout revision 6). Inside a sound packet a
//! row outside its table, one whose generation is not the worker's, or one of a generation no page row can hold (past
//! the last, or a written row at it) is skipped and counted in `Diagnostics.stale_writes`. So no packet writes a
//! column only the core writes, and none retires a row the page holds live: a full resync always brings the worker's
//! live rows back to the page's.
//!
//! **A packet applied twice is harmless, not refused** (the design refuses only a packet of another frame, and the
//! worker's host may begin the same frame again from the same records). Its written rows write the same values; its
//! frees find the row already freed at the page's generation and do nothing (or, before the worker's plan, find it
//! already queued and are counted in `stale_writes`).
//!
//! # What is dropped, and counted in `Diagnostics.packets_dropped`
//!
//! Exactly these, each in the core that refused it:
//! - in the worker, a packet [`apply`] refuses whole: another magic or layout revision, another frame than the one
//!   begun, or a structure that does not fit the worker's tables (one packet each);
//! - on the page, a [`merge`] that cannot be made: a packet of another layout revision or an unsound one, the newer
//!   packet not of a later frame than the older, or a merged packet that does not fit the buffer given (both packets
//!   count: two each). The page then asks for `frame_flags::FULL_RESYNC` on its next frame.
//!
//! [`pack`] drops nothing it counts: a packet that does not fit is not written, and the page resyncs.
//!
//! Nothing here allocates outside [`reserve`].

use core::ptr;

use render_abi::tables::section_flags;
use render_abi::{
    frame_flags, packet_flags, Capacities, FrameSettings, PacketHeader, PacketSection, Status,
    WireRecord, ABI_VERSION, CONSTS, FAMILY,
};

use super::handles::{handle, index_of, Slot, LAST_GENERATION};
use super::storage::Store;
use super::{records, row_slot, RowTable, SceneState, Written, DIRTY, GEN, ROW_TABLE_IDS, TABLES};
use crate::Core;

mod merge;

pub use merge::merge;

/// The packet's own state in a core: the merge's scratch, sized in [`reserve`], and the two counters of
/// `Diagnostics` (layout revision 6).
#[derive(Debug, Default)]
pub struct PacketState {
    scratch: merge::Scratch,
    /// Packets refused: see the module's doc.
    dropped: u32,
    /// Packets folded into a later one by [`merge`].
    merged: u32,
}

/// What the packet counted, for the diagnostics record.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PacketCounts {
    /// `Diagnostics.packets_dropped`: packets [`apply`] refused whole, and two for each [`merge`] that failed.
    pub dropped: u32,
    /// `Diagnostics.packets_merged`: packets [`merge`] folded into a later one, one a merge.
    pub merged: u32,
}

/// What the packet counted since the core was made.
pub fn counts(state: &SceneState) -> PacketCounts {
    PacketCounts {
        dropped: state.packets.dropped,
        merged: state.packets.merged,
    }
}

/// Sizes the merge's scratch for the rows the row tables hold (12 bytes a row of the largest one). Called by the
/// scene each time a row table's block may have grown (`reserve_row_table`, from `frame_begin` and `scene_reserve`),
/// so a table that grew before a refusal has its scratch too: the only place the packet allocates.
pub(super) fn reserve(state: &mut SceneState) -> Status {
    let rows = ROW_TABLE_IDS
        .iter()
        .map(|&id| state.stores[id as usize - 1].rows())
        .max()
        .unwrap_or(0);
    state.packets.scratch.reserve(rows)
}

/// `PacketHeader.magic`.
const MAGIC: u32 = 0x4D52_504B;

const HEADER: usize = PacketHeader::STRIDE as usize;
const SECTION: usize = PacketSection::STRIDE as usize;
/// Where a section's header says its length.
const PACKET_SECTION_LENGTH_AT: usize = {
    let fields = PacketSection::DESC.fields;
    let mut i = 0;
    while !same(fields[i], "byte_length") {
        i += 1;
    }
    PacketSection::DESC.offset(i) as usize
};
/// The frame section's length without the frame records: its header and the two records every packet has.
const FRAME_SECTION: usize = SECTION + Capacities::STRIDE as usize + FrameSettings::STRIDE as usize;

/// Where the page's `Capacities` record is in a packet, in bytes from its start.
pub const CAPACITIES_AT: usize = HEADER + SECTION;
/// Where the page's `FrameSettings` record is in a packet, in bytes from its start.
pub const SETTINGS_AT: usize = CAPACITIES_AT + Capacities::STRIDE as usize;

/// Every bit of `PacketHeader.flags` the layout names (`packet_flags`).
const PACKET_FLAGS: u32 = {
    let bits = packet_flags::DESC.bits;
    let mut all = 0;
    let mut i = 0;
    while i < bits.len() {
        all |= 1 << bits[i].bit;
        i += 1;
    }
    all
};

/// The most dirty groups a table has (`myco-wire`'s limit: the mask is a byte).
const GROUPS: usize = 8;

const fn same(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if a[i] != b[i] {
            return false;
        }
        i += 1;
    }
    true
}

// The magic is the family's constant, and every part of the fixed head is whole words.
const _: () = {
    let mut i = 0;
    let mut found = false;
    while i < CONSTS.len() {
        if same(CONSTS[i].name, "PACKET_MAGIC") {
            assert!(CONSTS[i].value == MAGIC);
            found = true;
        }
        i += 1;
    }
    assert!(found);
    assert!(
        HEADER.is_multiple_of(4) && SECTION.is_multiple_of(4) && FRAME_SECTION.is_multiple_of(4)
    );
};

/// What the packet needs to know of one table's columns.
#[derive(Clone, Copy)]
struct TableColumns {
    /// The columns TypeScript writes, a bit a column (a row table's hidden two are not among them).
    ts: u32,
    /// For each dirty group, the columns a write of the group carries.
    groups: [u32; GROUPS],
    /// The columns TypeScript writes that name no group: they travel with every written row.
    always: u32,
}

/// Every table's columns, by id minus one.
const COLUMNS: [TableColumns; TABLES] = {
    let mut tables = [TableColumns {
        ts: 0,
        groups: [0; GROUPS],
        always: 0,
    }; TABLES];
    let mut table = 0;
    while table < TABLES {
        let desc = &FAMILY.tables[table];
        assert!(desc.groups.len() <= GROUPS);
        let hidden = if same(desc.kind.ts_name(), "row") {
            2
        } else {
            0
        };
        let mut column = hidden;
        while column < desc.columns.len() {
            let c = &desc.columns[column];
            // the core's own columns stay where they are computed
            if !same(c.writer.ts_name(), "core") {
                tables[table].ts |= 1 << column;
                match c.group {
                    Some(group) => {
                        let mut bit = 0;
                        while bit < desc.groups.len() {
                            if same(desc.groups[bit], group) {
                                tables[table].groups[bit] |= 1 << column;
                            }
                            bit += 1;
                        }
                    }
                    None => tables[table].always |= 1 << column,
                }
            }
            column += 1;
        }
        table += 1;
    }
    tables
};

/// The columns a row of row table `table` (0-based) written with `mask` carries.
#[inline]
fn columns_of(table: usize, mask: u8) -> u32 {
    let columns = &COLUMNS[table];
    let mut out = columns.always;
    for (bit, group) in columns.groups.iter().enumerate() {
        if mask & (1 << bit) != 0 {
            out |= group;
        }
    }
    out
}

/// `len` rounded up to whole words.
#[inline]
const fn pad4(len: usize) -> usize {
    (len + 3) & !3
}

#[inline]
fn get_u32(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
}

#[inline]
fn get_u16(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

/// The rows a packet's `row_index` bytes name: little-endian `u32`s.
#[inline(always)]
fn rows_of(indices: &[u8]) -> impl Iterator<Item = usize> + '_ {
    indices
        .as_chunks::<4>()
        .0
        .iter()
        .map(|index| u32::from_le_bytes(*index) as usize)
}

/// Writes `rows` as a packet's `row_index` bytes.
#[inline]
fn put_rows<'a>(indices: &mut [u8], rows: impl Iterator<Item = &'a u32>) {
    for (index, row) in indices.as_chunks_mut::<4>().0.iter_mut().zip(rows) {
        *index = row.to_le_bytes();
    }
}

/// `N` bytes a row from the rows `indices` names (little-endian `u32`s) of the column at `column`, to `out` in
/// order.
///
/// # Safety
/// Every index is a row of the column, and `out` holds `N` bytes for each.
#[inline(always)]
unsafe fn gather_n<const N: usize>(column: *const u8, indices: &[u8], out: *mut u8) {
    for (i, row) in rows_of(indices).enumerate() {
        ptr::copy_nonoverlapping(column.add(row * N), out.add(i * N), N);
    }
}

/// [`gather_n`] for a column of `stride` bytes a row: the strides the row tables' large columns have are loops of
/// fixed-size copies.
///
/// # Safety
/// As [`gather_n`].
unsafe fn gather(column: *const u8, stride: usize, indices: &[u8], out: *mut u8) {
    match stride {
        1 => gather_n::<1>(column, indices, out),
        2 => gather_n::<2>(column, indices, out),
        4 => gather_n::<4>(column, indices, out),
        64 => gather_n::<64>(column, indices, out),
        _ => {
            for (i, row) in rows_of(indices).enumerate() {
                ptr::copy_nonoverlapping(column.add(row * stride), out.add(i * stride), stride);
            }
        }
    }
}

/// `N` bytes a row from `values`, in order, to the rows `indices` names of the column at `column`.
///
/// # Safety
/// Every index is a row of the column, and `values` holds `N` bytes for each.
#[inline(always)]
unsafe fn scatter_n<const N: usize>(values: *const u8, indices: &[u8], column: *mut u8) {
    for (i, row) in rows_of(indices).enumerate() {
        ptr::copy_nonoverlapping(values.add(i * N), column.add(row * N), N);
    }
}

/// [`scatter_n`] for a column of `stride` bytes a row.
///
/// # Safety
/// As [`scatter_n`].
unsafe fn scatter(values: *const u8, stride: usize, indices: &[u8], column: *mut u8) {
    match stride {
        1 => scatter_n::<1>(values, indices, column),
        2 => scatter_n::<2>(values, indices, column),
        4 => scatter_n::<4>(values, indices, column),
        64 => scatter_n::<64>(values, indices, column),
        _ => {
            for (i, row) in rows_of(indices).enumerate() {
                ptr::copy_nonoverlapping(values.add(i * stride), column.add(row * stride), stride);
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The page: pack

/// The packet being written: the bytes, and where the next section starts.
struct Packet<'a> {
    bytes: &'a mut [u8],
    at: usize,
    sections: u16,
}

impl Packet<'_> {
    /// `len` bytes at `at`, or nothing when the packet has no room for them.
    #[inline]
    fn span(&mut self, at: usize, len: usize) -> Option<&mut [u8]> {
        self.bytes.get_mut(at..at.checked_add(len)?)
    }

    /// Writes the header of the section that starts at `self.at` and is `length` bytes long, and moves past it.
    fn close(
        &mut self,
        table: u32,
        rows: u32,
        column_mask: u32,
        length: usize,
        flags: u32,
    ) -> Option<()> {
        let section = PacketSection {
            table,
            rows,
            column_mask,
            byte_length: u32::try_from(length).ok()?,
            flags,
        };
        section.encode_into(self.span(self.at, SECTION)?).ok()?;
        self.at += length;
        self.sections += 1;
        Some(())
    }

    /// The rest of a section of written rows whose `rows` indices are already in place after the header: the dirty
    /// bytes (`mask` for each), then each column of `columns`, gathered from `store`.
    fn rows(
        &mut self,
        store: &Store,
        table: usize,
        rows: usize,
        mask: u8,
        columns: u32,
    ) -> Option<()> {
        let start = self.at;
        let indices_at = start + SECTION;
        let mut at = indices_at + 4 * rows;
        let dirty = self.span(at, pad4(rows))?;
        dirty[..rows].fill(mask);
        dirty[rows..].fill(0);
        at += pad4(rows);
        for column in 0..store.columns() {
            if columns & (1 << column) == 0 {
                continue;
            }
            let stride = store.stride(column);
            let length = pad4(rows * stride);
            // the indices and the column's values are two parts of the packet
            let (head, tail) = self.bytes.split_at_mut(at);
            let values = tail.get_mut(..length)?;
            values[rows * stride..].fill(0);
            let indices = &head[indices_at..indices_at + 4 * rows];
            // SAFETY: every index is a row the scene's stage read as written or freed, so a row of the store, and
            // `values` holds `rows` values of the column.
            unsafe { gather(store.column(column), stride, indices, values.as_mut_ptr()) };
            at += length;
        }
        self.close(table as u32 + 1, rows as u32, columns, at - start, 0)
    }

    /// A `WHOLE` section: the first `rows` rows of each column of `columns`, copied from `store`. `state` is what
    /// the hidden `dirty` column carries for each row, when the section has it.
    fn whole(
        &mut self,
        store: &Store,
        table: usize,
        rows: usize,
        columns: u32,
        state: Option<(&RowTable, u8)>,
    ) -> Option<()> {
        if rows == 0 {
            // the header alone (a store with no row has no column to read)
            return self.close(table as u32 + 1, 0, columns, SECTION, section_flags::WHOLE);
        }
        let start = self.at;
        let mut at = start + SECTION;
        for column in 0..store.columns() {
            if columns & (1 << column) == 0 {
                continue;
            }
            let stride = store.stride(column);
            let length = pad4(rows * stride);
            let values = self.span(at, length)?;
            values[rows * stride..].fill(0);
            match state {
                Some((row_table, all)) if column == DIRTY => {
                    for (row, value) in values[..rows].iter_mut().enumerate() {
                        let live = row_table.handles.slot(row as u32) == Slot::Live;
                        *value = if live { all } else { 0 };
                    }
                }
                _ => {
                    // SAFETY: the column holds at least `rows` rows (the callers pass no more than the store has),
                    // and `values` is `rows * stride` bytes or more.
                    unsafe {
                        ptr::copy_nonoverlapping(
                            store.column(column),
                            values.as_mut_ptr(),
                            rows * stride,
                        );
                    }
                }
            }
            at += length;
        }
        self.close(
            table as u32 + 1,
            rows as u32,
            columns,
            at - start,
            section_flags::WHOLE,
        )
    }

    /// The sections of the row table at `slot` (`ROW_TABLE_IDS`): what the scene's stage just read as written and
    /// freed.
    fn row_table(&mut self, state: &SceneState, slot: usize, written: Written) -> Option<()> {
        // the table's index among the stores: its id minus one
        let table = ROW_TABLE_IDS[slot] as usize - 1;
        let store = &state.stores[table];
        let row_table = &state.rows[slot];
        let reserved = store.rows().min(row_table.handles.rows());
        if written.whole {
            // A table with no row handed out (or none reserved) is a section all the same, of no row: the worker may
            // hold rows of the page before this one, and frees them by it.
            let rows = match row_table.handles.high_water().min(reserved) as usize {
                0 | 1 => 0,
                rows => rows,
            };
            let columns = (1 << DIRTY) | (1 << GEN) | COLUMNS[table].ts;
            return self.whole(
                store,
                table,
                rows,
                columns,
                Some((row_table, row_table.all)),
            );
        }

        if reserved == 0 {
            return Some(());
        }

        // SAFETY: between the scene's stage, which published these, and the next `frame_begin`; the host does not
        // free a row inside a call into the core.
        let (rows, masks, freed) =unsafe { (written.rows(), written.masks(), written.freed()) };

        // the rows freed: a zero mask and the generation the free left
        if !freed.is_empty() {
            let indices = self.span(self.at + SECTION, 4 * freed.len())?;
            put_rows(indices, freed.iter());
            self.rows(store, table, freed.len(), 0, 1 << GEN)?;
        }

        let Some(&first) = masks.first() else {
            return Some(());
        };
        // one mask for every row (a frame of moved objects): the indices are the stage's list as it is
        if masks.iter().all(|&mask| mask == first) {
            let indices = self.span(self.at + SECTION, 4 * rows.len())?;
            put_rows(indices, rows.iter());
            let columns = (1 << GEN) | columns_of(table, first);
            return self.rows(store, table, rows.len(), first, columns);
        }
        // a section for each mask written, in the order of the masks' values; inside one, the stage's order
        let mut counts = [0u32; 256];
        for &mask in masks {
            counts[mask as usize] += 1;
        }
        for (mask, &count) in counts.iter().enumerate() {
            if count == 0 {
                continue;
            }
            let count = count as usize;
            let mask = mask as u8;
            let indices = self.span(self.at + SECTION, 4 * count)?;
            let picked = rows.iter().zip(masks).filter(|(_, &m)| m == mask);
            put_rows(indices, picked.map(|(row, _)| row));
            let columns = (1 << GEN) | columns_of(table, mask);
            self.rows(store, table, count, mask, columns)?;
        }
        Some(())
    }
}

/// How many rows of table `table` (0-based) without handles the frame holds: what TypeScript rewrote. The view
/// inputs and the view, pass and cascade rows (5 to 8), the overlay's two lists (16 and 17: the rows the editor
/// filled, layout revision 7), the views' parameters (19: a row a view, revision 7), and revision 11's morph weights,
/// crowd agents and terrain patches (21, 26, 28: their `FrameSettings` counts). None of the core's lists.
fn frame_rows(
    table: usize,
    capacities: &Capacities,
    settings: &FrameSettings,
    reserved: u32,
) -> u32 {
    let rows = match table {
        5 => u32::from(settings.view_count).saturating_mul(capacities.vis_slots),
        6 | 19 => u32::from(settings.view_count),
        7 => u32::from(settings.pass_count),
        8 => u32::from(settings.cascade_count),
        16 => settings.overlay_vertex_count,
        17 => settings.overlay_range_count,
        // layout revision 11's lists: the morph weights (22), the crowd agents (27), the terrain patches (29)
        21 => settings.morph_weight_count,
        26 => settings.crowd_agent_count,
        28 => settings.terrain_patch_count,
        _ => 0,
    };
    rows.min(reserved)
}

// the tables `frame_rows` names, by id minus one
const _: () = {
    assert!(FAMILY.tables[5].id == 6 && FAMILY.tables[8].id == 9);
    assert!(FAMILY.tables[16].id == 17 && FAMILY.tables[17].id == 18);
    assert!(FAMILY.tables[19].id == 20);
    assert!(FAMILY.tables[21].id == 22 && FAMILY.tables[26].id == 27 && FAMILY.tables[28].id == 29);
};

fn pack_into(core: &mut Core, out: &mut [u8]) -> Option<usize> {
    // The page's end of frame: the scene's own stage reads the logs, applies the frees and clears the dirty bytes,
    // as it does in `plan`. No other stage runs here.
    super::run(&mut core.scene, &mut core.frame);
    // The page keeps no `prev_world`: the worker's own `frame_begin` makes that copy.
    core.scene.kept = false;

    let state = &core.scene;
    let settings = core.frame.settings;
    let capacities = core.frame.capacities;
    let mut packet = Packet {
        bytes: out,
        at: HEADER,
        sections: 0,
    };

    let records = core.frame.records.bytes();
    let frame_section = FRAME_SECTION + pad4(records.len());
    let body = packet.span(HEADER + SECTION, frame_section - SECTION)?;
    let (capacities_out, rest) = body.split_at_mut(Capacities::STRIDE as usize);
    let (settings_out, records_out) = rest.split_at_mut(FrameSettings::STRIDE as usize);
    capacities.encode_into(capacities_out).ok()?;
    settings.encode_into(settings_out).ok()?;
    records_out.fill(0);
    records_out[..records.len()].copy_from_slice(records);
    packet.close(0, 0, 0, frame_section, section_flags::WHOLE)?;

    for (slot, &id) in ROW_TABLE_IDS.iter().enumerate() {
        let written = core.frame.scene.written(id);
        packet.row_table(state, slot, written)?;
    }
    for (table, store) in state.stores.iter().enumerate() {
        if row_slot(table as u32 + 1).is_some() {
            continue;
        }
        let columns = COLUMNS[table].ts;
        let rows = frame_rows(table, &capacities, &settings, store.rows());
        if columns != 0 && rows != 0 {
            packet.whole(store, table, rows as usize, columns, None)?;
        }
    }

    let length = packet.at;
    let header = PacketHeader {
        magic: MAGIC,
        abi_version: ABI_VERSION,
        frame: settings.frame,
        flags: settings.flags & frame_flags::FULL_RESYNC,
        section_count: packet.sections,
        reserved: 0,
        byte_length: u32::try_from(length).ok()?,
    };
    header.encode_into(packet.span(0, HEADER)?).ok()?;
    Some(length)
}

/// `packet_pack` (class A0): ends the page's frame and writes its packet into `out`. Returns the packet's length in
/// bytes, or 0 when `out` is too small for it.
///
/// This is the page's end of frame, in place of `plan`: it runs the scene's stage (the frees take effect, the logs
/// are read and emptied) and packs what that stage read. So a frame is packed once, and the page does not call
/// `plan`.
///
/// **A packet that did not fit** is not written, and the frame's rows are in no packet: the page asks for
/// `frame_flags::FULL_RESYNC` on its next frame, with room for the tables whole. The room a frame needs is at most,
/// with `ts_bytes(t)` the sum of the strides of the columns TypeScript writes in table `t` and `masks(t)` the dirty
/// masks written this frame (at most 2 to the number of groups):
///
/// ```text
/// 668 + FrameSettings.frame_record_bytes
/// + for each row table: (rows written + rows freed) × (7 + ts_bytes) + (masks + 1) × (24 + 3 × (columns + 1))
/// + for a row table read whole instead: 24 + high-water rows × (3 + ts_bytes) + 3 × columns
/// + for tables 6 to 9, 17, 18, 20, 22, 27 and 29 (each with rows this frame): 24 + the frame's rows × ts_bytes + 3 × columns
/// ```
///
/// The page holds every number in it: it wrote the logs' counts and made the frees.
pub fn pack(core: &mut Core, out: &mut [u8]) -> u32 {
    pack_into(core, out).map_or(0, |length| length as u32)
}

// ---------------------------------------------------------------------------------------------------------------------
// The worker: apply

/// A section's header, read and checked against the packet's end.
fn section_at(packet: &[u8], at: usize, end: usize) -> Option<PacketSection> {
    let section = PacketSection::decode(packet.get(at..end)?).ok()?;
    let length = section.byte_length as usize;
    if length < SECTION || !length.is_multiple_of(4) || length > end - at {
        return None;
    }
    Some(section)
}

/// Whether `section`, of a table of the family, is one this core's tables can take: its table, its flags, its
/// columns, its row count, and its length for those.
fn section_fits(state: &SceneState, section: &PacketSection) -> bool {
    let table = (section.table as usize).wrapping_sub(1);
    let Some(store) = state.stores.get(table) else {
        return false;
    };
    if section.flags & !section_flags::WHOLE != 0 {
        return false;
    }
    let whole = section.flags & section_flags::WHOLE != 0;
    let ts = COLUMNS[table].ts;
    let (allowed, required, reserved) = match row_slot(section.table).map(|slot| &state.rows[slot])
    {
        Some(row_table) => {
            let reserved = store.rows().min(row_table.handles.rows());
            if whole {
                let hidden = (1 << DIRTY) | (1 << GEN);
                (ts | hidden, hidden, reserved)
            } else {
                (ts | (1 << GEN), 1 << GEN, reserved)
            }
        }
        // a table without handles travels whole, and only if TypeScript writes it
        None if whole && ts != 0 => (ts, 0, store.rows()),
        None => return false,
    };
    let mask = section.column_mask;
    if mask & !allowed != 0 || mask & required != required || section.rows > reserved {
        return false;
    }
    let rows = section.rows as u64;
    let mut length = SECTION as u64;
    if !whole {
        length += 4 * rows + ((rows + 3) & !3);
    }
    for column in 0..store.columns() {
        if mask & (1 << column) != 0 {
            length += (rows * store.stride(column) as u64 + 3) & !3;
        }
    }
    length == u64::from(section.byte_length)
}

/// The packet's header, when the packet is one this core can apply to the frame numbered `frame`: its structure
/// ([`structure`]) and the frame.
fn check(state: &SceneState, frame: u32, packet: &[u8]) -> Option<PacketHeader> {
    structure(state, packet).filter(|header| header.frame == frame)
}

/// Whether the frame section, of `length` bytes, holds the two records and the frame records its settings say, sound.
fn frame_section_fits(packet: &[u8], length: usize) -> bool {
    let Some(records) = settings_records(packet) else {
        return false;
    };
    length == FRAME_SECTION + pad4(records.len()) && records::check(records.len() as u32, records).is_ok()
}

/// The packet's header, when the packet's structure is one this core's tables can take: the magic, the layout
/// version, the lengths, and every section.
fn structure(state: &SceneState, packet: &[u8]) -> Option<PacketHeader> {
    let header = PacketHeader::decode(packet).ok()?;
    if header.magic != MAGIC || header.abi_version != ABI_VERSION {
        return None;
    }
    // a bit the layout does not name is no packet's: refused, as a section's unknown flag is
    if header.flags & !PACKET_FLAGS != 0 {
        return None;
    }
    let end = header.byte_length as usize;
    if end > packet.len() || header.section_count == 0 {
        return None;
    }
    let mut at = HEADER;
    for index in 0..header.section_count {
        let section = section_at(packet, at, end)?;
        let fits = if index == 0 {
            section.table == 0
                && section.flags == section_flags::WHOLE
                && frame_section_fits(packet, section.byte_length as usize)
        } else {
            section_fits(state, &section)
        };
        if !fits {
            return None;
        }
        at += section.byte_length as usize;
    }
    (at == end).then_some(header)
}

/// The page's `Capacities` and `FrameSettings` from a packet of this layout version: what the worker's host gives
/// its own `frame_begin` before it applies the packet. Nothing for bytes that are not such a packet.
pub fn frame_records(packet: &[u8]) -> Option<(Capacities, FrameSettings)> {
    let header = PacketHeader::decode(packet).ok()?;
    if header.magic != MAGIC || header.abi_version != ABI_VERSION {
        return None;
    }
    let capacities = Capacities::decode(packet.get(CAPACITIES_AT..)?).ok()?;
    let settings = FrameSettings::decode(packet.get(SETTINGS_AT..)?).ok()?;
    Some((capacities, settings))
}

/// The frame records behind a packet's `FrameSettings` (`records.rs`; as many bytes as the settings say): what the
/// worker's host gives its own `frame_begin` with them. Nothing where [`frame_records`] gives nothing, or where the
/// packet is shorter than they are said to be.
pub fn settings_records(packet: &[u8]) -> Option<&[u8]> {
    let (_, settings) = frame_records(packet)?;
    let at = SETTINGS_AT + FrameSettings::STRIDE as usize;
    packet.get(at..at.checked_add(settings.frame_record_bytes as usize)?)
}

/// Where a sound packet's first section of rows starts.
fn rows_at(packet: &[u8]) -> usize {
    HEADER + get_u32(packet, HEADER + PACKET_SECTION_LENGTH_AT) as usize
}

/// Appends `row` to a log as a writer does (R40): the count is raised even when the log is full.
///
/// # Safety
/// `log` is a row table's log (not null) of at least `limit` rows.
#[inline]
unsafe fn log_append(log: *mut u32, limit: u32, row: u32) {
    let count = log.read();
    if count < limit {
        log.add(1 + count as usize).write(row);
    }
    log.write(count.saturating_add(1));
}

/// Makes `row` a row the supply has handed out, as the page's has: takes handles until it is one of them. The rows
/// taken on the way are ones the page holds too, or will; a row handed out and never written is read by nothing.
fn hand_out(row_table: &mut RowTable, gens: &[u16], row: usize) {
    while row_table.handles.slot(row as u32) == Slot::Free {
        if row_table.handles.alloc(gens) == 0 {
            break;
        }
    }
}

/// Whether a page could have sent `generation` for a row: below [`LAST_GENERATION`] for a row it writes (`live`), at
/// most that for one it freed (a row retired by its free).
#[inline]
fn generation_fits(live: bool, generation: u16) -> bool {
    if live {
        generation < LAST_GENERATION
    } else {
        generation <= LAST_GENERATION
    }
}

/// A section of written and freed rows of a row table. Returns the rows it refused.
///
/// `merged`: the packet is a merge ([`merge`]), so a row may have been freed and handed out again on the page since
/// this core's last packet. A written row of a generation other than the live row's here is then that new row, and
/// a freed row of a generation more than one past this core's was such a row, freed again; both take the page's
/// generation, as the rows of a table read whole do. The new row is made fresh again, so this core's plan reads it
/// as a row written for the first time; the packet writes no column only the core writes (`prev_world` included).
fn apply_rows(
    store: &Store,
    row_table: &mut RowTable,
    log_rows: u32,
    merged: bool,
    section: &PacketSection,
    body: &[u8],
) -> u32 {
    let rows = section.rows as usize;
    let reserved = store.rows().min(row_table.handles.rows()) as usize;
    let (indices, rest) = body.split_at(4 * rows);
    let (masks, columns) = rest.split_at(pad4(rows));
    // `gen` is the first column of the section: `check` required it, and `dirty` is in no such section
    let generations = &columns[..2 * rows];

    // SAFETY: the columns' row types are the layout's, each slice is the only one of its column, and the host does
    // not write inside a call into the core.
    let (dirty, gens) = unsafe { (store.slice::<u8>(DIRTY), store.slice::<u16>(GEN)) };
    let log = row_table.log.ptr().cast::<u32>();
    let limit = log_rows.min(row_table.log.capacity());

    let mut refused = 0;
    let mut freed = false;
    for (i, &mask) in masks.iter().enumerate().take(rows) {
        let row = get_u32(indices, 4 * i) as usize;
        let generation = get_u16(generations, 2 * i);
        if row == 0 || row >= reserved || log.is_null() || !generation_fits(mask != 0, generation) {
            refused += 1;
            continue;
        }
        if mask == 0 && generation != 0 && gens[row] == generation {
            // freed already, at the page's generation: a packet applied a second time
            if row_table.handles.slot(row as u32) == Slot::Free {
                freed = true;
                continue;
            }
        }
        // a row this core has not handed out is one the page handed out since the last packet
        hand_out(row_table, gens, row);
        let slot = row_table.handles.slot(row as u32);
        if mask == 0 {
            // a row the page freed: `generation` is what the free left, one more than the handle's. This core's
            // own plan frees it, so the stages after the scene's hear of it as they do on a core written directly.
            freed = true;
            let before = generation.wrapping_sub(1);
            let held = matches!(slot, Slot::Fresh | Slot::Live);
            if held && generation != 0 && (gens[row] == before || merged) {
                gens[row] = before;
                row_table
                    .handles
                    .queue_free(handle(row as u32, before), gens);
            } else {
                refused += 1;
            }
            continue;
        }
        match slot {
            // a row this core holds nothing in takes the page's generation
            Slot::Fresh => gens[row] = generation,
            Slot::Live if gens[row] == generation => {}
            // freed and handed out again on the page since this core's last packet: the new row
            // (fresh again, so this core's plan reads it as a row written for the first time: every group, and for
            // a drawable `prev_world = world`, R36, which the plan writes, not the packet)
            Slot::Live if merged => {
                gens[row] = generation;
                row_table.hold_another(row as u32);
            }
            _ => {
                refused += 1;
                continue;
            }
        }
        let was = dirty[row];
        dirty[row] = was | mask;
        if was == 0 {
            // SAFETY: the table has rows, so it has a log, of at least `limit` rows.
            unsafe { log_append(log, limit, row as u32) };
        }
    }

    let mut at = pad4(2 * rows);
    for column in GEN + 1..store.columns() {
        if section.column_mask & (1 << column) == 0 {
            continue;
        }
        let stride = store.stride(column);
        let values = &columns[at..at + rows * stride];
        at += pad4(rows * stride);
        let base = store.column(column);
        if refused == 0 && !freed {
            // SAFETY: the loop above found every index inside the table, and `values` holds a value for each.
            unsafe { scatter(values.as_ptr(), stride, indices, base) };
            continue;
        }
        for (i, &mask) in masks.iter().enumerate().take(rows) {
            let row = get_u32(indices, 4 * i) as usize;
            let taken = mask != 0
                && row != 0
                && row < reserved
                && gens[row] == get_u16(generations, 2 * i)
                && matches!(row_table.handles.slot(row as u32), Slot::Fresh | Slot::Live);
            if taken {
                // SAFETY: the row is inside the table, and `values` holds `rows` values.
                unsafe {
                    ptr::copy_nonoverlapping(
                        values.as_ptr().add(i * stride),
                        base.add(row * stride),
                        stride,
                    );
                }
            }
        }
    }
    refused
}

/// A row table's `WHOLE` section: the page's rows replace this core's, row for row. Returns the rows it refused.
///
/// `new_page`: the section is of a page this core has taken no packet of (`packet_flags::NEW_PAGE`), so each of its
/// rows is another object than the one held here, which the generations cannot tell (both pages count from 0). The
/// rows' generations start again, a row retired here is one the page may use, and a live row is made fresh, so this
/// core's plan reads it as a row written for the first time (for a drawable `prev_world = world`, R36).
///
/// Of the page this core knows, a live row of another generation than the one held here was freed and handed out again
/// since this core's last packet: the new row, fresh as in [`apply_rows`].
fn apply_whole_rows(
    store: &Store,
    row_table: &mut RowTable,
    new_page: bool,
    section: &PacketSection,
    body: &[u8],
) -> u32 {
    let rows = section.rows as usize;
    // `dirty`, then `gen`, then the columns TypeScript writes: `check` required the first two
    let (states, rest) = body.split_at(pad4(rows));
    let (generations, columns) = rest.split_at(pad4(2 * rows));

    // SAFETY: as in `apply_rows`.
    let (dirty, gens) = unsafe { (store.slice::<u8>(DIRTY), store.slice::<u16>(GEN)) };
    let mut refused = 0;
    if new_page {
        gens.fill(0);
        row_table.handles.reinstate();
    }
    for (row, &state) in states.iter().enumerate().take(rows).skip(1) {
        let generation = get_u16(generations, 2 * row);
        // no page row holds a generation past the last, nor a live one at it: a damaged packet's, refused
        if !generation_fits(state != 0, generation) {
            refused += 1;
            continue;
        }
        if state != 0 {
            hand_out(row_table, gens, row);
            if new_page {
                row_table.handles.renew(row as u32);
            } else if gens[row] != generation {
                // freed and handed out again on the page since this core's last packet, as in `apply_rows`
                row_table.hold_another(row as u32);
            }
            match row_table.handles.slot(row as u32) {
                Slot::Fresh | Slot::Live => {
                    gens[row] = generation;
                    dirty[row] = row_table.all;
                }
                _ => refused += 1,
            }
            continue;
        }
        // not a live row of the page's. One generation on from this core's: the page handed the row out and freed
        // it within the frame, so this core does too, and its plan reports the free as the page's did.
        if generation != 0 && gens[row] == generation - 1 {
            hand_out(row_table, gens, row);
        }
        match row_table.handles.slot(row as u32) {
            // this core still holds it: its own plan frees it, and the free leaves the page's generation. (A row
            // the page never handed out, which only a damaged packet can have made live here, is freed too; its
            // generation is the page's again when the page first writes the row.)
            Slot::Live => {
                if generation != 0 {
                    gens[row] = generation - 1;
                }
                let held = gens[row];
                row_table.handles.queue_free(handle(row as u32, held), gens);
            }
            // its free is queued here already: the plan's bump gives it its generation
            Slot::Leaving => {}
            Slot::Fresh if generation != 0 && gens[row] == generation - 1 => {
                row_table
                    .handles
                    .queue_free(handle(row as u32, generation - 1), gens);
            }
            Slot::Fresh | Slot::Free | Slot::Retired => gens[row] = generation,
        }
    }
    // The section ends at the page's high-water mark: the page has handed out no row at or above it, so it holds
    // none there. A row this core holds live there came from another page's packets (a page made anew resyncs the
    // worker it found) or from a damaged one. Its own plan frees it, so that after a whole table the live rows are
    // the page's and no others. A row handed out there and never written is read by nothing, and stays.
    let held = row_table.handles.high_water().min(store.rows()) as usize;
    for row in rows.max(1)..held {
        if row_table.handles.slot(row as u32) == Slot::Live {
            row_table
                .handles
                .queue_free(handle(row as u32, gens[row]), gens);
        }
    }

    let mut at = 0;
    for column in GEN + 1..store.columns() {
        if section.column_mask & (1 << column) == 0 {
            continue;
        }
        let stride = store.stride(column);
        let values = &columns[at..at + rows * stride];
        at += pad4(rows * stride);
        let base = store.column(column);
        for (row, &state) in states.iter().enumerate().take(rows).skip(1) {
            let taken = state != 0
                && gens[row] == get_u16(generations, 2 * row)
                && matches!(row_table.handles.slot(row as u32), Slot::Fresh | Slot::Live);
            if taken {
                // SAFETY: `check` found `rows` no more than the table holds, and `values` holds `rows` values.
                unsafe {
                    ptr::copy_nonoverlapping(
                        values.as_ptr().add(row * stride),
                        base.add(row * stride),
                        stride,
                    );
                }
            }
        }
    }
    refused
}

/// A `WHOLE` section of a table without handles: the frame's rows of each column.
fn apply_whole(store: &Store, section: &PacketSection, body: &[u8]) {
    let rows = section.rows as usize;
    let mut at = 0;
    for column in 0..store.columns() {
        if section.column_mask & (1 << column) == 0 {
            continue;
        }
        let stride = store.stride(column);
        let values = &body[at..at + rows * stride];
        at += pad4(rows * stride);
        // SAFETY: `check` found `rows` no more than the table holds.
        unsafe { ptr::copy_nonoverlapping(values.as_ptr(), store.column(column), rows * stride) };
    }
}

/// `packet_apply`: writes a packet's rows into this core's tables, as a writer would have: the values in place, the
/// dirty masks, the logs, the frees queued. The `plan` that follows reads them as it reads a host's writes. Returns
/// whether the packet was applied.
///
/// The host has called `frame_begin` with the packet's own records ([`frame_records`]) first, so the tables hold the
/// page's rows and the frame is the packet's. A packet that is not of this layout version, not of the frame begun,
/// or not sound in every section is dropped whole: nothing is written and `Diagnostics.packets_dropped` counts it. A
/// row of a sound packet that this core cannot take (outside its table, or of another generation) is skipped and
/// counted in `Diagnostics.stale_writes`; a full resync brings such a core back in step. A merged packet
/// (`packet_flags::MERGED`) is applied as any other, with the rows freed and handed out again that only it carries
/// (see the module's doc).
pub fn apply(core: &mut Core, packet: &[u8]) -> bool {
    let settings = core.frame.settings;
    let Some(header) = check(&core.scene, settings.frame, packet) else {
        core.scene.packets.dropped = core.scene.packets.dropped.saturating_add(1);
        return false;
    };
    let resync = settings.flags & frame_flags::FULL_RESYNC != 0;
    let merged = header.flags & packet_flags::MERGED != 0;
    let new_page = header.flags & packet_flags::NEW_PAGE != 0;
    let SceneState {
        stores,
        rows,
        log_rows,
        stale_writes,
        new_page: told,
        ..
    } = &mut core.scene;
    // until a plan has read it: the stages forget what they keep by row and by view
    *told |= new_page;

    let mut at = rows_at(packet);
    for _ in 1..header.section_count {
        // `check` read every section: the headers decode and the lengths are inside the packet
        let Ok(section) = PacketSection::decode(&packet[at..]) else {
            break;
        };
        let length = section.byte_length as usize;
        let body = &packet[at + SECTION..at + length];
        at += length;
        let table = section.table as usize - 1;
        let store = &stores[table];
        let Some(row_table) = row_slot(section.table).map(|slot| &mut rows[slot]) else {
            apply_whole(store, &section, body);
            continue;
        };
        let refused = if section.flags & section_flags::WHOLE != 0 {
            let refused = apply_whole_rows(store, row_table, new_page, &section, body);
            let log = row_table.log.ptr().cast::<u32>();
            // the page's log overflowed: so does this one, and the plan reads the table whole as the page's did
            if !resync && !log.is_null() {
                // SAFETY: the log has its count word.
                unsafe { log.write(log.read().max(log_rows.saturating_add(1))) };
            }
            refused
        } else {
            apply_rows(store, row_table, *log_rows, merged, &section, body)
        };
        *stale_writes = stale_writes.saturating_add(refused);
    }
    true
}

// `hand_out` and the free of a row rely on a handle's index being its row.
const _: () = assert!(index_of(handle(7, 3)) == 7);
