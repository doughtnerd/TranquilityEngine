//! `myco-wire` (ADR 0424 spike): the boundary-record mechanism of Myco's wasm cores, defined once.
//!
//! Moved out of `anim-wire` (where it was `record` and `vector`) so a family can live in a crate
//! of its own: `myco-tween` holds the `tween` family and `anim-wire` re-exports it, which needs the
//! mechanism below both. Nothing here changed in the move except `std` → `core` + `alloc`.
//!
//! - [`record`]: fixed-stride, little-endian, versioned rows, declared with [`wire_record!`];
//! - [`vector`]: byte vectors for the round-trip tests;
//! - [`columns`] (R3, R34, R39): struct-of-arrays tables, row tables and lists, declared with
//!   [`wire_columns!`], for whatever has a row count (the render core's hot tables). A record may also
//!   hold arrays and 64-bit scalars;
//! - [`abi`]: a whole boundary's descriptors ([`AbiDesc`]) and the version hash over them;
//! - `gen` (cargo feature `gen`, needs `std`): the TypeScript generator for an [`AbiDesc`].
//!
//! The animation and tween families' TypeScript generator stays with the family table that lists
//! them (`anim-wire`'s `gen`). `no_std` with `alloc` (vectors and [`WireRecord::encode`] allocate;
//! encode and decode into caller buffers never do). No dependencies.

#![no_std]

#[cfg(feature = "gen")]
#[macro_use]
extern crate std;

extern crate alloc;

#[doc(hidden)]
pub extern crate alloc as __alloc;

pub mod abi;
pub mod columns;
#[cfg(feature = "gen")]
pub mod gen;
pub mod record;
pub mod vector;

pub use abi::{AbiDesc, FlagDesc, FlagsDesc};
pub use columns::{Col, ColumnDesc, Heat, TableDesc, TableKind, Writer};

pub use record::{
    opcode, Const, FamilyDesc, RecordDesc, Scalar, Value, WireError, WireRecord, WireScalar,
};
pub use vector::Vector;
