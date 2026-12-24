//! The caster ids: small numbers below the id room (`Capacities.casters`), one a casting drawable and submesh, and
//! what is kept for each between frames. A drawable's ids are a chain (submesh 0's, then [`Kept::next`]), so the row
//! loop, which goes through an instance's submeshes in order, follows it beside them and looks nothing up.
//!
//! An id is taken the first time its drawable and submesh are listed, and given back when the drawable's row is
//! freed. An id given back **cools**: it returns to the supply when the frame ends ([`Ids::end_frame`]), so no id
//! names two drawables in one frame's rows. When the supply is empty the caller takes back the ids of drawables that
//! are not listed this frame ([`Ids::give_back`]): those return at once, as the feed saw them leave the list in an
//! earlier frame or sees it in this one.

use alloc::vec::Vec;

use render_abi::Status;

/// No id: the end of a chain, and a drawable that has none.
pub(super) const NONE: u32 = u32::MAX;

/// What an id keeps between frames. Read and written together for every caster row, so stored together.
#[derive(Clone, Copy, Debug)]
#[repr(C)]
pub(super) struct Kept {
    /// The id of the same drawable's next submesh; [`NONE`] after the last.
    pub next: u32,
    /// The row's version when last listed. Never set back, so an id given to another drawable goes on counting.
    pub version: u32,
    /// The batch row it drew with when last listed.
    pub batch: u32,
    /// The stage's frame count when it was last listed.
    pub listed: u32,
    /// Its row's flags when last listed, without `moved`.
    pub flags: u16,
}

const UNUSED: Kept = Kept {
    next: NONE,
    version: 0,
    batch: 0,
    listed: 0,
    flags: 0,
};

/// The ids and their supply.
#[derive(Debug, Default)]
pub(super) struct Ids {
    kept: Vec<Kept>,
    /// The drawable row that holds each id; 0: none (the null row holds nothing).
    owner: Vec<u32>,
    /// Ids given back in an earlier frame, taken again last in, first out.
    free: Vec<u32>,
    /// Ids given back this frame by freed rows.
    cooling: Vec<u32>,
    /// Ids ever taken: those at and above it were never used.
    high: u32,
}

/// Grows `list` to `len` entries of `fill`; on a refusal it keeps what it had.
pub(super) fn grow<T: Clone>(list: &mut Vec<T>, len: usize, fill: T) -> Status {
    if len > list.len() {
        if list.try_reserve_exact(len - list.len()).is_err() {
            return Status::MemoryRefused;
        }
        list.resize(len, fill);
    }
    Status::Ok
}

/// Makes `list` able to hold `len` entries without growing; its length is not changed.
fn room<T>(list: &mut Vec<T>, len: usize) -> Status {
    if len > list.capacity() && list.try_reserve_exact(len - list.len()).is_err() {
        return Status::MemoryRefused;
    }
    Status::Ok
}

impl Ids {
    /// Room for `ids` ids. Never fewer than before.
    pub fn reserve(&mut self, ids: u32) -> Status {
        let ids = ids as usize;
        let mut status = grow(&mut self.kept, ids, UNUSED);
        if status.is_ok() {
            status = grow(&mut self.owner, ids, 0);
        }
        if status.is_ok() {
            status = room(&mut self.free, ids);
        }
        if status.is_ok() {
            status = room(&mut self.cooling, ids);
        }
        status
    }

    /// How many ids were ever taken: every id in use is below it.
    #[inline]
    pub fn high(&self) -> u32 {
        self.high
    }

    /// The drawable row that holds `id`; 0: none.
    #[inline]
    pub fn owner(&self, id: u32) -> u32 {
        self.owner.get(id as usize).copied().unwrap_or(0)
    }

    /// What `id` keeps. `None` for a number that is no id.
    #[inline]
    pub fn kept(&mut self, id: u32) -> Option<&mut Kept> {
        self.kept.get_mut(id as usize)
    }

    /// An id for drawable row `owner`, the last of a chain; `None` when the supply is empty. Its version is the one
    /// the id had.
    pub fn take(&mut self, owner: u32) -> Option<u32> {
        let id = match self.free.pop() {
            Some(id) => id,
            None if (self.high as usize) < self.kept.len() => {
                self.high += 1;
                self.high - 1
            }
            None => return None,
        };
        self.kept[id as usize].next = NONE;
        self.owner[id as usize] = owner;
        Some(id)
    }

    /// Gives back the chain that starts at `head`: to cool when its row was freed (`cooling`), else to the supply.
    pub fn give_back(&mut self, head: u32, cooling: bool) {
        let mut id = head;
        // a chain is never longer than the ids there are; the count ends a walk through a chain that is not one
        for _ in 0..self.kept.len() {
            let Some(kept) = self.kept.get(id as usize) else {
                break;
            };
            let next = kept.next;
            self.owner[id as usize] = 0;
            // both lists have room for every id, and an id is in one of them at most once
            if cooling {
                self.cooling.push(id);
            } else {
                self.free.push(id);
            }
            id = next;
        }
    }

    /// The frame's rows are written: the ids that cooled are the supply's.
    pub fn end_frame(&mut self) {
        self.free.append(&mut self.cooling);
    }
}
