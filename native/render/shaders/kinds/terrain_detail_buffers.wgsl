// The details' two buffers in a draw: the kind's own, in its group (`terrain_detail_records.wgsl` says what they hold).
// Before the records in the details' `kind/vertex` and `kind/caster_vertex` chunks.

@group(2) @binding(8) var<storage, read> detail_frame: array<u32>;
@group(2) @binding(9) var<storage, read> detail_slots: array<u32>;

