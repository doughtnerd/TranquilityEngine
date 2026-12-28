//! The clusters' records and pages in the core (task D8b″): what `cluster_records` and `cluster_page` hand in, kept
//! as the kernels read it. What `src/engine/render/clusters/tables.ts` and `pool.ts` are in the TypeScript
//! renderer, by model row here.
//!
//! - **A model's records** cross once ([`Store::records`]), as one block of words ([`RECORDS_MAGIC`]): its nodes,
//!   groups and clusters in [`super::layout`]'s words with indices of the model's own, and its pages' groups. The
//!   store gives the model a range of each scene table, adds the ranges' starts to the indices (`writeMesh`), and
//!   answers a **token**, never 0, which the host writes in the model row's `data`: an instance is walked only when
//!   its model's `data` is the token the store holds for that row ([`Store::model`]).
//! - **A page's bytes** cross when the host has them ([`Store::page`]): the page is given a range of the pool and
//!   its bytes wait in the store ([`STAGED_BYTES_MOST`] between two frames) for the frame's upload
//!   ([`Store::upload_pool`]), which every kernel and draw of that frame runs after. From the call on, the page's
//!   groups are resident, its clusters know their vertex block and index bytes, and the clusters its groups refine
//!   know something finer is in (`setPage`). A page taken out ([`Store::evict`]) undoes each.
//! - **The pool** is a buffer of the frame graph's, kept across frames, of [`Store::pool`]'s size: it doubles from
//!   [`POOL_BYTES_FIRST`] up to [`Store::pool_limit`] as pages need room. A larger pool is another buffer (the
//!   graph makes a buffer of another size anew), so the pool has two names and the frame that grows it copies the
//!   old one into the new on the GPU ([`PoolFrame::from`]): no page is asked for again. It never shrinks while a
//!   page is in; once the last one leaves there is no pool, and the next page's starts again at the first size,
//!   within the limit there is then (the host takes every page out when the device is replaced, whose limit may be
//!   smaller than the pool had grown to).
//! - **A pool whose bytes are gone** (a device replaced, a frame that could not keep the buffer) is found by the
//!   upload: the buffer is not the one it last wrote. Every page whose bytes are not waiting is then out, and
//!   [`Store::pools_lost`] counts it; the host hands its pages again. The records are words in memory and are
//!   written to a new buffer whole ([`Store::upload`]).
//! - **A page whose write the device refuses** is out at that upload, after the host was told it is in: it is
//!   counted and named ([`Store::pages_refused`], [`Store::refused_pages`]) until the host has answered for it.
//!
//! - **The streaming marks** a frame's cuts wrote (two bits a group of the scene) come back a frame or more later
//!   ([`Store::marks`]): the store, which knows each model's pages by group, keeps for each page the last frame it
//!   was wanted and the last frame it was drawn ([`Store::page_frames`]; `super::streaming` writes them to the
//!   cluster page table). Marks are of the groups the store held when they were written: [`Store::layout`] steps
//!   when records come in or leave, and marks from before a step are not taken.
//!
//! A block that is not a model's records, a model or a page there is no room for, and bytes there is no room to
//! keep until the frame are refused, named ([`Refusal`]) and counted ([`Store::refused`]): nothing is taken in part.
//!
//! Allocates in [`Store::reserve`], [`Store::records`] and [`Store::page`]: the exports' calls. A frame
//! ([`Store::upload`], [`Store::upload_pool`], [`Store::model`], [`Store::marks`]) allocates nothing.

use alloc::vec::Vec;

use render_device::Device;

use super::layout::*;
use crate::gpu::PooledBuffer;

/// The first word of a model's records as they cross ("CLR1").
pub const RECORDS_MAGIC: u32 = 0x3152_4c43;
/// The block's header: [`RECORDS_MAGIC`], then the model's nodes, groups, clusters, pages and surfaces, and two
/// words of zero. Then the nodes ([`NODE_CHILDREN`] slots each), the groups, the clusters (a cluster's `VERTEX` and
/// `INDEX` words: where its vertex block, in words, and its index bytes start in its page), and the pages.
pub const HEADER_WORDS: usize = 8;
pub const HEADER_NODES: usize = 1;
pub const HEADER_GROUPS: usize = 2;
pub const HEADER_CLUSTERS: usize = 3;
pub const HEADER_PAGES: usize = 4;
pub const HEADER_SURFACES: usize = 5;
/// A page of the block: its first group and how many groups it holds.
pub const PAGE_WORDS: usize = 2;

/// The bytes one of the scene's tables holds at most: a storage binding's size every WebGPU device has
/// (`maxStorageBufferBindingSize`'s default, 128 MiB; from memory, not re-read).
pub const TABLE_BYTES_MOST: u64 = 128 << 20;
/// The nodes, groups and clusters the scene holds at most, over every model.
pub const NODES_MOST: u32 = (TABLE_BYTES_MOST / (NODE_CHILDREN as u64 * NODE_SLOT_WORDS as u64 * 4)) as u32;
pub const GROUPS_MOST: u32 = (TABLE_BYTES_MOST / (GROUP_WORDS as u64 * 4)) as u32;
pub const CLUSTERS_MOST: u32 = (TABLE_BYTES_MOST / (CLUSTER_WORDS as u64 * 4)) as u32;
/// The pool's first size, and the size it never grows past unless the host says another
/// ([`Store::set_pool_limit`]): the default binding size, as above.
pub const POOL_BYTES_FIRST: u64 = 1 << 20;
pub const POOL_BYTES_MOST: u64 = TABLE_BYTES_MOST;
/// The largest limit the host may set: a cluster's index bytes are addressed by a `u32` byte offset.
pub const POOL_BYTES_EVER: u64 = 1 << 31;
/// The pages' bytes the store keeps between two frames at most: a page past it is refused
/// ([`Refusal::StagingFull`]) and handed again after the next frame. A page larger than this waits alone.
pub const STAGED_BYTES_MOST: usize = 32 << 20;
/// The pool's two names: the buffer that holds the pages, and the one a growing frame copies them into.
pub const POOL_NAMES: [&str; 2] = ["clusters.pool", "clusters.pool.grown"];

