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
 * References: Sundial (MIT, `increasinglyHuman/poqpoq-sundial` at `124a4fd`) `SundialBabylon.ts:1163-1177`.
 */
import { ENTRY_FLAGS, ITEM, LIST, LISTS, MAP, NO_PAGE, PAGE_ENTRY, PAGE_MASK } from "./layout";
import { PAGE_MATH, PAGE_TEXELS } from "./pageMath";

/** The names a material binds the lookup's resources under. */
export const VSM_RECEIVER_BINDINGS = {
  pageTable: "mycoVsmPageTable",
  maps: "mycoVsmMaps",
  lists: "mycoVsmLists",
  items: "mycoVsmItems",
  staticPool: "mycoVsmStaticPool",
  compositePool: "mycoVsmCompositePool",
} as const;

const N = VSM_RECEIVER_BINDINGS;
const MAP_ROW = MAP.WORDS / 4;
const COMPOSE_COUNT = LISTS.COMPOSE * LIST.WORDS + LIST.COUNT;
const COMPOSE_FIRST = LISTS.COMPOSE * LIST.WORDS + LIST.FIRST;
const VALID = ENTRY_FLAGS.ALLOCATED | ENTRY_FLAGS.VALID;
const hex = (n: number) => `0x${(n >>> 0).toString(16)}u`;

// The vector reads below take whole vec4s of the map row: check the layout still puts each where it reads it.
if (MAP.TO_LIGHT !== 0 || MAP.KIND !== 16 || MAP.LEVEL !== 17 || MAP.TABLE !== 18 || MAP.ORIGIN_X !== 20 || MAP.ORIGIN_Y !== 21 || MAP.DEPTH_NEAR !== 28 || MAP.DEPTH_FAR !== 29 || PAGE_ENTRY.STATIC !== 0 || PAGE_ENTRY.COMPOSITE !== 1 || ITEM.ENTRY !== 0) {
  throw new Error("vsm receiver: the map, page entry or item layout moved");
}

/** The resources' declarations (a material's processor gives them their groups and bindings). */
export const VSM_RECEIVER_DECLARATIONS = /* wgsl */ `var<storage, read> ${N.pageTable} : array<vec2u>;
var<storage, read> ${N.maps} : array<vec4f>;
var<storage, read> ${N.lists} : array<u32>;
var<storage, read> ${N.items} : array<vec2u>;
var ${N.staticPool}: texture_depth_2d;
var ${N.compositePool}: texture_depth_2d;
`;

/** The page math the lookup uses (`pageMath.ts`'s KSL), then the lookup. */
export const VSM_RECEIVER_FUNCTIONS = `${PAGE_MATH.text("wgsl")}

fn mycoVsmPoolDepth(composite: bool, at: vec2i) -> f32 {
  if (composite) { return textureLoad(${N.compositePool}, at, 0); }
  return textureLoad(${N.staticPool}, at, 0);
}

fn mycoVsmSun(world: vec3f, normal: vec3f, distance: f32, p0: vec4f, p1: vec4f) -> f32 {
  let levels = i32(p1.y);
  if (levels <= 0) { return 1.0; }
  let first = i32(bitcast<u32>(${N.maps}[${MAP.LEVEL >> 2}u].${"xyzw"[MAP.LEVEL % 4]}));
  let last = first + levels - 1;
  var n = vec3f(0.0);
  if (dot(normal, normal) > 0.0) { n = normalize(normal); }
  var k = vsmSunLevel(distance * p0.x + p0.y, first, last, p0.z);
  loop {
    if (k > last) { return 1.0; }
    let row = u32(k - first) * ${MAP_ROW}u;
    let toLight = mat4x4f(${N.maps}[row], ${N.maps}[row + 1u], ${N.maps}[row + 2u], ${N.maps}[row + 3u]);
    let ints = bitcast<vec4u>(${N.maps}[row + ${MAP.KIND >> 2}u]);
    let origin = bitcast<vec4i>(${N.maps}[row + ${MAP.ORIGIN_X >> 2}u]);
    let depthRange = ${N.maps}[row + ${MAP.DEPTH_NEAR >> 2}u].xy;
    let texel = vsmLevelTexel(k);
    let p = toLight * vec4f(world + n * (p0.w * texel + p1.x), 1.0);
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
        let t = vec2f(uv.x, 1.0 - uv.y) * ${PAGE_TEXELS}.0 - 0.5;
        let base = vec2i(floor(t));
        let f = t - floor(t);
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
    }
    k += 1;
  }
  return 1.0;
}
`;
