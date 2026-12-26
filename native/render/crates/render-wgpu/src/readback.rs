//! Buffer readbacks on wgpu's `webgpu` backend (CM3, seam S0b): one staging buffer per slot of the ring every backend
//! shares (`render_device::readback`), which a request's bytes are copied into on the caller's encoder and which is
//! mapped once that encoder is submitted.
//!
//! **Nothing awaits a map.** `mapAsync`'s callback sets the slot's state; a later [`Readbacks::poll`] sees it and
//! tells the ring the readback is answered. The staging buffer then stays mapped until the bytes are taken
//! ([`Readbacks::take`], which copies them from the browser's mapped range straight into the caller's slice, with no
//! copy in between) or until the slot is used again.
//!
//! **Staging buffers** are `MAP_READ | COPY_DST` (the only uses WebGPU lets go with `MAP_READ`), made on a slot's
//! first use and made again only when a request asks for more bytes than the slot's holds, so a steady frame makes
//! none.

use std::cell::Cell;
use std::rc::Rc;

use render_device::readback::{ReadbackRing, READBACK_SLOTS};
use render_device::{
    BufferId, DeviceError, DeviceResult, EncoderId, Readback, ReadbackDesc, ReadbackId,
    ReadbackState,
};

/// Where a slot's map is: [`MAP_IDLE`] until its encoder is submitted, [`MAP_PENDING`] while `mapAsync` runs, then
/// [`MAP_DONE`] or [`MAP_FAILED`], which the next poll reads.
const MAP_IDLE: u8 = 0;
const MAP_PENDING: u8 = 1;
const MAP_DONE: u8 = 2;
const MAP_FAILED: u8 = 3;

/// One slot's staging buffer.
struct Staging {
    buffer: Option<wgpu::Buffer>,
    /// Bytes the buffer holds; 0 without one.
    size: u64,
    /// Set by the map's callback.
    state: Rc<Cell<u8>>,
    /// The buffer is mapped (its readback was answered): it is unmapped when the bytes are taken, or before the
    /// slot's next copy.
    mapped: bool,
}

/// The readbacks of a device. See the module's documentation.
pub(crate) struct Readbacks {
    ring: ReadbackRing,
    slots: [Staging; READBACK_SLOTS],
}

impl Readbacks {
    pub(crate) fn new() -> Self {
        Readbacks {
            ring: ReadbackRing::new(),
            slots: core::array::from_fn(|_| Staging {
                buffer: None,
                size: 0,
                state: Rc::new(Cell::new(MAP_IDLE)),
                mapped: false,
            }),
        }
    }

