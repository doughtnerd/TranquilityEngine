//! The frame records (layout revision 15; `layouts.md` sections 26 and 27): what a frame says of a lighting feature
//! as one record, behind the frame's `FrameSettings`. A feature whose record is not there is off.
//!
//! **How they travel.** The host writes them after the settings, each on 8 bytes from the settings' end, in any
//! order, and their length in `FrameSettings.frame_record_bytes`; `frame_begin` reads them there. In a packet they
//! follow the settings in its frame section (`packet.rs`), and the worker's `frame_begin` reads them as the page's.
//! [`FrameRecords::take`] walks them by their headers and keeps them whole; a pass asks for its own
//! ([`FrameRecords::one`], [`FrameRecords::each`]) and knows no other, so a kind of record needs a line in [`KINDS`]
//! and none anywhere else.
//!
//! **What is refused**, by name ([`RecordRefused`]), with the whole frame: a record of a kind [`KINDS`] does not have,
//! one of another layout revision, one that ends past the records' end, a second one of a kind there is one of, and
//! records of another length than the settings say. Nothing allocates.

use core::fmt;

use render_abi::{
    AmbientOcclusion, Capacities, CloudValues, CookieRect, FrameSettings, GlobalIllumination, IesProfile, SkyValues,
    VirtualShadows, WireRecord,
};

/// The bytes of the block the host writes the capacities, the settings and the records in (`ARGS_BYTES`).
pub const BLOCK: usize = 4096;
/// The most bytes of records a frame has: what the block holds after the other two.
pub const MOST: usize = BLOCK - (Capacities::STRIDE as usize).next_multiple_of(ALIGN) - FrameSettings::STRIDE as usize;
/// Each record starts on a multiple of this from the settings' end.
const ALIGN: usize = 8;
/// A record's header: the kind and the revision.
const HEADER: usize = 4;

/// A kind of record.
struct Kind {
    name: &'static str,
    opcode: u16,
    version: u16,
    stride: usize,
    /// A frame has several (a view's, an atlas row's).
    several: bool,
}

const fn kind<R: WireRecord>(several: bool) -> Kind {
    Kind {
        name: R::DESC.name,
        opcode: R::DESC.opcode,
        version: R::DESC.version,
        stride: R::DESC.stride as usize,
        several,
    }
}

/// Every kind of frame record.
const KINDS: [Kind; 7] = [
    kind::<SkyValues>(false),
    kind::<CloudValues>(false),
    kind::<AmbientOcclusion>(true),
    kind::<VirtualShadows>(false),
    kind::<GlobalIllumination>(false),
    kind::<CookieRect>(true),
    kind::<IesProfile>(true),
];

/// Why a frame's records were refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecordRefused {
    /// The settings say another length than the records have, or more than [`MOST`].
    Length { said: u32, given: usize },
    /// A header of a kind no record has.
    Kind { opcode: u16, at: usize },
    /// A record of another layout revision.
    Version { name: &'static str, version: u16 },
    /// A record, or its header, that ends past the records' end.
    Short { name: &'static str, at: usize },
    /// A second record of a kind a frame has one of.
    Twice { name: &'static str },
}

impl fmt::Display for RecordRefused {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match *self {
            RecordRefused::Length { said, given } => {
                write!(f, "its settings say {said} bytes of records, and there are {given} (at most {MOST})")
            }
            RecordRefused::Kind { opcode, at } => {
                write!(f, "the record at byte {at} is of kind {opcode:#06x}, which no frame record has")
            }
            RecordRefused::Version { name, version } => {
                write!(f, "its {name} is of layout version {version}, which this core does not read")
            }
            RecordRefused::Short { name, at } => write!(f, "its {name} at byte {at} ends past the records' end"),
            RecordRefused::Twice { name } => write!(f, "it has a second {name}, and a frame has one"),
        }
    }
}

/// The records of the frame begun. See the module's notes.
#[derive(Clone, Debug)]
pub struct FrameRecords {
    bytes: [u8; MOST],
    length: usize,
}

impl Default for FrameRecords {
    fn default() -> Self {
        FrameRecords { bytes: [0; MOST], length: 0 }
    }
}

/// The records in `bytes`, each as its kind and its bytes. Ends after the first that is refused.
fn walk(bytes: &[u8]) -> impl Iterator<Item = Result<(&'static Kind, &[u8]), RecordRefused>> {
    let mut at = 0;
    core::iter::from_fn(move || {
        if at >= bytes.len() {
            return None;
        }
        let start = at;
        at = bytes.len(); // (a refused record is the last)
        let Some(&[k0, k1, v0, v1]) = bytes[start..].first_chunk::<HEADER>() else {
            return Some(Err(RecordRefused::Short { name: "record", at: start }));
        };
        let opcode = u16::from_le_bytes([k0, k1]);
        let version = u16::from_le_bytes([v0, v1]);
        let Some(kind) = KINDS.iter().find(|kind| kind.opcode == opcode) else {
            return Some(Err(RecordRefused::Kind { opcode, at: start }));
        };
        if version != kind.version {
            return Some(Err(RecordRefused::Version { name: kind.name, version }));
        }
        let end = start + kind.stride;
        let Some(record) = bytes.get(start..end) else {
            return Some(Err(RecordRefused::Short { name: kind.name, at: start }));
        };
        at = end.next_multiple_of(ALIGN);
        Some(Ok((kind, record)))
    })
}

/// Whether `bytes` are records a frame whose settings say `said` bytes of them can have.
pub fn check(said: u32, bytes: &[u8]) -> Result<(), RecordRefused> {
    if said as usize != bytes.len() || bytes.len() > MOST {
        return Err(RecordRefused::Length { said, given: bytes.len() });
    }
    let mut had = 0u32;
    for record in walk(bytes) {
        let (kind, _) = record?;
        let bit = 1 << (kind.opcode & 31);
        if had & bit != 0 && !kind.several {
            return Err(RecordRefused::Twice { name: kind.name });
        }
        had |= bit;
    }
    Ok(())
}

impl FrameRecords {
    /// Keeps the records of the frame that `settings` begins, in the place of the frame's before; none when they are
    /// refused.
    pub fn take(&mut self, settings: &FrameSettings, bytes: &[u8]) -> Result<(), RecordRefused> {
        self.length = 0;
        check(settings.frame_record_bytes, bytes)?;
        self.bytes[..bytes.len()].copy_from_slice(bytes);
        self.length = bytes.len();
        Ok(())
    }

    /// The frame's record of type `R`; `None`: the feature is off.
    pub fn one<R: WireRecord>(&self) -> Option<R> {
        self.each().next()
    }

    /// Whether the frame has a record of type `R`.
    pub fn has<R: WireRecord>(&self) -> bool {
        walk(self.bytes()).flatten().any(|(kind, _)| kind.opcode == R::DESC.opcode)
    }

    /// The frame's records of type `R`, in the order the host wrote them.
    pub fn each<R: WireRecord>(&self) -> impl Iterator<Item = R> + '_ {
        walk(self.bytes())
            .flatten()
            .filter(|(kind, _)| kind.opcode == R::DESC.opcode)
            .filter_map(|(_, record)| R::decode(record).ok())
    }

    /// The records as they came, for a packet.
    pub fn bytes(&self) -> &[u8] {
        &self.bytes[..self.length]
    }
}
