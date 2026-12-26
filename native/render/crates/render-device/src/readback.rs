//! The bookkeeping of buffer readbacks that every backend shares (CM3, seam S0b): which readbacks are on their way,
//! which have been answered and wait to be taken, and when one is given up. It owns no GPU object and no bytes: a
//! backend keeps one staging buffer (or, on the null device, one copy of the bytes) per slot of the ring, by the
//! slot's index, and tells the ring what happens to it.
//!
//! **The life of a readback.**
//!
//! 1. [`ReadbackRing::request`], while a frame is recorded: the backend records a copy of the source's bytes into
//!    the slot's staging buffer on the caller's encoder. Nothing is read yet.
//! 2. [`ReadbackRing::submitted`], when that encoder is submitted: the backend asks the platform to map the staging
//!    buffer (WebGPU's `mapAsync`) and returns at once. **Nothing waits for the answer inside a frame.**
//! 3. [`ReadbackRing::answered`], at a later [`crate::Device::poll`], once the platform has mapped it: the readback is
//!    readable ([`ReadbackRing::next`], [`crate::Device::readback_take`]).
//! 4. [`ReadbackRing::take`] frees the slot.
//!
//! **Every wait has a bound.** A readback not taken [`READBACK_KEEP_FRAMES`] frames after its request (still on its
//! way, or answered and never asked for) is dropped at [`ReadbackRing::frame_end`], so a caller that went away, or a
//! platform that never answers, cannot hold a slot. A readback whose source buffer is destroyed is dropped
//! ([`ReadbackRing::source_destroyed`]): whoever owned the buffer is gone, and nobody reads its bytes. With every slot
//! in use a request is refused, never queued.
//!
//! **Ids.** A [`ReadbackId`] is the slot's index plus one in its low [`SLOT_BITS`] bits and the slot's generation
//! above them, so an id kept past its readback's end names nothing (until the generation's 24 bits wrap).
//!
//! No allocation: everything is a fixed array of [`READBACK_SLOTS`] slots.

use crate::{BufferId, EncoderId, Readback, ReadbackDesc, ReadbackId, ReadbackState};

/// Readbacks that can be alive at once (on their way, or answered and not taken). A kind asks for one or two a frame
/// and each lives two to four frames, so sixteen leaves room for four kinds; past it a request is refused.
pub const READBACK_SLOTS: usize = 16;

/// Frames ([`crate::Device::frame_end`]) a readback lives from its request before it is dropped: the reader's age
/// limit of `architecture.md` section 6 ("Readback result age limit: 8 frames").
pub const READBACK_KEEP_FRAMES: u32 = 8;

/// The most bytes of one readback: 16 MiB. The largest the frame asks for is the depth pyramid, about 0.7 MiB.
pub const READBACK_BYTES_MOST: u64 = 16 << 20;

/// The bits of a [`ReadbackId`] that hold its slot's index plus one.
pub const SLOT_BITS: u32 = 8;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SlotState {
    Free,
    /// The copy is recorded on `encoder`, which is not submitted yet.
    Recorded,
    /// The encoder was submitted and the platform is mapping the staging buffer.
    InFlight,
    /// As `InFlight`, and nobody wants the answer any more (dropped, cancelled, its source destroyed): the slot is
    /// freed when the platform answers, since a buffer that is being mapped can be used for nothing else.
    Abandoned,
    /// Answered: readable until taken.
    Ready,
}

#[derive(Clone, Copy, Debug)]
struct Slot {
    state: SlotState,
    generation: u32,
    encoder: EncoderId,
    desc: ReadbackDesc,
    /// Frames ended since the request.
    age: u32,
    /// The request's place in the order of all requests, so the oldest answer is handed out first.
    serial: u32,
}

const FREE: Slot = Slot {
    state: SlotState::Free,
    generation: 0,
    encoder: EncoderId::NULL,
    desc: ReadbackDesc {
        source: BufferId::NULL,
        offset: 0,
        size: 0,
        channel: 0,
        frame: 0,
    },
    age: 0,
    serial: 0,
};

