//! The worker transport's packet (transport T2; `api-and-models.md` section 3.7, `proof-layouts.md` section 5; task
//! P8): `packet_pack` on the page and `packet_apply` in the worker. The packet itself, and what it does to a core's
//! tables, is the scene's (`render_core::scene::packet`); these are the module's two exports of it.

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
/// packet of another layout version, or one that is not sound, is dropped whole and counted
/// (`Diagnostics.stale_writes`).
pub(crate) fn packet_apply(instance: &mut Instance, packet: &[u8]) {
    packet::apply(&mut instance.core, packet);
}
