// The walk: a thread a pair of the cull's. One of a caster drawn by its clusters goes down the caster's hierarchy, as
// `kinds/clusters_walk.wgsl` does for a view, and queues the clusters of the groups it reaches for `clusters_cut.wgsl`.

struct Queue {
    count: atomic<u32>,
    pad0: u32,
    pad1: u32,
    pad2: u32,
    // A pair for each cluster to cut.
    items: array<VsmPair>,
}

@group(0) @binding(1) var<storage, read_write> lists: array<VsmListAtomic>;
@group(0) @binding(2) var<storage, read> flatPairs: array<VsmPair>;
@group(0) @binding(3) var<storage, read> casters: array<VsmCaster>;
@group(0) @binding(4) var<storage, read> nodes: array<NodeSlot>;
@group(0) @binding(5) var<storage, read> groups: array<Group>;
@group(0) @binding(6) var<storage, read_write> queue: Queue;
// The cut's size. A buffer of its own: the cut is sized by it and reads the queue.
@group(0) @binding(7) var<storage, read_write> cut_size: array<atomic<u32>, 4>;
@group(0) @binding(8) var<storage, read_write> pageTable: array<VsmPageEntryAtomic>;

@compute @workgroup_size(1)
fn begin() {
    atomicStore(&queue.count, 0u);
    atomicStore(&cut_size[0], 0u);
    atomicStore(&cut_size[1], 1u);
    atomicStore(&cut_size[2], 1u);
}

fn push_group(pair: VsmPair, g: u32) {
    let group = groups[g];
    if ((group.flags & GROUP_RESIDENT) == 0u) {
        return;
    }
    let room = arrayLength(&queue.items);
    let at = atomicAdd(&queue.count, group.clusters);
    let fit = select(0u, min(group.clusters, room - at), at < room);
    for (var k = 0u; k < fit; k++) {
        let pool = pair.pool | PAIR_CLUSTERS | ((group.first_cluster + k) << PAIR_CLUSTER_SHIFT);
        queue.items[at + k] = VsmPair(pair.caster, pair.entry, pair.map, pool);
    }
    if (fit < group.clusters) {
        no_room(pair.entry, pair.pool, group.clusters - fit);
    }
    if (fit != 0u) {
        atomicMax(&cut_size[0], (at + fit + WORKGROUP - 1u) / WORKGROUP);
    }
}

@compute @workgroup_size(64)
fn walk(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
    let i = itemOf(id, grid);
    if (i >= min(atomicLoad(&lists[VSM_LIST_PAIRS].count), lists[VSM_LIST_PAIRS].capacity)) {
        return;
    }
    let pair = flatPairs[lists[VSM_LIST_PAIRS].first + i];
    if ((casters[pair.caster].flags & VSM_CASTER_CLUSTERS) == 0u) {
        return;
    }
    let seen = seen_by(pair.map, pair.entry, casters[pair.caster].world);
    var stack: array<u32, 64>;
    var top = 1u;
    stack[0] = casters[pair.caster].geometry;
    while (top > 0u) {
        top--;
        let at = stack[top];
        for (var c = 0u; c < NODE_CHILDREN; c++) {
            let slot = nodes[at * NODE_CHILDREN + c];
            if (slot.child == CHILD_EMPTY || !stands_off(seen, slot.sphere, slot.error) || !over_page(seen, slot.box_min, slot.box_max)) {
                continue;
            }
            if ((slot.child & CHILD_LEAF) != 0u) {
                push_group(pair, slot.child & ~CHILD_LEAF);
            } else if (top < WALK_STACK) {
                stack[top] = slot.child;
                top++;
            } else {
                no_room(pair.entry, pair.pool, 1u);
            }
        }
    }
}
