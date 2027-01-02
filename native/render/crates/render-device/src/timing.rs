//! The bookkeeping of pass timings that every backend with timestamp queries shares (task F28): which frame's query
//! set a timed pass writes into and at which index, which sets are on their way back from the GPU, and the timings
//! that have arrived and wait for [`crate::Device::timestamps_take`]. It owns no GPU object: a backend keeps one query
//! set and its read-back per slot of the ring, by the slot's index, and tells the ring what happens to them.
//!
//! **The life of a frame's timings.** While a frame is recorded, each timed pass asks [`TimingRing::begin_pass`] for
//! two query indices of the frame's slot (its begin and its end write). When the frame ends,
//! [`TimingRing::end_frame`] hands the slot over to be resolved and read back, and the next frame records into
//! another. When the read-back arrives (a few frames later: nothing waits for it), [`TimingRing::resolved`] turns each
//! pair into a [`Timestamp`] and frees the slot. With every slot still on its way back, a timed pass is not timed:
//! the frame is never held for a timing.
//!
//! No allocation: everything is a fixed array, sized by [`TIMING_FRAMES`] and [`TIMED_PASSES`].

use crate::Timestamp;

/// Frames whose timings can be on their way back at once. A read-back arrives one to three frames after its frame on
/// the browsers measured; with all four out, the frame after is not timed.
pub const TIMING_FRAMES: usize = 4;

/// The most passes of one frame that are timed; a frame's passes after the last one are not.
pub const TIMED_PASSES: usize = 128;

/// The query indices of one slot: a begin and an end write a timed pass.
pub const QUERIES_PER_FRAME: u32 = (TIMED_PASSES * 2) as u32;

/// Bytes of one resolved query (WebGPU's, and wgpu's `QUERY_SIZE`): a little-endian `u64` of nanoseconds.
pub const QUERY_BYTES: u64 = 8;

/// Timings that have arrived and not been taken: the oldest are dropped past this many.
pub const WAITING: usize = TIMED_PASSES * TIMING_FRAMES;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SlotState {
    /// Free to record a frame into.
    Free,
    /// The frame being recorded writes into it.
    Recording,
    /// Its frame has ended; the backend resolves and reads it back.
    InFlight,
}

#[derive(Clone, Copy, Debug)]
struct Slot {
    state: SlotState,
    /// Timed passes recorded into it: queries `2 * i` and `2 * i + 1` are pass `i`'s.
    passes: u32,
    tags: [u32; TIMED_PASSES],
}

const FREE: Slot = Slot {
    state: SlotState::Free,
    passes: 0,
    tags: [0; TIMED_PASSES],
};

/// The ring of query slots and the timings waiting to be taken.
#[derive(Clone, Debug)]
pub struct TimingRing {
    slots: [Slot; TIMING_FRAMES],
    /// The slot the frame being recorded writes into, once its first timed pass asked for one.
    recording: Option<usize>,
    /// The slot the next frame tries first, so slots are used in turn.
    next: usize,
    waiting: [Timestamp; WAITING],
    /// Where the oldest waiting timing is, and how many wait.
    head: usize,
    len: usize,
}

impl Default for TimingRing {
    fn default() -> Self {
        TimingRing::new()
    }
}

impl TimingRing {
    pub const fn new() -> Self {
        TimingRing {
            slots: [FREE; TIMING_FRAMES],
            recording: None,
            next: 0,
            waiting: [Timestamp { tag: 0, nanos: 0 }; WAITING],
            head: 0,
            len: 0,
        }
    }

    /// Where a pass tagged `tag` writes its timings: the slot (whose query set it writes into) and the index of its
    /// begin write; its end write is the next index. `None` when the pass is not timed: every slot is on its way
    /// back, or this frame has timed [`TIMED_PASSES`] passes already.
    pub fn begin_pass(&mut self, tag: u32) -> Option<(usize, u32)> {
        let slot = match self.recording {
            Some(slot) => slot,
            None => {
                let slot = (0..TIMING_FRAMES)
                    .map(|step| (self.next + step) % TIMING_FRAMES)
                    .find(|&slot| self.slots[slot].state == SlotState::Free)?;
                self.slots[slot].state = SlotState::Recording;
                self.slots[slot].passes = 0;
                self.recording = Some(slot);
                slot
            }
        };
        let held = &mut self.slots[slot];
        let pass = held.passes as usize;
        if pass >= TIMED_PASSES {
            return None;
        }
        held.tags[pass] = tag;
        held.passes += 1;
        Some((slot, pass as u32 * 2))
    }

