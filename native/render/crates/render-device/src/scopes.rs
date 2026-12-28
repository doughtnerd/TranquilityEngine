//! The bookkeeping of memory scopes that every backend shares (CM3, task Q34): which allocations wait for the
//! device's word on whether it had the memory, and what it said. It owns no GPU object: a backend tells the ring what
//! the platform answered.
//!
//! **Why.** A browser answers `createBuffer` and `createTexture` at once, whether or not the GPU has the memory. What
//! it had none for is an *invalid* object: every submit that uses it is dropped whole. It says so only later, and only
//! to an error scope that was open around the call.
//!
//! **The life of a scope.**
//!
//! 1. [`crate::Device::scope_open`], the allocations of one thing (a mesh's buffers, a texture),
//!    [`crate::Device::scope_close`]: one scope open at a time, opened and closed within one call of the core's.
//! 2. [`crate::Device::scope_take`] answers [`ScopeAnswer::Waiting`] until a [`crate::Device::poll`] after the platform
//!    has answered (one frame later or more; **nothing waits for it**), then once [`ScopeAnswer::Made`] or
//!    [`ScopeAnswer::NoMemory`], which ends the scope. A thing freed while its scope waits gives the scope up
//!    ([`crate::Device::scope_forget`]).
//!
//! **The bound.** [`SCOPES`] scopes wait at once; past it none is opened and the caller allocates without one, as
//! before this seam. A scope is of its device: it goes with it, and an id kept past its scope answers
//! [`ScopeAnswer::NoMemory`], so nothing is taken as made on another's word.
//!
//! **Ids.** The slot's index plus one in the low [`SLOT_BITS`] bits, its generation above.
//!
//! No allocation: a fixed array of [`SCOPES`] words.

use crate::{ScopeAnswer, ScopeId};

/// Scopes that can wait at once: a scene that hands over this many meshes and textures within the frames an answer
/// takes has each in a scope of its own.
pub const SCOPES: usize = 4096;

/// The bits of a [`ScopeId`] that hold its slot's index plus one.
pub const SLOT_BITS: u32 = 13;

/// A slot's word: its state in the low bits, its generation above.
const STATE_BITS: u32 = 3;
const STATE_MASK: u32 = (1 << STATE_BITS) - 1;
const FREE: u32 = 0;
const WAITING: u32 = 1;
/// Nobody wants the answer any more: the slot is free once it is in.
const FORGOTTEN: u32 = 2;
const MADE: u32 = 3;
const NO_MEMORY: u32 = 4;

/// The ring of scopes. See the module's documentation.
#[derive(Clone, Debug)]
pub struct ScopeRing {
    slots: [u32; SCOPES],
    /// Where the search for a free slot goes on from.
    next: usize,
    /// Slots in use.
    used: usize,
}

impl Default for ScopeRing {
    fn default() -> Self {
        ScopeRing::new()
    }
}

impl ScopeRing {
    pub const fn new() -> Self {
        ScopeRing {
            slots: [FREE; SCOPES],
            next: 0,
            used: 0,
        }
    }

    fn slot_of(&self, id: ScopeId) -> Option<usize> {
        let slot = (id.0 & ((1 << SLOT_BITS) - 1)).checked_sub(1)? as usize;
        let word = *self.slots.get(slot)?;
        (word & STATE_MASK != FREE && word >> STATE_BITS == id.0 >> SLOT_BITS).then_some(slot)
    }

    fn set(&mut self, slot: usize, state: u32) {
        self.slots[slot] = (self.slots[slot] & !STATE_MASK) | state;
        if state == FREE {
            self.used -= 1;
        }
    }

    /// Claims a slot for a scope that opens; `None` with every slot in use.
    pub fn open(&mut self) -> Option<ScopeId> {
        if self.used == SCOPES {
            return None;
        }
        let mut slot = self.next;
        while self.slots[slot] & STATE_MASK != FREE {
            slot = (slot + 1) % SCOPES;
        }
        self.next = (slot + 1) % SCOPES;
        self.used += 1;
        let generation =
            ((self.slots[slot] >> STATE_BITS) + 1) & (u32::MAX >> SLOT_BITS);
        self.slots[slot] = (generation << STATE_BITS) | WAITING;
        Some(ScopeId((generation << SLOT_BITS) | (slot as u32 + 1)))
    }

    /// The platform's answer to scope `id`: whether it had memory for everything made in it. Of a scope that is over
    /// it is nothing.
    pub fn answered(&mut self, id: ScopeId, made: bool) {
        let Some(slot) = self.slot_of(id) else {
            return;
        };
        match self.slots[slot] & STATE_MASK {
            WAITING => self.set(slot, if made { MADE } else { NO_MEMORY }),
            FORGOTTEN => self.set(slot, FREE),
            _ => {}
        }
    }

    /// What is known of scope `id`; an answer is given once, and ends it.
    pub fn take(&mut self, id: ScopeId) -> ScopeAnswer {
        let Some(slot) = self.slot_of(id) else {
            return ScopeAnswer::NoMemory;
        };
        let answer = match self.slots[slot] & STATE_MASK {
            WAITING => return ScopeAnswer::Waiting,
            MADE => ScopeAnswer::Made,
            NO_MEMORY => ScopeAnswer::NoMemory,
            _ => return ScopeAnswer::NoMemory,
        };
        self.set(slot, FREE);
        answer
    }

    /// Nobody asks for scope `id` any more: its slot is free once its answer is in.
    pub fn forget(&mut self, id: ScopeId) {
        let Some(slot) = self.slot_of(id) else {
            return;
        };
        let state = self.slots[slot] & STATE_MASK;
        self.set(slot, if state == WAITING || state == FORGOTTEN { FORGOTTEN } else { FREE });
    }
}
