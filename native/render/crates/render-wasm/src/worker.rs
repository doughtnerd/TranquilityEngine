//! The worker transport T2 (`api-and-models.md` section 3.7, `proof-layouts.md` section 5): the page packs the rows
//! written this frame (the log, the masks, the changed columns) into one packet, and the core in the worker applies
//! it to its own tables. Generated from the column descriptors, so a table's packet follows its layout.
//!
//! **Stub (proof task P1).** Task P8 fills this file. The signatures below are what `lib.rs` calls; they stay as
//! they are.

use crate::Instance;

/// `packet_pack` (class A0): writes this frame's packet into `out`. Returns the bytes written, 0 when `out` is too
/// small or nothing is packed.
pub(crate) fn packet_pack(_instance: &mut Instance, _out: &mut [u8]) -> u32 {
    0
}

/// `packet_apply` (class A1): writes `packet`'s rows into the tables. A packet of another layout version is dropped
/// and counted.
pub(crate) fn packet_apply(_instance: &mut Instance, _packet: &[u8]) {}
