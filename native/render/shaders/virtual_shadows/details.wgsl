// A terrain's details among the virtual shadow maps' casters (CM4, K119): what the two kernels share, `details_mark.wgsl`
// and `details_cull.wgsl`. `passes/virtual_shadows/details.rs` puts them after the generated kernels' own records and
// rules (`kernels/vsm.wgsl`), whose names start with `vsm` and `VSM_`, and the details' (`terrain_detail_records.wgsl`).
//
// A thread an instance of an entry: an entry is a row of details, one surface of its mesh. An instance casts in one of
// two ways. Near the camera what sways **moves**: it is drawn with this frame's wind into pages made anew each frame.
// Anything else **stands still**: it is drawn without a wind into the pages that are kept, thinned as from the place the
// kept shadows are thinned from. Both kernels go by the functions here, so the pages an instance marks are the pages it
// is drawn into.
//
// Each kernel has its own `visit`, which the walk over an instance's pages calls.

struct DetailLight {
    // Where it is and how far it reaches.
    sphere: vec4f,
    // Its maps.
    first: u32,
    maps: u32,
    pad0: u32,
    pad1: u32,
}

struct DetailEntry {
    // The workgroup its instances start at, and their slots.
    start: u32,
    first: u32,
    count: u32,
    flags: u32,
    // The metres within which its instances move, this frame and the frame before.
    within: f32,
    stood: f32,
    // The casters' rows of its two draws; none where none of its instances can stand still, or move.
    still: u32,
    moving: u32,
    // Its mesh's box, in mesh units.
    box_min: vec3f,
    pad0: u32,
    box_max: vec3f,
    pad1: u32,
}

struct DetailWork {
    entries: u32,
    sun_levels: u32,
    lights: u32,
    // The caster row of bin 0: a bin of the details has a row of its own.
    base: u32,
    each_light: array<DetailLight, 96>,
    rows: array<DetailEntry>,
}

// What it draws with is there; it was in no kept page; it marks for its mesh's other surfaces too.
const DETAIL_READY: u32 = 1u;
const DETAIL_NEW: u32 = 2u;
const DETAIL_MARKS: u32 = 4u;
const DETAIL_NONE: u32 = 0xffffffffu;
const DETAIL_PAGE_TEXELS: f32 = 128.0;
const DETAIL_MIPS: i32 = 8;

@group(0) @binding(1) var<storage, read> work: DetailWork;
@group(0) @binding(2) var<storage, read> detail_frame: array<u32>;
@group(0) @binding(3) var<storage, read> detail_slots: array<u32>;
@group(0) @binding(4) var<storage, read_write> pageTable: array<VsmPageEntryAtomic>;
@group(0) @binding(10) var<uniform> maps: array<VsmMap, 110>;

// The entry workgroup `group` is of: the last that starts at it or before. Every entry has a workgroup.
fn entry_of(group: u32) -> u32 {
    var low = 0u;
    var high = work.entries;
    while (high - low > 1u) {
        let middle = (low + high) / 2u;
        if (work.rows[middle].start <= group) {
            low = middle;
        } else {
            high = middle;
        }
    }
    return low;
}

// Whether an instance moves, seen from the kept shadows' place `eye`.
fn moves(instance: DetailInstance, eye: vec3f, within: f32) -> bool {
    return distance(instance.world[3].xyz, eye) < within;
}

struct Box {
    low: vec3f,
    high: vec3f,
}

// The box an instance casts from at `share` of its size: its mesh's, and round it all that the wind of this frame can
// bend it to (`detail_place`), for one that moves.
fn box_of(entry: u32, instance: DetailInstance, share: f32, moving: bool) -> Box {
    var low = work.rows[entry].box_min;
    var high = work.rows[entry].box_max;
    if (moving) {
        let wind = detail_vec4(DETAIL_FRAME_WIND);
        let height = max(instance.height, 1e-3);
        let along = detail_wind(instance.terrain, instance.local, vec3f(wind.x, 0.0, wind.y));
        let off = abs(along) * (detail_bend_most(wind, instance.sway) * height);
        low -= off;
        high += off;
        low.y -= 0.5 * dot(off, off) / height;
    }
    let half_size = (high - low) * (0.5 * share);
    let centre = detail_through(instance.world, vec4f((low + high) * (0.5 * share), 1.0)).xyz;
    let extent = abs(instance.world[0].xyz) * half_size.x + abs(instance.world[1].xyz) * half_size.y + abs(instance.world[2].xyz) * half_size.z;
    return Box(centre - extent, centre + extent);
}

// A box under a texel of the page both ways falls between the page's texels as often as on one: the pages that coarse
// leave it out.
fn seen_in(bounds: vec4f, page: f32) -> bool {
    let texel = page / DETAIL_PAGE_TEXELS;
    return bounds.z - bounds.x >= texel || bounds.w - bounds.y >= texel;
}

// The pages of a level of the sun's, or of a map of another light's.
fn walk_map(m: u32, low: vec3f, high: vec3f, what: vec3u) {
    if ((maps[m].flags & VSM_MAP_LIVE) == 0u) {
        return;
    }
    let bounds = vsmBoxBounds(m, low, high);
    if (bounds.x > bounds.z || bounds.y > bounds.w) {
        return;
    }
    let table = maps[m].table;
    if (maps[m].kind == VSM_MAP_SUN) {
        let width = vsmLevelPageWidth(i32(maps[m].level));
        if (!seen_in(bounds, width)) {
            return;
        }
        let x1 = vsmPageLast(bounds.z, width, maps[m].originX);
        let y1 = vsmPageLast(bounds.w, width, maps[m].originY);
        for (var y = vsmPageFirst(bounds.y, width, maps[m].originY); y <= y1; y++) {
            for (var x = vsmPageFirst(bounds.x, width, maps[m].originX); x <= x1; x++) {
                visit(m, table + u32(vsmSunEntry(x, y)), what);
            }
        }
        return;
    }
    for (var mip = 0; mip < DETAIL_MIPS; mip++) {
        let pages = vsmMipPages(mip);
        // (the mips after it are coarser still)
        if (!seen_in(bounds, 2.0 / f32(pages))) {
            return;
        }
        let x1 = vsmNdcPage(bounds.z, pages);
        let y1 = vsmNdcPage(bounds.w, pages);
        for (var y = vsmNdcPage(bounds.y, pages); y <= y1; y++) {
            for (var x = vsmNdcPage(bounds.x, pages); x <= x1; x++) {
                visit(m, table + u32(vsmLocalEntry(mip, x, y)), what);
            }
        }
    }
}

// Every page of every map that a box stands over.
fn walk(low: vec3f, high: vec3f, what: vec3u) {
    for (var level = 0u; level < work.sun_levels; level++) {
        walk_map(level, low, high, what);
    }
    for (var l = 0u; l < work.lights; l++) {
        let light = work.each_light[l];
        let away = max(max(low - light.sphere.xyz, light.sphere.xyz - high), vec3f(0.0));
        if (dot(away, away) > light.sphere.w * light.sphere.w) {
            continue;
        }
        for (var m = light.first; m < light.first + light.maps; m++) {
            walk_map(m, low, high, what);
        }
    }
}
