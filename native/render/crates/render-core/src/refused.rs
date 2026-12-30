//! What the device refused, said by name (fix round 3's P11 and P12, Q5): a refused pipeline, material group, mesh or
//! other bind group is put on the error ring **once**, with a `text_id` of its own ([`TEXT`] and up), and its words
//! (the label, the material's row, what the device says of it) are kept here for the host to read by that id
//! (`error_text`, class A0).
//!
//! **What is one refusal.** Its words: a row refused for another reason than the one said is said too. **It is over**
//! when the device makes what it refused ([`Results::made`]: a material row's group, a mesh's buffers): the same words
//! in a later frame are a new refusal, said again under a new id. A draw with textures of its own is its own object
//! ([`Of::draw`]: the row and those textures), so another draw of its row that is made ends nothing of it, whether or
//! not the refused one is there every frame.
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

/// Which of the things of one label it is: a pipeline's key, a mesh's or a material's row (`From<u32>`), or a draw of
/// a row with textures of its own ([`Of::draw`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Of {
    /// The error record's `arg`.
    arg: u32,
    /// The draw's own textures' handles; zeroes: the row's group, not a draw's.
    textures: [u32; 2],
}

impl Of {
    /// A draw of material row `row` with the own textures `textures` (zeroes: the row's own group).
    pub const fn draw(row: u32, textures: [u32; 2]) -> Self {
        Of { arg: row, textures }
    }
}

impl From<u32> for Of {
    fn from(arg: u32) -> Self {
        Of::draw(arg, [0; 2])
    }
}

/// "material row 7", or "material row 7, in a draw with textures 3 and 0 of its own," (0: none in that slot).
impl fmt::Display for Of {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "material row {}", self.arg)?;
        if self.textures != [0; 2] {
            let [first, second] = self.textures;
            write!(f, ", in a draw with textures {first} and {second} of its own,")?;
        }
        Ok(())
    }
}

/// One refusal said.
#[derive(Debug)]
struct Name {
    /// What was refused: a hash of its label and which of them it is ([`Of`]).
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

fn what(label: &str, of: Of) -> u64 {
    let mut hash = Fnv::new();
    hash.bytes(label.as_bytes());
    hash.u32(of.arg);
    hash.u32(of.textures[0]);
    hash.u32(of.textures[1]);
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
    /// Says on the error ring that something named `label` (with `of`, which tells two of one label apart: a
    /// pipeline's key, a material's row, a draw of it) was refused, in the words `words`: one record of severity
    /// "pass", code [`Status::Device`], whose `text_id` gives the words back ([`Results::refused`]) and whose `arg` is
    /// the key or the row. **Said once** (the module's notes say what one refusal is); a repeat allocates nothing and
    /// builds no string.
    pub fn push_refused(&mut self, label: &str, of: impl Into<Of>, words: fmt::Arguments<'_>) {
        self.push_refused_as(Status::Device, label, of, words);
    }

    /// [`Results::push_refused`] of what the core refused itself, under the status `code`.
    pub(crate) fn push_refused_as(
        &mut self,
        code: Status,
        label: &str,
        of: impl Into<Of>,
        words: fmt::Arguments<'_>,
    ) {
        let of = of.into();
        let Some(id) = self.names.say(what(label, of), words) else {
            return;
        };
        self.push_error(&Error {
            severity: SEVERITY_PASS,
            code: code as u16,
            text_id: TEXT + u32::from(id),
            arg: of.arg,
        });
    }

    /// Says that the device made `of` of what is named `label`: what it refused of it before this frame is over, and
    /// said again if it is refused in a later one. Costs nothing while nothing was refused.
    pub fn made(&mut self, label: &str, of: impl Into<Of>) {
        let names = &mut self.names;
        if names.list.is_empty() {
            return;
        }
        let what = what(label, of.into());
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
