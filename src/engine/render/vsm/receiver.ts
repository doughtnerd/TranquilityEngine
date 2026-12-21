/**
 * Forward lookups into the virtual shadow maps (ADR 0782 §5 "Forward lookups", wave-2 tasks T14 and T15): a WGSL library
 * for draws that read no projection mask (blended and transmissive materials, water, and draws into a target of
 * another size: probes, half-resolution passes, render-texture cameras). One 2 × 2 compare (bilinear weights) through
 * the page table at the marking rule's level, walking coarser where a page is missing (coarse pages are always
 * resident), with the projection's bias and its composite-page check (`project.ts`). Renderer-neutral text; the
 * Babylon side binds it (`virtualShadowMaterial.ts`). Internal: not public API.
 *
 * It declares no structs (materials have their own): the page table is `array<vec2u>` (x static word, y composite
 * page), the maps `array<vec4f>` (`MAP` words as vectors; integers bitcast), the lists `array<u32>`, the items
 * `array<vec2u>` (x entry), and the pools `texture_depth_2d` read with `textureLoad` (no sampler: Sundial
 * `SundialBabylon.ts:1163-1177`). Its declarations are separate from its functions, as a material processor rewrites
 * declarations (`var<storage, read> name : type;`, Babylon's `_processCustomBuffers`) and textures.
 *
 * `mycoVsmSun(world, normal, distance, p0, p1)`: the sun's visibility (1 lit) at world position `world` with geometric
 * normal `normal` (any length, toward the viewer), `distance` metres from the eye. `p0`: footprint per metre, footprint
 * at 0, sun level bias, normal bias in texels; `p1`: normal bias in metres, sun levels (the map table's first rows),
 * static and composite pool columns.
 *
 * `mycoVsmSunOrCoarse(world, footprint, coarse, p0, p1)` (volumetric fog, ADR 0812): the same compare for a point in
 * a medium whose pages may never be marked (a froxel behind a surface), `footprint` metres wide: the footprint's level,
 * the next, then the levels from `coarse` on (`pageMath.ts`'s `coarseLevel`, always resident within `shadowDistance`),
 * so a point without pages reads three levels at most, not every level between its own and the coarse one.
 *
 * `mycoVsmSunDepths(world, distance, p0, p1)` (ADR 0785 §5.3, thick transmission): the sun's map at `world`, unbiased and
 * at the nearest texel of the first level with a page: x the pixel's depth, y the map's (both 0…1 over the level's
 * light-space z range), z that range in metres; z −1 where no level has a page. Thickness is (x − y) × z.
 *
 * `mycoVsmLocalLight(record, world, normal, footprint, localBias, normalBias, columns)` (the local lights' forward lookup,
 * after wave 4): a shadowed spot or point light's visibility at `world`, from its row `record` of the core's light records
 * (`VirtualShadows.firstForwardLight`, the same lights and maps the views' masks project). The point light's face from
 * the direction, the mip from the footprint (`footprint` metres a pixel at the point) plus `localBias` (the tier's
 * `localLodBias` and pool pressure, as marking's), the first mip from there with a page (a live map's last mip always
 * has one), the receiver moved along its normal by `normalBias` texels of that mip plus the Light's `shadowNormalBias`,
 * then one texel toward the light, as the projection (`project.ts`'s `vsmLocalShadow`); then one 2 × 2 compare, not the
 * projection's PCF or SMRT. Lit outside the light's range, outside a spot's square, and for a light with no maps this
 * frame (`vsmLocalReaches`). `columns`: the static and composite pools' columns. Its one more binding is
 * `VSM_RECEIVER_LOCAL_DECLARATIONS` (the light records), kept apart so a pass reading only the sun (volumetric fog)
 * binds nothing more.
 *
 * `mycoVsmLocalDepths(record, world, footprint, localBias, columns)` (ADR 0785 §5.3, thick transmission): light
 * `record`'s map at `world`, unbiased, at the nearest texel of the first mip from the footprint's with a page: x and y
 * the light's position through that map's clip matrix (z, w), z the pixel's clip z, each over the pixel's clip w (so the
 * pixel's w is 1, which leaves `thickTransmission.ts`' `mycoThickPerspective` unchanged), w the map's depth (clip z / w,
 * as the pages hold it); w −1 where the light doesn't reach `world` or no mip has a page.
 *
 * References: Sundial (MIT, `increasinglyHuman/poqpoq-sundial` at `124a4fd`) `SundialBabylon.ts:1163-1177`; Unreal
 * Engine's VSM documentation (forward-shaded translucency samples the virtual maps directly).
 */
