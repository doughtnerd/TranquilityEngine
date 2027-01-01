// The pages a detail's shadow changes in, before any page is given out: a thread an instance. One that moves has the
// pages under it made anew this frame, as every mover has (`INVALIDATE`'s `VSM_DIRTY_MOVER`). One that stands still has
// them drawn again when it stands otherwise than in the frame before: it is new, it began or ceased to move, or the
// place it is thinned from took a step.

@group(0) @binding(5) var<storage, read_write> counters: array<VsmCountersAtomic>;

// `what.x`: a `VSM_DIRTY_*`.
fn visit(m: u32, entry: u32, what: vec3u) {
    let word = atomicLoad(&pageTable[entry].staticPage);
    if (what.x == VSM_DIRTY_MOVER) {
        if ((word & VSM_MOVER) == 0u) {
            atomicOr(&pageTable[entry].staticPage, VSM_MOVER);
        }
        return;
    }
    if ((word & VSM_VALID) != 0u) {
        let old = atomicAnd(&pageTable[entry].staticPage, ~VSM_VALID);
        if ((old & VSM_VALID) != 0u) {
            atomicAdd(&counters[0].invalidated, 1u);
        }
    }
}

fn mark_pages(entry: u32, instance: DetailInstance, share: f32, kind: u32) {
    if (share > 0.0) {
        let over = box_of(entry, instance, share, kind == VSM_DIRTY_MOVER);
        walk(over.low, over.high, vec3u(kind, 0u, 0u));
    }
}

@compute @workgroup_size(64)
fn mark(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
    let e = entry_of(group.x);
    let i = (group.x - work.rows[e].start) * WORKGROUP + lane;
    let flags = work.rows[e].flags;
    if (i >= work.rows[e].count || (flags & DETAIL_READY) == 0u || (flags & DETAIL_MARKS) == 0u) {
        return;
    }
    let instance = detail_instance(work.rows[e].first + i);
    let eye = detail_vec3(DETAIL_FRAME_STILL_EYE);
    let moving = moves(instance, eye, work.rows[e].within);
    if (moving) {
        mark_pages(e, instance, detail_share(instance, detail_vec3(DETAIL_FRAME_EYE)), VSM_DIRTY_MOVER);
    }
    let now = select(detail_share(instance, eye), 0.0, moving);
    let stood = detail_vec3(DETAIL_FRAME_PREV_STILL_EYE);
    let absent = (flags & DETAIL_NEW) != 0u || moves(instance, stood, work.rows[e].stood);
    let before = select(detail_share(instance, stood), 0.0, absent);
    if (now != before) {
        mark_pages(e, instance, now, VSM_DIRTY_STILL);
        mark_pages(e, instance, before, VSM_DIRTY_STILL);
    }
}
