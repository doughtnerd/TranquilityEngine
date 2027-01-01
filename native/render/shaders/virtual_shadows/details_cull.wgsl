// The details' pairs: a thread an instance, a pair for each page it is drawn into. One that moves is drawn into the
// pages made anew this frame, one that stands still into the kept pages that are being drawn. It runs after every other
// caster's cull, so where the frame has no room for all its pairs it is the details' that are left out.
//
// A pair's second word holds the instance's slot over the pool's bit (`kinds/terrain_detail_caster.wgsl`, PAGED).

@group(0) @binding(5) var<storage, read_write> lists: array<VsmListAtomic>;
@group(0) @binding(6) var<storage, read_write> flatPairs: array<VsmPair>;
@group(0) @binding(7) var<storage, read_write> bins: array<VsmBinAtomic>;

// `what`: the pool, the caster's row, the instance's slot.
fn visit(m: u32, entry: u32, what: vec3u) {
    if (what.x == VSM_POOL_COMPOSITE) {
        if (pageTable[entry].composite == VSM_NO_PAGE) {
            return;
        }
    } else if ((atomicLoad(&pageTable[entry].staticPage) & VSM_RENDERED) == 0u) {
        return;
    }
    let at = atomicAdd(&lists[VSM_LIST_PAIRS].count, 1u);
    if (at >= lists[VSM_LIST_PAIRS].capacity) {
        // it is counted, and a kept page that lacks it is not read (as `CULL`'s `vsmNoRoom`)
        atomicAdd(&lists[VSM_LIST_PAIRS].dropped, 1u);
        if (what.x == VSM_POOL_STATIC) {
            atomicAnd(&pageTable[entry].staticPage, vsmUnfilled(VSM_NONE));
        }
        return;
    }
    flatPairs[lists[VSM_LIST_PAIRS].first + at] = VsmPair(what.y, entry, m, what.x | (what.z << 1u));
    atomicAdd(&bins[what.y - work.base].count, 1u);
}

@compute @workgroup_size(64)
fn cull(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
    let e = entry_of(group.x);
    let i = (group.x - work.rows[e].start) * WORKGROUP + lane;
    if (i >= work.rows[e].count || (work.rows[e].flags & DETAIL_READY) == 0u) {
        return;
    }
    let slot = work.rows[e].first + i;
    let instance = detail_instance(slot);
    let still = detail_vec3(DETAIL_FRAME_STILL_EYE);
    let moving = moves(instance, still, work.rows[e].within);
    let pool = select(VSM_POOL_STATIC, VSM_POOL_COMPOSITE, moving);
    if (atomicLoad(&lists[select(VSM_LIST_RENDER, VSM_LIST_COMPOSE, moving)].count) == 0u) {
        return;
    }
    let share = detail_share(instance, select(still, detail_vec3(DETAIL_FRAME_EYE), moving));
    let caster = select(work.rows[e].still, work.rows[e].moving, moving);
    if (share <= 0.0 || caster == DETAIL_NONE) {
        return;
    }
    let over = box_of(e, instance, share, moving);
    walk(over.low, over.high, vec3u(pool, caster, slot));
}
