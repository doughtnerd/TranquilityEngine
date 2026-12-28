//! What the device refused, said by name (fix round 3's P11 and P12): a refused pipeline, material group or other
//! bind group is put on the error ring **once**, with a `text_id` of its own ([`TEXT`] and up), and its words (the
//! label, the material's row, what the device says of it) are kept here for the host to read by that id
//! (`error_text`, class A0).
//!
//! A refusal that lasts is asked of the device again every frame, so it comes here every frame: only a new one
//! builds a string. What is said already costs a hash of its label and a look through at most [`MOST`] numbers, and a
//! frame that refuses nothing costs nothing.

use alloc::string::String;
use alloc::vec::Vec;
use core::fmt;

use render_abi::{Error, Status};
use render_device::DeviceError;

use crate::gpu::{Fnv, LabelText};
use crate::results::Results;

/// `text_id`'s base: "re" in its high half, the refusal's place in the low.
pub const TEXT: u32 = 0x7265_0000;

/// The most refusals named. The last place says that the rest are not.
pub const MOST: usize = 64;

/// The severity of an error a pass reports and goes on from.
const SEVERITY_PASS: u8 = 1;

/// A device's refusal of an object, kept until somebody says it ([`crate::gpu::GpuContext::take_refused`]).
#[derive(Clone, Copy, Debug)]
pub struct Refused {
    /// What was asked for: "bind group", "pipeline", "shader module".
    pub what: &'static str,
    pub label: LabelText,
    pub error: DeviceError,
    /// The rule the device names ([`render_device::Device::refusal`]), when it names one.
    pub rule: Option<&'static str>,
}

/// "the device refused the bind group a/b/c: the rule".
impl fmt::Display for Refused {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let why = self.rule.unwrap_or(why(self.error));
        write!(
            f,
            "the device refused the {} {}: {why}",
            self.what,
            self.label.as_str()
        )
    }
}

/// A device error in words, for a device that names no rule.
pub(crate) const fn why(error: DeviceError) -> &'static str {
    match error {
        DeviceError::NotImplemented => "its backend does not do this",
        DeviceError::BadHandle => "something it names is not there any more, or is of another kind",
        DeviceError::BadDescriptor => "its description is not one the device can honour",
        DeviceError::OutOfMemory => "the device has no memory for it",
        DeviceError::Unsupported => "the device lacks a feature it needs",
        DeviceError::Lost => "the device is lost",
        DeviceError::SurfaceOutdated | DeviceError::SurfaceLost | DeviceError::NoFrame => {
            "there is no surface to draw on"
        }
    }
}

/// The refusals said, in the order of their ids.
#[derive(Debug, Default)]
pub(crate) struct Names {
    /// Each one's identity: a hash of its label and its argument.
    ids: Vec<u64>,
    words: Vec<String>,
}

impl Results {
    /// Says on the error ring that something named `label` (with `arg`, which tells two of one label apart: a
    /// pipeline's key, a material's row) was refused, in the words `words`: one record of severity "pass", code
    /// [`Status::Device`], whose `text_id` gives the words back ([`Results::refused`]) and whose `arg` is `arg`.
    /// **Said once** a label and argument; a repeat allocates nothing and builds no string.
    pub fn push_refused(&mut self, label: &str, arg: u32, words: fmt::Arguments<'_>) {
        let mut id = Fnv::new();
        id.bytes(label.as_bytes());
        id.u32(arg);
        let id = id.finish();
        let names = &mut self.names;
        let place = names.ids.len();
        if place >= MOST || names.ids.contains(&id) {
            return;
        }
        names.ids.push(id);
        names.words.push(if place + 1 < MOST {
            alloc::fmt::format(words)
        } else {
            alloc::format!("more was refused than the {place} named: the rest is not")
        });
        self.push_error(&Error {
            severity: SEVERITY_PASS,
            code: Status::Device as u16,
            text_id: TEXT + place as u32,
            arg,
        });
    }

    /// The words of the refusal `text_id` names; `None` for any other id.
    pub fn refused(&self, text_id: u32) -> Option<&str> {
        let place = text_id.checked_sub(TEXT)? as usize;
        self.names.words.get(place).map(String::as_str)
    }
}
