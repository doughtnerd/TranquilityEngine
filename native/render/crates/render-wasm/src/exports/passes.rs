//! Host passes through the boundary (task D8a; the design's `PassHost.declare`, `api-and-models.md` §6.6): the host
//! declares a kernel or a full-screen draw over host buffers (`exports/buffers.rs`) as a record and its WGSL, and
//! the core runs it inside the core frame from then on, through the pass-spec runner
//! (`render_core::graph::spec::host`). What a pass computes reaches the host by a readback of a host buffer
//! (`readback_request`, `readback_take`).
//!
//! **The record** [`pass_declare`] reads, little-endian `u32` words, then the text its offsets name (bytes from the
//! record's start, UTF-8):
//!
//! ```text
//! word 0  the record's version, 1
//! word 1  the work: 0 a compute pass, 1 a full-screen draw
//! word 2  the module of the core frame the pass runs before (`pipeline::keys::Pass`'s id: 1 the geometry pass,
//!         2 the colour pass, 3 the tone map, 4 present, ...)
//! word 3  the target of a full-screen draw: 1 the finished frame (tone mapped, before present); 0 for a compute pass
//! word 4  the bindings, at most 8 buffers in all
//! word 5  the steps, at most 16
//! word 6  the module text's offset           word 7  its length in bytes
//! then, a binding each: the binding number; its use (0 a uniform block, 1 storage read, 2 storage read and
//!         written); the host buffer's handle; the bytes bound (0: to the buffer's end)
//! then, a step each: its size (0 fixed workgroups, 1 indirect); x, y, z (or the host buffer's handle of an
//!         indirect dispatch, the byte offset of its three counts, 0); the entry point's offset; its length
//! ```
//!
//! A full-screen draw's steps are fragment entry points (their four size words are not read); its module reads
//! `FullscreenOut` (`render_core::graph::spec::FULLSCREEN_VERTEX`, which the runner puts before the text).
//!
//! **A pass's handle** is `(generation << 16) | (slot + 1)`, never 0, at most
//! `render_core::graph::spec::host::HOST_PASSES` live. A pass outlives a device: on a new one it waits until the
//! host has made its buffers again and declared it again (its bindings name the old handles, which are dead), and
//! records nothing meanwhile. [`pass_ran`] says whether a pass ran in the last frame drawn: not while its pipelines
//! compile, not while a buffer of it is gone.

use render_core::graph::spec::host::{
    HostBinding, HostDispatch, HostPassDesc, HostStep, HostTarget,
};
use render_core::graph::spec::{Bind, Work, GIVEN_MOST, STEPS_MOST};
use render_core::passes::CORE_FRAME;

use crate::{bytes, with, Status};

/// The version of the record [`pass_declare`] reads.
pub const PASS_RECORD_VERSION: u32 = 1;
/// The record's header, a binding and a step, in words.
const HEADER_WORDS: usize = 8;
const BINDING_WORDS: usize = 4;
const STEP_WORDS: usize = 6;

fn word(record: &[u8], at: usize) -> Option<u32> {
    let bytes = record.get(at * 4..at * 4 + 4)?;
    Some(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn text(record: &[u8], offset: u32, len: u32) -> Option<&str> {
    let end = offset.checked_add(len)?;
    core::str::from_utf8(record.get(offset as usize..end as usize)?).ok()
}

/// Reads the record and calls `body` with the pass it declares; `None` for bytes that are not one.
fn parse<R>(record: &[u8], body: impl FnOnce(&HostPassDesc<'_>) -> R) -> Option<R> {
    if word(record, 0)? != PASS_RECORD_VERSION {
        return None;
    }
    let work = match word(record, 1)? {
        0 => Work::Compute,
        1 => Work::Fullscreen,
        _ => return None,
    };
    let before = word(record, 2)?;
    let before = *CORE_FRAME
        .iter()
        .find(|pass| u32::from(pass.id()) == before)?;
    let target = match word(record, 3)? {
        0 => None,
        1 => Some(HostTarget::Finish),
        _ => return None,
    };
    let binding_count = word(record, 4)? as usize;
    let step_count = word(record, 5)? as usize;
    if binding_count > GIVEN_MOST || step_count > STEPS_MOST {
        return None;
    }
    let module = text(record, word(record, 6)?, word(record, 7)?)?;

    let mut bindings = [HostBinding {
        binding: 0,
        bind: Bind::Uniform,
        buffer: 0,
        size: 0,
    }; GIVEN_MOST];
    for (at, binding) in bindings[..binding_count].iter_mut().enumerate() {
        let first = HEADER_WORDS + at * BINDING_WORDS;
        *binding = HostBinding {
            binding: word(record, first)?,
            bind: match word(record, first + 1)? {
                0 => Bind::Uniform,
                1 => Bind::StorageRead,
                2 => Bind::StorageReadWrite,
                _ => return None,
            },
            buffer: word(record, first + 2)?,
            size: u64::from(word(record, first + 3)?),
        };
    }
    let mut steps = [HostStep {
        entry: "",
        dispatch: HostDispatch::Fixed([0; 3]),
    }; STEPS_MOST];
    for (at, step) in steps[..step_count].iter_mut().enumerate() {
        let first = HEADER_WORDS + binding_count * BINDING_WORDS + at * STEP_WORDS;
        let [a, b, c] = [
            word(record, first + 1)?,
            word(record, first + 2)?,
            word(record, first + 3)?,
        ];
        *step = HostStep {
            entry: text(record, word(record, first + 4)?, word(record, first + 5)?)?,
            dispatch: match word(record, first)? {
                0 => HostDispatch::Fixed([a, b, c]),
                1 => HostDispatch::Indirect {
                    buffer: a,
                    offset: u64::from(b),
                },
                _ => return None,
            },
        };
    }
    Some(body(&HostPassDesc {
        work,
        before,
        target,
        bindings: &bindings[..binding_count],
        steps: &steps[..step_count],
        module,
    }))
}

/// `pass_declare(ptr, len) -> u32` (A2; may grow memory): declares the pass the record at `ptr` (`len` bytes in the
/// module's memory; the module's notes have its layout) describes. From the next `execute_frame` the core runs it
/// in every core frame, before the module the record names, once its pipelines are ready. Returns its handle, 0 when
/// refused: no core, bytes that are not a record, a pass that is not valid (a compute pass with a target, bindings
/// out of order, an entry point that is not a name, ...), `HOST_PASSES` live, or no memory. Needs no device.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn pass_declare(ptr: u32, len: u32) -> u32 {
    // SAFETY: the boundary's contract (see `bytes`).
    let record = unsafe { bytes(ptr, len) };
    with(0, |i| {
        parse(record, |desc| i.passes.declare(desc).unwrap_or(0)).unwrap_or(0)
    })
}

/// `pass_free(pass) -> u32` (A1): ends host pass `pass`; no later frame runs it and its handle is dead. Returns a
/// status: `NotInitialised` without a core, `BadArgument` for a handle that names no pass.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn pass_free(pass: u32) -> u32 {
    with(Status::NotInitialised, |i| {
        if i.passes.free(pass) {
            Status::Ok
        } else {
            Status::BadArgument
        }
    })
    .code()
}

/// `pass_ran(pass) -> u32` (A1): 1 when host pass `pass` ran in the last core frame drawn (every pipeline of it
/// ready, every buffer of it there), else 0: what a host waits for before it reads the pass's results back.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn pass_ran(pass: u32) -> u32 {
    with(0, |i| u32::from(i.passes.ran(pass)))
}
