//! The shader pack (`api-and-models.md` section 6.1: `build:shaders` writes `shaders.pack`, name to text; section 6.6:
//! loaded once at start; `architecture.md` section 10: it carries `ABI_VERSION` and the hash of the slot table, and a
//! pack that does not match the running core is refused).
//!
//! The pack holds **sources**, not composed variants: section 6.4 has the core compose a variant when its key is first
//! asked for and cache it per key, so the pack is the engine's WGSL modules by name, and [`Pack::compose`] composes one
//! of them for a variant's defines with the others as what it may include.
//!
//! # Layout (version 1; every integer little-endian; offsets from the pack's first byte)
//!
//! | Offset | Size | Field |
//! |---:|---:|---|
//! | 0 | 8 | magic, the bytes `MYCOSHPK` |
//! | 8 | 4 | format version, [`PACK_VERSION`] |
//! | 12 | 4 | `ABI_VERSION` of the core it was written for |
//! | 16 | 8 | the slot table's hash ([`crate::slot_table_hash`]) |
//! | 24 | 4 | module count `n` |
//! | 28 | 4 | the pack's length in bytes |
//! | 32 | 8 | [`crate::fnv1a64`] of every byte from 40 to the end |
//! | 40 | 24 `n` | the module table, one row a module, in ascending byte order of name: name offset (4), name length (4), text offset (4), text length (4), [`crate::text_hash`] of the text (8) |
//! | 40 + 24 `n` | rest | names and texts, UTF-8, each where its row says |
//!
//! Names follow [`crate::is_module_name`]; texts are normalised ([`crate::normalise`]). The loader checks every field
//! before it gives a module out, and reads in place: it allocates nothing.

use alloc::string::String;
use alloc::vec::Vec;
use core::fmt;

use crate::compose::{
    compose, is_module_name, ComposeError, ComposeErrorKind, Composed, Define, Includes,
};
use crate::text::{fnv1a64, normalise};

/// The pack's first eight bytes.
pub const PACK_MAGIC: [u8; 8] = *b"MYCOSHPK";
/// The layout's version: a pack of another is refused.
pub const PACK_VERSION: u32 = 1;
/// The header's length.
pub const HEADER_LEN: usize = 40;
/// A module row's length.
pub const ROW_LEN: usize = 24;

/// What a pack is written for, and what the loader requires of one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stamp {
    /// The core's `ABI_VERSION` (`render_abi::ABI_VERSION`).
    pub abi_version: u32,
    /// The slot table's hash ([`crate::slot_table_hash`]).
    pub slot_table_hash: u64,
}

/// Why the writer refused its modules.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PackWriteError {
    /// A name that is not a module name.
    BadName(String),
    /// Two modules of one name.
    DuplicateName(String),
    /// More than fits the 32-bit offsets.
    TooLarge,
}

impl fmt::Display for PackWriteError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PackWriteError::BadName(name) => write!(f, "`{name}` is not a module name"),
            PackWriteError::DuplicateName(name) => write!(f, "two modules are named `{name}`"),
            PackWriteError::TooLarge => write!(f, "the pack would be larger than 4 GiB"),
        }
    }
}

/// Writes a pack of `modules` (`(name, text)`), stamped `stamp`. Texts are normalised and rows sorted by name, so
/// the same modules give the same bytes whatever their order and line endings.
pub fn write_pack(modules: &[(&str, &str)], stamp: Stamp) -> Result<Vec<u8>, PackWriteError> {
    let mut sorted: Vec<(&str, String)> = Vec::with_capacity(modules.len());
    for &(name, text) in modules {
        if !is_module_name(name) {
            return Err(PackWriteError::BadName(name.into()));
        }
        sorted.push((name, normalise(text)));
    }
    sorted.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
    if let Some(pair) = sorted.windows(2).find(|pair| pair[0].0 == pair[1].0) {
        return Err(PackWriteError::DuplicateName(pair[0].0.into()));
    }
    let strings: usize = sorted
        .iter()
        .map(|(name, text)| name.len() + text.len())
        .sum();
    let len = HEADER_LEN + ROW_LEN * sorted.len() + strings;
    if len > u32::MAX as usize {
        return Err(PackWriteError::TooLarge);
    }
    let mut out = Vec::with_capacity(len);
    out.extend_from_slice(&PACK_MAGIC);
    out.extend_from_slice(&PACK_VERSION.to_le_bytes());
    out.extend_from_slice(&stamp.abi_version.to_le_bytes());
    out.extend_from_slice(&stamp.slot_table_hash.to_le_bytes());
    out.extend_from_slice(&(sorted.len() as u32).to_le_bytes());
    out.extend_from_slice(&(len as u32).to_le_bytes());
    out.extend_from_slice(&0u64.to_le_bytes()); // the body hash, written last
    let mut at = HEADER_LEN + ROW_LEN * sorted.len();
    for (name, text) in &sorted {
        out.extend_from_slice(&(at as u32).to_le_bytes());
        out.extend_from_slice(&(name.len() as u32).to_le_bytes());
        out.extend_from_slice(&((at + name.len()) as u32).to_le_bytes());
        out.extend_from_slice(&(text.len() as u32).to_le_bytes());
        out.extend_from_slice(&fnv1a64(text.as_bytes()).to_le_bytes());
        at += name.len() + text.len();
    }
    for (name, text) in &sorted {
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(text.as_bytes());
    }
    let body = fnv1a64(&out[HEADER_LEN..]);
    out[32..40].copy_from_slice(&body.to_le_bytes());
    Ok(out)
}

