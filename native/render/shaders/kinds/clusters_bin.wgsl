// The clusters' bins (task D8b'): `prefix` gives each bin of the view its first slot of the draw list and its
// indirect arguments, `scatter` puts each cluster to draw into its bin's next slot. The twin:
// `render-core/src/clusters/twin.rs`' `prefix`, `scatter`.
//
// From `clusters/kernels/binning.ts`. A bin's draw there starts at its first slot (`firstInstance`, the
// `indirect-first-instance` feature); the core's device draws every indirect draw from instance 0, so a bin's
// arguments start it at a first *vertex* of its own instead (`first_bin * DRAW_VERTICES`), by which the vertex stage
// knows its bin and reads the bin's first slot from the draw list's header.
//
// Both phases run these two entries (task D8b''): the late phase with the view's late block, whose bins are the
// view's late ones. Its clusters follow the early phase's in the visible queue and in the view's slots, and its
// scatter leaves the early phase's alone (`drawn_before`).

struct Queue {
    count: u32,
    pad0: u32,
    pad1: u32,
    pad2: u32,
    first: u32,
    capacity: u32,
    dropped: u32,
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
@group(0) @binding(4) var<storage, read> queues: array<Queue>;
@group(0) @binding(5) var<storage, read> items: array<Item>;
@group(0) @binding(6) var<storage, read_write> bins: array<Bin>;
// The draw list: a header of `LIST_HEADER_WORDS` words (a bin's first slot each from word 0, which `prefix`
// writes; a bin's geometry flags each from `LIST_FLAGS`, which the frame uploaded and no kernel writes), then the
// slots (an instance and a cluster).
@group(0) @binding(7) var<storage, read_write> list: array<u32>;
@group(0) @binding(8) var<storage, read_write> args: array<u32>;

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

// The clusters of the view the phase before this one put in the visible queue: none for the early phase; for the
// late phase (the view's late block, whose bins are the late ones) the queue's items less the late bins' own.
fn drawn_before() -> u32 {
    if (view.phase != PHASE_LATE) {
        return 0u;
    }
    var own = 0u;
    for (var b = 0u; b < view.bins; b++) {
        own += atomicLoad(&bins[view.first_bin + b].count);
    }
    let h = view.first_queue + QUEUE_VISIBLE;
    return max(min(queues[h].count, queues[h].capacity), own) - own;
}

@compute @workgroup_size(1)
fn prefix() {
    let before = drawn_before();
    var running = view.visible_first + before;
    for (var b = 0u; b < view.bins; b++) {
        let g = view.first_bin + b;
        let n = atomicLoad(&bins[g].count);
        bins[g].start = running;
        bins[g].before = before;
        atomicStore(&bins[g].cursor, 0u);
        list[g] = running;
        let at = g * DRAW_ARGS_WORDS;
        args[at] = DRAW_VERTICES;
        args[at + 1u] = n;
        args[at + 2u] = g * DRAW_VERTICES;
        args[at + 3u] = 0u;
        running += n;
    }
}

@compute @workgroup_size(64)
fn scatter(@builtin(global_invocation_id) id: vec3u) {
    let h = view.first_queue + QUEUE_VISIBLE;
    if (id.x >= min(queues[h].count, queues[h].capacity) || view.bins == 0u) {
        return;
    }
    // the phase before's clusters are in their own bins' slots already
    if (id.x < bins[view.first_bin].before) {
        return;
    }
    let item = items[queues[h].first + id.x];
    let bin = bin_of(item.instance, clusters[item.index].packed);
    if (bin == NONE) {
        return;
    }
    let g = view.first_bin + bin;
    let at = LIST_HEADER_WORDS + (bins[g].start + atomicAdd(&bins[g].cursor, 1u)) * 2u;
    list[at] = item.instance;
    list[at + 1u] = item.index;
}