    /// Ends the frame being recorded: its slot and how many queries it wrote (twice its timed passes), to resolve
    /// and read back, or `None` when the frame timed nothing. The slot is on its way back until
    /// [`Self::resolved`] or [`Self::failed`].
    pub fn end_frame(&mut self) -> Option<(usize, u32)> {
        let slot = self.recording.take()?;
        self.slots[slot].state = SlotState::InFlight;
        self.next = (slot + 1) % TIMING_FRAMES;
        Some((slot, self.slots[slot].passes * 2))
    }

    /// The queries slot `slot`'s frame wrote, or 0 for a slot that is not on its way back.
    pub fn queries(&self, slot: usize) -> u32 {
        match self.slots.get(slot) {
            Some(held) if held.state == SlotState::InFlight => held.passes * 2,
            _ => 0,
        }
    }

    /// The read-back of slot `slot` arrived: `bytes` holds its queries resolved, [`QUERY_BYTES`] each, little-endian
    /// nanoseconds, in query order. Each timed pass becomes a [`Timestamp`] of its end less its begin; a pass whose
    /// two writes both read 0 never ran on the GPU (its encoder was not submitted) and is left out, and an end before
    /// its begin (a clock that wrapped or was reset) reads 0. Bytes past the slot's queries are ignored, and a pass
    /// whose pair is not all there is left out. The slot is free afterwards. Nothing happens for a slot that is not
    /// on its way back.
    pub fn resolved(&mut self, slot: usize, bytes: &[u8]) {
        let Some(held) = self.slots.get_mut(slot) else {
            return;
        };
        if held.state != SlotState::InFlight {
            return;
        }
        held.state = SlotState::Free;
        let held = *held;
        let pair_bytes = 2 * QUERY_BYTES as usize;
        for (pass, pair) in bytes
            .chunks_exact(pair_bytes)
            .take(held.passes as usize)
            .enumerate()
        {
            let (begin, end) = pair.split_at(QUERY_BYTES as usize);
            let begin = u64::from_le_bytes(begin.try_into().unwrap_or([0; 8]));
            let end = u64::from_le_bytes(end.try_into().unwrap_or([0; 8]));
            if begin == 0 && end == 0 {
                continue;
            }
            self.push(Timestamp {
                tag: held.tags[pass],
                nanos: end.saturating_sub(begin),
            });
        }
    }

    /// The read-back of slot `slot` failed (the device was lost, or the buffer could not be mapped): its timings are
    /// gone and the slot is free.
    pub fn failed(&mut self, slot: usize) {
        if let Some(held) = self.slots.get_mut(slot) {
            if held.state == SlotState::InFlight {
                held.state = SlotState::Free;
            }
        }
    }

    /// Moves the waiting timings into `out`, oldest first, and returns how many; what does not fit waits for the next
    /// call ([`crate::Device::timestamps_take`]).
    pub fn take(&mut self, out: &mut [Timestamp]) -> usize {
        let n = self.len.min(out.len());
        for slot in out.iter_mut().take(n) {
            *slot = self.waiting[self.head];
            self.head = (self.head + 1) % WAITING;
        }
        self.len -= n;
        n
    }

    /// Timings that have arrived and wait to be taken.
    pub fn waiting(&self) -> usize {
        self.len
    }

    fn push(&mut self, timestamp: Timestamp) {
        if self.len == WAITING {
            // Nobody took them: the oldest goes.
            self.head = (self.head + 1) % WAITING;
            self.len -= 1;
        }
        self.waiting[(self.head + self.len) % WAITING] = timestamp;
        self.len += 1;
    }
}
