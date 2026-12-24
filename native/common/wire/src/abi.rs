//! A whole boundary: every record, table, constant and flag set of one family list, and the version hash over
//! them (`api-and-models.md` section 4.1 "Version").
//!
//! The hash is a 32-bit FNV-1a over the descriptors in declaration order: names, scalar types, lane counts,
//! alignments, strides, a table's kind (row table or list), dirty groups, heat, writers, opcodes, versions,
//! constants and flag bits. It is a `const fn`,
//! so a crate holds it as a constant and the host compares it with the one the generated TypeScript holds before any
//! other call. **Doc comments and the loops a column lists are not in it**: they cannot change what a byte means. A
//! layout change cannot keep the old number, and no hand-bumped number exists to forget.

use crate::columns::TableDesc;
use crate::record::{Const, RecordDesc};

/// One bit of a [`FlagsDesc`].
#[derive(Clone, Copy, Debug)]
pub struct FlagDesc {
    /// SCREAMING_SNAKE_CASE, unique within its set.
    pub name: &'static str,
    /// The bit's index: its mask is `1 << bit`.
    pub bit: u32,
    pub doc: &'static str,
}

/// A set of flag bits (a `flags` field's bits), emitted as a constant object by the generator.
#[derive(Clone, Copy, Debug)]
pub struct FlagsDesc {
    /// The module's name (`frame_flags`); TypeScript uses it in SCREAMING_SNAKE_CASE.
    pub name: &'static str,
    pub doc: &'static str,
    pub bits: &'static [FlagDesc],
}

/// Everything the TypeScript generator and the version hash take: one family's records, tables, constants and flags.
#[derive(Clone, Copy, Debug)]
pub struct AbiDesc {
    /// The family's name (`render`).
    pub name: &'static str,
    /// The high byte of its records' opcodes.
    pub id: u8,
    /// Written in every record's header.
    pub version: u16,
    /// One paragraph for the generated file's header.
    pub doc: &'static str,
    pub records: &'static [RecordDesc],
    pub tables: &'static [TableDesc],
    pub consts: &'static [Const],
    pub flags: &'static [FlagsDesc],
}

const FNV_OFFSET: u32 = 0x811c_9dc5;
const FNV_PRIME: u32 = 0x0100_0193;

const fn byte(hash: u32, b: u8) -> u32 {
    (hash ^ b as u32).wrapping_mul(FNV_PRIME)
}

const fn int(mut hash: u32, value: u32) -> u32 {
    let mut i = 0;
    while i < 4 {
        hash = byte(hash, (value >> (8 * i)) as u8);
        i += 1;
    }
    hash
}

/// A string and a terminator, so `"ab" "c"` and `"a" "bc"` differ.
const fn text(mut hash: u32, s: &str) -> u32 {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        hash = byte(hash, bytes[i]);
        i += 1;
    }
    byte(hash, 0xff)
}

const fn record(mut hash: u32, r: &RecordDesc) -> u32 {
    hash = text(hash, r.name);
    hash = int(hash, r.opcode as u32);
    hash = int(hash, r.version as u32);
    hash = int(hash, r.stride);
    let mut i = 0;
    while i < r.fields.len() {
        hash = text(hash, r.fields[i]);
        hash = int(hash, r.types[i] as u32);
        hash = int(hash, r.lanes(i));
        hash = int(hash, r.offset(i));
        i += 1;
    }
    hash
}

const fn table(mut hash: u32, t: &TableDesc) -> u32 {
    hash = text(hash, t.name);
    hash = int(hash, t.family as u32);
    hash = int(hash, t.version as u32);
    hash = int(hash, t.id);
    hash = int(hash, t.kind as u32);
    hash = int(hash, t.rows as u32);
    hash = int(hash, t.align);
    let mut i = 0;
    while i < t.groups.len() {
        hash = text(hash, t.groups[i]);
        i += 1;
    }
    i = 0;
    while i < t.columns.len() {
        let c = &t.columns[i];
        hash = text(hash, c.name);
        hash = int(hash, c.scalar as u32);
        hash = int(hash, c.lanes);
        hash = int(hash, c.align);
        hash = int(hash, c.writer as u32);
        hash = int(hash, c.heat as u32);
        hash = match c.group {
            Some(g) => text(byte(hash, 1), g),
            None => byte(hash, 0),
        };
        i += 1;
    }
    hash
}

impl AbiDesc {
    /// `ABI_VERSION`: the FNV-1a hash of every descriptor, in declaration order (records, tables, constants, flags).
    pub const fn version_hash(&self) -> u32 {
        let mut hash = FNV_OFFSET;
        hash = text(hash, self.name);
        hash = int(hash, self.id as u32);
        hash = int(hash, self.version as u32);
        let mut i = 0;
        while i < self.records.len() {
            hash = record(hash, &self.records[i]);
            i += 1;
        }
        i = 0;
        while i < self.tables.len() {
            hash = table(hash, &self.tables[i]);
            i += 1;
        }
        i = 0;
        while i < self.consts.len() {
            hash = text(hash, self.consts[i].name);
            hash = int(hash, self.consts[i].value);
            i += 1;
        }
        i = 0;
        while i < self.flags.len() {
            hash = text(hash, self.flags[i].name);
            let mut j = 0;
            while j < self.flags[i].bits.len() {
                hash = text(hash, self.flags[i].bits[j].name);
                hash = int(hash, self.flags[i].bits[j].bit);
                j += 1;
            }
            i += 1;
        }
        hash
    }
}

/// Declares a module of flag bits, each a constant of the flags field's type, and the module's [`FlagsDesc`]
/// (`DESC`) for the generator and the version hash.
///
/// ```
/// myco_wire::wire_flags! {
///     /// Bits of a field.
///     pub mod example_flags: u32 {
///         /// The first.
///         FIRST = 0;
///         /// The third.
///         THIRD = 2;
///     }
/// }
/// assert_eq!(example_flags::THIRD, 4);
/// assert_eq!(example_flags::DESC.bits.len(), 2);
/// ```
#[macro_export]
macro_rules! wire_flags {
    (
        $(#[doc = $doc:literal])*
        $vis:vis mod $name:ident : $ty:ident {
            $( $(#[doc = $fdoc:literal])* $flag:ident = $bit:literal; )*
        }
    ) => {
        $(#[doc = $doc])*
        $vis mod $name {
            $(
                $(#[doc = $fdoc])*
                pub const $flag: $ty = 1 << $bit;
            )*

            /// The bits' layout.
            pub const DESC: $crate::FlagsDesc = $crate::FlagsDesc {
                name: stringify!($name),
                doc: concat!($($doc, "\n"),*),
                bits: &[
                    $( $crate::FlagDesc { name: stringify!($flag), bit: $bit, doc: concat!($($fdoc, "\n"),*) }, )*
                ],
            };
        }
    };
}
