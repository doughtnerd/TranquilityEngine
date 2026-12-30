// The GPU instance cull (task F25; `passes/kinds/instance_cull.rs` holds its passes, `instance_cull/layout.rs` its
// records, `instance_cull/twin.rs` the same steps on the CPU, which this file is written from).
//
// `cull`, a thread an instance of a view: an instance that did not move is tested against the depth pyramid of the
// frame before, its box grown by how far the eye moved since; one the pyramid does not hide takes the next slot of
// its region and its record is copied there whole (the crossfade, the lightmap rectangle and the geometry flags are
// words of the record). `spread`, a thread a draw of the view: the draw's instance count is its region's.

const INSTANCE_WORDS: u32 = 40u;
const WORKGROUP: u32 = 64u;
const VIEW_TESTS: u32 = 1u;
const VIEW_ORTHOGRAPHIC: u32 = 2u;
const ITEM_STILL: u32 = 2147483648u;
const ITEM_REGION_MASK: u32 = 2147483647u;
const PYRAMID_LEVELS_MOST: u32 = 12u;

struct CullView {
    clip: mat4x4f,
    shift: vec3f,
    grow: f32,
    flags: u32,
    pyramid_width: u32,
    pyramid_height: u32,
    pyramid_first: u32,
    pyramid_top: u32,
    near: f32,
    unproject_a: f32,
    unproject_b: f32,
    first_item: u32,
    items: u32,
    first_draw: u32,
    draws: u32,
    slot: u32,
    pad0: u32,
    pad1: u32,
    pad2: u32,
}

struct Item {
    lo: vec3f,
    region: u32,
    hi: vec3f,
    record: u32,
}

struct Region {
    first: u32,
    instances: u32,
    count: atomic<u32>,
    pad0: u32,
}

struct DrawArgs {
    index_count: u32,
    instances: u32,
    first_index: u32,
    base_vertex: u32,
    first_instance: u32,
    region: u32,
    triangles: u32,
    pad0: u32,
}

struct Counters {
    tested: atomic<u32>,
    culled: atomic<u32>,
    triangles: atomic<u32>,
    kept: atomic<u32>,
}

struct Record {
    words: array<u32, 40>,
}

@group(0) @binding(0) var<uniform> view: CullView;
@group(0) @binding(1) var<storage, read> items: array<Item>;
@group(0) @binding(2) var<storage, read> records: array<Record>;
@group(0) @binding(3) var<storage, read_write> regions: array<Region>;
@group(0) @binding(4) var<storage, read_write> culled: array<Record>;
@group(0) @binding(5) var<storage, read_write> args: array<DrawArgs>;
@group(0) @binding(6) var<storage, read_write> counters: array<Counters>;
@group(0) @binding(7) var<storage, read> pyramid: array<f32>;

fn pyramid_extent(size: u32, level: u32) -> u32 {
    return max(size >> (level + 1u), 1u);
}

fn pyramid_levels(width: u32, height: u32) -> u32 {
    var levels = 1u;
    while (levels < PYRAMID_LEVELS_MOST && (pyramid_extent(width, levels - 1u) > 1u || pyramid_extent(height, levels - 1u) > 1u)) {
        levels++;
    }
    return levels;
}

fn pyramid_start(width: u32, height: u32, level: u32) -> u32 {
    var start = 0u;
    for (var at = 0u; at < level; at++) {
        start += pyramid_extent(width, at) * pyramid_extent(height, at);
    }
    return start;
}

// A pyramid texel's depth in metres from the view's eye plane.
fn metres(depth: f32) -> f32 {
    let linear = depth * view.unproject_a + view.unproject_b;
    if ((view.flags & VIEW_ORTHOGRAPHIC) != 0u) {
        return linear;
    }
    return 1.0 / linear;
}

