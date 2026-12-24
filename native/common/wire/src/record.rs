//! The record-definition mechanism, defined once for every family.
//!
//! A **record** is a fixed-stride row of little-endian scalars:
//!
//! | Bytes | Content |
//! |---|---|
//! | 0..2 | opcode (`u16`): the family id in the high byte, the record's kind in the low byte |
//! | 2..4 | the family's version (`u16`) |
//! | 4.. | the fields, in declaration order, each aligned to its own size |
//!
//! A field is a scalar or an array of one scalar (`[f32; 16]`, R34): the array is aligned to its
//! element and takes `lanes × size` bytes. The stride is rounded up to the widest field's alignment
//! and at least 4 (8 with a `u64` or `f64` field), so records pack back to back in a buffer and every
//! field stays aligned. A reader refuses a record whose opcode or version isn't the one it was built
//! for ([`WireError`]); a family bumps its version whenever a record's layout changes.
//!
//! Records are declared with [`wire_record!`](crate::wire_record), which writes the Rust struct, its
//! encoder and decoder, and the [`RecordDesc`] the generator turns into TypeScript.

use alloc::vec::Vec;

/// The bytes of the header every record starts with (opcode, then version).
pub const HEADER_BYTES: u32 = 4;
/// The header's opcode offset.
pub const HEADER_OPCODE: u32 = 0;
/// The header's version offset.
pub const HEADER_VERSION: u32 = 2;
/// Every stride is a multiple of this.
pub const STRIDE_ALIGN: u32 = 4;

/// A field's scalar type. Little-endian on the wire.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scalar {
    U8,
    I8,
    U16,
    I16,
    U32,
    I32,
    F32,
    /// Added for the render core (R34): batch keys, ids.
    U64,
    /// Added for the render core (R34): the frame time and the render origin.
    F64,
}

impl Scalar {
    /// Its size in bytes (also its alignment).
    pub const fn size(self) -> u32 {
        match self {
            Scalar::U8 | Scalar::I8 => 1,
            Scalar::U16 | Scalar::I16 => 2,
            Scalar::U32 | Scalar::I32 | Scalar::F32 => 4,
            Scalar::U64 | Scalar::F64 => 8,
        }
    }

    /// Its name in the generated TypeScript (`DataView` getter suffixes, lower case).
    pub const fn ts_name(self) -> &'static str {
        match self {
            Scalar::U8 => "u8",
            Scalar::I8 => "i8",
            Scalar::U16 => "u16",
            Scalar::I16 => "i16",
            Scalar::U32 => "u32",
            Scalar::I32 => "i32",
            Scalar::F32 => "f32",
            Scalar::U64 => "u64",
            Scalar::F64 => "f64",
        }
    }
}

/// A field value, as vectors carry it. A `u64` is carried as its bits cast to `i64`, and an `f64` narrowed to `f32`:
/// vectors are for the animation and tween families, which have neither; a render record's bytes are the truth.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Value {
    Int(i64),
    Float(f32),
}

/// A Rust type that can be a record field or a table column: a scalar, or an array of one (`[f32; 16]`).
pub trait WireScalar: Copy {
    /// Its wire type (an array's element type).
    const SCALAR: Scalar;
    /// How many scalars it holds: 1, or the array's length.
    const LANES: u32 = 1;
    /// All bits zero.
    const ZERO: Self;
    /// Writes `self` little-endian at `out[at..]`. The caller has checked the length.
    fn put(self, out: &mut [u8], at: usize);
    /// Reads a value little-endian from `bytes[at..]`. The caller has checked the length.
    fn get(bytes: &[u8], at: usize) -> Self;
    /// The value for a vector (an array's first lane).
    fn value(self) -> Value;
    /// Lane `lane`'s value for a vector (`value()` for a scalar).
    #[inline]
    fn lane_value(self, _lane: usize) -> Value {
        self.value()
    }
}

macro_rules! scalar {
    ($ty:ty, $scalar:ident, $n:literal, $value:ident, $as:ty, $zero:expr) => {
        impl WireScalar for $ty {
            const SCALAR: Scalar = Scalar::$scalar;
            const ZERO: Self = $zero;
            #[inline]
            fn put(self, out: &mut [u8], at: usize) {
                out[at..at + $n].copy_from_slice(&self.to_le_bytes());
            }
            #[inline]
            fn get(bytes: &[u8], at: usize) -> Self {
                let mut b = [0u8; $n];
                b.copy_from_slice(&bytes[at..at + $n]);
                <$ty>::from_le_bytes(b)
            }
            fn value(self) -> Value {
                Value::$value(self as $as)
            }
        }
    };
}