import { ENTRY_FLAGS, ITEM, LIGHT, LIST, LISTS, MAP, NO_PAGE, PAGE_ENTRY, PAGE_MASK } from "./layout";
import { LOCAL_MIPS, PAGE_MATH, PAGE_TEXELS } from "./pageMath";
import { VSM_LOCAL_MAPS } from "./rules";

/** The names a material binds the lookup's resources under. */
export const VSM_RECEIVER_BINDINGS = {
  pageTable: "mycoVsmPageTable",
  maps: "mycoVsmMaps",
  lists: "mycoVsmLists",
  items: "mycoVsmItems",
  staticPool: "mycoVsmStaticPool",
  compositePool: "mycoVsmCompositePool",
  /** The local lookup's: the core's light records (`VsmBuffers.lights`). */
  lights: "mycoVsmLights",
} as const;

const N = VSM_RECEIVER_BINDINGS;
const MAP_ROW = MAP.WORDS / 4;
const COMPOSE_COUNT = LISTS.COMPOSE * LIST.WORDS + LIST.COUNT;
const COMPOSE_FIRST = LISTS.COMPOSE * LIST.WORDS + LIST.FIRST;
const VALID = ENTRY_FLAGS.ALLOCATED | ENTRY_FLAGS.VALID;
const hex = (n: number) => `0x${(n >>> 0).toString(16)}u`;

// The vector reads below take whole vec4s of the map row: check the layout still puts each where it reads it.
if (MAP.TO_LIGHT !== 0 || MAP.KIND !== 16 || MAP.LEVEL !== 17 || MAP.TABLE !== 18 || MAP.ORIGIN_X !== 20 || MAP.ORIGIN_Y !== 21 || MAP.TEXEL !== 24 || MAP.DEPTH_NEAR !== 28 || MAP.DEPTH_FAR !== 29 || PAGE_ENTRY.STATIC !== 0 || PAGE_ENTRY.COMPOSITE !== 1 || ITEM.ENTRY !== 0) {
  throw new Error("vsm receiver: the map, page entry or item layout moved");
}
// The local lookup reads a light record as four vec4s: position and range, then (past the rectangle) the depth range,
// first map and kind, then softness and normal bias.
if (LIGHT.WORDS !== 16 || LIGHT.POSITION !== 0 || LIGHT.RANGE !== 3 || LIGHT.FIRST_MAP !== 10 || LIGHT.KIND !== 11 || LIGHT.NORMAL_BIAS !== 13) {
  throw new Error("vsm receiver: the light layout moved");
}

/** The resources' declarations (a material's processor gives them their groups and bindings). */
export const VSM_RECEIVER_DECLARATIONS = /* wgsl */ `var<storage, read> ${N.pageTable} : array<vec2u>;
var<storage, read> ${N.maps} : array<vec4f>;
var<storage, read> ${N.lists} : array<u32>;
var<storage, read> ${N.items} : array<vec2u>;
var ${N.staticPool}: texture_depth_2d;
var ${N.compositePool}: texture_depth_2d;
`;

/** The local lookup's one more resource (after `VSM_RECEIVER_DECLARATIONS`). */
export const VSM_RECEIVER_LOCAL_DECLARATIONS = /* wgsl */ `var<storage, read> ${N.lights} : array<vec4f>;
`;