// Whether the view tests its instances: its block says so, and the pyramid was written (a buffer made again is
// zeroed, and depth 0 would hide everything).
fn tests_pyramid() -> bool {
    if ((view.flags & VIEW_TESTS) == 0u || view.pyramid_width == 0u || view.pyramid_height == 0u) {
        return false;
    }
    return pyramid[view.pyramid_top] != 0.0;
}

// Whether the box is behind the pyramid everywhere it covers: grown by the eye's motion, carried to the pyramid's
// frame. A box that crosses the camera's plane or the old picture's edge is never hidden.
fn hidden(lo: vec3f, hi: vec3f) -> bool {
    let orthographic = (view.flags & VIEW_ORTHOGRAPHIC) != 0u;
    var least = vec2f(2.0, 2.0);
    var most = vec2f(-2.0, -2.0);
    var nearest = 1e30;
    for (var c = 0u; c < 8u; c++) {
        let pick = vec3<bool>((c & 1u) != 0u, (c & 2u) != 0u, (c & 4u) != 0u);
        let corner = select(lo - vec3f(view.grow), hi + vec3f(view.grow), pick) + view.shift;
        let p = view.clip * vec4f(corner, 1.0);
        var distance = p.w;
        if (orthographic) {
            distance = metres(p.z);
        }
        if (distance <= view.near) {
            return false;
        }
        let at = p.xy / p.w;
        least = min(least, at);
        most = max(most, at);
        nearest = min(nearest, distance);
    }
    if (least.x < -1.0 || least.y < -1.0 || most.x > 1.0 || most.y > 1.0) {
        return false;
    }
    let width = view.pyramid_width;
    let height = view.pyramid_height;
    // in half pixels, row 0 the top of the picture
    let size = vec2f(f32(width) * 0.5, f32(height) * 0.5);
    let start = vec2f((least.x * 0.5 + 0.5) * size.x, (0.5 - most.y * 0.5) * size.y);
    let end = vec2f((most.x * 0.5 + 0.5) * size.x, (0.5 - least.y * 0.5) * size.y);
    let across = max(end.x - start.x, end.y - start.y);
    let levels = pyramid_levels(width, height);
    let level = min(u32(ceil(log2(max(across, 1.0)))), levels - 1u);
    let last = vec2u(pyramid_extent(width, level) - 1u, pyramid_extent(height, level) - 1u);
    let p0 = min(vec2u(u32(start.x), u32(start.y)) >> vec2u(level), last);
    let p1 = min(vec2u(u32(end.x), u32(end.y)) >> vec2u(level), last);
    let row = last.x + 1u;
    let first = view.pyramid_first + pyramid_start(width, height, level);
    var far = 0.0;
    for (var y = p0.y; y <= p1.y; y++) {
        for (var x = p0.x; x <= p1.x; x++) {
            far = max(far, pyramid[first + y * row + x]);
        }
    }
    return nearest > metres(far) * 1.002 + 0.05;
}

@compute @workgroup_size(64)
fn cull(@builtin(global_invocation_id) id: vec3u) {
    if (id.x >= view.items) {
        return;
    }
    let item = items[view.first_item + id.x];
    let region = item.region & ITEM_REGION_MASK;
    if (tests_pyramid() && (item.region & ITEM_STILL) != 0u) {
        atomicAdd(&counters[view.slot].tested, 1u);
        if (hidden(item.lo, item.hi)) {
            atomicAdd(&counters[view.slot].culled, 1u);
            return;
        }
    }
    let at = atomicAdd(&regions[region].count, 1u);
    atomicAdd(&counters[view.slot].kept, 1u);
    culled[regions[region].first + at] = records[item.record];
}

@compute @workgroup_size(64)
fn spread(@builtin(global_invocation_id) id: vec3u) {
    if (id.x >= view.draws) {
        return;
    }
    let draw = view.first_draw + id.x;
    let count = atomicLoad(&regions[args[draw].region].count);
    args[draw].instances = count;
    atomicAdd(&counters[view.slot].triangles, count * args[draw].triangles);
}
