//! Host buffers and buffer readbacks through the boundary (CM3, seam S0b; ruling R94 of
//! `docs/plans/2026-12-core-frame-cm3.md`): the host makes a buffer on the core's device, writes it, asks for bytes
//! of it back, and takes each answered readback it asked for.
//!
//! **Why the host has buffers at all.** Before this seam nothing at the boundary named a device buffer: the host
//! wrote rows, meshes and textures, and read rings. A readback's bytes reach the host only for a buffer something
//! asked the device about, and the core's own passes ask for theirs inside the frame
//! (`render_core::graph::readback`) and take the answers themselves (a counter, an exposure: a few words, which
//! their kind writes to the results ring, `architecture.md` section 3.6). So the host's readbacks are of buffers of
//! its own, which it needs a way to make: the design's `PassSpec` runner (task D8a: kernels, their bindings and
//! their readbacks declared by the host) and the kinds' bytes in a worker (task W12) name buffers the host fills.
//! These calls are the least that lets them, and the plan gave them no task.
//!
//! **A host buffer** is a handle: `(generation << 16) | (slot + 1)`, never 0, at most [`HOST_BUFFERS`] live. It is
//! made on the attached device and **dies with it**: after a device is replaced every handle is dead (each call
//! answers `BadArgument`), and stays dead when its slot is filled on the next device (a late free of it never reaches
//! the new owner's buffer), and the host makes its buffers again, as it commits its meshes again. Sizes and offsets
//! are bytes, multiples of 4; `usage` is bits of `render_device::buffer_usage` (WebGPU's `GPUBufferUsage` values,
//! without the map bits): a buffer written with [`buffer_write`] has `COPY_DST`, one read back has `COPY_SRC`.
//!
//! **The staging block.** Bytes cross in the module's memory: [`buffer_stage`] gives the address of a block the host
//! writes a [`buffer_write`]'s bytes into and [`readback_take`] fills, on a 4-byte boundary, so a readback's bytes
//! (after their 12-byte header) can be read as words. One block, kept at the largest size asked for until the host
//! asks for none (`buffer_stage(0)`); its address holds until the next `buffer_stage`.
//!
//! **Channels.** A readback is asked for under a channel, a number that comes back with its bytes so the taker can
//! hand them to their reader. The core's passes use the channels below [`HOST_CHANNEL`] (numbered by the kind table,
//! seam S0c) and take those answers themselves (`Device::readback_next_in`); the host's are [`HOST_CHANNEL`] and
//! above: [`readback_request`] takes the host's own number, below [`HOST_CHANNEL`], and sets that bit, and
//! [`readback_take`] hands over only those, with the bit cleared. Neither waits behind an answer of the other's.
//!
//! **When the bytes come.** [`readback_request`] records the copy and submits it; the device maps the copy and
//! answers at a later poll (`execute_frame`'s or `execute`'s), never in the call and never waited for:
//! `render_device`'s notes say when a readback is dropped instead (not taken within 8 frames, its buffer destroyed,
//! every slot in use). On the null device the bytes are those the buffer held at the request, readable after the
//! second frame's poll.

use render_device::{BufferDesc, BufferId, Device, DeviceError, ReadbackDesc};

use render_core::address;

use crate::{bytes, bytes_mut, with, Instance, Status};

/// The host buffers live at once.
pub const HOST_BUFFERS: usize = 64;
/// The largest host buffer, in bytes.
pub const HOST_BUFFER_BYTES_MOST: u32 = 64 << 20;
/// What [`buffer_alloc`] answers of a buffer the device refused for good. Never a handle: no slot has its low 16 bits.
pub const BUFFER_REFUSED_FOR_GOOD: u32 = u32::MAX;
/// The channels of the host's own readbacks: this bit and above. Below it are the core's passes'.
pub const HOST_CHANNEL: u32 = 0x8000_0000;
/// The bytes [`readback_take`] writes before a readback's own: its channel, its frame and its length, a
/// little-endian `u32` each.
pub const READBACK_HEADER_BYTES: u32 = 12;

/// The usage bits a host buffer may have: `render_device::buffer_usage`'s.
const USAGE_MASK: u32 = {
    use render_device::buffer_usage::{
        COPY_DST, COPY_SRC, INDEX, INDIRECT, STORAGE, UNIFORM, VERTEX,
    };
    COPY_SRC | COPY_DST | INDEX | VERTEX | UNIFORM | STORAGE | INDIRECT
};

/// One host buffer's slot. `buffer` is null while the slot is free.
#[derive(Clone, Copy, Debug, Default)]
struct Slot {
    buffer: BufferId,
    /// The epoch of the device `buffer` is of: on any other device the slot holds nothing.
    epoch: u32,
    /// Bumped when the slot is freed, and when it is filled again after its buffer died with its device, so a handle
    /// of the buffer before is dead.
    generation: u16,
    size: u32,
    usage: u32,
}