/** The page math the lookups use (`pageMath.ts`'s KSL, the local maps' rules), then the sun's lookup. */
export const VSM_RECEIVER_FUNCTIONS = `${PAGE_MATH.text("wgsl")}
${VSM_LOCAL_MAPS.text("wgsl")}

fn mycoVsmPoolDepth(composite: bool, at: vec2i) -> f32 {
  if (composite) { return textureLoad(${N.compositePool}, at, 0); }
  return textureLoad(${N.staticPool}, at, 0);
}

/** The first sun level (the map table's first row). */
fn mycoVsmFirstLevel() -> i32 {
  return i32(bitcast<u32>(${N.maps}[${MAP.LEVEL >> 2}u].${"xyzw"[MAP.LEVEL % 4]}));
}

/** Sun level \`k\`'s 2 × 2 compare at \`world\` (moved along unit normal \`n\` by the biases), or −1 where it has no valid page there. */
fn mycoVsmSunAt(world: vec3f, n: vec3f, k: i32, first: i32, p0: vec4f, p1: vec4f) -> f32 {
  let row = u32(k - first) * ${MAP_ROW}u;
  let toLight = mat4x4f(${N.maps}[row], ${N.maps}[row + 1u], ${N.maps}[row + 2u], ${N.maps}[row + 3u]);
  let origin = bitcast<vec4i>(${N.maps}[row + ${MAP.ORIGIN_X >> 2}u]);
  let texel = vsmLevelTexel(k);
  let p = toLight * vec4f(world + n * (p0.w * texel + p1.x), 1.0);
  let width = vsmLevelPageWidth(k);
  let x = i32(floor(p.x / width));
  let y = i32(floor(p.y / width));
  if (!vsmInWindow(x, origin.x) || !vsmInWindow(y, origin.y)) { return -1.0; }
  let ints = bitcast<vec4u>(${N.maps}[row + ${MAP.KIND >> 2}u]);
  let entry = ints.z + u32(vsmSunEntry(x, y));
  let word = ${N.pageTable}[entry].x;
  if ((word & ${hex(VALID)}) != ${hex(VALID)}) { return -1.0; }
  let c = ${N.pageTable}[entry].y;
  let composite = c != ${hex(NO_PAGE)} && c < ${N.lists}[${COMPOSE_COUNT}u] && ${N.items}[${N.lists}[${COMPOSE_FIRST}u] + c].x == entry;
  var page = word & ${hex(PAGE_MASK)};
  var columns = u32(p1.z);
  if (composite) {
    page = c;
    columns = u32(p1.w);
  }
  let pageOrigin = vec2i(vec2u(page % columns, page / columns) * ${PAGE_TEXELS}u);
  let uv = p.xy / width - vec2f(f32(x), f32(y));
  let t = vec2f(uv.x, 1.0 - uv.y) * ${PAGE_TEXELS}.0 - 0.5;
  let base = vec2i(floor(t));
  let f = t - floor(t);
  let depthRange = ${N.maps}[row + ${MAP.DEPTH_NEAR >> 2}u].xy;
  let range = depthRange.y - depthRange.x;
  let d = (p.z - depthRange.x) / range - texel / range;
  let lo = vec2i(0);
  let hi = vec2i(${PAGE_TEXELS - 1});
  let s00 = select(0.0, 1.0, d <= mycoVsmPoolDepth(composite, pageOrigin + clamp(base, lo, hi)));
  let s10 = select(0.0, 1.0, d <= mycoVsmPoolDepth(composite, pageOrigin + clamp(base + vec2i(1, 0), lo, hi)));
  let s01 = select(0.0, 1.0, d <= mycoVsmPoolDepth(composite, pageOrigin + clamp(base + vec2i(0, 1), lo, hi)));
  let s11 = select(0.0, 1.0, d <= mycoVsmPoolDepth(composite, pageOrigin + clamp(base + vec2i(1, 1), lo, hi)));
  return mix(mix(s00, s10, f.x), mix(s01, s11, f.x), f.y);
}

fn mycoVsmSun(world: vec3f, normal: vec3f, distance: f32, p0: vec4f, p1: vec4f) -> f32 {
  let levels = i32(p1.y);
  if (levels <= 0) { return 1.0; }
  let first = mycoVsmFirstLevel();
  let last = first + levels - 1;
  var n = vec3f(0.0);
  if (dot(normal, normal) > 0.0) { n = normalize(normal); }
  var k = vsmSunLevel(distance * p0.x + p0.y, first, last, p0.z);
  loop {
    if (k > last) { return 1.0; }
    let v = mycoVsmSunAt(world, n, k, first, p0, p1);
    if (v >= 0.0) { return v; }
    k += 1;
  }
  return 1.0;
}

/**
 * \`mycoVsmSun\` for a reader whose own level may have no page for long (volumetric fog's froxels behind a surface, which
 * mark nothing): the footprint's level, the one above it, then from \`coarse\` (the level marking keeps resident) on,
 * so a miss costs three levels' reads at most within \`shadowDistance\`, not every level's between. No normal.
 */
fn mycoVsmSunOrCoarse(world: vec3f, footprint: f32, coarse: i32, p0: vec4f, p1: vec4f) -> f32 {
  let levels = i32(p1.y);
  if (levels <= 0) { return 1.0; }
  let first = mycoVsmFirstLevel();
  let last = first + levels - 1;
  var k = vsmSunLevel(footprint * p0.x + p0.y, first, last, p0.z);
  let direct = k + 1;
  loop {
    if (k > last) { return 1.0; }
    let v = mycoVsmSunAt(world, vec3f(0.0), k, first, p0, p1);
    if (v >= 0.0) { return v; }
    k = select(k + 1, max(k + 1, coarse), k >= direct);
  }
  return 1.0;
}

fn mycoVsmSunDepths(world: vec3f, distance: f32, p0: vec4f, p1: vec4f) -> vec3f {
  let levels = i32(p1.y);
  if (levels <= 0) { return vec3f(0.0, 0.0, -1.0); }
  let first = i32(bitcast<u32>(${N.maps}[${MAP.LEVEL >> 2}u].${"xyzw"[MAP.LEVEL % 4]}));
  let last = first + levels - 1;
  var k = vsmSunLevel(distance * p0.x + p0.y, first, last, p0.z);
  loop {
    if (k > last) { return vec3f(0.0, 0.0, -1.0); }
    let row = u32(k - first) * ${MAP_ROW}u;
    let toLight = mat4x4f(${N.maps}[row], ${N.maps}[row + 1u], ${N.maps}[row + 2u], ${N.maps}[row + 3u]);
    let ints = bitcast<vec4u>(${N.maps}[row + ${MAP.KIND >> 2}u]);
    let origin = bitcast<vec4i>(${N.maps}[row + ${MAP.ORIGIN_X >> 2}u]);
    let depthRange = ${N.maps}[row + ${MAP.DEPTH_NEAR >> 2}u].xy;
    let p = toLight * vec4f(world, 1.0);
    let width = vsmLevelPageWidth(k);
    let x = i32(floor(p.x / width));
    let y = i32(floor(p.y / width));
    if (vsmInWindow(x, origin.x) && vsmInWindow(y, origin.y)) {
      let entry = ints.z + u32(vsmSunEntry(x, y));
      let word = ${N.pageTable}[entry].x;
      if ((word & ${hex(VALID)}) == ${hex(VALID)}) {
        let c = ${N.pageTable}[entry].y;
        let composite = c != ${hex(NO_PAGE)} && c < ${N.lists}[${COMPOSE_COUNT}u] && ${N.items}[${N.lists}[${COMPOSE_FIRST}u] + c].x == entry;
        var page = word & ${hex(PAGE_MASK)};
        var columns = u32(p1.z);
        if (composite) {
          page = c;
          columns = u32(p1.w);
        }
        let pageOrigin = vec2i(vec2u(page % columns, page / columns) * ${PAGE_TEXELS}u);
        let uv = p.xy / width - vec2f(f32(x), f32(y));
        let t = vec2f(uv.x, 1.0 - uv.y) * ${PAGE_TEXELS}.0;
        let at = clamp(vec2i(floor(t)), vec2i(0), vec2i(${PAGE_TEXELS - 1}));
        let range = depthRange.y - depthRange.x;
        return vec3f((p.z - depthRange.x) / range, mycoVsmPoolDepth(composite, pageOrigin + at), range);
      }
    }
    k += 1;
  }
  return vec3f(0.0, 0.0, -1.0);
}
`;

