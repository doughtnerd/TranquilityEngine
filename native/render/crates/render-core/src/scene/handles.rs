//! Handles of one row table (ruling R6; `api-and-models.md` section 3.2): which rows are handed out, which wait to be
//! freed, and which may be handed out again.
//!
//! A handle is a `u32`: the row's index in the low 22 bits and its generation in the 10 bits above. Index 0 is the
//! null handle, so row 0 of a table is never handed out. A row's generation is the table's hidden `gen` column,
//! which the callers here pass in: the host reads the same column to tell a stale handle before it writes.
//!
//! **Supply.** A freed row is handed out again before a row that was never used, so a table stays dense; among the
//! freed rows the order is first-in-first-out. A row whose generation reaches [`LAST_GENERATION`] is retired: it is
//! never handed out again, so a stale handle can never name a live row.
//!
//! **When a free takes effect** (R41). [`Handles::queue_free`] only queues the row. [`Handles::apply_frees`] (the
//! start of `plan`) bumps the generation and takes the row out of use; the row then *cools* until
//! [`Handles::release_cooled`] (the next open of the write window: `frame_open`, or `frame_begin`; R55) returns it
//! to the supply, so a row freed in a frame and a
//! handle allocated in the same frame never share a row.
//!
//! Nothing here allocates outside [`Handles::reserve`].

use alloc::vec::Vec;

use render_abi::Status;

/// Bits of a handle that hold the row's index.
pub const INDEX_BITS: u32 = 22;
/// The mask of a handle's index.
pub const INDEX_MASK: u32 = (1 << INDEX_BITS) - 1;
/// The generation a row is retired at: a row never holds a live handle of this generation.
pub const LAST_GENERATION: u16 = 1023;

/// The handle of row `index` at `generation`.
#[inline]
pub const fn handle(index: u32, generation: u16) -> u32 {
    ((generation as u32) << INDEX_BITS) | (index & INDEX_MASK)
}

/// A handle's row.
#[inline]
pub const fn index_of(handle: u32) -> u32 {
    handle & INDEX_MASK
}

/// A handle's generation.
#[inline]
pub const fn generation_of(handle: u32) -> u16 {
    (handle >> INDEX_BITS) as u16
}

/// What a row is to the supply.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Slot {
    /// Never handed out, or freed: in the supply, or cooling until the next `frame_begin`.
    Free = 0,
    /// Handed out, and the host has not written it yet (a handle waiting in the host's pool).
    Fresh = 1,
    /// Handed out and written at least once: a live row.
    Live = 2,
    /// Its free is queued (R41: applied at the start of `plan`).
    Leaving = 3,
    /// Its generation reached [`LAST_GENERATION`]: never handed out again.
    Retired = 4,
}

/// One row table's handles.
#[derive(Debug, Default)]
pub struct Handles {
    /// Each row's [`Slot`], by index. Its length is the rows the table has reserved.
    slots: Vec<Slot>,
    /// The freed rows, a ring: `ready` rows from `head` are the supply, in the order they were freed, and the
    /// `cooling` rows after them join it at the next `frame_begin`.
    ring: Vec<u32>,
    head: usize,
    ready: usize,
    cooling: usize,
    /// The rows whose free is queued; after [`Self::apply_frees`], the rows that plan freed (`freed`).
    leaving: Vec<u32>,
    /// `leaving` holds what the last plan freed, not a queue: the next free starts the queue anew.
    freed: bool,
    /// The first row never handed out. Row 0 is the null handle's.
    unused: u32,
    /// Rows in [`Slot::Live`].
    live: u32,
}

impl Handles {
    /// Makes room for a table of `rows` rows (row 0 included). Never shrinks. On a refusal nothing has changed.
    pub fn reserve(&mut self, rows: u32) -> Status {
        let rows = rows.min(INDEX_MASK + 1) as usize;
        let had = self.slots.len();
        if rows <= had {
            return Status::Ok;
        }
        let more = rows - had;
        // every row can be in the ring once and in the queue once, so neither ever has to grow outside this call
        let mut ring = Vec::new();
        if self.slots.try_reserve_exact(more).is_err()
            || self
                .leaving
                .try_reserve_exact(rows - self.leaving.len())
                .is_err()
            || ring.try_reserve_exact(rows).is_err()
        {
            return Status::MemoryRefused;
        }
        // the ring moves to the larger block in order, its head at 0
        let held = self.ready + self.cooling;
        for i in 0..held {
            ring.push(self.ring[(self.head + i) % had]);
        }
        ring.resize(rows, 0);
        self.ring = ring;
        self.head = 0;
        self.slots.resize(rows, Slot::Free);
        if self.unused == 0 {
            self.unused = 1;
        }
        Status::Ok
    }

    /// The rows reserved (row 0 included).
    #[inline]
    pub fn rows(&self) -> u32 {
        self.slots.len() as u32
    }