/// The host's buffers. See the module's documentation.
#[derive(Debug)]
pub(crate) struct HostBuffers {
    slots: [Slot; HOST_BUFFERS],
    /// The staging block ([`buffer_stage`]): words, so its address is on a 4-byte boundary.
    stage: Vec<u32>,
}

impl Default for HostBuffers {
    fn default() -> Self {
        HostBuffers {
            slots: [Slot::default(); HOST_BUFFERS],
            stage: Vec::new(),
        }
    }
}

impl HostBuffers {
    /// The slot `handle` names when it is a live buffer of the device of `epoch`.
    fn live(&self, handle: u32, epoch: u32) -> Option<usize> {
        let at = (handle & 0xFFFF).checked_sub(1)? as usize;
        let slot = self.slots.get(at)?;
        let live = !slot.buffer.is_null()
            && slot.epoch == epoch
            && u32::from(slot.generation) == handle >> 16;
        live.then_some(at)
    }

    /// The device's buffer of `handle` for a pass the host declared (`exports/passes.rs`), with a number that
    /// differs for every buffer a slot ever held; the default (null) for a handle that names no live buffer of the
    /// device of `epoch`.
    pub(crate) fn given(&self, handle: u32, epoch: u32) -> render_core::graph::spec::Given {
        match self.live(handle, epoch) {
            Some(at) => render_core::graph::spec::Given {
                buffer: self.slots[at].buffer,
                generation: handle ^ epoch.rotate_left(24),
                size: u64::from(self.slots[at].size),
            },
            None => Default::default(),
        }
    }

    /// Every live buffer of the device of `epoch`, as the registry takes them before a frame (seam S0h: a
    /// material's own block is in one, `Material.values`): each with its handle and what [`Self::given`] gives.
    pub(crate) fn live_of(
        &self,
        epoch: u32,
    ) -> impl Iterator<Item = render_core::passes::kinds::HostBuffer> + '_ {
        self.slots
            .iter()
            .enumerate()
            .filter(move |(_, slot)| !slot.buffer.is_null() && slot.epoch == epoch)
            .map(move |(at, slot)| {
                let handle = u32::from(slot.generation) << 16 | (at as u32 + 1);
                render_core::passes::kinds::HostBuffer {
                    handle,
                    given: self.given(handle, epoch),
                }
            })
    }

    /// How many buffers of the device of `epoch` are live: made by [`buffer_alloc`] and not freed. A buffer of a
    /// device since replaced died with it and is not counted. What `Diagnostics.buffers_live` holds (layout
    /// revision 14; the review's K63).
    pub(crate) fn live_count(&self, epoch: u32) -> u32 {
        self.live_of(epoch).count() as u32
    }

    /// A slot that holds no buffer of the device of `epoch`: a free one, or one whose device is gone.
    fn free(&self, epoch: u32) -> Option<usize> {
        self.slots
            .iter()
            .position(|slot| slot.buffer.is_null() || slot.epoch != epoch)
    }
}

/// The status an export answers for a device's refusal.
fn status_of(error: DeviceError) -> Status {
    match error {
        DeviceError::NotImplemented => Status::NotImplemented,
        DeviceError::OutOfMemory => Status::MemoryRefused,
        DeviceError::BadHandle | DeviceError::BadDescriptor => Status::BadArgument,
        _ => Status::Device,
    }
}

/// The most [`buffer_stage`] gives: the largest host buffer, or the largest readback with its header.
pub const STAGE_BYTES_MOST: u32 = HOST_BUFFER_BYTES_MOST;

/// `buffer_stage(len) -> u32` (A1): the address of at least `len` bytes in the module's memory, on a 4-byte
/// boundary, for the bytes of a [`buffer_write`] or the answer of a [`readback_take`]. The block is kept, and only
/// grows, until `buffer_stage(0)` gives it back; its address holds until the next `buffer_stage`. Returns 0 when
/// refused (no core, more than [`STAGE_BYTES_MOST`], no memory) and for a `len` of 0.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn buffer_stage(len: u32) -> u32 {
    with(0, |i| {
        let stage = &mut i.buffers.stage;
        if len == 0 {
            *stage = Vec::new();
            return 0;
        }
        let words = len.div_ceil(4) as usize;
        if len > STAGE_BYTES_MOST {
            return 0;
        }
        if stage.len() < words {
            if stage.try_reserve_exact(words - stage.len()).is_err() {
                return 0;
            }
            stage.resize(words, 0);
        }
        address(stage.as_mut_ptr())
    })
}

