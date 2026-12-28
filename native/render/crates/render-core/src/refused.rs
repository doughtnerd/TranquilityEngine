//! What the device refused, said by name (fix round 3's P11 and P12, Q5): a refused pipeline, material group, mesh or
//! other bind group is put on the error ring **once**, with a `text_id` of its own ([`TEXT`] and up), and its words
//! (the label, the material's row, what the device says of it) are kept here for the host to read by that id
//! (`error_text`, class A0).
//!
//! **What is one refusal.** Its words: a row refused for another reason than the one said is said too. **It is over**
//! when the device makes what it refused ([`Results::made`]: a material row's group, a mesh's buffers): the same words
//! in a later frame are a new refusal, said again under a new id. Which of a frame's groups of one row was refused and
//! which was made is not kept, so a row with one of each every frame is said once.
//!
//! A refusal that lasts is asked of the device again every frame, so it comes here every frame: only a new one
//! builds a string. What is said already costs a hash of its words and a binary search, and a frame that refuses
//! nothing costs nothing.
//!
//! **The bound.** [`MOST`] refusals are kept. Past it the one refused longest ago gives its place (and is said again
//! if it comes back), but never one of this frame or the last: more than [`MOST`] refused at once is said, once. The
//! host's World gone, everything is forgotten ([`Results::forget_said`]).

use alloc::string::String;
use alloc::vec::Vec;
use core::fmt;

use render_abi::{Error, Status};
use render_device::DeviceError;

use crate::gpu::{Fnv, LabelText};
use crate::results::Results;

/// `text_id`'s base: "re" in its high half, the refusal's number in the low (from 0 in each World; it wraps).
pub const TEXT: u32 = 0x7265_0000;

/// The most refusals kept.
pub const MOST: usize = 1024;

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

/// One refusal said.
#[derive(Debug)]
struct Name {
    /// What was refused: a hash of its label and its argument.
    what: u64,
    /// A hash of its words.
    hash: u64,
    /// The last frame it was refused in.
    seen: u32,
    /// The first frame since `seen` in which something of its `what` was made (0, or before `seen`: none since).
    made: u32,
    /// Its `text_id`, less [`TEXT`].
    id: u16,
    words: String,
}

/// The refusals said.
#[derive(Debug)]
pub(crate) struct Names {
    /// In the order of `(what, hash)`.
    list: Vec<Name>,
    /// The frame, counted here from 1.
    frame: u32,
    /// The next refusal's id.
    next: u16,
    /// That more was refused at once than is kept, when it was said: its id and words.
    rest: Option<(u16, String)>,
}

impl Default for Names {
    fn default() -> Self {
        Names {
            list: Vec::new(),
            frame: 1,
            next: 0,
            rest: None,
        }
    }
}

/// Text hashed as it is written: no string.
struct Hashed(Fnv);

impl fmt::Write for Hashed {
    fn write_str(&mut self, text: &str) -> fmt::Result {
        self.0.bytes(text.as_bytes());
        Ok(())
    }
}

fn what(label: &str, arg: u32) -> u64 {
    let mut hash = Fnv::new();
    hash.bytes(label.as_bytes());
    hash.u32(arg);
    hash.finish()
}

impl Names {
    /// The id of the refusal of `what` in `words`, when it is to be said now; `None` when it is said already.
    fn say(&mut self, what: u64, words: fmt::Arguments<'_>) -> Option<u16> {
        let mut hash = Hashed(Fnv::new());
        // (a `Display` that fails leaves the hash of what it wrote: nothing here does)
        let _ = fmt::write(&mut hash, words);
        let hash = hash.0.finish();
        let (frame, id) = (self.frame, self.next);
        let place = self
            .list
            .binary_search_by_key(&(what, hash), |name| (name.what, name.hash));
        match place {
            Ok(at) => {
                let name = &mut self.list[at];
                // (what is made in this very frame, beside this refusal, is another object of the name)
                let over = name.seen < name.made && name.made < frame;
                name.seen = frame;
                if !over {
                    return None;
                }
                name.id = id;
            }
            Err(mut at) => {
                if self.list.len() >= MOST {
                    let Some(oldest) = self.oldest() else {
                        return self.say_rest();
                    };
                    self.list.remove(oldest);
                    at -= usize::from(oldest < at);
                }
                let words = alloc::fmt::format(words);
                self.list.insert(
                    at,
                    Name {
                        what,
                        hash,
                        seen: frame,
                        made: 0,
                        id,
                        words,
                    },
                );
            }
        }
        self.next = id.wrapping_add(1);
        Some(id)
    }

    /// The refusal seen longest ago, if that is before the last frame.
    fn oldest(&self) -> Option<usize> {
        let oldest = (0..self.list.len()).min_by_key(|&at| self.list[at].seen)?;
        (self.list[oldest].seen + 1 < self.frame).then_some(oldest)
    }

    fn say_rest(&mut self) -> Option<u16> {
        if self.rest.is_some() {
            return None;
        }
        let id = self.next;
        self.next = id.wrapping_add(1);
        let words = alloc::format!("more is refused at once than the {MOST} named: the rest is not");
        self.rest = Some((id, words));
        Some(id)
    }
}

impl Results {
    /// Says on the error ring that something named `label` (with `arg`, which tells two of one label apart: a
    /// pipeline's key, a material's row) was refused, in the words `words`: one record of severity "pass", code
    /// [`Status::Device`], whose `text_id` gives the words back ([`Results::refused`]) and whose `arg` is `arg`.
    /// **Said once** (the module's notes say what one refusal is); a repeat allocates nothing and builds no string.
    pub fn push_refused(&mut self, label: &str, arg: u32, words: fmt::Arguments<'_>) {
        let Some(id) = self.names.say(what(label, arg), words) else {
            return;
        };
        self.push_error(&Error {
            severity: SEVERITY_PASS,
            code: Status::Device as u16,
            text_id: TEXT + u32::from(id),
            arg,
        });
    }

    /// Says that the device made something named `label` with `arg`: what it refused of that name before this frame is
    /// over, and said again if it is refused in a later one. Costs nothing while nothing was refused.
    pub fn made(&mut self, label: &str, arg: u32) {
        let names = &mut self.names;
        if names.list.is_empty() {
            return;
        }
        let what = what(label, arg);
        let first = names.list.partition_point(|name| name.what < what);
        for name in &mut names.list[first..] {
            if name.what != what {
                break;
            }
            if name.made <= name.seen {
                name.made = names.frame;
            }
        }
    }

    /// The next frame begins: once a frame, before anything of it is refused or made ([`crate::gpu::run`]).
    pub(crate) fn next_refusals(&mut self) {
        self.names.frame = self.names.frame.wrapping_add(1).max(1);
    }

    /// The words of the refusal `text_id` names; `None` for any other id.
    pub fn refused(&self, text_id: u32) -> Option<&str> {
        let id = u16::try_from(text_id.checked_sub(TEXT)?).ok()?;
        let names = &self.names;
        let rest = names.rest.iter().map(|(rest, words)| (*rest, words));
        names
            .list
            .iter()
            .map(|name| (name.id, &name.words))
            .chain(rest)
            .find(|&(held, _)| held == id)
            .map(|(_, words)| words.as_str())
    }
}