/// Why the store took nothing in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Refusal {
    /// The model row is past the rows the store was sized for (`Capacities.cluster_models`), or row 0.
    NoRow = 0,
    /// The block is not a model's records: too short, another magic, sections that are not the header's lengths.
    NotRecords = 1,
    /// An index of the block names nothing of the model (a child, a group's clusters, a cluster's group, a page's
    /// groups).
    BadIndex = 2,
    /// The scene's nodes, groups or clusters would pass [`NODES_MOST`], [`GROUPS_MOST`] or [`CLUSTERS_MOST`].
    TablesFull = 3,
    /// No memory for the records or for the page's bytes.
    NoMemory = 4,
    /// A page of a model whose records are not in, or past the model's pages, or of no bytes.
    NoPage = 5,
    /// The pool has no range of the page's size and is at its limit.
    PoolFull = 6,
    /// The bytes waiting for the frame's upload are at [`STAGED_BYTES_MOST`].
    StagingFull = 7,
}

/// The refusals there are.
pub const REFUSALS: usize = 8;

impl Refusal {
    /// The refusal in words, for the host's warning.
    pub const fn words(self) -> &'static str {
        match self {
            Refusal::NoRow => "the model row is outside the cluster model table",
            Refusal::NotRecords => "the block is not a cluster model's records",
            Refusal::BadIndex => "the records name a node, group, cluster or page the model has not",
            Refusal::TablesFull => "the scene's cluster tables are full",
            Refusal::NoMemory => "there is no memory for the records or the page",
            Refusal::NoPage => "the model has no such page",
            Refusal::PoolFull => "the cluster pool is full",
            Refusal::StagingFull => "too many page bytes wait for the next frame",
        }
    }
}

/// A range of a table or of the pool.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Span {
    first: u32,
    count: u32,
}

/// Ranges of one table: what is free below `end`, in order, neighbours joined.
#[derive(Debug, Default)]
struct Spans {
    free: Vec<Span>,
    end: u32,
}

impl Spans {
    /// Where the free range that ends the table starts: `end` when there is none.
    fn tail(&self) -> u32 {
        match self.free.last() {
            Some(last) if last.first + last.count == self.end => last.first,
            _ => self.end,
        }
    }

    /// A range of `count`: the first free one that fits, else at the end while that stays within `most`.
    fn take(&mut self, count: u32, most: u32) -> Option<Span> {
        if let Some(at) = self.free.iter().position(|span| span.count >= count) {
            let span = self.free[at];
            if span.count == count {
                self.free.remove(at);
            } else {
                self.free[at] = Span {
                    first: span.first + count,
                    count: span.count - count,
                };
            }
            return Some(Span {
                first: span.first,
                count,
            });
        }
        // a free range that ends the table grows with it
        let from = self.tail();
        if u64::from(from) + u64::from(count) > u64::from(most) {
            return None;
        }
        if from != self.end {
            self.free.pop();
        }
        self.end = from + count;
        Some(Span { first: from, count })
    }

    /// Gives `span` back. False when there is no memory for its entry: the range is then lost until
    /// [`Self::clear`].
    fn give(&mut self, span: Span) -> bool {
        if span.count == 0 {
            return true;
        }
        let at = self.free.partition_point(|free| free.first < span.first);
        let joins_before = at > 0 && self.free[at - 1].first + self.free[at - 1].count == span.first;
        let joins_after = at < self.free.len() && span.first + span.count == self.free[at].first;
        match (joins_before, joins_after) {
            (true, true) => {
                self.free[at - 1].count += span.count + self.free[at].count;
                self.free.remove(at);
            }
            (true, false) => self.free[at - 1].count += span.count,
            (false, true) => {
                self.free[at].first = span.first;
                self.free[at].count += span.count;
            }
            (false, false) => {
                if self.free.try_reserve(1).is_err() {
                    return false;
                }
                self.free.insert(at, span);
            }
        }
        true
    }

    /// The table grows to `end`: what is past the old end is free.
    fn grow(&mut self, end: u32) {
        let old = self.end;
        self.end = end;
        // with no memory for the entry the new room is lost, not the pages
        self.give(Span {
            first: old,
            count: end - old,
        });
    }

    /// What is taken.
    fn used(&self) -> u64 {
        u64::from(self.end) - self.free.iter().map(|span| u64::from(span.count)).sum::<u64>()
    }
}

/// A page of a model.
#[derive(Clone, Copy, Debug, Default)]
struct Page {
    first_group: u32,
    group_count: u32,
    /// Its range of the pool, in words; none: not in.
    at: Span,
    /// Its bytes wait for the frame's upload.
    staged: bool,
    /// It is out because the device refused the write of its bytes ([`Store::pages_refused`]).
    refused: bool,
    /// The last frame whose marks had one of its groups wanted, and drawn ([`Store::marks`]); 0: never.
    wanted: u32,
    drawn: u32,
}