/// `buffer_alloc(bytes, usage) -> u32` (A2): a buffer of `bytes` bytes (a multiple of 4, at most
/// [`HOST_BUFFER_BYTES_MOST`]) with `usage` (bits of `render_device::buffer_usage`) on the attached device, zeroed.
/// Returns its handle, or when refused 0 or [`BUFFER_REFUSED_FOR_GOOD`]. 0 may pass: no core, no device,
/// [`HOST_BUFFERS`] live, a device with no memory for it or lost. [`BUFFER_REFUSED_FOR_GOOD`] is what every later call
/// on this device would answer too: a size or usage that is not one, or a buffer the device can never make.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn buffer_alloc(bytes: u32, usage: u32) -> u32 {
    with(0, |i| alloc(i, bytes, usage).unwrap_or_else(|refused| refused))
}

/// What [`buffer_alloc`] answers when the device refused a buffer with `error`: for good when it would answer so again
/// however often it is asked (as `mesh_commit` tells a mesh's refusals apart); the others pass.
const fn refusal(error: DeviceError) -> u32 {
    match error {
        DeviceError::BadDescriptor | DeviceError::Unsupported | DeviceError::NotImplemented => {
            BUFFER_REFUSED_FOR_GOOD
        }
        _ => 0,
    }
}

/// The handle of the buffer made, or what [`buffer_alloc`] answers of its refusal.
fn alloc(i: &mut Instance, bytes: u32, usage: u32) -> Result<u32, u32> {
    let device = i.device.device_mut().ok_or(0u32)?;
    let sized = bytes > 0 && bytes.is_multiple_of(4) && bytes <= HOST_BUFFER_BYTES_MOST;
    if !sized || usage == 0 || usage & !USAGE_MASK != 0 {
        return Err(BUFFER_REFUSED_FOR_GOOD);
    }
    let epoch = device.epoch();
    let at = i.buffers.free(epoch).ok_or(0u32)?;
    let buffer = device
        .buffer_create(&BufferDesc {
            label: "host/buffer/data",
            size: u64::from(bytes),
            usage,
        })
        .map_err(refusal)?;
    let slot = &mut i.buffers.slots[at];
    // a buffer that died with its device was never freed: its handle ends here
    let died = !slot.buffer.is_null();
    *slot = Slot {
        buffer,
        epoch,
        generation: slot.generation.wrapping_add(u16::from(died)),
        size: bytes,
        usage,
    };
    Ok(u32::from(slot.generation) << 16 | (at as u32 + 1))
}

/// `buffer_write(buffer, offset, ptr, len) -> u32` (A2): `len` bytes at `ptr` in the module's memory into host buffer
/// `buffer` at byte `offset` (both multiples of 4, inside the buffer). Returns a status: `NotInitialised` without a
/// core, `NoDevice`, `BadArgument` for a handle that is not live (freed, or of a device since replaced), a buffer
/// made without `COPY_DST`, or a range that is not inside it on 4-byte boundaries; the device's refusal; else `Ok`.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn buffer_write(buffer: u32, offset: u32, ptr: u32, len: u32) -> u32 {
    // SAFETY: the boundary's contract (see `bytes`).
    let data = unsafe { bytes(ptr, len) };
    with(Status::NotInitialised, |i| {
        let Some(device) = i.device.device_mut() else {
            return Status::NoDevice;
        };
        let Some(at) = i.buffers.live(buffer, device.epoch()) else {
            return Status::BadArgument;
        };
        let slot = &i.buffers.slots[at];
        let inside = offset
            .checked_add(len)
            .is_some_and(|end| end <= slot.size);
        let fits = data.len() == len as usize
            && inside
            && offset.is_multiple_of(4)
            && len.is_multiple_of(4)
            && slot.usage & render_device::buffer_usage::COPY_DST != 0;
        if !fits {
            return Status::BadArgument;
        }
        match device.buffer_write(slot.buffer, u64::from(offset), data) {
            Ok(()) => Status::Ok,
            Err(error) => status_of(error),
        }
    })
    .code()
}

/// `buffer_free(buffer) -> u32` (A2): destroys host buffer `buffer` and ends its handle; a readback of it not taken
/// yet is dropped. Returns a status: `NotInitialised` without a core, `BadArgument` for a handle that is not live,
/// else `Ok` (a buffer of a device since replaced is already gone: its handle is not live).
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn buffer_free(buffer: u32) -> u32 {
    with(Status::NotInitialised, |i| {
        let Some(device) = i.device.device_mut() else {
            return Status::BadArgument;
        };
        let Some(at) = i.buffers.live(buffer, device.epoch()) else {
            return Status::BadArgument;
        };
        let slot = &mut i.buffers.slots[at];
        device.buffer_destroy(core::mem::take(&mut slot.buffer));
        slot.generation = slot.generation.wrapping_add(1);
        Status::Ok
    })
    .code()
}