/// Why the loader refused a pack.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PackError {
    /// Shorter than its header, or than the length its header states.
    Truncated { needed: usize, found: usize },
    /// Longer than the length its header states.
    TrailingBytes { stated: usize, found: usize },
    /// Not a shader pack.
    BadMagic,
    /// Another layout version.
    Version { found: u32, expected: u32 },
    /// Written for another core.
    AbiVersion { found: u32, expected: u32 },
    /// Written against another slot table.
    SlotTable { found: u64, expected: u64 },
    /// The module table runs past the pack's end.
    TableOutOfBounds,
    /// A row's name or text lies outside the strings area.
    OffsetOutOfBounds { module: u32 },
    /// A row's name or text is not UTF-8.
    NotUtf8 { module: u32 },
    /// A row's name is not a module name.
    BadName { module: u32 },
    /// Rows not in strictly ascending order of name (out of order, or a name twice).
    NotSorted { module: u32 },
    /// A text whose hash is not its row's.
    TextHash { module: u32 },
    /// The bytes after the header do not hash to the header's value.
    BodyHash,
}

impl fmt::Display for PackError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match *self {
            PackError::Truncated { needed, found } => {
                write!(f, "the shader pack is truncated: {found} bytes of {needed}")
            }
            PackError::TrailingBytes { stated, found } => {
                write!(f, "the shader pack is {found} bytes but states {stated}")
            }
            PackError::BadMagic => write!(f, "not a shader pack"),
            PackError::Version { found, expected } => {
                write!(
                    f,
                    "shader pack version {found}; this core reads version {expected}"
                )
            }
            PackError::AbiVersion { found, expected } => {
                write!(f, "the shader pack was written for ABI {found:#010x}; this core is {expected:#010x}")
            }
            PackError::SlotTable { found, expected } => {
                write!(f, "the shader pack's slot table {found:#018x} is not this core's {expected:#018x}")
            }
            PackError::TableOutOfBounds => {
                write!(f, "the shader pack's module table runs past its end")
            }
            PackError::OffsetOutOfBounds { module } => {
                write!(f, "module {module} of the shader pack lies outside it")
            }
            PackError::NotUtf8 { module } => {
                write!(f, "module {module} of the shader pack is not UTF-8")
            }
            PackError::BadName { module } => {
                write!(f, "module {module} of the shader pack has no valid name")
            }
            PackError::NotSorted { module } => {
                write!(f, "module {module} of the shader pack is out of name order")
            }
            PackError::TextHash { module } => write!(
                f,
                "module {module} of the shader pack does not match its hash"
            ),
            PackError::BodyHash => write!(f, "the shader pack does not match its hash"),
        }
    }
}

/// A module of a pack.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PackModule<'a> {
    pub name: &'a str,
    pub text: &'a str,
    /// [`crate::text_hash`] of `text`.
    pub hash: u64,
}

/// A loaded pack: the checked bytes, read in place.
#[derive(Clone, Copy, Debug)]
pub struct Pack<'a> {
    bytes: &'a [u8],
    count: u32,
}

fn u32_at(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
}

fn u64_at(bytes: &[u8], at: usize) -> u64 {
    let mut b = [0u8; 8];
    b.copy_from_slice(&bytes[at..at + 8]);
    u64::from_le_bytes(b)
}