scalar!(u8, U8, 1, Int, i64, 0);
scalar!(i8, I8, 1, Int, i64, 0);
scalar!(u16, U16, 2, Int, i64, 0);
scalar!(i16, I16, 2, Int, i64, 0);
scalar!(u32, U32, 4, Int, i64, 0);
scalar!(i32, I32, 4, Int, i64, 0);
scalar!(f32, F32, 4, Float, f32, 0.0);
scalar!(u64, U64, 8, Int, i64, 0);
scalar!(f64, F64, 8, Float, f32, 0.0);

/// An array of scalars (R34): `lanes × size` bytes, aligned to its element.
impl<T: WireScalar, const N: usize> WireScalar for [T; N] {
    const SCALAR: Scalar = T::SCALAR;
    const LANES: u32 = N as u32;
    const ZERO: Self = [T::ZERO; N];
    #[inline]
    fn put(self, out: &mut [u8], at: usize) {
        let size = T::SCALAR.size() as usize;
        let mut i = 0;
        while i < N {
            self[i].put(out, at + i * size);
            i += 1;
        }
    }
    #[inline]
    fn get(bytes: &[u8], at: usize) -> Self {
        let size = T::SCALAR.size() as usize;
        let mut out = [T::ZERO; N];
        let mut i = 0;
        while i < N {
            out[i] = T::get(bytes, at + i * size);
            i += 1;
        }
        out
    }
    fn value(self) -> Value {
        self.lane_value(0)
    }
    fn lane_value(self, lane: usize) -> Value {
        match self.get(lane) {
            Some(v) => v.value(),
            None => Value::Int(0),
        }
    }
}

/// The opcode of record `kind` in family `family_id`.
pub const fn opcode(family_id: u8, kind: u8) -> u16 {
    ((family_id as u16) << 8) | kind as u16
}

/// The offset of field `index` in a record whose fields have `types`: after the header and the
/// fields before it, aligned to its own size.
pub const fn offset(types: &[Scalar], index: usize) -> u32 {
    offset_lanes(types, &[], index)
}

/// The stride of a record whose fields have `types`.
#[inline]
pub const fn stride(types: &[Scalar]) -> u32 {
    stride_lanes(types, &[])
}

/// How many scalars field `index` holds: `lanes[index]`, or 1 when `lanes` is empty (a record with no array field).
#[inline]
const fn lanes_of(lanes: &[u32], index: usize) -> u32 {
    if lanes.is_empty() {
        1
    } else {
        lanes[index]
    }
}

/// [`offset`] for a record with array fields (R34): field `index` is `lanes[index]` scalars of `types[index]`, aligned
/// to one scalar. An empty `lanes` means every field is a single scalar.
pub const fn offset_lanes(types: &[Scalar], lanes: &[u32], index: usize) -> u32 {
    let mut at = HEADER_BYTES;
    let mut i = 0;
    while i < index {
        at = align(at, types[i].size()) + types[i].size() * lanes_of(lanes, i);
        i += 1;
    }
    align(at, types[index].size())
}

/// Every field's [`offset_lanes`], as one constant array: what a record's `encode_into` and `decode` index, so no
/// offset is computed while a record is read or written. `N` is the field count.
pub const fn offsets_lanes<const N: usize>(types: &[Scalar], lanes: &[u32]) -> [u32; N] {
    assert!(types.len() == N);
    let mut out = [0u32; N];
    let mut at = HEADER_BYTES;
    let mut i = 0;
    while i < N {
        out[i] = align(at, types[i].size());
        at = out[i] + types[i].size() * lanes_of(lanes, i);
        i += 1;
    }
    out
}

/// [`stride`] for a record with array fields: the end of the last field, rounded up to the widest field's alignment
/// and at least [`STRIDE_ALIGN`] (so 8 with a `u64` or `f64` field).
pub const fn stride_lanes(types: &[Scalar], lanes: &[u32]) -> u32 {
    let mut at = HEADER_BYTES;
    let mut widest = STRIDE_ALIGN;
    let mut i = 0;
    while i < types.len() {
        at = align(at, types[i].size()) + types[i].size() * lanes_of(lanes, i);
        if types[i].size() > widest {
            widest = types[i].size();
        }
        i += 1;
    }
    align(at, widest)
}

/// What a record stores in [`RecordDesc::lanes`]: nothing when every field is a single scalar (so a record
/// without arrays carries no more descriptor data than before), else the lane counts.
pub const fn compact_lanes(lanes: &'static [u32]) -> &'static [u32] {
    let mut i = 0;
    while i < lanes.len() {
        if lanes[i] != 1 {
            return lanes;
        }
        i += 1;
    }
    &[]
}

#[inline]
const fn align(at: u32, to: u32) -> u32 {
    at.div_ceil(to) * to
}

/// Why a record couldn't be read or written.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WireError {
    /// The buffer is shorter than the record's stride.
    Short { needed: u32, got: usize },
    /// The header names another record.
    Opcode { expected: u16, got: u16 },
    /// The header names another version of the family.
    Version { expected: u16, got: u16 },
}

