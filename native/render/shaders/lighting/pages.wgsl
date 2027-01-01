// Lookups in the virtual shadow maps' pages themselves (CM4, task D8b3b; `render/vsm/receiver.ts`), for what no mask holds:
// a blended surface, a froxel of the fog, a probe's face, a mirror. `passes/virtual_shadows/receivers.rs` fills the uniform
// and says who reads.
//
// ONE BILINEAR COMPARE, in the page the footprint asks for or, where that is not there, in the first coarser one that is.
// The coarse pages of every map are always there, so the walk ends in one. A tap past a page's edge takes the page's last
// texel: the page beside it stands anywhere in the pool.
//
// TWO FUNCTIONS ARE THE INCLUDER'S. `pool_depth(composed, texel)`: the depth at a texel of the pages with the movers in them
// (`composed`), or of the still casters' pages. `page_entry(entry)`: two words of the page table, x a still page and its
// `PAGE_*` bits, y its composed page, `PAGE_NONE` for none. A surface's pass has the pools and the table where its lights'
// own maps and their records stand, while its row says `LIGHTING_PAGES` (`lighting/page_pools.wgsl`): it has no texture and
// no storage buffer left at WebGPU's floor. The fog has them beside those (`fog/scatter.wgsl`).

// A light whose shadow is of the pages.
struct PagedLight {
    // xyz: where it is; w: its range.
    sphere: vec4f,
    // Its first map, and 1 for a spot light, 2 for a point light, whose maps are its cube's faces.
    first: u32,
    kind: u32,
    // Its slot in the masks of each of the four views, a byte each; 255: none.
    slots: u32,
    // Metres.
    normal_bias: f32,
}

// A map (`kernels::vsm::layout::map`).
struct PagedMap {
    to_light: mat4x4f,
    // The kind, the sun's level, its first entry of the page table, flags.
    what: vec4u,
    // xy: the page in the middle of a sun level's window.
    window: vec4i,
    // x: the finest texel of a local map, a metre away.
    texel: vec4f,
    // xy: the least and the most depth of a sun level.
    depth: vec4f,
}

// `render_shader::lighting::pages`.
struct ShadowPages {
    // The sun: its levels (0: none reads the pages), the first one's number, the coarse one's.
    sun: vec4i,
    // How many pages wide the two pools are: x the still one, y the composed one.
    columns: vec4u,
    // The bias of the sun's level and of a local map's mip; how far a receiver is moved off its surface, x texels of the page
    // and, for the sun, metres.
    level_bias: vec2f,
    normal_bias: vec2f,
    lights: array<PagedLight, 96>,
    maps: array<PagedMap, 110>,
    // x of the first: how many pages are composed this frame. Then each page's entry of the page table, two pages a word.
    composed: array<vec4u, 2>,
    composed_pages: array<vec4u, 512>,
}

@group(3) @binding(20) var<uniform> shadow_pages: ShadowPages;

// The bit of `Light.shadow` of a light whose shadow is of the pages; below it, a local light's place in
// `shadow_pages.lights`.
const SHADOW_PAGED: u32 = 0x8000u;

// What a word of the page table says of a page that may be read: it has a place, and its casters are in it.
const PAGE_READABLE: u32 = 0x30000u;
const PAGE_NONE: u32 = 0xffffu;
const PAGE_TEXELS: i32 = 128;
const PAGED_MIPS: i32 = 8;

