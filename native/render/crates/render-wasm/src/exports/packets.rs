//! The worker transport's packet (transport T2; `api-and-models.md` section 3.7, `proof-layouts.md` section 5; task
//! P8): `packet_pack` on the page and `packet_apply` in the worker. The packet itself, and what it does to a core's
//! tables, is the scene's (`render_core::scene::packet`); these are the module's exports of it.
//!
//! **Task B17's file** (seam T3 moved it here from `worker.rs`): the packet merge (a packet that replaces one the
//! worker has not read, `packet_flags::MERGED`, its rows OR-ed in and later values winning) and the two counters it
//! keeps (`Diagnostics.packets_dropped`, `packets_merged`, read by `diagnostics`). The merge needs an export of its
//! own, [`packet_merge`]: the page holds the unread packet and the new one in its own memory, and only it knows
//! whether the worker took the last one. Its body is here; the coordinator adds the `extern "C"` line in `lib.rs`
//! and the line in `render-abi/src/exports.rs`.

use render_core::scene::packet;

use crate::Instance;

/// `packet_pack` (class A0): ends the page's frame (in place of `plan`) and writes its packet into `out`. Returns the
/// packet's length in bytes, 0 when `out` is too small: the page then asks for a full resync on its next frame, with
/// the room `render_core::scene::packet::pack` says a frame needs.
pub(crate) fn packet_pack(instance: &mut Instance, out: &mut [u8]) -> u32 {
    packet::pack(&mut instance.core, out)
}

/// `packet_apply`: writes a packet's rows into this core's tables, between the `frame_begin` the host made with the
/// packet's own records (at `packet::CAPACITIES_AT` and `packet::SETTINGS_AT`) and the `plan` that reads them. A
/// packet of another layout version, of another frame, or one that is not sound, is dropped whole and counted
/// (`Diagnostics.packets_dropped`). A merged packet is applied as any other.
pub(crate) fn packet_apply(instance: &mut Instance, packet: &[u8]) {
    packet::apply(&mut instance.core, packet);
}

/// `packet_merge(older_ptr, older_len, newer_ptr, newer_len, out_ptr, cap) -> u32` (class A0; **an export for the
/// coordinator to add**): on the page, merges `older`, the packet the worker has not taken, and `newer`, the packet
/// `packet_pack` just wrote, into `cap` bytes at `out_ptr`. Returns the merged packet's length (it carries
/// `packet_flags::MERGED`), or 0 when they cannot be merged: then both are counted in `Diagnostics.packets_dropped`,
/// the page sends neither, and its next frame asks for `frame_flags::FULL_RESYNC` (`render_core::scene::packet`
/// says exactly when, and how much room a merged packet needs).
///
/// Each argument is an address and a length in the module's memory, as the boundary gives them. The three spans must
/// not overlap (`out` is written while both are read): a call whose `out` overlaps either is refused as a failed
/// merge. Allocates nothing: the merge's scratch is sized by `frame_begin`.
#[allow(dead_code)] // until the coordinator adds the export line
pub(crate) fn packet_merge(
    instance: &mut Instance,
    (older_ptr, older_len): (u32, u32),
    (newer_ptr, newer_len): (u32, u32),
    (out_ptr, cap): (u32, u32),
) -> u32 {
    let span = |ptr: u32, len: u32| (u64::from(ptr), u64::from(ptr) + u64::from(len));
    let (out_start, out_end) = span(out_ptr, cap);
    let overlaps = |(start, end): (u64, u64)| start < out_end && out_start < end;
    let empty = [older_ptr, older_len, newer_ptr, newer_len, out_ptr, cap].contains(&0);
    if empty || overlaps(span(older_ptr, older_len)) || overlaps(span(newer_ptr, newer_len)) {
        // not a merge the core can make: counted as one that failed
        let mut nothing = [0u8; 0];
        return packet::merge(&mut instance.core, &[], &[], &mut nothing);
    }
    // SAFETY: the boundary's contract (see `crate::bytes`): each span is the module's memory, and `out` overlaps
    // neither of the two read.
    let (older, newer, out) = unsafe {
        (
            core::slice::from_raw_parts(older_ptr as usize as *const u8, older_len as usize),
            core::slice::from_raw_parts(newer_ptr as usize as *const u8, newer_len as usize),
            core::slice::from_raw_parts_mut(out_ptr as usize as *mut u8, cap as usize),
        )
    };
    packet::merge(&mut instance.core, older, newer, out)
}