/// `readback_request(buffer, offset, bytes, channel) -> u32` (A2): asks for `bytes` bytes of host buffer `buffer`
/// from byte `offset` (multiples of 4, inside the buffer, at most `render_device`'s `READBACK_BYTES_MOST`), as the
/// buffer holds them once the device has run what was submitted before this call. The answer is
/// [`readback_take`]'s a later frame, under `channel` and the core's frame number at this call (the last
/// `frame_begin`'s). Returns a status: `NotInitialised` without a core, `NoDevice`, `BadArgument` for a handle that
/// is not live, a channel of [`HOST_CHANNEL`] or above, a buffer made without `COPY_SRC` or a range the device
/// refuses, `MemoryRefused` while every readback slot of the device is in use (ask again a later frame), `Device`
/// for a device lost, else `Ok`.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn readback_request(buffer: u32, offset: u32, bytes: u32, channel: u32) -> u32 {
    with(Status::NotInitialised, |i| {
        let frame = i.core.frame.settings.frame;
        let Some(device) = i.device.device_mut() else {
            return Status::NoDevice;
        };
        let Some(at) = i.buffers.live(buffer, device.epoch()) else {
            return Status::BadArgument;
        };
        if channel >= HOST_CHANNEL {
            return Status::BadArgument;
        }
        let desc = ReadbackDesc {
            source: i.buffers.slots[at].buffer,
            offset: u64::from(offset),
            size: u64::from(bytes),
            channel: HOST_CHANNEL | channel,
            frame,
        };
        // An encoder of its own, submitted here: the request is the host's, between its frames.
        let encoder = match device.encoder_begin("host/readback") {
            Ok(encoder) => encoder,
            Err(error) => return status_of(error),
        };
        let asked = device.readback_request(encoder, &desc);
        // Submitted either way: an encoder is ended by its submit, and a refused request recorded nothing.
        let submitted = device.submit(encoder);
        match (asked, submitted) {
            (Ok(_), Ok(())) => Status::Ok,
            (Err(error), _) | (_, Err(error)) => status_of(error),
        }
    })
    .code()
}

/// `readback_take(out_ptr, cap) -> u32` (A0): the oldest answered readback the host asked for
/// ([`readback_request`]) into the `cap` bytes at `out_ptr` in the module's memory: its channel (the host's own
/// number), the frame it was asked in and its length in bytes ([`READBACK_HEADER_BYTES`]: three little-endian
/// `u32`), then its bytes. Returns the bytes it takes in all, header included: 0 when no readback of the host's is
/// answered (or without a core or a device). When that is more than `cap` (a null `out_ptr` is room for nothing),
/// the readback **is not taken**: only the header is written (when `cap` holds it), and the host calls again with
/// room for the length it was told. A taken readback is gone from the device. Called until it answers 0, once a
/// frame: an answer nobody takes within 8 frames is dropped.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn readback_take(out_ptr: u32, cap: u32) -> u32 {
    with(0, |i| take(i, out_ptr, cap).unwrap_or(0))
}

fn take(i: &mut Instance, out_ptr: u32, cap: u32) -> Option<u32> {
    let device = i.device.device_mut()?;
    let next = device.readback_next_in(HOST_CHANNEL, u32::MAX)?;
    let channel = next.channel & !HOST_CHANNEL;
    let total = READBACK_HEADER_BYTES.checked_add(next.size)?;
    // SAFETY: the boundary's contract (`crate::bytes_mut`): `out_ptr` names `cap` bytes of this module's memory.
    let out = unsafe { bytes_mut(out_ptr, cap) };
    if let Some(header) = out.get_mut(..READBACK_HEADER_BYTES as usize) {
        let words = [channel, next.frame, next.size];
        for (chunk, word) in header.as_chunks_mut::<4>().0.iter_mut().zip(words) {
            *chunk = word.to_le_bytes();
        }
    }
    if total as usize > out.len() {
        return Some(total);
    }
    let body = &mut out[READBACK_HEADER_BYTES as usize..total as usize];
    // An answer the device can no longer give (its map lost with the device) is over: nothing to hand on.
    device.readback_take(next.id, body).ok()?;
    Some(total)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Here, not through the export: the null device has WebGPU's default limits, all past the largest host buffer, so
    // no buffer the export asks a device for is one that device can never make.
    #[test]
    fn a_device_s_word_says_whether_a_buffer_is_refused_for_good_or_for_now() {
        for error in [DeviceError::BadDescriptor, DeviceError::Unsupported, DeviceError::NotImplemented] {
            assert_eq!(refusal(error), BUFFER_REFUSED_FOR_GOOD, "{error:?}");
        }
        for error in [DeviceError::OutOfMemory, DeviceError::Lost] {
            assert_eq!(refusal(error), 0, "{error:?}");
        }
    }
}
