// The clusters' walk (task D8b'): a thread an instance tests the instance (`walk`) and then walks its hierarchy on
// a stack of its own (`walk_from`), pushing the clusters of the groups it reaches for the cut. The twin:
// `render-core/src/clusters/twin.rs`' `walk`, `walk_from`, `push_group`.
//
// The tests are the TypeScript's instance and hierarchy kernels' (`clusters/kernels/instances.ts`, `bvh.ts`). The
// hierarchy is not walked a level a dispatch as there: a pass spec's steps share one bind group, and a buffer a
// group binds for writing cannot size a dispatch of the same pass, so a level's dispatch could not be sized by
// the level before it. One dispatch walks every level; the cut's size is raised as clusters are pushed.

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

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> instances: array<ClusterInstance>;
@group(0) @binding(2) var<storage, read> nodes: array<NodeSlot>;
@group(0) @binding(3) var<storage, read> groups: array<Group>;
@group(0) @binding(4) var<storage, read_write> queues: array<Queue>;
@group(0) @binding(5) var<storage, read_write> items: array<Item>;
// What the kernels count (`COUNTED_*`): the walk writes the views' counters, its first words.
@group(0) @binding(6) var<storage, read_write> counted: array<atomic<u32>>;
// The cut's sizes: a record a view. A buffer of their own: the cut is sized from it, and binds `counted` to write.
@group(0) @binding(7) var<storage, read_write> cut_sizes: array<atomic<u32>>;
// The depth pyramid (`passes/kinds/pyramid.rs`): the frame before's for the early phase, this frame's for the late.
@group(0) @binding(8) var<storage, read> pyramid: array<f32>;
@group(0) @binding(9) var<uniform> late_state: LateState;
// Eight storage buffers: every device's most a stage (`graph::spec::STAGE_STORAGE_MOST`). A model's root is in
// its instances' records, so no table of models is bound.

fn count(which: u32, n: u32) {
    atomicAdd(&counted[view.index * COUNTERS_WORDS + which], n);
}

// Room for `n` items in the view's queue `q`: where they go, and how many fit.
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

fn push_item(q: u32, instance: u32, index: u32) -> bool {
    let room = reserve(q, 1u);
    if (room.y == 0u) {
        return false;
    }
    items[room.x] = Item(instance, index);
    return true;
}

fn push_group(q: u32, instance: u32, g: u32) {
    let group = groups[g];
    if ((group.flags & GROUP_RESIDENT) == 0u) {
        return;
    }
    let room = reserve(q, group.clusters);
    for (var k = 0u; k < room.y; k++) {
        items[room.x + k] = Item(instance, group.first_cluster + k);
    }
    if (room.y < group.clusters) {
        // by cause and phase: the walk's own queue, what the early phase keeps back, what the late walk finds
        var which = COUNTER_DROPPED_CLUSTERS;
        if (q == QUEUE_LATE_CLUSTERS) {
            which = select(COUNTER_DROPPED_LATE_CLUSTERS, COUNTER_LATE_DROPPED_CLUSTERS, is_late());
        }
        count(which, group.clusters - room.y);
    }
    if (q == QUEUE_CLUSTERS && room.y > 0u) {
        let end = room.x - queues[view.first_queue + q].first + room.y;
        atomicMax(&cut_sizes[view.index * DISPATCH_WORDS], (end + WORKGROUP - 1u) / WORKGROUP);
    }
}

fn walk_from(i: u32, node: u32) {
    let late = is_late();
    let world = instances[i].world;
    let occlusion = tests_occlusion(instances[i].flags);
    var stack: array<u32, 64>;
    var top = 1u;
    stack[0] = node;
    while (top > 0u) {
        top--;
        let at = stack[top];
        for (var c = 0u; c < NODE_CHILDREN; c++) {
            let slot = nodes[at * NODE_CHILDREN + c];
            let child = slot.child;
            if (child == CHILD_EMPTY) {
                continue;
            }
            if (imperceptible(i, slot.sphere, slot.error)) {
                continue;
            }
            if (!in_planes(to_world(world, slot.box_min, slot.box_max))) {
                continue;
            }
            let leaf = (child & CHILD_LEAF) != 0u;
            if (occlusion && occluded(to_world(seen_world(i), slot.box_min, slot.box_max))) {
                if (late) {
                    continue;
                }
                if (leaf) {
                    push_group(QUEUE_LATE_CLUSTERS, i, child & ~CHILD_LEAF);
                } else if (!push_item(QUEUE_LATE_NODES, i, child)) {
                    count(COUNTER_DROPPED_LATE_NODES, 1u);
                }
                continue;
            }
            if (leaf) {
                push_group(select(QUEUE_CLUSTERS, QUEUE_LATE_CLUSTERS, late), i, child & ~CHILD_LEAF);
            } else if (top < WALK_STACK) {
                stack[top] = child;
                top++;
            } else {
                count(select(COUNTER_DROPPED_NODES, COUNTER_LATE_DROPPED_NODES, late), 1u);
            }
        }
    }
}

fn still(i: u32) -> bool {
    let a = instances[i].world;
    let b = instances[i].previous;
    return all(a[0] == b[0]) && all(a[1] == b[1]) && all(a[2] == b[2]) && all(a[3] == b[3]);
}

// Whether the view takes an instance with these flags and this caster texel: every one in a camera's view, and in a
// shadow view one that casts there.
fn takes(flags: u32, caster_texel: f32) -> bool {
    if (view.bin_set != BIN_SET_SHADOW) {
        return true;
    }
    if ((flags & INSTANCE_CASTS) == 0u) {
        return false;
    }
    // a map's still view and its moving view split the casters as its passes split the plain ones: a local light's by
    // the local maps' mover rule, a cascade's by its own
    let moving = (flags & select(INSTANCE_MOVING, INSTANCE_LOCAL_MOVING, (view.flags & VIEW_LOCAL) != 0u)) != 0u;
    if ((view.casters == CASTERS_STILL && moving) || (view.casters == CASTERS_MOVING && !moving)) {
        return false;
    }
    // an HLOD proxy casts into the cascades whose texel is at least its own
    return !(view.texel > 0.0 && view.texel < caster_texel);
}

@compute @workgroup_size(64)
fn walk(@builtin(global_invocation_id) id: vec3u) {
    let i = id.x;
    if (i >= view.instances || i >= arrayLength(&instances)) {
        return;
    }
    let late = is_late();
    let flags = instances[i].flags;
    if ((flags & INSTANCE_HIDDEN) != 0u || (instances[i].layers & view.layers) == 0u) {
        return;
    }
    if (!takes(flags, instances[i].caster_texel)) {
        return;
    }
    let root = instances[i].root;
    if (root == NONE) {
        return;
    }
    let b = Bounds(instances[i].box_min, instances[i].box_max);
    if (!in_planes(b) || !big_enough(b)) {
        return;
    }
    if (tests_occlusion(flags) && (late || still(i)) && occluded(b)) {
        if (!late && !push_item(QUEUE_LATE_INSTANCES, i, root)) {
            count(COUNTER_DROPPED_LATE_INSTANCES, 1u);
        }
        return;
    }
    count(COUNTER_VISIBLE_INSTANCES, 1u);
    walk_from(i, root);
}