/// One record's layout, for the generator and for tests.
#[derive(Clone, Copy, Debug)]
pub struct RecordDesc {
    /// The Rust struct's name (`MemoryNeeded`); TypeScript uses it in SCREAMING_SNAKE_CASE.
    pub name: &'static str,
    /// Its doc comment.
    pub doc: &'static str,
    pub opcode: u16,
    /// The family's version, written in every header.
    pub version: u16,
    pub stride: u32,
    /// The fields' names (snake_case; TypeScript uses camelCase), docs and types, in order.
    pub fields: &'static [&'static str],
    pub docs: &'static [&'static str],
    pub types: &'static [Scalar],
    /// Scalars in each field (R34): empty when every field is one scalar, else one count a field.
    pub lanes: &'static [u32],
}

impl RecordDesc {
    /// The offset of field `index`.
    pub const fn offset(&self, index: usize) -> u32 {
        offset_lanes(self.types, self.lanes, index)
    }

    /// How many scalars field `index` holds (1 unless it is an array).
    pub const fn lanes(&self, index: usize) -> u32 {
        lanes_of(self.lanes, index)
    }
}

/// A record declared with [`wire_record!`](crate::wire_record).
pub trait WireRecord: Sized {
    /// Its layout.
    const DESC: RecordDesc;

    /// Writes the record at the start of `out`.
    fn encode_into(&self, out: &mut [u8]) -> Result<(), WireError>;

    /// Reads the record at the start of `bytes`, checking the header.
    fn decode(bytes: &[u8]) -> Result<Self, WireError>;

