// The cluster casters of the virtual shadow maps, cut to each page (CM4, task D8b3a, the review's K78): what the two
// kernels share, `clusters_walk.wgsl` and `clusters_cut.wgsl`. `passes/virtual_shadows/clusters.rs` puts them after the
// generated kernels' own records and rules (`kernels/vsm.wgsl`), whose names start with `vsm` and `VSM_`, and holds the
// constants here to the clusters' layout.
//
// A page is a view of its own: a cluster is drawn into it when it reaches over the page's square, when its error is
// under a texel of the page (`vsmErrorTexels`) or nothing finer is in memory, and when what it is simplified into would
// be more than a texel off. Pages of one level or mip side by side cut alike, so no crack runs along their edge.

const NODE_CHILDREN: u32 = 8u;
const CHILD_LEAF: u32 = 2147483648u;
const CHILD_EMPTY: u32 = 4294967295u;
const GROUP_RESIDENT: u32 = 1u;
const WALK_STACK: u32 = 64u;
const NONE: u32 = 4294967295u;
const SURFACE_SHIFT: u32 = 8u;
const SURFACE_MASK: u32 = 65535u;
const FINER_RESIDENT: u32 = 2147483648u;
const COUNTED_MARKS: u32 = 2880u;
const MARKS_PER_32: u32 = 2u;
const MARK_WANTED: u32 = 0u;
const MARK_DRAWN: u32 = 1u;
// The error a cluster is drawn with, in texels of its page.
const TEXELS_OFF: f32 = 1.0;

// A pair of a cluster caster: `pool` holds the pool's bit, this one, and the cluster from `PAIR_CLUSTER_SHIFT` on.
const PAIR_CLUSTERS: u32 = 2u;
const PAIR_CLUSTER_SHIFT: u32 = 2u;

struct NodeSlot {
    sphere: vec4f,
    box_min: vec3f,
    error: f32,
    box_max: vec3f,
    child: u32,
}

struct Group {
    first_cluster: u32,
    clusters: u32,
    page: u32,
    flags: u32,
}

struct Cluster {
    sphere: vec4f,
    box_min: vec3f,
    error: f32,
    box_max: vec3f,
    packed: u32,
    vertex: u32,
    index: u32,
    group: u32,
    refined: u32,
}

@group(0) @binding(10) var<uniform> maps: array<VsmMap, 110>;

// A caster as a page sees it.
struct Seen {
    map: u32,
    mip: i32,
    square: vec4f,
    world: mat4x4f,
    // The largest of the matrix's scales: a model's errors and radii are in its own units.
    scale: f32,
}

fn seen_by(map: u32, entry: u32, world: mat4x4f) -> Seen {
    let place = entry - maps[map].table;
    let mip = select(0, vsmEntryMip(i32(place)), maps[map].kind != VSM_MAP_SUN);
    let scale = max(length(world[0].xyz), max(length(world[1].xyz), length(world[2].xyz)));
    return Seen(map, mip, vsmPageRect(map, place), world, scale);
}

// Whether an error of a sphere of the model is more than the page may be off by.
fn stands_off(seen: Seen, sphere: vec4f, error: f32) -> bool {
    let centre = (seen.world * vec4f(sphere.xyz, 1.0)).xyz;
    let m = maps[seen.map].toLight;
    let texels = vsmErrorTexels(m[0], m[1], m[2], m[3], maps[seen.map].kind, maps[seen.map].texel, seen.mip, centre, sphere.w * seen.scale, error * seen.scale);
    return texels >= TEXELS_OFF;
}

// Whether a box of the model reaches over the page.
fn over_page(seen: Seen, lo: vec3f, hi: vec3f) -> bool {
    let centre = (seen.world * vec4f((lo + hi) * 0.5, 1.0)).xyz;
    let e = (hi - lo) * 0.5;
    let extent = abs(seen.world[0].xyz) * e.x + abs(seen.world[1].xyz) * e.y + abs(seen.world[2].xyz) * e.z;
    return vsmOverlaps(vsmBoxBounds(seen.map, centre - extent, centre + extent), seen.square);
}

// `count` pairs had no room: they are counted, and the page is not read (as `CULL`'s `vsmNoRoom`). A mover's page is
// made anew every frame, over a still page that has everything.
fn no_room(entry: u32, pool: u32, count: u32) {
    atomicAdd(&lists[VSM_LIST_PAIRS].dropped, count);
    if ((pool & 1u) == VSM_POOL_STATIC) {
        atomicAnd(&pageTable[entry].staticPage, vsmUnfilled(VSM_NONE));
    }
}
