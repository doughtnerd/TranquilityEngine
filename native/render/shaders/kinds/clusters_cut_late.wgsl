// The clusters' late cut (task D8b''): a thread a cluster of the late queue, which holds what the early cut found
// behind the frame before's pyramid and what the late walk reached. Appended to the cut's module
// (`clusters_cut.wgsl`: its bindings and `cut_item`), run with the view's late block, so a cluster kept is counted
// in the view's late bins and put after the early phase's in the visible queue. The twin:
// `render-core/src/clusters/twin.rs`' `cull_late`.
//
// A thread an item of the queue's whole room (`clusters_walk_late.wgsl` says why); a thread past the count returns.

@compute @workgroup_size(64)
fn cut_late(@builtin(global_invocation_id) id: vec3u) {
    if (!is_late()) {
        return;
    }
    let h = view.first_queue + QUEUE_LATE_CLUSTERS;
    if (id.x >= min(atomicLoad(&queues[h].count), queues[h].capacity)) {
        return;
    }
    cut_item(items[queues[h].first + id.x]);
}
