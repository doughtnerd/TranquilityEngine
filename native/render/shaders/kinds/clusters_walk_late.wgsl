// The clusters' late walk (task D8b''): what the early walk found behind the frame before's pyramid, looked at
// again against this frame's, after the geometry pass drew what the early phase kept. Appended to the walk's module
// (`clusters_walk.wgsl`: its bindings, `walk_from`, `count`), run with the view's late block (`VIEW_PHASE` late), so
// every test reads this frame's pyramid and where each instance is now. The twin:
// `render-core/src/clusters/twin.rs`' `walk_late_instance`, `walk_late_node`.
//
// A thread an item of the queue's whole room: the early kernels size the queues in the buffer this module binds
// for writing, which cannot size a dispatch of the same pass, so a thread past the queue's count returns.

// An instance the early walk kept back whole: its box again, then its hierarchy from the root.
@compute @workgroup_size(64)
fn walk_late_instances(@builtin(global_invocation_id) id: vec3u) {
    if (!is_late()) {
        return;
    }
    let h = view.first_queue + QUEUE_LATE_INSTANCES;
    if (id.x >= min(atomicLoad(&queues[h].count), queues[h].capacity)) {
        return;
    }
    let item = items[queues[h].first + id.x];
    let i = item.instance;
    if (i >= arrayLength(&instances)) {
        return;
    }
    let b = Bounds(instances[i].box_min, instances[i].box_max);
    if (tests_occlusion(instances[i].flags) && occluded(b)) {
        return;
    }
    count(COUNTER_VISIBLE_INSTANCES, 1u);
    walk_from(i, item.index);
}

// A node the early walk kept back: its children again (each child's box is tested as the walk reaches it).
@compute @workgroup_size(64)
fn walk_late_nodes(@builtin(global_invocation_id) id: vec3u) {
    if (!is_late()) {
        return;
    }
    let h = view.first_queue + QUEUE_LATE_NODES;
    if (id.x >= min(atomicLoad(&queues[h].count), queues[h].capacity)) {
        return;
    }
    let item = items[queues[h].first + id.x];
    if (item.instance >= arrayLength(&instances)) {
        return;
    }
    walk_from(item.instance, item.index);
}