    /// One past the highest row ever handed out: no row at or above it has been written.
    #[inline]
    pub fn high_water(&self) -> u32 {
        self.unused
    }

    /// Rows that are live: handed out, written, and not freed.
    #[inline]
    pub fn live(&self) -> u32 {
        self.live
    }

    /// What row `index` is to the supply; [`Slot::Free`] for a row the table does not have.
    #[inline]
    pub fn slot(&self, index: u32) -> Slot {
        self.slots
            .get(index as usize)
            .copied()
            .unwrap_or(Slot::Free)
    }

    /// The bytes this holds.
    pub fn bytes(&self) -> usize {
        self.slots.capacity() + 4 * self.ring.capacity() + 4 * self.leaving.capacity()
    }

    /// A handle from the rows already reserved, or 0 when they are used up. `gens` is the table's `gen` column.
    pub fn alloc(&mut self, gens: &[u16]) -> u32 {
        let index = if self.ready > 0 {
            let index = self.ring[self.head];
            self.head = (self.head + 1) % self.ring.len();
            self.ready -= 1;
            index
        } else if (self.unused as usize) < self.slots.len() {
            self.unused += 1;
            self.unused - 1
        } else {
            return 0;
        };
        self.slots[index as usize] = Slot::Fresh;
        handle(index, gens.get(index as usize).copied().unwrap_or(0))
    }

    /// Queues the free of `handle`'s row. False for a handle that is stale or was already freed: nothing is queued.
    pub fn queue_free(&mut self, handle: u32, gens: &[u16]) -> bool {
        let index = index_of(handle);
        let at = index as usize;
        if gens.get(at).copied() != Some(generation_of(handle)) {
            return false;
        }
        match self.slots.get(at) {
            Some(Slot::Live) => self.live -= 1,
            Some(Slot::Fresh) => {}
            _ => return false,
        }
        if self.freed {
            self.leaving.clear();
            self.freed = false;
        }
        self.slots[at] = Slot::Leaving;
        // in capacity: a row is queued once, and `reserve` made room for every row
        self.leaving.push(index);
        true
    }

    /// Marks a row the host has written for the first time live. True when it was [`Slot::Fresh`].
    #[inline]
    pub fn first_write(&mut self, index: u32) -> bool {
        match self.slots.get_mut(index as usize) {
            Some(slot) if *slot == Slot::Fresh => {
                *slot = Slot::Live;
                self.live += 1;
                true
            }
            _ => false,
        }
    }

    /// Makes a live row [`Slot::Fresh`] again, as if it had just been handed out: its next write is a first write.
    /// For a row freed and handed out again elsewhere (a merged packet's, or a new page's: `packet::apply`). True when
    /// it was live.
    #[inline]
    pub fn renew(&mut self, index: u32) -> bool {
        match self.slots.get_mut(index as usize) {
            Some(slot) if *slot == Slot::Live => {
                *slot = Slot::Fresh;
                self.live -= 1;
                true
            }
            _ => false,
        }
    }

    /// Returns every retired row to the supply, for a table whose generations start again: another page's packets fill
    /// it from here on (`packet::apply`, `packet_flags::NEW_PAGE`), and that page has retired nothing. The caller sets
    /// the rows' generations. Between the write window's open, which emptied the cooling rows, and the next plan.
    pub fn reinstate(&mut self) {
        let size = self.ring.len();
        for (index, slot) in self.slots.iter_mut().enumerate() {
            if *slot == Slot::Retired {
                *slot = Slot::Free;
                // in capacity: a retired row is not in the ring, and the ring has a place for every row
                self.ring[(self.head + self.ready + self.cooling) % size] = index as u32;
                self.cooling += 1;
            }
        }
        self.release_cooled();
    }

    /// Applies the queued frees (the start of `plan`, R41): each row's generation is bumped in `gens`, and the row
    /// cools until [`Self::release_cooled`], or is retired at [`LAST_GENERATION`]. Returns the rows freed, which
    /// stay readable until the host frees a row again.
    pub fn apply_frees(&mut self, gens: &mut [u16]) -> &[u32] {
        if self.freed {
            self.leaving.clear();
        }
        self.freed = true;
        let size = self.ring.len();
        for &index in &self.leaving {
            let at = index as usize;
            let generation = gens
                .get(at)
                .copied()
                .unwrap_or(LAST_GENERATION)
                .saturating_add(1);
            if let Some(slot) = gens.get_mut(at) {
                *slot = generation.min(LAST_GENERATION);
            }
            if generation >= LAST_GENERATION {
                self.slots[at] = Slot::Retired;
            } else {
                self.slots[at] = Slot::Free;
                self.ring[(self.head + self.ready + self.cooling) % size] = index;
                self.cooling += 1;
            }
        }
        &self.leaving
    }

    /// Returns the rows freed by the last plan to the supply (the next open of the write window, R41 and R55).
    #[inline]
    pub fn release_cooled(&mut self) {
        self.ready += self.cooling;
        self.cooling = 0;
    }
}