/// A model whose records are in.
#[derive(Debug, Default)]
struct Entry {
    /// What the model row's `data` holds while these are its records; 0: none.
    token: u32,
    nodes: Span,
    groups: Span,
    clusters: Span,
    surfaces: u32,
    pages: Vec<Page>,
    /// By cluster of the model: where its vertex block (words) and its index bytes start in its page.
    within: Vec<[u32; 2]>,
    /// By group of the model, the clusters of the model it refines: `refined_by[refined_start[g]..refined_start[g
    /// + 1]]`.
    refined_start: Vec<u32>,
    refined_by: Vec<u32>,
}

/// Records of a table that changed since they were last written to its buffer.
#[derive(Clone, Copy, Debug, Default)]
struct Dirty {
    first: u32,
    end: u32,
}

impl Dirty {
    fn add(&mut self, first: u32, count: u32) {
        if count == 0 {
            return;
        }
        if self.first == self.end {
            *self = Dirty {
                first,
                end: first + count,
            };
        } else {
            self.first = self.first.min(first);
            self.end = self.end.max(first + count);
        }
    }

    fn any(&self) -> bool {
        self.first != self.end
    }
}

/// A buffer as the store last wrote it: its id, its generation, and its device's epoch.
type Written = (u32, u32, u32);

fn written<D: Device>(device: &D, buffer: PooledBuffer) -> Written {
    (buffer.id.0, buffer.generation, device.epoch())
}

/// One of the scene's tables: its words, its ranges, what changed, and the buffer it was last written to whole.
#[derive(Debug, Default)]
struct Table {
    words: Vec<u32>,
    spans: Spans,
    dirty: Dirty,
    written: Written,
}

/// The scene tables' places in [`Store::upload`]'s buffers.
pub const TABLE_NODES: usize = 0;
pub const TABLE_GROUPS: usize = 1;
pub const TABLE_CLUSTERS: usize = 2;
/// A record's words, by table.
pub const RECORD_WORDS: [usize; 3] = [
    NODE_CHILDREN as usize * NODE_SLOT_WORDS,
    GROUP_WORDS,
    CLUSTER_WORDS,
];

/// A page's bytes that wait for the frame's upload.
#[derive(Clone, Copy, Debug)]
struct Staged {
    row: u32,
    page: u32,
    /// Where they start in the store's block, and how many there are (whole words; 0: the page left again).
    at: u32,
    bytes: u32,
}

/// The pool's buffers of one frame ([`Store::pool`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PoolFrame {
    /// The buffer the frame's draws read, and its bytes.
    pub name: &'static str,
    pub bytes: u64,
    /// The buffer it grows from, and its bytes: the frame copies them into the first before its upload.
    pub from: Option<(&'static str, u64)>,
}

/// The clusters' records and pages: see the module's notes.
#[derive(Debug)]
pub struct Store {
    /// By model row.
    entries: Vec<Entry>,
    /// The models whose records are in.
    models: u32,
    tables: [Table; 3],
    /// The last token given.
    tokens: u32,
    /// The pool's ranges, in words: its end is the size the next frame's pool has.
    pool_spans: Spans,
    pool_limit: u64,
    /// Which of [`POOL_NAMES`] holds the pages, its words (0: no frame made it yet), and the buffer it was.
    pool_name: usize,
    pool_words: u32,
    pool_written: Written,
    staged: Vec<u8>,
    staged_pages: Vec<Staged>,
    /// Steps whenever records or a page come in or leave.
    version: u32,
    /// Steps whenever records come in or leave ([`Store::layout`]).
    layout: u32,
    /// What the last marks counted, and their frame ([`Store::marked`]).
    marked: [u32; 2],
    marks_frame: u32,
    /// Where marks are read back into: [`Store::marks_bytes`] bytes at least, grown with the records.
    marks_room: Vec<u8>,
    refused: [u32; REFUSALS],
    last: Option<Refusal>,
    pools_lost: u32,
    pages_in: u32,
    pages_refused: u32,
}

impl Default for Store {
    fn default() -> Self {
        Store {
            entries: Vec::new(),
            models: 0,
            tables: Default::default(),
            tokens: 0,
            pool_spans: Spans::default(),
            pool_limit: POOL_BYTES_MOST,
            pool_name: 0,
            pool_words: 0,
            pool_written: (0, 0, 0),
            staged: Vec::new(),
            staged_pages: Vec::new(),
            version: 0,
            layout: 0,
            marked: [0; 2],
            marks_frame: 0,
            marks_room: Vec::new(),
            refused: [0; REFUSALS],
            last: None,
            pools_lost: 0,
            pages_in: 0,
            pages_refused: 0,
        }
    }
}

/// Words as the bytes a buffer holds (the targets are little-endian: wasm, and the hosts the tests run on).
fn bytes(words: &[u32]) -> &[u8] {
    // SAFETY: a `u32` is four bytes with no padding, and `u8` has no alignment to meet.
    unsafe { core::slice::from_raw_parts(words.as_ptr().cast(), core::mem::size_of_val(words)) }
}

impl Store {
    /// Room for `models` model rows (and row 0). False when there is no memory.
    pub fn reserve(&mut self, models: u32) -> bool {
        let rows = models as usize + 1;
        if self.entries.len() >= rows {
            return true;
        }
        if self.entries.try_reserve_exact(rows - self.entries.len()).is_err() {
            return false;
        }
        self.entries.resize_with(rows, Entry::default);
        true
    }

    fn refuse<T>(&mut self, why: Refusal) -> Result<T, Refusal> {
        self.refused[why as usize] = self.refused[why as usize].saturating_add(1);
        self.last = Some(why);
        Err(why)
    }

