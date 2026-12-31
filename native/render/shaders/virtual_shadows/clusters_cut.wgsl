// The cut: a thread a queued cluster. One the page draws is a pair of the frame's like any other, in its caster's bin.
// The groups it marks drawn and wanted are the frame's marks (`kinds/clusters_cut.wgsl`), so what a page alone needs is
// asked for.

struct Queue {
    count: u32,
    pad0: u32,
    pad1: u32,
    pad2: u32,
    items: array<VsmPair>,
}

@group(0) @binding(1) var<storage, read_write> lists: array<VsmListAtomic>;
@group(0) @binding(2) var<storage, read_write> flatPairs: array<VsmPair>;
@group(0) @binding(3) var<storage, read> casters: array<VsmCaster>;
@group(0) @binding(4) var<storage, read> clusters: array<Cluster>;
@group(0) @binding(5) var<storage, read> queue: Queue;
@group(0) @binding(6) var<storage, read_write> bins: array<VsmBinAtomic>;
@group(0) @binding(7) var<storage, read_write> counted: array<atomic<u32>>;
@group(0) @binding(8) var<storage, read_write> pageTable: array<VsmPageEntryAtomic>;

fn mark(group: u32, which: u32) {
    atomicOr(&counted[COUNTED_MARKS + (group >> 5u) * MARKS_PER_32 + which], 1u << (group & 31u));
}

@compute @workgroup_size(64)
fn cut(@builtin(global_invocation_id) id: vec3u) {
    if (id.x >= min(queue.count, arrayLength(&queue.items))) {
        return;
    }
    let pair = queue.items[id.x];
    let cluster = clusters[pair.pool >> PAIR_CLUSTER_SHIFT];
    // a caster is one surface of its model
    if (((cluster.packed >> SURFACE_SHIFT) & SURFACE_MASK) != casters[pair.caster].material) {
        return;
    }
    let seen = seen_by(pair.map, pair.entry, casters[pair.caster].world);
    let finer = (cluster.packed & FINER_RESIDENT) != 0u;
    let off = cluster.refined != NONE && stands_off(seen, cluster.sphere, cluster.error);
    if ((finer && off) || !over_page(seen, cluster.box_min, cluster.box_max)) {
        return;
    }
    let at = atomicAdd(&lists[VSM_LIST_PAIRS].count, 1u);
    if (at >= lists[VSM_LIST_PAIRS].capacity) {
        no_room(pair.entry, pair.pool, 1u);
        return;
    }
    flatPairs[lists[VSM_LIST_PAIRS].first + at] = pair;
    atomicAdd(&bins[casters[pair.caster].bin].count, 1u);
    mark(cluster.group, MARK_DRAWN);
    if (off) {
        mark(cluster.refined, MARK_WANTED);
        if ((pair.pool & 1u) == VSM_POOL_STATIC) {
            atomicOr(&pageTable[pair.entry].staticPage, VSM_COARSE);
        }
    }
}