impl<'a> Pack<'a> {
    /// Checks `bytes` as a pack written for `expect` and gives it out: magic, version, stamp, length, the body's hash,
    /// then each row's offsets, UTF-8, name, order and text hash.
    pub fn parse(bytes: &'a [u8], expect: Stamp) -> Result<Self, PackError> {
        if bytes.len() < HEADER_LEN {
            // The magic first, so a file that is no pack at all says so whatever its length.
            if !PACK_MAGIC.starts_with(&bytes[..bytes.len().min(8)]) {
                return Err(PackError::BadMagic);
            }
            return Err(PackError::Truncated {
                needed: HEADER_LEN,
                found: bytes.len(),
            });
        }
        if bytes[..8] != PACK_MAGIC {
            return Err(PackError::BadMagic);
        }
        let version = u32_at(bytes, 8);
        if version != PACK_VERSION {
            return Err(PackError::Version {
                found: version,
                expected: PACK_VERSION,
            });
        }
        let stated = u32_at(bytes, 28) as usize;
        if bytes.len() < stated {
            return Err(PackError::Truncated {
                needed: stated,
                found: bytes.len(),
            });
        }
        if bytes.len() > stated {
            return Err(PackError::TrailingBytes {
                stated,
                found: bytes.len(),
            });
        }
        if fnv1a64(&bytes[HEADER_LEN..]) != u64_at(bytes, 32) {
            return Err(PackError::BodyHash);
        }
        let abi_version = u32_at(bytes, 12);
        if abi_version != expect.abi_version {
            return Err(PackError::AbiVersion {
                found: abi_version,
                expected: expect.abi_version,
            });
        }
        let slot_table_hash = u64_at(bytes, 16);
        if slot_table_hash != expect.slot_table_hash {
            return Err(PackError::SlotTable {
                found: slot_table_hash,
                expected: expect.slot_table_hash,
            });
        }
        let count = u32_at(bytes, 24);
        let strings = (count as usize)
            .checked_mul(ROW_LEN)
            .and_then(|t| t.checked_add(HEADER_LEN));
        let strings = match strings {
            Some(strings) if strings <= bytes.len() => strings,
            _ => return Err(PackError::TableOutOfBounds),
        };
        let pack = Pack { bytes, count };
        let mut previous: Option<&str> = None;
        for module in 0..count {
            let row = HEADER_LEN + module as usize * ROW_LEN;
            let slice = |offset: usize| -> Result<&'a [u8], PackError> {
                let start = u32_at(bytes, row + offset) as usize;
                let len = u32_at(bytes, row + offset + 4) as usize;
                match start.checked_add(len) {
                    Some(end) if start >= strings && end <= bytes.len() => Ok(&bytes[start..end]),
                    _ => Err(PackError::OffsetOutOfBounds { module }),
                }
            };
            let name =
                core::str::from_utf8(slice(0)?).map_err(|_| PackError::NotUtf8 { module })?;
            let text = slice(8)?;
            if !is_module_name(name) {
                return Err(PackError::BadName { module });
            }
            if previous.is_some_and(|p| p.as_bytes() >= name.as_bytes()) {
                return Err(PackError::NotSorted { module });
            }
            previous = Some(name);
            if core::str::from_utf8(text).is_err() {
                return Err(PackError::NotUtf8 { module });
            }
            if fnv1a64(text) != u64_at(bytes, row + 16) {
                return Err(PackError::TextHash { module });
            }
        }
        Ok(pack)
    }

    /// How many modules the pack holds.
    pub fn len(&self) -> usize {
        self.count as usize
    }

    /// Whether the pack holds no module.
    pub fn is_empty(&self) -> bool {
        self.count == 0
    }

    /// The `index`th module, in name order.
    pub fn get(&self, index: usize) -> Option<PackModule<'a>> {
        if index >= self.count as usize {
            return None;
        }
        let row = HEADER_LEN + index * ROW_LEN;
        let read = |offset: usize| {
            let start = u32_at(self.bytes, row + offset) as usize;
            let len = u32_at(self.bytes, row + offset + 4) as usize;
            // Checked by `parse`: in bounds and UTF-8.
            core::str::from_utf8(&self.bytes[start..start + len]).unwrap_or("")
        };
        Some(PackModule {
            name: read(0),
            text: read(8),
            hash: u64_at(self.bytes, row + 16),
        })
    }

    /// Every module, in name order.
    pub fn modules(&self) -> impl Iterator<Item = PackModule<'a>> + '_ {
        (0..self.len()).filter_map(|i| self.get(i))
    }

    /// The module named `name` (a binary search: the rows are sorted).
    pub fn module(&self, name: &str) -> Option<PackModule<'a>> {
        let (mut low, mut high) = (0usize, self.len());
        while low < high {
            let mid = (low + high) / 2;
            let module = self.get(mid)?;
            match module.name.as_bytes().cmp(name.as_bytes()) {
                core::cmp::Ordering::Less => low = mid + 1,
                core::cmp::Ordering::Greater => high = mid,
                core::cmp::Ordering::Equal => return Some(module),
            }
        }
        None
    }

    /// The module `name` composed for the variant `defines`, including from this pack.
    pub fn compose(&self, name: &str, defines: &[Define<'_>]) -> Result<Composed, ComposeError> {
        match self.module(name) {
            Some(module) => compose(name, module.text, defines, self),
            None => Err(ComposeError {
                module: name.into(),
                line: 0,
                kind: ComposeErrorKind::MissingInclude(name.into()),
            }),
        }
    }
}

impl Includes for Pack<'_> {
    fn source(&self, name: &str) -> Option<&str> {
        self.module(name).map(|m| m.text)
    }
}