    /// The fields' values in declaration order (for vectors; allocates).
    fn values(&self) -> Vec<(&'static str, Value)>;

    /// The record's bytes (allocates).
    fn encode(&self) -> Vec<u8> {
        let mut out = alloc::vec![0u8; Self::DESC.stride as usize];
        // The buffer is exactly one stride long, so this can't fail.
        let _ = self.encode_into(&mut out);
        out
    }
}

/// Checks a record's header and length before reading it.
///
/// `#[inline]` (ADR 0424 spike): called from every record's decoder in other crates; outlined, it
/// takes `&DESC`, which keeps every record's descriptor (names and field docs, ~25 KB) in the module.
#[inline]
pub fn check_header(desc: &RecordDesc, bytes: &[u8]) -> Result<(), WireError> {
    if bytes.len() < desc.stride as usize {
        return Err(WireError::Short {
            needed: desc.stride,
            got: bytes.len(),
        });
    }
    let opcode = u16::get(bytes, HEADER_OPCODE as usize);
    if opcode != desc.opcode {
        return Err(WireError::Opcode {
            expected: desc.opcode,
            got: opcode,
        });
    }
    let version = u16::get(bytes, HEADER_VERSION as usize);
    if version != desc.version {
        return Err(WireError::Version {
            expected: desc.version,
            got: version,
        });
    }
    Ok(())
}

/// Writes a record's header after checking the buffer's length. `#[inline]`, as [`check_header`].
#[inline]
pub fn put_header(desc: &RecordDesc, out: &mut [u8]) -> Result<(), WireError> {
    if out.len() < desc.stride as usize {
        return Err(WireError::Short {
            needed: desc.stride,
            got: out.len(),
        });
    }
    out[..desc.stride as usize].fill(0);
    desc.opcode.put(out, HEADER_OPCODE as usize);
    desc.version.put(out, HEADER_VERSION as usize);
    Ok(())
}

/// Declares a wire record: a struct of scalar fields (or arrays of one scalar, R34), its [`WireRecord`]
/// implementation and its layout.
///
/// ```
/// use myco_wire::wire_record;
/// const ID: u8 = 0x7f;
/// const VERSION: u16 = 1;
/// wire_record! {
///     /// An example.
///     pub struct Example: family(ID, VERSION), kind(1) {
///         /// A count.
///         count: u32,
///         /// A weight.
///         weight: f32,
///     }
/// }
/// assert_eq!(<Example as myco_wire::WireRecord>::DESC.stride, 12);
/// ```
///
/// A field may be an array, which has no `Default` derive past 32 elements, so `Default` is written by hand
/// (all zero):
///
/// ```
/// use myco_wire::{wire_record, WireRecord};
/// wire_record! {
///     /// With arrays and a 64-bit field.
///     pub struct Wide: family(0x7e, 1), kind(1) {
///         /// A matrix.
///         matrix: [f32; 16],
///         /// A time.
///         time: f64,
///     }
/// }
/// // header 4, the matrix at 4..68, the time at 72..80, stride 80 (a multiple of 8).
/// assert_eq!(Wide::DESC.offset(0), 4);
/// assert_eq!(Wide::DESC.offset(1), 72);
/// assert_eq!(Wide::STRIDE, 80);
/// assert_eq!(Wide::default().matrix, [0.0; 16]);
/// ```
#[macro_export]
macro_rules! wire_record {
    (
        $(#[doc = $doc:literal])*
        $vis:vis struct $name:ident : family($fid:expr, $fver:expr), kind($kind:expr) {
            $( $(#[doc = $fdoc:literal])* $field:ident : $ty:ty ),* $(,)?
        }
    ) => {
        $(#[doc = $doc])*
        #[derive(Clone, Copy, Debug, PartialEq)]
        $vis struct $name {
            $( $(#[doc = $fdoc])* pub $field: $ty, )*
        }

        impl ::core::default::Default for $name {
            /// All fields zero.
            fn default() -> Self {
                Self { $($field: <$ty as $crate::WireScalar>::ZERO),* }
            }
        }

        impl $name {
            const TYPES: &'static [$crate::Scalar] = &[$(<$ty as $crate::WireScalar>::SCALAR),*];
            const LANES: &'static [u32] = $crate::record::compact_lanes(&[$(<$ty as $crate::WireScalar>::LANES),*]);
            /// Each field's byte offset: a constant, so reading and writing a record computes none.
            const OFFSETS: [u32; Self::TYPES.len()] = $crate::record::offsets_lanes(Self::TYPES, Self::LANES);
            /// The record's opcode.
            pub const OPCODE: u16 = $crate::opcode($fid, $kind);
            /// The record's stride in bytes.
            pub const STRIDE: u32 = $crate::record::stride_lanes(Self::TYPES, Self::LANES);
        }

        impl $crate::WireRecord for $name {
            const DESC: $crate::RecordDesc = $crate::RecordDesc {
                name: stringify!($name),
                doc: concat!($($doc, "\n"),*),
                opcode: $crate::opcode($fid, $kind),
                version: $fver,
                stride: $crate::record::stride_lanes(Self::TYPES, Self::LANES),
                fields: &[$(stringify!($field)),*],
                docs: &[$(concat!($($fdoc, "\n"),*)),*],
                types: Self::TYPES,
                lanes: Self::LANES,
            };

            #[allow(unused_assignments, unused_mut, unused_variables)]
            fn encode_into(&self, out: &mut [u8]) -> ::core::result::Result<(), $crate::WireError> {
                $crate::record::put_header(&Self::DESC, out)?;
                let mut i = 0usize;
                $(
                    $crate::WireScalar::put(self.$field, out, Self::OFFSETS[i] as usize);
                    i += 1;
                )*
                Ok(())
            }

            #[allow(unused_assignments, unused_mut, unused_variables)]
            fn decode(bytes: &[u8]) -> ::core::result::Result<Self, $crate::WireError> {
                $crate::record::check_header(&Self::DESC, bytes)?;
                let mut i = 0usize;
                $(
                    let $field = <$ty as $crate::WireScalar>::get(bytes, Self::OFFSETS[i] as usize);
                    i += 1;
                )*
                Ok(Self { $($field),* })
            }

            #[allow(unused_mut)]
            fn values(&self) -> $crate::__alloc::vec::Vec<(&'static str, $crate::Value)> {
                let mut out = $crate::__alloc::vec::Vec::new();
                $(
                    for lane in 0..<$ty as $crate::WireScalar>::LANES as usize {
                        out.push((stringify!($field), $crate::WireScalar::lane_value(self.$field, lane)));
                    }
                )*
                out
            }
        }
    };
}

/// A named constant of a family (a status code, an enum value), emitted into its TypeScript.
#[derive(Clone, Copy, Debug)]
pub struct Const {
    /// SCREAMING_SNAKE_CASE, unique within its family.
    pub name: &'static str,
    pub value: u32,
    pub doc: &'static str,
}

/// One wire family: its records, constants and test vectors. Every family module defines one
/// `FAMILY`, listed once in its core's family table (`anim_wire::FAMILIES`).
#[derive(Clone, Copy, Debug)]
pub struct FamilyDesc {
    /// The family's name: its module, its TypeScript file (`wire/<name>.ts`) and its vector file.
    pub name: &'static str,
    /// The high byte of its records' opcodes. Unique; never reused.
    pub id: u8,
    /// Written in every record's header. Bump it when any record's layout changes.
    pub version: u16,
    /// One paragraph for the generated file's header.
    pub doc: &'static str,
    pub records: &'static [RecordDesc],
    pub consts: &'static [Const],
    /// The family's byte vectors (the round-trip tests' cases).
    pub vectors: fn() -> Vec<crate::Vector>,
}