    /// How many times the store refused for `why`.
    pub fn refused(&self, why: Refusal) -> u32 {
        self.refused[why as usize]
    }

    /// Every refusal, and the last one.
    pub fn refusals(&self) -> (u32, Option<Refusal>) {
        let all = self.refused.iter().fold(0u32, |sum, &n| sum.saturating_add(n));
        (all, self.last)
    }

    /// Pools whose bytes were lost: the host hands every page again after each.
    pub fn pools_lost(&self) -> u32 {
        self.pools_lost
    }

    /// The pages in the pool, those whose bytes wait for the frame among them.
    pub fn pages_in(&self) -> u32 {
        self.pages_in
    }

    /// How many pages are out because the device refused the write of their bytes ([`Store::upload_pool`]) and the host
    /// has not answered for since: handed again ([`Store::page`]), taken out ([`Store::evict`]) or forgotten with
    /// their model ([`Store::release`]).
    pub fn pages_refused(&self) -> u32 {
        self.pages_refused
    }

    /// Each page [`Store::pages_refused`] counts: its model's row and its index in the model.
    pub fn refused_pages(&self) -> impl Iterator<Item = (usize, usize)> + '_ {
        let models: &[Entry] = if self.pages_refused == 0 { &[] } else { &self.entries };
        models.iter().enumerate().flat_map(|(row, entry)| {
            let refused = entry.pages.iter().enumerate().filter(|(_, page)| page.refused);
            refused.map(move |(page, _)| (row, page))
        })
    }

    /// The models whose records are in.
    pub fn models(&self) -> u32 {
        self.models
    }

    /// Steps whenever a model's records or a page come in or leave.
    pub fn version(&self) -> u32 {
        self.version
    }

    /// The size the pool never grows past, in bytes.
    pub fn pool_limit(&self) -> u64 {
        self.pool_limit
    }

    /// Sets the pool's limit: the device's largest storage binding, or less. Kept between [`POOL_BYTES_FIRST`] and
    /// [`POOL_BYTES_EVER`], a multiple of 4; a pool already larger keeps its size and grows no more until its
    /// last page leaves, and is then made within the limit.
    pub fn set_pool_limit(&mut self, bytes: u64) -> u64 {
        self.pool_limit = bytes.clamp(POOL_BYTES_FIRST, POOL_BYTES_EVER) & !3;
        self.pool_limit
    }

    /// What the pool's pages take of it, in bytes.
    pub fn pool_used(&self) -> u64 {
        self.pool_spans.used() * 4
    }

    /// The pool's buffers for the frame about to be declared; `None` while no page is in.
    pub fn pool(&self) -> Option<PoolFrame> {
        let wanted = self.pool_spans.end;
        if wanted == 0 {
            return None;
        }
        let grows = self.pool_words != 0 && self.pool_words != wanted;
        let name = if grows { 1 - self.pool_name } else { self.pool_name };
        Some(PoolFrame {
            name: POOL_NAMES[name],
            bytes: u64::from(wanted) * 4,
            from: grows.then(|| (POOL_NAMES[self.pool_name], u64::from(self.pool_words) * 4)),
        })
    }

    /// Whether the store has work for a frame's upload, or buffers a frame must keep declared: records in, or
    /// bytes waiting.
    pub fn held(&self) -> bool {
        self.models != 0 || !self.staged_pages.is_empty() || self.pool_spans.end != 0
    }

    /// The scene's nodes, groups and clusters: each table's records, over every model and the ranges between them.
    pub fn counts(&self) -> [u32; 3] {
        [
            self.tables[TABLE_NODES].spans.end,
            self.tables[TABLE_GROUPS].spans.end,
            self.tables[TABLE_CLUSTERS].spans.end,
        ]
    }

    /// A table's words, as its buffer holds them.
    pub fn words(&self, table: usize) -> &[u32] {
        &self.tables[table].words
    }

    /// Whether `token` is the token of model row `row`'s records.
    pub fn holds(&self, row: usize, token: u32) -> bool {
        token != 0 && self.entries.get(row).is_some_and(|entry| entry.token == token)
    }

    /// Model row `row`'s record (`MODEL_*`) when `token` is its records' token.
    pub fn model(&self, row: usize, token: u32) -> Option<[u32; MODEL_WORDS]> {
        if !self.holds(row, token) {
            return None;
        }
        let entry = &self.entries[row];
        let mut out = [0; MODEL_WORDS];
        out[MODEL_FIRST_NODE] = entry.nodes.first;
        out[MODEL_FIRST_GROUP] = entry.groups.first;
        out[MODEL_FIRST_CLUSTER] = entry.clusters.first;
        out[MODEL_NODES] = entry.nodes.count;
        out[MODEL_GROUPS] = entry.groups.count;
        out[MODEL_CLUSTERS] = entry.clusters.count;
        out[MODEL_SURFACES] = entry.surfaces;
        Some(out)
    }

    /// Whether page `page` of model row `row` is in the pool.
    pub fn resident(&self, row: usize, page: usize) -> bool {
        self.entries
            .get(row)
            .and_then(|entry| entry.pages.get(page))
            .is_some_and(|page| page.at.count != 0)
    }

    /// Takes a model's records in: `block` as the module's notes give it. The token to write in the row's `data`.
    /// Records already in for the row are replaced (their pages leave the pool).
    pub fn records(&mut self, row: usize, block: &[u32]) -> Result<u32, Refusal> {
        if row == 0 || row >= self.entries.len() {
            return self.refuse(Refusal::NoRow);
        }
        if block.len() < HEADER_WORDS || block[0] != RECORDS_MAGIC {
            return self.refuse(Refusal::NotRecords);
        }
        let (nodes, groups, clusters, pages) = (
            block[HEADER_NODES],
            block[HEADER_GROUPS],
            block[HEADER_CLUSTERS],
            block[HEADER_PAGES],
        );
        if nodes == 0 {
            return self.refuse(Refusal::NotRecords);
        }
        let counts = [nodes, groups, clusters];
        let most = [NODES_MOST, GROUPS_MOST, CLUSTERS_MOST];
        if counts.iter().zip(most).any(|(&count, most)| count > most) {
            return self.refuse(Refusal::TablesFull);
        }
        let lengths = [
            nodes as usize * RECORD_WORDS[TABLE_NODES],
            groups as usize * GROUP_WORDS,
            clusters as usize * CLUSTER_WORDS,
        ];
        let body = lengths.iter().sum::<usize>() as u64 + u64::from(pages) * PAGE_WORDS as u64;
        if block.len() as u64 != HEADER_WORDS as u64 + body {
            return self.refuse(Refusal::NotRecords);
        }
        let (node_words, rest) = block[HEADER_WORDS..].split_at(lengths[0]);
        let (group_words, rest) = rest.split_at(lengths[1]);
        let (cluster_words, page_words) = rest.split_at(lengths[2]);
        if !valid(counts, pages, node_words, group_words, cluster_words, page_words) {
            return self.refuse(Refusal::BadIndex);
        }

        // the model's own lists first: nothing of the scene's changes when there is no memory for them
        let mut entry = Entry::default();
        let room = entry.pages.try_reserve_exact(pages as usize).is_ok()
            && entry.within.try_reserve_exact(clusters as usize).is_ok()
            && entry.refined_start.try_reserve_exact(groups as usize + 1).is_ok()
            && entry.refined_by.try_reserve_exact(clusters as usize).is_ok();
        if !room {
            return self.refuse(Refusal::NoMemory);
        }
        self.release(row);
        let mut spans = [Span::default(); 3];
        for table in 0..3 {
            match self.tables[table].spans.take(counts[table], most[table]) {
                Some(span) => spans[table] = span,
                None => {
                    for (earlier, span) in spans.iter().enumerate().take(table) {
                        self.tables[earlier].spans.give(*span);
                    }
                    return self.refuse(Refusal::TablesFull);
                }
            }
        }
        for table in 0..3 {
            let needed = self.tables[table].spans.end as usize * RECORD_WORDS[table];
            let words = &mut self.tables[table].words;
            if needed > words.len() {
                if words.try_reserve(needed - words.len()).is_err() {
                    for (table, span) in spans.iter().enumerate() {
                        self.tables[table].spans.give(*span);
                    }
                    return self.refuse(Refusal::NoMemory);
                }
                words.resize(needed, 0);
            }
        }
        // the room the marks of this many groups are read back into ([`Store::marks`])
        let needed = marks_words(self.tables[TABLE_GROUPS].spans.end) * 4;
        if needed > self.marks_room.len() {
            if self.marks_room.try_reserve(needed - self.marks_room.len()).is_err() {
                for (table, span) in spans.iter().enumerate() {
                    self.tables[table].spans.give(*span);
                }
                return self.refuse(Refusal::NoMemory);
            }
            self.marks_room.resize(needed, 0);
        }
        let [n, g, c] = spans;

        let out = &mut self.tables[TABLE_NODES].words[n.first as usize * RECORD_WORDS[TABLE_NODES]..]
            [..lengths[0]];
        out.copy_from_slice(node_words);
        for slot in out.chunks_exact_mut(NODE_SLOT_WORDS) {
            let child = slot[NODE_CHILD];
            if child != CHILD_EMPTY {
                slot[NODE_CHILD] = if child & CHILD_LEAF != 0 {
                    CHILD_LEAF | ((child & !CHILD_LEAF) + g.first)
                } else {
                    child + n.first
                };
            }
        }
        let out = &mut self.tables[TABLE_GROUPS].words[g.first as usize * GROUP_WORDS..][..lengths[1]];
        out.copy_from_slice(group_words);
        for group in out.chunks_exact_mut(GROUP_WORDS) {
            group[GROUP_FIRST_CLUSTER] += c.first;
            // the kernels read the flag, never the page: the model's own index stays
            group[GROUP_FLAGS] = 0;
        }
        let out =
            &mut self.tables[TABLE_CLUSTERS].words[c.first as usize * CLUSTER_WORDS..][..lengths[2]];
        out.copy_from_slice(cluster_words);
        // the clusters each group refines: counted, the counts summed to starts, then placed
        entry.refined_start.resize(groups as usize + 1, 0);
        for cluster in cluster_words.chunks_exact(CLUSTER_WORDS) {
            if cluster[CLUSTER_REFINED] != NONE {
                entry.refined_start[cluster[CLUSTER_REFINED] as usize + 1] += 1;
            }
        }
        for group in 0..groups as usize {
            entry.refined_start[group + 1] += entry.refined_start[group];
        }
        entry.refined_by.resize(entry.refined_start[groups as usize] as usize, 0);
        for (i, cluster) in out.chunks_exact_mut(CLUSTER_WORDS).enumerate() {
            entry.within.push([cluster[CLUSTER_VERTEX], cluster[CLUSTER_INDEX]]);
            cluster[CLUSTER_VERTEX] = NONE;
            cluster[CLUSTER_INDEX] = NONE;
            cluster[CLUSTER_PACKED] &= !FINER_RESIDENT;
            cluster[CLUSTER_GROUP] += g.first;
            let refined = cluster[CLUSTER_REFINED];
            if refined != NONE {
                // each start is a cursor while the list fills, and ends at the next group's start
                let at = &mut entry.refined_start[refined as usize];
                entry.refined_by[*at as usize] = i as u32;
                *at += 1;
                cluster[CLUSTER_REFINED] = refined + g.first;
            }
        }
        for group in (1..=groups as usize).rev() {
            entry.refined_start[group] = entry.refined_start[group - 1];
        }
        entry.refined_start[0] = 0;
        for page in page_words.chunks_exact(PAGE_WORDS) {
            entry.pages.push(Page {
                first_group: page[0],
                group_count: page[1],
                at: Span::default(),
                staged: false,
                refused: false,
                wanted: 0,
                drawn: 0,
            });
        }
        for (table, span) in spans.iter().enumerate() {
            self.tables[table].dirty.add(span.first, span.count);
        }
        self.tokens = self.tokens.wrapping_add(1).max(1);
        entry.token = self.tokens;
        entry.nodes = n;
        entry.groups = g;
        entry.clusters = c;
        entry.surfaces = block[HEADER_SURFACES];
        self.entries[row] = entry;
        self.models += 1;
        self.version = self.version.wrapping_add(1);
        self.layout = self.layout.wrapping_add(1);
        Ok(self.tokens)
    }

    /// Forgets model row `row`'s records: its pages leave the pool and its ranges are free. Whether it had any.
    pub fn release(&mut self, row: usize) -> bool {
        if self.entries.get(row).is_none_or(|entry| entry.token == 0) {
            return false;
        }
        for page in 0..self.entries[row].pages.len() {
            self.evict(row, page);
        }
        let entry = core::mem::take(&mut self.entries[row]);
        // no model row names a freed range, so no walk reaches it; cleared all the same, so a stale read finds no
        // child, no cluster and no page
        for (table, span) in [entry.nodes, entry.groups, entry.clusters].into_iter().enumerate() {
            let words = RECORD_WORDS[table];
            let fill = if table == TABLE_NODES { CHILD_EMPTY } else { 0 };
            self.tables[table].words[span.first as usize * words..][..span.count as usize * words]
                .fill(fill);
            self.tables[table].dirty.add(span.first, span.count);
            self.tables[table].spans.give(span);
        }
        self.models -= 1;
        self.version = self.version.wrapping_add(1);
        self.layout = self.layout.wrapping_add(1);
        true
    }

    /// Steps whenever a model's records come in or leave: while it holds, a group of the scene is the same group
    /// of the same model, so marks read back under one value are of the models that are in under it.
    pub fn layout(&self) -> u32 {
        self.layout
    }

    /// The bytes the scene's streaming marks take, as a cull writes them (`MARK_*`: two bits a group of the scene,
    /// little-endian words): what a frame reads back of them.
    pub fn marks_bytes(&self) -> usize {
        marks_words(self.counts()[TABLE_GROUPS]) * 4
    }

    /// Takes the streaming marks of frame `frame` (a frame 0 counts as 1: 0 is "never"): `fill` writes them into
    /// the store's room for them ([`Store::marks_bytes`] bytes) and answers how many bytes it wrote, the rest being
    /// taken as 0, or `None` when it has none to give: nothing changes then, and `None` is answered. Each page
    /// with a group drawn is drawn that frame; each page with a group wanted (the finer group of a cluster drawn,
    /// which is not in the pool) is wanted that frame. Returns how many pages were drawn and how many wanted.
    /// Marks of another [`Store::layout`] than the store's are of other groups: the caller drops them. Allocates
    /// nothing.
    pub fn marks(
        &mut self,
        frame: u32,
        fill: impl FnOnce(&mut [u8]) -> Option<usize>,
    ) -> Option<[u32; 2]> {
        let frame = frame.max(1);
        let bytes = self.marks_bytes().min(self.marks_room.len());
        let room = &mut self.marks_room[..bytes];
        let written = fill(room)?.min(bytes);
        room[written..].fill(0);
        let room = &self.marks_room[..bytes];
        // whether any of `count` groups from `first` has mark `which`: whole words where the range covers them
        let any = |first: u32, count: u32, which: u32| -> bool {
            let end = first + count;
            let mut group = first;
            while group < end {
                let low = group & 31;
                let take = (32 - low).min(end - group);
                let mask = if take == 32 { u32::MAX } else { ((1u32 << take) - 1) << low };
                let at = mark_word(0, group, which) as usize * 4;
                let word = room
                    .get(at..at + 4)
                    .map_or(0, |four| u32::from_le_bytes([four[0], four[1], four[2], four[3]]));
                if word & mask != 0 {
                    return true;
                }
                group += take;
            }
            false
        };
        let mut counted = [0u32; 2];
        for entry in self.entries.iter_mut().filter(|entry| entry.token != 0) {
            let base = entry.groups.first;
            for page in &mut entry.pages {
                if any(base + page.first_group, page.group_count, MARK_DRAWN) {
                    page.drawn = frame;
                    counted[0] += 1;
                }
                if any(base + page.first_group, page.group_count, MARK_WANTED) {
                    page.wanted = frame;
                    counted[1] += 1;
                }
            }
        }
        self.marked = counted;
        self.marks_frame = frame;
        Some(counted)
    }

    /// The pages the last marks had drawn and wanted, and the frame those marks were of (0: none yet).
    pub fn marked(&self) -> ([u32; 2], u32) {
        (self.marked, self.marks_frame)
    }

    /// The last frames page `page` of model row `row` was wanted and drawn ([`Store::marks`]; 0: never), when
    /// `token` is the row's records' token.
    pub fn page_frames(&self, row: usize, token: u32, page: usize) -> Option<[u32; 2]> {
        if !self.holds(row, token) {
            return None;
        }
        self.entries[row]
            .pages
            .get(page)
            .map(|page| [page.wanted, page.drawn])
    }

    /// Puts page `page` of model row `row` in the pool: `data` is the page's bytes as the model pipeline built them
    /// (version 2, quantised). They are copied and wait for the frame's upload. A page already in is replaced.
    pub fn page(&mut self, row: usize, page: usize, data: &[u8]) -> Result<(), Refusal> {
        let known = self
            .entries
            .get(row)
            .is_some_and(|entry| entry.token != 0 && page < entry.pages.len());
        if !known || data.is_empty() || data.len() as u64 > POOL_BYTES_EVER {
            return self.refuse(Refusal::NoPage);
        }
        let padded = data.len().div_ceil(4) * 4;
        // (one larger than the bound itself goes alone: it would be refused at every frame else)
        if !self.staged.is_empty() && self.staged.len() + padded > STAGED_BYTES_MOST {
            return self.refuse(Refusal::StagingFull);
        }
        if self.staged.try_reserve(padded).is_err() || self.staged_pages.try_reserve(1).is_err() {
            return self.refuse(Refusal::NoMemory);
        }
        self.evict(row, page);
        let Some(at) = self.room((padded / 4) as u32) else {
            return self.refuse(Refusal::PoolFull);
        };
        self.staged_pages.push(Staged {
            row: row as u32,
            page: page as u32,
            at: self.staged.len() as u32,
            bytes: padded as u32,
        });
        self.staged.extend_from_slice(data);
        // a write is whole words: the last bytes of a page that is not, padded with zeros
        self.staged.resize(self.staged.len() + padded - data.len(), 0);
        let entry = &mut self.entries[row].pages[page];
        entry.at = at;
        entry.staged = true;
        self.pages_in += 1;
        self.residency(row, page, Some(at.first));
        self.version = self.version.wrapping_add(1);
        Ok(())
    }

    /// Takes page `page` of model row `row` out of the pool. Whether it was in. A page the device refused is out
    /// already, and is no longer counted as such ([`Store::pages_refused`]).
    pub fn evict(&mut self, row: usize, page: usize) -> bool {
        let Some(entry) = self
            .entries
            .get_mut(row)
            .and_then(|entry| entry.pages.get_mut(page))
        else {
            return false;
        };
        let Page { at, staged, .. } = *entry;
        self.pages_refused -= u32::from(core::mem::take(&mut entry.refused));
        if at.count == 0 {
            return false;
        }
        if staged {
            for waiting in &mut self.staged_pages {
                if waiting.row as usize == row && waiting.page as usize == page {
                    waiting.bytes = 0;
                }
            }
        }
        self.take_out(row, page);
        true
    }

    fn take_out(&mut self, row: usize, page: usize) {
        let entry = &mut self.entries[row].pages[page];
        let at = core::mem::take(&mut entry.at);
        entry.staged = false;
        self.pool_spans.give(at);
        self.pages_in -= 1;
        if self.pages_in == 0 {
            // nothing in it to keep: the next page's pool is one of its own size, within the limit as it is then (a
            // device replaced may allow less than the pool grew to), with no buffer to copy
            self.pool_spans = Spans::default();
            self.pool_words = 0;
        }
        self.residency(row, page, None);
        self.version = self.version.wrapping_add(1);
    }

    /// A range of the pool of `words`: a free one, else the pool doubled until the room past its last page holds
    /// them, within the limit.
    fn room(&mut self, words: u32) -> Option<Span> {
        if let Some(at) = self.pool_spans.take(words, self.pool_spans.end) {
            return Some(at);
        }
        let tail = u64::from(self.pool_spans.tail());
        let mut size = u64::from(self.pool_spans.end).max(POOL_BYTES_FIRST / 4);
        while size - tail < u64::from(words) && size < POOL_BYTES_EVER {
            size *= 2;
        }
        let size = size.min(self.pool_limit / 4);
        if size <= u64::from(self.pool_spans.end) || size - tail < u64::from(words) {
            return None;
        }
        self.pool_spans.grow(size as u32);
        self.pool_spans.take(words, self.pool_spans.end)
    }

    /// Page `page` of model row `row` is at word `at` of the pool, or out of it: its groups' flag, its clusters'
    /// addresses, and the bit of the clusters its groups refine (`setPage`).
    fn residency(&mut self, row: usize, page: usize, at: Option<u32>) {
        let entry = &self.entries[row];
        let Page {
            first_group,
            group_count,
            ..
        } = entry.pages[page];
        let (g, c) = (entry.groups.first, entry.clusters.first);
        let [_, groups, clusters] = &mut self.tables;
        for group in first_group..first_group + group_count {
            let record = &mut groups.words[(g + group) as usize * GROUP_WORDS..][..GROUP_WORDS];
            if at.is_some() {
                record[GROUP_FLAGS] |= GROUP_RESIDENT;
            } else {
                record[GROUP_FLAGS] &= !GROUP_RESIDENT;
            }
            let (first, count) = (record[GROUP_FIRST_CLUSTER], record[GROUP_CLUSTERS]);
            for cluster in first..first + count {
                let within = entry.within[(cluster - c) as usize];
                let record = &mut clusters.words[cluster as usize * CLUSTER_WORDS..][..CLUSTER_WORDS];
                record[CLUSTER_VERTEX] = at.map_or(NONE, |word| word + within[0]);
                record[CLUSTER_INDEX] = match at {
                    Some(word) if within[1] != NONE => word * 4 + within[1],
                    _ => NONE,
                };
            }
            clusters.dirty.add(first, count);
            let refined = entry.refined_start[group as usize] as usize
                ..entry.refined_start[group as usize + 1] as usize;
            for &by in &entry.refined_by[refined] {
                let packed = &mut clusters.words[(c + by) as usize * CLUSTER_WORDS + CLUSTER_PACKED];
                if at.is_some() {
                    *packed |= FINER_RESIDENT;
                } else {
                    *packed &= !FINER_RESIDENT;
                }
                clusters.dirty.add(c + by, 1);
            }
        }
        groups.dirty.add(g + first_group, group_count);
    }

    /// The frame's upload of the pool: `buffer` is the frame's pool ([`Store::pool`]'s name) and `from` the buffer
    /// the frame copied into it, when it grew. The pages whose bytes wait are written. When the buffer that held the
    /// pages is not the one last written (another device's, a new one), every page whose bytes do not wait is out
    /// first. Before [`Store::upload`], which writes what this changes. False when the device refused a write: the
    /// pages it refused are out, and the host is told which ([`Store::refused_pages`]).
    pub fn upload_pool<D: Device>(
        &mut self,
        device: &mut D,
        buffer: PooledBuffer,
        from: Option<PooledBuffer>,
    ) -> bool {
        let held = written(device, from.unwrap_or(buffer));
        if self.pool_words != 0 && held != self.pool_written {
            let mut lost = false;
            for row in 0..self.entries.len() {
                for page in 0..self.entries[row].pages.len() {
                    let at = self.entries[row].pages[page];
                    if at.at.count != 0 && !at.staged {
                        self.take_out(row, page);
                        lost = true;
                    }
                }
            }
            self.pools_lost += u32::from(lost);
        }
        let mut ok = true;
        for at in 0..self.staged_pages.len() {
            let Staged { row, page, at, bytes } = self.staged_pages[at];
            if bytes == 0 {
                continue;
            }
            let (row, page) = (row as usize, page as usize);
            let span = self.entries[row].pages[page].at;
            let data = &self.staged[at as usize..][..bytes as usize];
            if device.buffer_write(buffer.id, u64::from(span.first) * 4, data).is_ok() {
                self.entries[row].pages[page].staged = false;
            } else {
                ok = false;
                self.take_out(row, page);
                self.entries[row].pages[page].refused = true;
                self.pages_refused += 1;
            }
        }
        self.staged.clear();
        self.staged_pages.clear();
        if from.is_some() {
            self.pool_name = 1 - self.pool_name;
        }
        self.pool_words = self.pool_spans.end;
        self.pool_written = written(device, buffer);
        ok
    }

    /// Writes the tables to `buffers` (by `TABLE_*`): a buffer the table was not last written to whole (a new one, a
    /// larger one, another device's) gets every record, else the records that changed. A table with no buffer keeps
    /// what changed for the frame that has one. False when the device refused a write.
    pub fn upload<D: Device>(&mut self, device: &mut D, buffers: [Option<PooledBuffer>; 3]) -> bool {
        let mut ok = true;
        for (which, buffer) in buffers.into_iter().enumerate() {
            let table = &mut self.tables[which];
            let Some(buffer) = buffer else {
                continue;
            };
            let now = written(device, buffer);
            let range = if table.written != now {
                0..table.words.len()
            } else {
                let words = RECORD_WORDS[which];
                table.dirty.first as usize * words..table.dirty.end as usize * words
            };
            table.written = now;
            table.dirty = Dirty::default();
            if !range.is_empty() {
                let at = (range.start * 4) as u64;
                ok &= device.buffer_write(buffer.id, at, bytes(&table.words[range])).is_ok();
            }
        }
        ok
    }

    /// Whether a table has records its buffer has not.
    pub fn changed(&self) -> bool {
        self.tables.iter().any(|table| table.dirty.any()) || !self.staged_pages.is_empty()
    }
}