    /// Records the copy of `desc`'s range of `source` into a free slot's staging buffer on `encoder`, whose id in
    /// the device is `encoder_id`. The caller has checked the range against the source
    /// ([`ReadbackDesc::check`]).
    pub(crate) fn request(
        &mut self,
        device: &wgpu::Device,
        encoder: &mut wgpu::CommandEncoder,
        encoder_id: EncoderId,
        source: &wgpu::Buffer,
        desc: &ReadbackDesc,
    ) -> DeviceResult<ReadbackId> {
        let slot = self.ring.free_slot().ok_or(DeviceError::OutOfMemory)?;
        let staging = &mut self.slots[slot];
        if staging.mapped {
            // Answered and never taken: the buffer is still mapped, and a mapped buffer takes no copy.
            if let Some(buffer) = &staging.buffer {
                buffer.unmap();
            }
            staging.mapped = false;
        }
        if staging.size < desc.size {
            if let Some(old) = staging.buffer.take() {
                old.destroy();
            }
            staging.buffer = Some(device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("device/readback"),
                size: desc.size,
                usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            }));
            staging.size = desc.size;
        }
        let Some(buffer) = &staging.buffer else {
            return Err(DeviceError::OutOfMemory);
        };
        encoder.copy_buffer_to_buffer(source, desc.offset, buffer, 0, desc.size);
        staging.state.set(MAP_IDLE);
        Ok(self.ring.request(slot, encoder_id, desc))
    }

    /// `encoder` was submitted: the staging buffer of each readback recorded on it is asked to map. The map resolves
    /// once the copy has run on the GPU: a frame or a few later, never waited for.
    pub(crate) fn submitted(&mut self, encoder: EncoderId) {
        let slots = &self.slots;
        self.ring.submitted(encoder, |slot, desc| {
            let staging = &slots[slot];
            let Some(buffer) = &staging.buffer else {
                return;
            };
            staging.state.set(MAP_PENDING);
            let state = Rc::clone(&staging.state);
            // The readback's bytes, from the buffer's start: a multiple of 4, as a map's size must be.
            buffer.map_async(wgpu::MapMode::Read, 0..desc.size, move |result| {
                state.set(if result.is_ok() { MAP_DONE } else { MAP_FAILED });
            });
        });
    }

    /// `encoder` will never be submitted: its readbacks are dropped.
    pub(crate) fn discarded(&mut self, encoder: EncoderId) {
        self.ring.discarded(encoder);
    }

    /// Takes in the maps that have resolved. Called by the device's poll.
    pub(crate) fn poll(&mut self) {
        for (slot, staging) in self.slots.iter_mut().enumerate() {
            if !self.ring.in_flight(slot) {
                continue;
            }
            match staging.state.get() {
                MAP_DONE => {
                    staging.state.set(MAP_IDLE);
                    if self.ring.answered(slot) {
                        staging.mapped = true;
                    } else if let Some(buffer) = &staging.buffer {
                        // Given up while it was on its way: nobody reads it.
                        buffer.unmap();
                    }
                }
                MAP_FAILED => {
                    staging.state.set(MAP_IDLE);
                    self.ring.failed(slot);
                }
                _ => {}
            }
        }
    }

    /// Copies an answered readback's bytes into `out`, unmaps its staging buffer and ends it.
    pub(crate) fn take(&mut self, id: ReadbackId, out: &mut [u8]) -> DeviceResult<usize> {
        if self.ring.state(id) != ReadbackState::Ready {
            return Err(DeviceError::BadHandle);
        }
        let slot = self.ring.slot_of(id).ok_or(DeviceError::BadHandle)?;
        let size = self.ring.desc(slot).size;
        let into = out
            .get_mut(..size as usize)
            .ok_or(DeviceError::BadDescriptor)?;
        let staging = &mut self.slots[slot];
        let buffer = staging.buffer.as_ref().ok_or(DeviceError::BadHandle)?;
        // The browser's mapped range, copied once into the caller's bytes (dereferencing the view would copy it
        // into a buffer of wgpu's first).
        let copied = match buffer.get_mapped_range(0..size) {
            Ok(view) => {
                view.as_uint8array().copy_to(into);
                true
            }
            Err(_) => false,
        };
        buffer.unmap();
        staging.mapped = false;
        self.ring.take(id);
        if copied {
            Ok(size as usize)
        } else {
            // The map was lost with the device: the readback is over and has no bytes.
            Err(DeviceError::Lost)
        }
    }

    pub(crate) fn state(&self, id: ReadbackId) -> ReadbackState {
        self.ring.state(id)
    }

    pub(crate) fn next_in(&self, first: u32, last: u32) -> Option<Readback> {
        self.ring.next_in(first, last)
    }

    pub(crate) fn cancel(&mut self, id: ReadbackId) {
        self.ring.cancel(id);
    }

    pub(crate) fn dropped(&self) -> u32 {
        self.ring.dropped()
    }

    pub(crate) fn source_destroyed(&mut self, buffer: BufferId) {
        self.ring.source_destroyed(buffer);
    }

    pub(crate) fn frame_end(&mut self) {
        self.ring.frame_end();
    }

    /// Destroys every staging buffer (the device is dropped).
    pub(crate) fn destroy(&mut self) {
        self.ring.clear();
        for staging in &mut self.slots {
            if let Some(buffer) = staging.buffer.take() {
                buffer.destroy();
            }
            staging.size = 0;
            staging.mapped = false;
        }
    }
}