// THE RULES OF LEVELS, WINDOWS AND FRUSTUMS, as the kernels have them: these functions are `render/vsm/pageMath.ts`' and
// `rules.ts`' own text, and a test holds them to it (`render-shader/tests/shadow_pages.rs`).
fn vsmLevelTexel(level: i32) -> f32 {
  return exp2(f32(level - 13));
}
fn vsmLevelPageWidth(level: i32) -> f32 {
  return exp2(f32(level - 6));
}
fn vsmSlotOf(page: i32) -> i32 {
  return page & 127;
}
fn vsmInWindow(page: i32, origin: i32) -> bool {
  return page >= origin - 64 && page < origin + 64;
}
fn vsmSunEntry(x: i32, y: i32) -> i32 {
  return vsmSlotOf(y) * 128 + vsmSlotOf(x);
}
fn vsmSunLevel(footprint: f32, firstLevel: i32, lastLevel: i32, bias: f32) -> i32 {
  if (footprint <= 0.0) {
    return firstLevel;
  }
  var level: f32 = floor(log2(footprint) + 13.0 + bias);
  return i32(clamp(level, f32(firstLevel), f32(lastLevel)));
}
fn vsmMipPages(mip: i32) -> i32 {
  return 128 >> u32(mip);
}
fn vsmMipStart(mip: i32) -> i32 {
  return (65536 - (1 << u32(2 * (8 - mip)))) / 3;
}
fn vsmLocalEntry(mip: i32, x: i32, y: i32) -> i32 {
  return vsmMipStart(mip) + y * vsmMipPages(mip) + x;
}
fn vsmLocalMip(footprint: f32, w: f32, texel: f32, bias: f32) -> i32 {
  var t0: f32 = texel * w;
  if (footprint <= 0.0 || t0 <= 0.0) {
    return 0;
  }
  return i32(clamp(floor(log2(footprint / t0) + bias), 0.0, 7.0));
}
fn vsmNdcPage(ndc: f32, pages: i32) -> i32 {
  return i32(clamp(floor((ndc * 0.5 + 0.5) * f32(pages)), 0.0, f32(pages - 1)));
}
fn vsmCubeFace(d: vec3f) -> i32 {
  var a: vec3f = abs(d);
  if (a.x >= a.y && a.x >= a.z) {
    return select(1, 0, d.x >= 0.0);
  }
  if (a.y >= a.z) {
    return select(2, 3, d.y >= 0.0);
  }
  return select(5, 4, d.z >= 0.0);
}
fn vsmLocalMap(firstMap: i32, kind: i32, d: vec3f) -> i32 {
  return select(firstMap, firstMap + vsmCubeFace(d), kind == 2);
}
fn vsmLocalTexel(texel: f32, w: f32, mip: i32) -> f32 {
  return texel * w * exp2(f32(mip));
}
fn vsmLocalReaches(firstMap: u32, d: vec3f, range: f32) -> bool {
  return firstMap != 4294967295u && dot(d, d) <= range * range;
}
fn vsmLocalPageTexel(ndc: vec2f, mip: i32, x: i32, y: i32) -> vec2f {
  var uv: vec2f = (ndc * 0.5 + 0.5) * f32(vsmMipPages(mip)) - vec2f(f32(x), f32(y));
  return vec2f(uv.x, 1.0 - uv.y) * 128.0;
}
fn vsmBilinear(lit: vec4f, f: vec2f) -> f32 {
  return mix(mix(lit.x, lit.y, f.x), mix(lit.z, lit.w, f.x), f.y);
}

// A page found: whether it is composed, and its first texel in its pool.
struct PageAt {
    found: bool,
    composed: bool,
    origin: vec2i,
}

// The page of `entry` as it may be read this frame. A page's composed place is of the frame that gave it: the table names it
// until another takes it, so the frame's own list says whose it is.
fn page_at(entry: u32) -> PageAt {
    let held = page_entry(entry);
    if ((held.x & PAGE_READABLE) != PAGE_READABLE) {
        return PageAt();
    }
    let place = held.y;
    if (place != PAGE_NONE && place < min(shadow_pages.composed[0].x, 1024u)) {
        let two = shadow_pages.composed_pages[place / 2u];
        if (select(two.z, two.x, (place & 1u) == 0u) == entry) {
            let across = max(shadow_pages.columns.y, 1u);
            return PageAt(true, true, vec2i(vec2u(place % across, place / across)) * PAGE_TEXELS);
        }
    }
    let page = held.x & PAGE_NONE;
    let across = max(shadow_pages.columns.x, 1u);
    return PageAt(true, false, vec2i(vec2u(page % across, page / across)) * PAGE_TEXELS);
}

// 1 where nothing nearer the light than `depth` is in texel `at` of `page`.
fn page_lit(page: PageAt, at: vec2i, depth: f32) -> f32 {
    let texel = page.origin + clamp(at, vec2i(0), vec2i(PAGE_TEXELS - 1));
    return select(0.0, 1.0, depth <= pool_depth(page.composed, texel));
}

// The bilinear compare of `depth` at `texel` of `page`, in texels from its corner.
fn page_compare(page: PageAt, texel: vec2f, depth: f32) -> f32 {
    let corner = texel - 0.5;
    let first = vec2i(floor(corner));
    let lit = vec4f(
        page_lit(page, first, depth),
        page_lit(page, first + vec2i(1, 0), depth),
        page_lit(page, first + vec2i(0, 1), depth),
        page_lit(page, first + vec2i(1, 1), depth),
    );
    return vsmBilinear(lit, corner - floor(corner));
}

// The sun's shadow at `world` in its level `level`; -1 where that has no page there. `normal`: of the surface, of length 1,
// or 0 with none.
fn paged_sun_at(world: vec3f, normal: vec3f, level: i32) -> f32 {
    let map = u32(level - shadow_pages.sun.y);
    let texel = vsmLevelTexel(level);
    let moved = world + normal * (shadow_pages.normal_bias.x * texel + shadow_pages.normal_bias.y);
    let p = (shadow_pages.maps[map].to_light * vec4f(moved, 1.0)).xyz;
    let across = p.xy / vsmLevelPageWidth(level);
    let square = vec2i(floor(across));
    let window = shadow_pages.maps[map].window;
    if (!vsmInWindow(square.x, window.x) || !vsmInWindow(square.y, window.y)) {
        return -1.0;
    }
    let page = page_at(shadow_pages.maps[map].what.z + u32(vsmSunEntry(square.x, square.y)));
    if (!page.found) {
        return -1.0;
    }
    let inside = across - floor(across);
    let depth = shadow_pages.maps[map].depth;
    return page_compare(page, vec2f(inside.x, 1.0 - inside.y) * f32(PAGE_TEXELS), (p.z - depth.x - texel) / (depth.y - depth.x));
}