const LIGHT_ROW = LIGHT.WORDS / 4;

/** The local lights' lookup (after `VSM_RECEIVER_FUNCTIONS`, with `VSM_RECEIVER_LOCAL_DECLARATIONS`). */
export const VSM_RECEIVER_LOCAL_FUNCTIONS = /* wgsl */ `
fn mycoVsmToClip(m: u32) -> mat4x4f {
  let row = m * ${MAP_ROW}u;
  return mat4x4f(${N.maps}[row], ${N.maps}[row + 1u], ${N.maps}[row + 2u], ${N.maps}[row + 3u]);
}

/** Local map m's page at \`mip\` under clip-space point \`clip\`: the 2 × 2 compare, or −1 where it has no valid page. */
fn mycoVsmLocalPage(m: u32, mip: i32, clip: vec4f, columns: vec2f) -> f32 {
  if (clip.w <= 0.0) { return -1.0; }
  let ndc = clip.xy / clip.w;
  if (abs(ndc.x) > 1.0 || abs(ndc.y) > 1.0) { return -1.0; }
  let pages = vsmMipPages(mip);
  let x = vsmNdcPage(ndc.x, pages);
  let y = vsmNdcPage(ndc.y, pages);
  let table = bitcast<u32>(${N.maps}[m * ${MAP_ROW}u + ${MAP.TABLE >> 2}u].${"xyzw"[MAP.TABLE % 4]});
  let entry = table + u32(vsmLocalEntry(mip, x, y));
  let word = ${N.pageTable}[entry].x;
  if ((word & ${hex(VALID)}) != ${hex(VALID)}) { return -1.0; }
  let c = ${N.pageTable}[entry].y;
  let composite = c != ${hex(NO_PAGE)} && c < ${N.lists}[${COMPOSE_COUNT}u] && ${N.items}[${N.lists}[${COMPOSE_FIRST}u] + c].x == entry;
  var page = word & ${hex(PAGE_MASK)};
  var cols = u32(columns.x);
  if (composite) {
    page = c;
    cols = u32(columns.y);
  }
  let pageOrigin = vec2i(vec2u(page % cols, page / cols) * ${PAGE_TEXELS}u);
  let t = vsmLocalPageTexel(ndc, mip, x, y) - 0.5;
  let base = vec2i(floor(t));
  let d = clip.z / clip.w;
  let lo = vec2i(0);
  let hi = vec2i(${PAGE_TEXELS - 1});
  let s00 = select(0.0, 1.0, d <= mycoVsmPoolDepth(composite, pageOrigin + clamp(base, lo, hi)));
  let s10 = select(0.0, 1.0, d <= mycoVsmPoolDepth(composite, pageOrigin + clamp(base + vec2i(1, 0), lo, hi)));
  let s01 = select(0.0, 1.0, d <= mycoVsmPoolDepth(composite, pageOrigin + clamp(base + vec2i(0, 1), lo, hi)));
  let s11 = select(0.0, 1.0, d <= mycoVsmPoolDepth(composite, pageOrigin + clamp(base + vec2i(1, 1), lo, hi)));
  return vsmBilinear(vec4f(s00, s10, s01, s11), t - floor(t));
}

/** Local map m's depth at \`mip\` under clip-space point \`clip\`, at the nearest texel: −1 where it has no valid page. */
fn mycoVsmLocalDepth(m: u32, mip: i32, clip: vec4f, columns: vec2f) -> f32 {
  if (clip.w <= 0.0) { return -1.0; }
  let ndc = clip.xy / clip.w;
  if (abs(ndc.x) > 1.0 || abs(ndc.y) > 1.0) { return -1.0; }
  let pages = vsmMipPages(mip);
  let x = vsmNdcPage(ndc.x, pages);
  let y = vsmNdcPage(ndc.y, pages);
  let table = bitcast<u32>(${N.maps}[m * ${MAP_ROW}u + ${MAP.TABLE >> 2}u].${"xyzw"[MAP.TABLE % 4]});
  let entry = table + u32(vsmLocalEntry(mip, x, y));
  let word = ${N.pageTable}[entry].x;
  if ((word & ${hex(VALID)}) != ${hex(VALID)}) { return -1.0; }
  let c = ${N.pageTable}[entry].y;
  let composite = c != ${hex(NO_PAGE)} && c < ${N.lists}[${COMPOSE_COUNT}u] && ${N.items}[${N.lists}[${COMPOSE_FIRST}u] + c].x == entry;
  var page = word & ${hex(PAGE_MASK)};
  var cols = u32(columns.x);
  if (composite) {
    page = c;
    cols = u32(columns.y);
  }
  let pageOrigin = vec2i(vec2u(page % cols, page / cols) * ${PAGE_TEXELS}u);
  let at = clamp(vec2i(floor(vsmLocalPageTexel(ndc, mip, x, y))), vec2i(0), vec2i(${PAGE_TEXELS - 1}));
  return mycoVsmPoolDepth(composite, pageOrigin + at);
}

fn mycoVsmLocalDepths(record: u32, world: vec3f, footprint: f32, localBias: f32, columns: vec2f) -> vec4f {
  let none = vec4f(0.0, 0.0, 0.0, -1.0);
  let at = record * ${LIGHT_ROW}u;
  let sphere = ${N.lights}[at];
  let ints = bitcast<vec4u>(${N.lights}[at + ${LIGHT.FIRST_MAP >> 2}u]);
  let firstMap = ints.${"xyzw"[LIGHT.FIRST_MAP % 4]};
  let kind = i32(ints.${"xyzw"[LIGHT.KIND % 4]});
  if (!vsmLocalReaches(firstMap, world - sphere.xyz, sphere.w)) { return none; }
  let m = u32(vsmLocalMap(i32(firstMap), kind, world - sphere.xyz));
  let toClip = mycoVsmToClip(m);
  let clip = toClip * vec4f(world, 1.0);
  if (clip.w <= 0.0) { return none; }
  let source = toClip * vec4f(sphere.xyz, 1.0);
  let texel0 = ${N.maps}[m * ${MAP_ROW}u + ${MAP.TEXEL >> 2}u].${"xyzw"[MAP.TEXEL % 4]};
  for (var k = vsmLocalMip(footprint, clip.w, texel0, localBias); k < ${LOCAL_MIPS}; k++) {
    let d = mycoVsmLocalDepth(m, k, clip, columns);
    if (d >= 0.0) { return vec4f(source.z / clip.w, source.w / clip.w, clip.z / clip.w, d); }
  }
  return none;
}

fn mycoVsmLocalLight(record: u32, world: vec3f, normal: vec3f, footprint: f32, localBias: f32, normalBias: f32, columns: vec2f) -> f32 {
  let at = record * ${LIGHT_ROW}u;
  let sphere = ${N.lights}[at];
  let ints = bitcast<vec4u>(${N.lights}[at + ${LIGHT.FIRST_MAP >> 2}u]);
  let firstMap = ints.${"xyzw"[LIGHT.FIRST_MAP % 4]};
  let kind = i32(ints.${"xyzw"[LIGHT.KIND % 4]});
  let lightBias = ${N.lights}[at + ${LIGHT.NORMAL_BIAS >> 2}u].${"xyzw"[LIGHT.NORMAL_BIAS % 4]};
  if (!vsmLocalReaches(firstMap, world - sphere.xyz, sphere.w)) { return 1.0; }
  var n = vec3f(0.0);
  if (dot(normal, normal) > 0.0) { n = normalize(normal); }
  let m0 = u32(vsmLocalMap(i32(firstMap), kind, world - sphere.xyz));
  let w0 = (mycoVsmToClip(m0) * vec4f(world, 1.0)).w;
  if (w0 <= 0.0) { return 1.0; }
  let texel0 = ${N.maps}[m0 * ${MAP_ROW}u + ${MAP.TEXEL >> 2}u].${"xyzw"[MAP.TEXEL % 4]};
  for (var k = vsmLocalMip(footprint, w0, texel0, localBias); k < ${LOCAL_MIPS}; k++) {
    let texel = vsmLocalTexel(texel0, w0, k);
    let biased = world + n * (normalBias * texel + lightBias);
    let toLight = sphere.xyz - biased;
    let distance = length(toLight);
    if (distance <= texel) { return 1.0; }
    let m = u32(vsmLocalMap(i32(firstMap), kind, biased - sphere.xyz));
    let v = mycoVsmLocalPage(m, k, mycoVsmToClip(m) * vec4f(biased + toLight * (texel / distance), 1.0), columns);
    if (v >= 0.0) { return v; }
  }
  return 1.0;
}
`;