/// Whether a block's sections name only what the model has.
fn valid(
    [nodes, groups, clusters]: [u32; 3],
    pages: u32,
    node_words: &[u32],
    group_words: &[u32],
    cluster_words: &[u32],
    page_words: &[u32],
) -> bool {
    let children = node_words.chunks_exact(NODE_SLOT_WORDS).all(|slot| {
        let child = slot[NODE_CHILD];
        child == CHILD_EMPTY
            || if child & CHILD_LEAF != 0 {
                child & !CHILD_LEAF < groups
            } else {
                child < nodes
            }
    });
    let grouped = group_words.chunks_exact(GROUP_WORDS).all(|group| {
        u64::from(group[GROUP_FIRST_CLUSTER]) + u64::from(group[GROUP_CLUSTERS]) <= u64::from(clusters)
            && group[GROUP_PAGE] < pages
    });
    let clustered = cluster_words.chunks_exact(CLUSTER_WORDS).all(|cluster| {
        cluster[CLUSTER_GROUP] < groups
            && (cluster[CLUSTER_REFINED] == NONE || cluster[CLUSTER_REFINED] < groups)
    });
    let paged = page_words
        .chunks_exact(PAGE_WORDS)
        .all(|page| u64::from(page[0]) + u64::from(page[1]) <= u64::from(groups));
    children && grouped && clustered && paged
}