// The sun's shadow at `world`, which is `footprint` metres of the picture wide.
fn paged_sun(world: vec3f, normal: vec3f, footprint: f32) -> f32 {
    if (shadow_pages.sun.x < 1) {
        return 1.0;
    }
    let last = shadow_pages.sun.y + shadow_pages.sun.x - 1;
    for (var level = vsmSunLevel(footprint, shadow_pages.sun.y, last, shadow_pages.level_bias.x); level <= last; level++) {
        let lit = paged_sun_at(world, normal, level);
        if (lit >= 0.0) {
            return lit;
        }
    }
    return 1.0;
}

// The same in a medium, whose pages nothing may have asked for (a froxel behind a surface): the footprint's level and the
// next, then from the coarse one on, so that a place without pages reads three and not every level between.
fn paged_sun_in_air(world: vec3f, footprint: f32) -> f32 {
    if (shadow_pages.sun.x < 1) {
        return 1.0;
    }
    let last = shadow_pages.sun.y + shadow_pages.sun.x - 1;
    let first = vsmSunLevel(footprint, shadow_pages.sun.y, last, shadow_pages.level_bias.x);
    var level = first;
    while (level <= last) {
        let lit = paged_sun_at(world, vec3f(0.0), level);
        if (lit >= 0.0) {
            return lit;
        }
        level = select(max(level + 1, shadow_pages.sun.z), level + 1, level == first);
    }
    return 1.0;
}

// The shadow of a local light at `clip` of its map `map`, in the pages of `mip`; -1 where there is none.
fn paged_local_at(map: u32, mip: i32, clip: vec4f) -> f32 {
    if (clip.w <= 0.0) {
        return -1.0;
    }
    let ndc = clip.xy / clip.w;
    if (abs(ndc.x) > 1.0 || abs(ndc.y) > 1.0) {
        return -1.0;
    }
    let pages = vsmMipPages(mip);
    let square = vec2i(vsmNdcPage(ndc.x, pages), vsmNdcPage(ndc.y, pages));
    let page = page_at(shadow_pages.maps[map].what.z + u32(vsmLocalEntry(mip, square.x, square.y)));
    if (!page.found) {
        return -1.0;
    }
    return page_compare(page, vsmLocalPageTexel(ndc, mip, square.x, square.y), clip.z / clip.w);
}

// The shadow of light `at` of `shadow_pages.lights` at `world`: 1 out of its range and beside a spot light's square. The
// receiver is moved off its surface by the texel read, then a texel to the light; the face of a point light is the moved
// one's, so that a surface along a seam reads the face its texel is in.
fn paged_local(at: u32, world: vec3f, normal: vec3f, footprint: f32) -> f32 {
    let light = shadow_pages.lights[min(at, 95u)];
    let centre = light.sphere.xyz;
    if (!vsmLocalReaches(light.first, world - centre, light.sphere.w)) {
        return 1.0;
    }
    let map = u32(vsmLocalMap(i32(light.first), i32(light.kind), world - centre));
    let along = (shadow_pages.maps[map].to_light * vec4f(world, 1.0)).w;
    if (along <= 0.0) {
        return 1.0;
    }
    let finest = shadow_pages.maps[map].texel.x;
    for (var mip = vsmLocalMip(footprint, along, finest, shadow_pages.level_bias.y); mip < PAGED_MIPS; mip++) {
        let texel = vsmLocalTexel(finest, along, mip);
        let moved = world + normal * (shadow_pages.normal_bias.x * texel + light.normal_bias);
        let toward = centre - moved;
        let metres = length(toward);
        if (metres <= texel) {
            return 1.0;
        }
        let face = u32(vsmLocalMap(i32(light.first), i32(light.kind), moved - centre));
        let lit = paged_local_at(face, mip, shadow_pages.maps[face].to_light * vec4f(moved + toward * (texel / metres), 1.0));
        if (lit >= 0.0) {
            return lit;
        }
    }
    return 1.0;
}

// How wide a pixel of the view is at `world`, metres (`lighting.screen_other.w`: its width a metre away, or, below 0, the
// width it has at any distance in a view without a perspective).
fn picture_footprint(world: vec3f) -> f32 {
    let pixel = bitcast<f32>(lighting.screen_other.w);
    return select(pixel * max(view_depth(view.view, world), 0.0), -pixel, pixel < 0.0);
}
