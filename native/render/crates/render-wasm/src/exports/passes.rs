//! Host passes through the boundary (task D8a; the design's `PassHost.declare`, `api-and-models.md` §6.6): the host
//! declares a kernel or a full-screen draw over host buffers (`exports/buffers.rs`) as a record and its WGSL, and
//! the core runs it inside the core frame from then on, through the pass-spec runner
//! (`render_core::graph::spec::host`). What a pass computes reaches the host by a readback of a host buffer
//! (`readback_request`, `readback_take`).
//!
//! **The record** [`pass_declare`] reads is the layout's (`render_abi::tables::pass_record`, layout revision 12;
//! `layouts.md` section 13 has it whole): little-endian `u32` words, then the text its offsets name (bytes from the
//! record's start, UTF-8). A header of eight words (the version, the work, the module of the core frame the pass
//! runs before, the target, the bindings' and the steps' counts, the module text's offset and length), four words
//! a binding, six a step. Every word's place, every value and every limit read here is a constant of that module,
//! which the host's encoder (`src/engine/render/core/frame/hostPasses.ts`) reads from the generated layout.
//!
//! A full-screen draw's steps are fragment entry points (their four size words are not read); its module reads
//! `FullscreenOut` (`render_core::graph::spec::FULLSCREEN_VERTEX`, which the runner puts before the text).
//!
//! **A pass's handle** is `(generation << 16) | (slot + 1)`, never 0, at most
//! `render_core::graph::spec::host::HOST_PASSES` live. A pass outlives a device: on a new one it waits until the
//! host has made its buffers again and declared it again (its bindings name the old handles, which are dead), and
//! records nothing meanwhile. [`pass_ran`] says whether a pass ran in the last frame drawn: not while its pipelines
//! compile, not while a buffer of it is gone.

use render_abi::tables::pass_record::{self, binding_word, step_word, word as header};
use render_core::graph::spec::host::{
    HostBinding, HostDispatch, HostPassDesc, HostStep, HostTarget,
};
use render_core::graph::spec::{Bind, Work};
use render_core::passes::CORE_FRAME;

use crate::{bytes, with, Status};

/// The version of the record [`pass_declare`] reads (the layout's `PASS_RECORD_VERSION`).
pub const PASS_RECORD_VERSION: u32 = pass_record::VERSION;
/// The bindings and the steps a record holds at most.
const BINDINGS_MOST: usize = pass_record::BINDINGS_MOST as usize;
const STEPS_MOST: usize = pass_record::STEPS_MOST as usize;

fn word(record: &[u8], at: u32) -> Option<u32> {
    let at = at as usize * 4;
    let bytes = record.get(at..at + 4)?;
    Some(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn text(record: &[u8], offset: u32, len: u32) -> Option<&str> {
    let end = offset.checked_add(len)?;
    core::str::from_utf8(record.get(offset as usize..end as usize)?).ok()
}

/// Reads the record and calls `body` with the pass it declares; `None` for bytes that are not one.
fn parse<R>(record: &[u8], body: impl FnOnce(&HostPassDesc<'_>) -> R) -> Option<R> {
    if word(record, header::VERSION)? != PASS_RECORD_VERSION {
        return None;
    }
    let work = match word(record, header::WORK)? {
        pass_record::WORK_COMPUTE => Work::Compute,
        pass_record::WORK_FULLSCREEN => Work::Fullscreen,
        _ => return None,
    };
    let before = word(record, header::BEFORE)?;
    let before = *CORE_FRAME
        .iter()
        .find(|pass| u32::from(pass.id()) == before)?;
    let target = match word(record, header::TARGET)? {
        pass_record::TARGET_NONE => None,
        pass_record::TARGET_FINISH => Some(HostTarget::Finish),
        _ => return None,
    };
    let binding_count = word(record, header::BINDING_COUNT)?;
    let step_count = word(record, header::STEP_COUNT)?;
    if binding_count > pass_record::BINDINGS_MOST || step_count > pass_record::STEPS_MOST {
        return None;
    }
    let module = text(
        record,
        word(record, header::MODULE_OFFSET)?,
        word(record, header::MODULE_LENGTH)?,
    )?;

    let mut bindings = [HostBinding {
        binding: 0,
        bind: Bind::Uniform,
        buffer: 0,
        size: 0,
    }; BINDINGS_MOST];
    let mut first = pass_record::HEADER_WORDS;
    for binding in &mut bindings[..binding_count as usize] {
        *binding = HostBinding {
            binding: word(record, first + binding_word::BINDING)?,
            bind: match word(record, first + binding_word::USE)? {
                pass_record::USE_UNIFORM => Bind::Uniform,
                pass_record::USE_STORAGE_READ => Bind::StorageRead,
                pass_record::USE_STORAGE_READ_WRITE => Bind::StorageReadWrite,
                _ => return None,
            },
            buffer: word(record, first + binding_word::BUFFER)?,
            size: u64::from(word(record, first + binding_word::SIZE)?),
        };
        first += pass_record::BINDING_WORDS;
    }
    let mut steps = [HostStep {
        entry: "",
        dispatch: HostDispatch::Fixed([0; 3]),
    }; STEPS_MOST];
    for step in &mut steps[..step_count as usize] {
        let [a, b, c] = [
            word(record, first + step_word::A)?,
            word(record, first + step_word::B)?,
            word(record, first + step_word::C)?,
        ];
        *step = HostStep {
            entry: text(
                record,
                word(record, first + step_word::ENTRY_OFFSET)?,
                word(record, first + step_word::ENTRY_LENGTH)?,
            )?,
            dispatch: match word(record, first + step_word::SIZE)? {
                pass_record::SIZE_FIXED => HostDispatch::Fixed([a, b, c]),
                pass_record::SIZE_INDIRECT => HostDispatch::Indirect {
                    buffer: a,
                    offset: u64::from(b),
                },
                _ => return None,
            },
        };
        first += pass_record::STEP_WORDS;
    }
    Some(body(&HostPassDesc {
        work,
        before,
        target,
        bindings: &bindings[..binding_count as usize],
        steps: &steps[..step_count as usize],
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