/// The ring of readback slots. See the module's documentation.
#[derive(Clone, Debug)]
pub struct ReadbackRing {
    slots: [Slot; READBACK_SLOTS],
    serial: u32,
    dropped: u32,
}

impl Default for ReadbackRing {
    fn default() -> Self {
        ReadbackRing::new()
    }
}

impl ReadbackRing {
    pub const fn new() -> Self {
        ReadbackRing {
            slots: [FREE; READBACK_SLOTS],
            serial: 0,
            dropped: 0,
        }
    }

    fn id(slot: usize, generation: u32) -> ReadbackId {
        ReadbackId((generation << SLOT_BITS) | (slot as u32 + 1))
    }

    /// The slot `id` names, when its readback is still alive.
    pub fn slot_of(&self, id: ReadbackId) -> Option<usize> {
        let slot = (id.0 & ((1 << SLOT_BITS) - 1)).checked_sub(1)? as usize;
        let held = self.slots.get(slot)?;
        let alive = !matches!(held.state, SlotState::Free | SlotState::Abandoned);
        (alive && Self::id(slot, held.generation) == id).then_some(slot)
    }

    /// A free slot the backend can record `desc`'s copy into on `encoder`, without claiming it: `None` with every
    /// slot in use. The backend records the copy, and claims the slot ([`Self::request`]) only once that worked.
    pub fn free_slot(&self) -> Option<usize> {
        self.slots
            .iter()
            .position(|slot| slot.state == SlotState::Free)
    }

    /// Claims `slot` (an answer of [`Self::free_slot`]) for a readback whose copy is recorded on `encoder`.
    pub fn request(&mut self, slot: usize, encoder: EncoderId, desc: &ReadbackDesc) -> ReadbackId {
        let held = &mut self.slots[slot];
        debug_assert!(held.state == SlotState::Free);
        held.generation = (held.generation + 1) & (u32::MAX >> SLOT_BITS);
        held.state = SlotState::Recorded;
        held.encoder = encoder;
        held.desc = *desc;
        held.age = 0;
        held.serial = self.serial;
        self.serial = self.serial.wrapping_add(1);
        Self::id(slot, held.generation)
    }

    /// `encoder` was submitted: each readback recorded on it is on its way, and `each` is called with its slot and
    /// what it asked for, so the backend asks the platform to map the slot's staging buffer.
    pub fn submitted(&mut self, encoder: EncoderId, mut each: impl FnMut(usize, &ReadbackDesc)) {
        for (at, slot) in self.slots.iter_mut().enumerate() {
            if slot.state == SlotState::Recorded && slot.encoder == encoder {
                slot.state = SlotState::InFlight;
                each(at, &slot.desc);
            }
        }
    }

    /// `encoder` will never be submitted (its submit was refused): the readbacks recorded on it are dropped.
    pub fn discarded(&mut self, encoder: EncoderId) {
        for slot in &mut self.slots {
            if slot.state == SlotState::Recorded && slot.encoder == encoder {
                slot.state = SlotState::Free;
                self.dropped += 1;
            }
        }
    }

    /// Whether `slot` is on its way (the backend looks for the platform's answer of these at a poll).
    pub fn in_flight(&self, slot: usize) -> bool {
        matches!(
            self.slots[slot].state,
            SlotState::InFlight | SlotState::Abandoned
        )
    }

    /// The platform mapped `slot`'s staging buffer. Returns whether the bytes are wanted: `true` and the readback is
    /// readable (the backend keeps the bytes for [`crate::Device::readback_take`]); `false` and the slot is free
    /// again (the readback was given up while it was on its way).
    pub fn answered(&mut self, slot: usize) -> bool {
        let held = &mut self.slots[slot];
        match held.state {
            SlotState::InFlight => {
                held.state = SlotState::Ready;
                true
            }
            SlotState::Abandoned => {
                held.state = SlotState::Free;
                false
            }
            _ => false,
        }
    }

