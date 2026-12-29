// The clusters' cut (task D8b'): a thread a cluster of the queue the walk filled (`cut`). A cluster is drawn when
// its own error cannot be seen or nothing finer is in the pool, it reaches inside the planes and it is not behind
// the pyramid; a cluster drawn counts in its bin, marks its group drawn, and asks for the group that refines it when
// its error can be seen. The twin: `render-core/src/clusters/twin.rs`' `cut`, `bin_of`, `wants_finer`.
//
// From `clusters/kernels/clusters.ts` and the count of `kernels/binning.ts`, which is done here as a cluster is
// kept (one pass over the clusters less).

struct Queue {
    count: atomic<u32>,
    pad0: u32,
    pad1: u32,
    pad2: u32,
    first: u32,
    capacity: u32,
    dropped: atomic<u32>,
    pad3: u32,
}

struct Bin {
    count: atomic<u32>,
    start: u32,
    cursor: atomic<u32>,
    before: u32,
}

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> instances: array<ClusterInstance>;
@group(0) @binding(2) var<storage, read> clusters: array<Cluster>;
@group(0) @binding(3) var<storage, read> bin_map: array<u32>;
@group(0) @binding(4) var<storage, read_write> queues: array<Queue>;
@group(0) @binding(5) var<storage, read_write> items: array<Item>;
@group(0) @binding(6) var<storage, read_write> bins: array<Bin>;
// What the cut counts, in one buffer (`COUNTED_*`): the views' counters, then the scatter's sizes (a record a
// view), then the streaming marks. Three arrays of atomic words the cut alone writes past the counters, so they
// take one of the stage's eight storage buffers (`graph::spec::STAGE_STORAGE_MOST`), not three.
@group(0) @binding(7) var<storage, read_write> counted: array<atomic<u32>>;
// The depth pyramid (`passes/kinds/pyramid.rs`): the frame before's for the early phase, this frame's for the late.
@group(0) @binding(8) var<storage, read> pyramid: array<f32>;
@group(0) @binding(9) var<uniform> late_state: LateState;

fn count(which: u32, n: u32) {
    atomicAdd(&counted[view.index * COUNTERS_WORDS + which], n);
}

fn reserve(q: u32, n: u32) -> vec2u {
    let h = view.first_queue + q;
    let at = atomicAdd(&queues[h].count, n);
    let room = queues[h].capacity;
    let fit = select(0u, min(n, room - at), at < room);
    if (fit < n) {
        atomicAdd(&queues[h].dropped, n - fit);
    }
    return vec2u(queues[h].first + at, fit);
}

fn mark(group: u32, which: u32) {
    atomicOr(&counted[COUNTED_MARKS + (group >> 5u) * MARKS_PER_32 + which], 1u << (group & 31u));
}

fn bin_of(instance: u32, packed: u32) -> u32 {
    let surface = (packed >> SURFACE_SHIFT) & SURFACE_MASK;
    let entry = (instances[instance].first_bin + surface) * BIN_MAP_WORDS + view.bin_set;
    if (entry >= arrayLength(&bin_map)) {
        return NONE;
    }
    let bin = bin_map[entry];
    if (bin < view.bins) {
        return bin;
    }
    return NONE;
}

fn wants_finer(packed: u32, refined: u32, fine_enough: bool) -> bool {
    return refined != NONE && (packed & FINER_RESIDENT) == 0u && !fine_enough;
}

// One queued cluster: the early phase's from the queue the walk filled, the late phase's from the queue of what
// the early phase found behind the pyramid (`clusters_cut_late.wgsl`).
fn cut_item(item: Item) {
    count(COUNTER_TESTED_CLUSTERS, 1u);
    let late = is_late();
    let instance = item.instance;
    let cluster = clusters[item.index];
    let finer = (cluster.packed & FINER_RESIDENT) != 0u;
    var fine_enough = true;
    if (finer || cluster.refined != NONE) {
        fine_enough = imperceptible(instance, cluster.sphere, cluster.error);
    }
    if (finer && !fine_enough) {
        return;
    }
    if (!in_planes(to_world(instances[instance].world, cluster.box_min, cluster.box_max))) {
        return;
    }
    if (tests_occlusion(instances[instance].flags) && occluded(to_world(seen_world(instance), cluster.box_min, cluster.box_max))) {
        if (!late) {
            let deferred = reserve(QUEUE_LATE_CLUSTERS, 1u);
            if (deferred.y == 0u) {
                count(COUNTER_DROPPED_LATE_CLUSTERS, 1u);
                return;
            }
            items[deferred.x] = item;
        }
        return;
    }
    let bin = bin_of(instance, cluster.packed);
    if (bin == NONE) {
        return;
    }
    let room = reserve(QUEUE_VISIBLE, 1u);
    if (room.y == 0u) {
        count(select(COUNTER_DROPPED_VISIBLE, COUNTER_LATE_DROPPED_VISIBLE, late), 1u);
        return;
    }
    items[room.x] = item;
    atomicAdd(&bins[view.first_bin + bin].count, 1u);
    let end = room.x - queues[view.first_queue + QUEUE_VISIBLE].first + 1u;
    atomicMax(&counted[COUNTED_SIZES + view.index * DISPATCH_WORDS], (end + WORKGROUP - 1u) / WORKGROUP);
    mark(cluster.group, MARK_DRAWN);
    if (wants_finer(cluster.packed, cluster.refined, fine_enough)) {
        mark(cluster.refined, MARK_WANTED);
        count(COUNTER_WANTED, 1u);
    }
    count(COUNTER_VISIBLE_CLUSTERS, 1u);
    count(COUNTER_TRIANGLES, cluster.packed & TRIANGLES_MASK);
}

@compute @workgroup_size(64)
fn cut(@builtin(global_invocation_id) id: vec3u) {
    let h = view.first_queue + QUEUE_CLUSTERS;
    if (id.x >= min(atomicLoad(&queues[h].count), queues[h].capacity)) {
        return;
    }
    cut_item(items[queues[h].first + id.x]);
}
