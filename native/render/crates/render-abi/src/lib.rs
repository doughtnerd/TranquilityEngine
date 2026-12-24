//! The render core's boundary layout (ADR 0827; `docs/design/0827-render-core/api-and-models.md` section 4.1, with the
//! proof's tables and records in `proof-layouts.md`): every table and record the TypeScript side and the core share,
//! declared once with `myco-wire` (`wire_columns!` for the hot tables, `wire_record!` for rows), and the version hash
//! both sides compare at start (section 4.3).
//!
//! **Skeleton (proof task P1).** Task P2 owns this crate's contents: it declares the tables in [`tables`], the
//! records, the generator binary and the real [`ABI_VERSION`]. What is here now is what the other crates of the
//! workspace already name: the family id, the placeholder version and the status codes of the exports.
//!
//! The most stable crate of the workspace: it depends on nothing but `myco-wire` (architecture.md section 1).

#![no_std]

pub mod status;
pub mod tables;

pub use status::Status;

/// The render family's id: the high byte of its records' opcodes (`myco-wire`'s rule: unique, never reused; the
/// animation and tween families hold 1 to 10).
pub const RENDER: u8 = 32;

/// The render family's version, written in every record's header.
pub const RENDER_VERSION: u16 = 1;

/// What `abi_version()` returns and the generated TypeScript compares before any other call (section 4.3).
/// A placeholder until P2: then it is the FNV-1a hash of every descriptor of the family, so a layout change cannot
/// keep the old number.
pub const ABI_VERSION: u32 = 0;