    /// The platform refused to map `slot`'s staging buffer (the device was lost): the readback is dropped.
    pub fn failed(&mut self, slot: usize) {
        let held = &mut self.slots[slot];
        match held.state {
            SlotState::InFlight => {
                held.state = SlotState::Free;
                self.dropped += 1;
            }
            SlotState::Abandoned => held.state = SlotState::Free,
            _ => {}
        }
    }

    /// Gives a slot up: free at once unless the platform still maps its buffer.
    fn give_up(slot: &mut Slot) {
        slot.state = match slot.state {
            SlotState::InFlight => SlotState::Abandoned,
            SlotState::Abandoned => SlotState::Abandoned,
            _ => SlotState::Free,
        };
    }

    /// A frame ended: every live readback is a frame older, and one [`READBACK_KEEP_FRAMES`] old is dropped.
    pub fn frame_end(&mut self) {
        for slot in &mut self.slots {
            if matches!(slot.state, SlotState::Free | SlotState::Abandoned) {
                continue;
            }
            slot.age += 1;
            if slot.age >= READBACK_KEEP_FRAMES {
                Self::give_up(slot);
                self.dropped += 1;
            }
        }
    }

    /// `buffer` was destroyed: every readback of it that was not taken is dropped.
    pub fn source_destroyed(&mut self, buffer: BufferId) {
        for slot in &mut self.slots {
            let alive = !matches!(slot.state, SlotState::Free | SlotState::Abandoned);
            if alive && slot.desc.source == buffer {
                Self::give_up(slot);
                self.dropped += 1;
            }
        }
    }

    /// Where `id`'s readback is.
    pub fn state(&self, id: ReadbackId) -> ReadbackState {
        match self.slot_of(id) {
            Some(slot) if self.slots[slot].state == SlotState::Ready => ReadbackState::Ready,
            Some(_) => ReadbackState::Pending,
            None => ReadbackState::Gone,
        }
    }

    /// The answered readback that was asked for first and not taken yet.
    pub fn next(&self) -> Option<Readback> {
        self.next_in(0, u32::MAX)
    }

    /// As [`Self::next`], among the readbacks whose channel is in `first..=last`.
    pub fn next_in(&self, first: u32, last: u32) -> Option<Readback> {
        let mut oldest: Option<(usize, u32)> = None;
        for (at, slot) in self.slots.iter().enumerate() {
            let channel = slot.desc.channel;
            if slot.state != SlotState::Ready || channel < first || channel > last {
                continue;
            }
            // Serials wrap: the oldest is the one furthest behind the next serial.
            let behind = self.serial.wrapping_sub(slot.serial);
            if oldest.is_none_or(|(_, most)| behind > most) {
                oldest = Some((at, behind));
            }
        }
        let (at, _) = oldest?;
        let slot = &self.slots[at];
        Some(Readback {
            id: Self::id(at, slot.generation),
            channel: slot.desc.channel,
            frame: slot.desc.frame,
            size: slot.desc.size as u32,
        })
    }

    /// What `slot`'s readback asked for.
    pub fn desc(&self, slot: usize) -> &ReadbackDesc {
        &self.slots[slot].desc
    }

    /// The slot of `id`'s readback when it is answered, which is freed: the backend copies the slot's bytes out.
    /// `None` for one still on its way or gone.
    pub fn take(&mut self, id: ReadbackId) -> Option<usize> {
        let slot = self.slot_of(id)?;
        if self.slots[slot].state != SlotState::Ready {
            return None;
        }
        self.slots[slot].state = SlotState::Free;
        Some(slot)
    }

    /// Gives `id`'s readback up, answered or not; not counted as dropped (the caller chose it).
    pub fn cancel(&mut self, id: ReadbackId) {
        if let Some(slot) = self.slot_of(id) {
            Self::give_up(&mut self.slots[slot]);
        }
    }

    /// Readbacks dropped since the device was made: too old, their source destroyed, or refused by the platform.
    pub fn dropped(&self) -> u32 {
        self.dropped
    }

    /// Gives every readback up (the device is going away, or was lost).
    pub fn clear(&mut self) {
        for slot in &mut self.slots {
            Self::give_up(slot);
        }
    }
}
