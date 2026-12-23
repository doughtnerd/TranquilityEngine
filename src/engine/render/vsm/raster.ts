/**
 * The page raster of the virtual shadow maps (ADR 0782 §4 "Raster", wave-2 task T11): the two depth pools and the raw
 * WebGPU pipelines that fill them, recorded on the renderer's encoder after a view's `encodeView`. Renderer-neutral:
 * it takes a raw device and the core's buffers (`VirtualShadows.buffers`), and the vertex and index buffers each bin
 * draws (the Babylon side hands it Babylon's own `GPUBuffer`s: `spikes/vsm-buffers/`). Internal: not public API.
 *
 * **Two render passes a view**, one per pool (WebGPU can't sample a texture it is drawing into):
 * 1. **Static pool:** the clear (one quad per page of the render list, `quadArgs[CLEAR]`, far depth, compare `always`),
 *    then every static bin's casters into the pages being drawn.
 * 2. **Composite pool:** the compose (one quad per page of the compose list, `quadArgs[COMPOSE]`: the static page's depth
 *    copied by `frag_depth`, as Sundial `raster.ts:135-137`), then every composite bin's movers over it.
 *
 * **A caster draw** is one `drawIndexedIndirect` per bin over the GPU-written arguments (`drawArgs`, `argsOffset`):
 * instance `i` is pair `bins[bin].start + i` (no `indirect-first-instance`). The vertex shader reads the pair, the
 * caster's world matrix and the page's map, transforms the vertex into the map (a sun level's orthographic light space,
 * or a local map's clip space), scales and offsets it into the page's 128² rectangle of its pool, and keeps the
 * triangle inside the rectangle by a fragment `discard` (D34: 1.8× faster than clip distances on RDNA 3.5) or, with
 * `rasterClip: "clipDistances"` on a device with the feature, by four clip distances and no fragment stage (Sundial
 * `raster.ts:36-77`). Depth compare `less`, so early depth and compression work. Clip-space x and y are linear in the
 * page placement, so a local map's perspective interpolates correctly.
 *
 * **Bins** come from the caster feed: one per geometry for opaque and skinned casters, per geometry and material for
 * cutout ones, and per pool (a mover's bin draws into the composite pool, a still caster's into the static pool), so
 * every pair of a bin goes to its bin's pool. A skinned caster draws the skinning kernel's output (ADR 0370) as a
 * rigid draw of this frame's pose: the opaque program over that buffer's layout. A cutout bin adds the UV stream and
 * the material's alpha texture, its channel, UV transform and cutoff (the plain threshold, as cascades use; 0779 §3).
 *
 * **Heightfield casters** (ADR 0823, `VsmRasterBin.field`): a bin whose vertices are a flat patch grid lifted to a heights
 * texture, as a terrain's are. Its program reads the patch's place in the field from the caster's world (through the
 * bin's `toField`), loads the sample under the vertex and lifts it before the caster's world places it, so a terrain is
 * a still caster of the static pool like any other and not a page draw.
 *
 * **Cluster casters** (wave 5, T25, `setClusters`): after each pool's bins, one `drawIndirect` of the cluster pairs
 * (`clusterPairs.ts`), instance `i` the pool's pair `i`, its vertex pulled from the cluster pipeline's buffers
 * (`render/clusters/`'s `clusterPull`), placed and clipped as a classic caster's vertex. Bundles are recorded again when
 * the cluster buffers are replaced (`ClusterDrawBuffers.version`).
 *
 * **Babylon-path casters** (wave 5, T26, `setPageDraws`): last in the composite pass, a quad per composed page that a
 * slot of the scratch atlas holds, its depth kept where nearer (`pageDraws.ts`).
 *
 * **Pipelines** are cached by program and vertex layout (stride and format: the attribute is read at offset 0 and the
 * layout's offset is the vertex buffer's binding offset), so a scene has a handful.
 *
 * **Bundles.** Each pass replays one `GPURenderBundle` recorded when the bin set changes (`setBin`), over arguments the
 * culling writes each view (ADR 0782 §4, 0734's rule). A still scene replays them with zero instances. Per frame,
 * nothing is allocated: pass descriptors, the bundle arrays and the per-bin uniform offsets are made once.
 *
 * Page placement: physical page `p` of a pool `columns` pages wide sits at texel `(p mod columns, p div columns) × 128`.
 * Within a page, light-space y grows up and texel rows down (`pageMath.ts`'s convention): page uv (u, v) is texel
 * `origin + (u, 1 − v) × 128`. A sun level's depth is `(z − depthNear) / (depthFar − depthNear)` with z along the light;
 * a local map's is its clip depth. The projection (`project.ts`) and forward lookups (`receiver.ts`) read the same.
 *
 * References: Sundial (MIT, `increasinglyHuman/poqpoq-sundial` at `124a4fd`) `src/core/raster.ts:36-77, 135-137`;
 * Unreal Engine's VSM documentation (static and dynamic depth).
 */
import { clusterPullWgsl, CLUSTER_DRAW_BINDINGS, CLUSTER_DRAW_LAYOUT, type ClusterDrawBuffers } from "../clusters/index";
import type { VirtualShadowTier } from "../lights/virtualShadowRules";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import type { VirtualShadows, VsmBinId } from "./index";
import { BOX_BOUNDS_WGSL } from "./kernel";
import { QUAD_ARGS, QUAD_VERTICES, QUADS, vsmWgsl } from "./layout";
import { PAGE_DRAWS } from "./pageDraws";
import { PAGE_TEXELS } from "./pageMath";
import { VSM_RULES } from "./rules";

/** A vertex attribute's format the raster reads positions and UVs in. */
export type VsmVertexFormat = "float32x2" | "float32x3" | "float32x4" | "float16x2" | "float16x4";

/** Where a bin's vertex attribute lies in its buffer. */
export interface VsmVertexStream {
  readonly buffer: GpuBuffer;
  /** Bytes from one vertex to the next. */
  readonly stride: number;
  /** The first vertex's attribute, in bytes from the buffer's start (a multiple of 4). */
  readonly offset: number;
  readonly format: VsmVertexFormat;
}

/**
 * How a bin is drawn: opaque and skinned casters by depth alone, cutout ones with their material's alpha test, a
 * heightfield's with its vertices lifted to its heights first.
 */
export type VsmCasterKind = "opaque" | "cutout" | "skinned" | "heightfield";

/** A cutout bin's alpha source (its material's albedo or opacity texture). */
export interface VsmAlphaSource {
  /** A `texture_2d<f32>` view and a filtering sampler for it. */
  readonly view: unknown;
  readonly sampler: unknown;
  /** The channel holding alpha: 0 r … 3 a. */
  readonly channel: 0 | 1 | 2 | 3;
  /** Texels below it are cut (the material's alpha cutoff). */
  readonly cutoff: number;
  /** UV scale (u, v) and offset (u, v) of the texture. */
  readonly transform: ArrayLike<number>;
}

/**
 * A heightfield bin's heights and where its patches lie (ADR 0823). The bin's positions are a unit grid in x and z at
 * y = 0 with skirt vertices at y = −1; a caster's world is the field's world × the patch's matrix (scale x and z: the
 * patch's span; translation x and z: its corner; scale y: its skirt's depth).
 */
export interface VsmHeightfield {
  /**
   * A `texture_2d<f32>` view of the heights, `size[3]` texels a side: a 16-bit sample a texel, high byte in r and low
   * byte in g, so a height is `(r × 65280 + g × 255) / 65535 × size[2]`.
   */
  readonly view: unknown;
  /** The field's extent along x and z, the height of a full sample, and samples a side. */
  readonly size: ArrayLike<number>;
  /** World to the field's local space (column-major, 16): the inverse of the field's world matrix. */
  readonly toField: ArrayLike<number>;
}

/** What one bin draws (`VirtualShadows.addBin`'s bin). */
export interface VsmRasterBin {
  /** The pool its pairs go to: still casters' bins `static`, movers' (skinned, animated, moved lately) `composite`. */
  readonly pool: "static" | "composite";
  readonly kind: VsmCasterKind;
  readonly position: VsmVertexStream;
  readonly index: { readonly buffer: GpuBuffer; readonly format: "uint16" | "uint32" };
  /** Cutout bins: the UV stream and the alpha source. */
  readonly uv?: VsmVertexStream;
  readonly alpha?: VsmAlphaSource;
  /** Heightfield bins: the heights and the field's place. */
  readonly field?: VsmHeightfield;
}

/** What `VsmRaster` takes. */
export interface VsmRasterOptions {
  readonly tier: VirtualShadowTier;
  /** Bins (`VsmCapacities.bins`). */
  readonly bins: number;
  /** Whether the device was made with `clip-distances` (the tier's `rasterClip: "clipDistances"` needs it). */
  readonly clipDistances: boolean;
}

/**
 * The cluster pairs the raster draws (ADR 0782 §4 "The cluster path", wave-5 task T25; `clusterPairs.ts`): the cluster
 * pipeline's buffers the pulled vertex stage reads (ADR 0781), the pairs (`VsmPair` with `CASTER` a visible-cluster slot;
 * the static pool's in the first half, the composite pool's in the second) and their two `drawIndirect` records.
 */
export interface VsmRasterClusters {
  readonly buffers: Pick<ClusterDrawBuffers, "pool" | "clusters" | "instances" | "visible" | "version">;
  readonly pairs: GpuBuffer;
  /** Two `drawIndirect` records (4 words each): the static pool's, then the composite pool's. */
  readonly args: GpuBuffer;
  /** Pairs `pairs` holds (each pool half). */
  readonly capacity: number;
}

/** A pool texture and its view. */
export interface VsmPool {
  readonly texture: unknown;
  /** A view of its depth (`texture_depth_2d`). */
  readonly view: unknown;
  readonly width: number;
  readonly height: number;
  /** Pages a row. */
  readonly columns: number;
}

// The few WebGPU types used (the DOM lib in this TypeScript has none).
/* eslint-disable @typescript-eslint/no-explicit-any */
interface RenderDevice extends GpuDevice {
  createRenderPipeline(d: any): any;
  createSampler?(d?: any): any;
  createRenderBundleEncoder(d: any): BundleEncoder;
}
interface BundleEncoder {
  setPipeline(p: any): void;
  setBindGroup(i: number, g: any, offsets?: readonly number[]): void;
  setVertexBuffer(slot: number, b: GpuBuffer, offset?: number): void;
  setIndexBuffer(b: GpuBuffer, format: string): void;
  drawIndirect(b: GpuBuffer, offset: number): void;
  drawIndexedIndirect(b: GpuBuffer, offset: number): void;
  finish(d?: any): any;
}
/** An encoder that begins render passes (`GPUCommandEncoder`). */
export interface VsmRenderEncoder {
  beginRenderPass(d: any): { executeBundles(bundles: readonly any[]): void; end(): void };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** GPUTextureUsage. */
const TEXTURE = { TEXTURE_BINDING: 0x04, RENDER_ATTACHMENT: 0x10 } as const;
/** GPUBufferUsage. */
const BUFFER = { UNIFORM: 0x40, COPY_DST: 0x08 } as const;
/** GPUShaderStage. */
const STAGE = { VERTEX: 0x1, FRAGMENT: 0x2 } as const;
/** A bin's uniform slot (`minUniformBufferOffsetAlignment`'s guaranteed 256). */
const DRAW_SLOT_BYTES = 256;
/** `VsmRasterDraw`'s words: bin, channel, cutoff (f32), pad, the UV transform (vec4f), then a heightfield's size (vec4f) and `toField` (mat4x4f). */
const DRAW_WORDS = 28;
/** Where a heightfield's size and `toField` start in `VsmRasterDraw`, in words. */
const DRAW_FIELD = 8;
const DRAW_TO_FIELD = 12;
/** `VsmRasterParams`'s words. */
const PARAM_WORDS = 8;
/** Bytes of one of the cluster pairs' `drawIndirect` records. */
const CLUSTER_ARGS_BYTES = 16;

/** The pipelines' programs. */
type Program = "opaque" | "cutout" | "heightfield";

/** The raster's shared WGSL: the records, the rules and page math, the bindings every caster program reads. */
function casterHeader(program: Program, clip: boolean): string {
  return [
    clip ? "enable clip_distances;" : "",
    vsmWgsl(),
    VSM_RULES.text("wgsl"),
    RASTER_STRUCTS,
    `@group(0) @binding(0) var<uniform> raster: VsmRasterParams;
@group(0) @binding(1) var<storage, read> pairs: array<VsmPair>;
@group(0) @binding(2) var<storage, read> casters: array<VsmCaster>;
@group(0) @binding(3) var<storage, read> pageTable: array<VsmPageEntry>;
@group(0) @binding(4) var<storage, read> maps: array<VsmMap>;
@group(0) @binding(5) var<storage, read> bins: array<VsmBin>;
@group(1) @binding(0) var<uniform> draw: VsmRasterDraw;`,
    program === "cutout" ? "@group(2) @binding(0) var alphaTexture: texture_2d<f32>;\n@group(2) @binding(1) var alphaSampler: sampler;" : "",
    program === "heightfield" ? FIELD_WGSL : "",
    BOX_BOUNDS_WGSL,
    PLACE_WGSL,
  ].join("\n\n");
}

const RASTER_STRUCTS = /* wgsl */ `
struct VsmRasterParams {
  staticSize: vec2f,
  compositeSize: vec2f,
  staticColumns: u32,
  compositeColumns: u32,
  pad0: u32,
  pad1: u32,
}

struct VsmRasterDraw {
  bin: u32,
  channel: u32,
  cutoff: f32,
  pad: u32,
  uvTransform: vec4f,
  /** A heightfield bin: extent x and z, the height of a full sample, samples a side; and world to field-local. */
  field: vec4f,
  toField: mat4x4f,
}
`;

/**
 * A heightfield vertex lifted (ADR 0823), as the terrain's own vertex stage lifts it (`terrainMaterial.ts`): the
 * patch's matrix is the caster's world in the field's space, the vertex's sample is the one nearest its place in the
 * field (clamped to it), and a skirt vertex (y = −1) hangs the patch's y scale below the surface. The result is in the
 * patch's space (y over the y scale), for the caster's world to place.
 */
const FIELD_WGSL = /* wgsl */ `
@group(2) @binding(0) var fieldHeights: texture_2d<f32>;

fn vsmFieldHeight(g: vec2f) -> f32 {
  let t = textureLoad(fieldHeights, vec2i(clamp(g, vec2f(0.0), vec2f(draw.field.w - 1.0))), 0);
  return (t.r * 65280.0 + t.g * 255.0) / 65535.0 * draw.field.z;
}

fn vsmFieldLift(position: vec3f, world: mat4x4f) -> vec4f {
  let inField = draw.toField * world;
  let cell = draw.field.xy / (draw.field.w - 1.0);
  let local = vec2f(inField[3].x + position.x * inField[0].x, inField[3].z + position.z * inField[2].z);
  let depth = max(inField[1].y, 1e-4);
  let skirt = select(0.0, 1.0, position.y < -0.5);
  return vec4f(position.x, (vsmFieldHeight(floor(local / cell + 0.5)) - skirt * depth) / depth, position.z, 1.0);
}
`;

/**
 * The placement every raster program shares: a physical page's texel origin, and a map-space position (x, y in page
 * uv × w, z, w) placed in that page of its pool as clip space, with the page's texel rectangle.
 */
const PLACE_WGSL = /* wgsl */ `
fn vsmPoolOrigin(page: u32, columns: u32) -> vec2f {
  return vec2f(f32(page % columns), f32(page / columns)) * ${PAGE_TEXELS}.0;
}

/** A pair's physical page: the static page of its entry, or its composite page. */
fn vsmPairPage(pair: VsmPair) -> u32 {
  if (pair.pool == VSM_POOL_COMPOSITE) { return pageTable[pair.entry].composite; }
  return pageTable[pair.entry].staticPage & VSM_PAGE_MASK;
}

/** A world position in pair's map: page uv × w in xy (y up), depth in z, w. */
fn vsmMapPosition(pair: VsmPair, world: vec4f) -> vec4f {
  let m = pair.map;
  let rect = vsmPageRect(m, pair.entry - maps[m].table);
  let l = maps[m].toLight * world;
  if (maps[m].kind == VSM_MAP_SUN) {
    return vec4f((l.xy - rect.xy) / (rect.zw - rect.xy), (l.z - maps[m].depthNear) / (maps[m].depthFar - maps[m].depthNear), 1.0);
  }
  return vec4f((l.xy - rect.xy * l.w) / (rect.zw - rect.xy), l.z, l.w);
}

struct VsmPlaced {
  clip: vec4f,
  /** The page's texels: x0, y0, x1, y1. */
  rect: vec4f,
  /** Signed distances (× w) to the rectangle's four edges, inside ≥ 0. */
  edges: vec4f,
}

fn vsmPlace(p: vec4f, page: u32, pool: u32) -> VsmPlaced {
  var size = raster.staticSize;
  var columns = raster.staticColumns;
  if (pool == VSM_POOL_COMPOSITE) {
    size = raster.compositeSize;
    columns = raster.compositeColumns;
  }
  let origin = vsmPoolOrigin(page, columns);
  let w = p.w;
  let tx = origin.x * w + p.x * ${PAGE_TEXELS}.0;
  let ty = origin.y * w + (w - p.y) * ${PAGE_TEXELS}.0;
  var o: VsmPlaced;
  o.clip = vec4f(tx / size.x * 2.0 - w, w - ty / size.y * 2.0, p.z, w);
  o.rect = vec4f(origin, origin + vec2f(${PAGE_TEXELS}.0));
  o.edges = vec4f(tx - origin.x * w, (origin.x + ${PAGE_TEXELS}.0) * w - tx, ty - origin.y * w, (origin.y + ${PAGE_TEXELS}.0) * w - ty);
  return o;
}

fn vsmOutside(position: vec4f, rect: vec4f) -> bool {
  return any(position.xy < rect.xy) || any(position.xy >= rect.zw);
}
`;

/** A caster program's WGSL: `vs` and, unless clipped and opaque, `fs`. */
function casterProgram(program: Program, clip: boolean): string {
  const cutout = program === "cutout";
  const local = program === "heightfield" ? "vsmFieldLift(position, world)" : "vec4f(position, 1.0)";
  const out = [
    "struct VsmRasterOut {",
    "  @builtin(position) position: vec4f,",
    "  @location(0) @interpolate(flat) rect: vec4f,",
    cutout ? "  @location(1) uv: vec2f," : "",
    clip ? "  @builtin(clip_distances) edges: array<f32, 4>," : "",
    "}",
    // The fragment's inputs (a fragment stage can't take \`clip_distances\`).
    "struct VsmRasterIn {",
    "  @builtin(position) position: vec4f,",
    "  @location(0) @interpolate(flat) rect: vec4f,",
    cutout ? "  @location(1) uv: vec2f," : "",
    "}",
  ].join("\n");
  const vertex = `
@vertex
fn vs(@location(0) position: vec3f, ${cutout ? "@location(1) uv: vec2f, " : ""}@builtin(instance_index) instance: u32) -> VsmRasterOut {
  let pair = pairs[bins[draw.bin].start + instance];
  let world = casters[pair.caster].world;
  let placed = vsmPlace(vsmMapPosition(pair, world * ${local}), vsmPairPage(pair), pair.pool);
  var o: VsmRasterOut;
  o.position = placed.clip;
  o.rect = placed.rect;
${cutout ? "  o.uv = uv * draw.uvTransform.xy + draw.uvTransform.zw;" : ""}
${clip ? "  o.edges = array<f32, 4>(placed.edges.x, placed.edges.y, placed.edges.z, placed.edges.w);" : ""}
  return o;
}
`;
  // The alpha is sampled before any discard (implicit derivatives need uniform control flow).
  const fragment = cutout
    ? `
@fragment
fn fs(o: VsmRasterIn) {
  let alpha = textureSample(alphaTexture, alphaSampler, o.uv)[draw.channel];
  if (alpha < draw.cutoff) { discard; }
${clip ? "" : "  if (vsmOutside(o.position, o.rect)) { discard; }"}
}
`
    : clip
      ? ""
      : `
@fragment
fn fs(o: VsmRasterIn) {
  if (vsmOutside(o.position, o.rect)) { discard; }
}
`;
  return [casterHeader(program, clip), out, vertex, fragment].join("\n");
}

/**
 * The cluster pairs' program (T25): instance `i` is pair `draw.bin + i` (the pool's half), whose `caster` is a slot of
 * the cluster pipeline's visible list; the vertex is pulled from the cluster buffers (`clusterPull`, ADR 0781 §4 step
 * 6), a triangle past the cluster's count is NaN and dropped, and the rest is a caster's: into the pair's map, placed in
 * its page, kept inside the page's rectangle. Faces aren't culled, as for classic casters.
 */
function clusterProgram(clip: boolean): string {
  return [
    clip ? "enable clip_distances;" : "",
    vsmWgsl(),
    VSM_RULES.text("wgsl"),
    RASTER_STRUCTS,
    `@group(0) @binding(0) var<uniform> raster: VsmRasterParams;
@group(0) @binding(1) var<storage, read> pairs: array<VsmPair>;
@group(0) @binding(2) var<storage, read> pageTable: array<VsmPageEntry>;
@group(0) @binding(3) var<storage, read> maps: array<VsmMap>;
@group(1) @binding(0) var<uniform> draw: VsmRasterDraw;`,
    clusterPullWgsl(2),
    BOX_BOUNDS_WGSL,
    PLACE_WGSL,
    `struct VsmRasterOut {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) rect: vec4f,
${clip ? "  @builtin(clip_distances) edges: array<f32, 4>," : ""}
}
struct VsmRasterIn {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) rect: vec4f,
}

@vertex
fn vs(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> VsmRasterOut {
  let pair = pairs[draw.bin + instance];
  clusterPull(vertex, pair.caster);
  let placed = vsmPlace(vsmMapPosition(pair, clusterPulled.world * vec4f(clusterPulled.position, 1.0)), vsmPairPage(pair), pair.pool);
  var o: VsmRasterOut;
  o.position = placed.clip;
  o.rect = placed.rect;
${clip ? "  o.edges = array<f32, 4>(placed.edges.x, placed.edges.y, placed.edges.z, placed.edges.w);" : ""}
  return o;
}
${clip ? "" : `
@fragment
fn fs(o: VsmRasterIn) {
  if (vsmOutside(o.position, o.rect)) { discard; }
}
`}`,
  ].join("\n\n");
}

const QUAD_WGSL = /* wgsl */ `
/** Corner \`v\` (0…5) of a page's two triangles, 0 or 1 on each axis. */
fn vsmQuadCorner(v: u32) -> vec2f {
  let c = array<vec2f, ${QUAD_VERTICES}>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0));
  return c[v];
}

fn vsmQuadClip(page: u32, corner: vec2f, size: vec2f, columns: u32, depth: f32) -> vec4f {
  let texel = vsmPoolOrigin(page, columns) + corner * ${PAGE_TEXELS}.0;
  return vec4f(texel.x / size.x * 2.0 - 1.0, 1.0 - texel.y / size.y * 2.0, depth, 1.0);
}

fn vsmPoolOrigin(page: u32, columns: u32) -> vec2f {
  return vec2f(f32(page % columns), f32(page / columns)) * ${PAGE_TEXELS}.0;
}
`;

/** The clear: a quad per page of the render list into the static pool, at the far depth (no fragment stage). */
const CLEAR_PROGRAM = [
  vsmWgsl(),
  RASTER_STRUCTS,
  `@group(0) @binding(0) var<uniform> raster: VsmRasterParams;
@group(0) @binding(1) var<storage, read> lists: array<VsmList>;
@group(0) @binding(2) var<storage, read> items: array<VsmItem>;
@group(0) @binding(3) var<storage, read> pageTable: array<VsmPageEntry>;`,
  QUAD_WGSL,
  `
@vertex
fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> @builtin(position) vec4f {
  let item = items[lists[VSM_LIST_RENDER].first + i];
  let page = pageTable[item.entry].staticPage & VSM_PAGE_MASK;
  return vsmQuadClip(page, vsmQuadCorner(v), raster.staticSize, raster.staticColumns, 1.0);
}
`,
].join("\n\n");

/** The compose: a quad per page of the compose list into the composite pool, its static page's depth by `frag_depth`. */
const COMPOSE_PROGRAM = [
  vsmWgsl(),
  RASTER_STRUCTS,
  `@group(0) @binding(0) var<uniform> raster: VsmRasterParams;
@group(0) @binding(1) var<storage, read> lists: array<VsmList>;
@group(0) @binding(2) var<storage, read> items: array<VsmItem>;
@group(0) @binding(3) var<storage, read> pageTable: array<VsmPageEntry>;
@group(0) @binding(4) var staticPool: texture_depth_2d;`,
  QUAD_WGSL,
  `
struct VsmComposeOut {
  @builtin(position) position: vec4f,
  /** The static page's texel origin minus the composite page's. */
  @location(0) @interpolate(flat) shift: vec2f,
}

@vertex
fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> VsmComposeOut {
  let item = items[lists[VSM_LIST_COMPOSE].first + i];
  let source = pageTable[item.entry].staticPage & VSM_PAGE_MASK;
  var o: VsmComposeOut;
  o.position = vsmQuadClip(i, vsmQuadCorner(v), raster.compositeSize, raster.compositeColumns, 0.0);
  o.shift = vsmPoolOrigin(source, raster.staticColumns) - vsmPoolOrigin(i, raster.compositeColumns);
  return o;
}

@fragment
fn fs(o: VsmComposeOut) -> @builtin(frag_depth) f32 {
  return textureLoad(staticPool, vec2i(o.position.xy + o.shift), 0);
}
`,
].join("\n\n");

/**
 * The page draws' merge (T26, `pageDraws.ts`): a quad per page of the compose list into the composite pool, as the compose,
 * where a slot of the scratch atlas holds that page (the renderer drew the Babylon-path casters there); its depth, nearer
 * than what the page holds, is kept. A page no slot holds draws nothing (its quad falls outside the clip square).
 */
const MERGE_PROGRAM = [
  vsmWgsl(),
  RASTER_STRUCTS,
  `@group(0) @binding(0) var<uniform> raster: VsmRasterParams;
@group(0) @binding(1) var<storage, read> lists: array<VsmList>;
@group(0) @binding(2) var<storage, read> items: array<VsmItem>;
@group(0) @binding(3) var<storage, read> slots: array<u32>;
@group(0) @binding(4) var scratch: texture_depth_2d;`,
  QUAD_WGSL,
  `
struct VsmMergeOut {
  @builtin(position) position: vec4f,
  /** The slot's texel origin minus the composite page's. */
  @location(0) @interpolate(flat) shift: vec2f,
  @location(1) @interpolate(flat) reverse: u32,
}

@vertex
fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> VsmMergeOut {
  let item = items[lists[VSM_LIST_COMPOSE].first + i];
  let count = slots[${PAGE_DRAWS.COUNT}u];
  let columns = max(slots[${PAGE_DRAWS.COLUMNS}u], 1u);
  var found = count;
  for (var s = 0u; s < count; s++) {
    let at = ${PAGE_DRAWS.HEADER}u + s * ${PAGE_DRAWS.SLOT_WORDS}u;
    if (slots[at + ${PAGE_DRAWS.MAP}u] == item.map && slots[at + ${PAGE_DRAWS.ENTRY}u] == item.entry) {
      found = s;
      break;
    }
  }
  var o: VsmMergeOut;
  o.reverse = slots[${PAGE_DRAWS.REVERSE}u];
  if (found == count) {
    o.position = vec4f(2.0, 2.0, 2.0, 1.0);
    o.shift = vec2f(0.0);
    return o;
  }
  o.position = vsmQuadClip(i, vsmQuadCorner(v), raster.compositeSize, raster.compositeColumns, 0.0);
  o.shift = vsmPoolOrigin(found, columns) - vsmPoolOrigin(i, raster.compositeColumns);
  return o;
}

@fragment
fn fs(o: VsmMergeOut) -> @builtin(frag_depth) f32 {
  var d = textureLoad(scratch, vec2i(o.position.xy + o.shift), 0);
  if (o.reverse != 0u) {
    d = 1.0 - d;
  }
  if (d >= 1.0) {
    discard;
  }
  return d;
}
`,
].join("\n\n");

/** What the page draws' merge reads (`VsmRaster.setPageDraws`). */
export interface VsmRasterPages {
  /** The slot table (`PAGE_DRAWS`, storage). */
  readonly table: GpuBuffer;
  /** The scratch atlas's depth view (`texture_depth_2d`), `PAGE_TEXELS` a slot. */
  readonly scratch: unknown;
}

/** A bin as set, and what its draws bind. */
interface Bin {
  readonly draw: VsmRasterBin;
  readonly pipeline: unknown;
  /** Its own bind group (group 2): a cutout bin's alpha texture and sampler, a heightfield bin's heights. */
  readonly ownGroup: unknown;
  readonly cutout: boolean;
}

/** One device's page raster (see the head of this file). */
export class VsmRaster {
  /** The static pool (every resident page, still casters) and the composite pool (pages with movers). */
  readonly staticPool: VsmPool;
  readonly compositePool: VsmPool;
  /** Compile errors of every program (empty when they compiled). */
  readonly compiled: Promise<string[]>;
  /** The clip the casters are drawn with (`discard` unless the tier asks for clip distances and the device has them). */
  readonly clip: "discard" | "clipDistances";
  private readonly device: RenderDevice;
  private readonly params: GpuBuffer;
  private readonly drawUniforms: GpuBuffer;
  private readonly drawWords: Uint32Array;
  private readonly drawFloats: Float32Array;
  private readonly modules = new Map<string, unknown>();
  private readonly pipelines = new Map<string, unknown>();
  private readonly layouts: { caster: unknown; draw: unknown; alpha: unknown; field: unknown; quad: unknown; compose: unknown; cluster: unknown; pull: unknown; merge: unknown };
  /** The page draws' merge (T26): what it reads, its bind group and pipeline (made when first set). */
  private pages: VsmRasterPages | null = null;
  private mergeGroup: unknown = null;
  private mergePipeline: unknown = null;
  private readonly casterGroups: { static: unknown; composite: unknown };
  private readonly drawGroup: unknown;
  private readonly clearPipeline: unknown;
  private readonly composePipeline: unknown;
  private readonly clearGroup: unknown;
  private readonly composeGroup: unknown;
  private readonly bins: (Bin | null)[];
  private readonly offsets: number[][];
  private readonly errors: Promise<string[]>[] = [];
  private bundles: { static: unknown[]; composite: unknown[] } | null = null;
  private readonly passes: { static: object; composite: object };
  /** The cluster pairs drawn (T25), what they bind, and the cluster buffers' version the pull group was made for. */
  private clusters: VsmRasterClusters | null = null;
  private clusterGroup: unknown = null;
  private pullGroup: unknown = null;
  private pullVersion = -1;
  private clusterPipeline: unknown = null;
  /** The draw slots of the cluster pairs' two draws (after the bins'). */
  private readonly clusterOffsets: { static: number[]; composite: number[] };

  constructor(
    device: GpuDevice,
    private readonly shadows: VirtualShadows,
    options: VsmRasterOptions,
  ) {
    const d = (this.device = device as RenderDevice);
    const tier = options.tier;
    this.clip = tier.rasterClip === "clipDistances" && options.clipDistances ? "clipDistances" : "discard";
    const pool = (name: string, width: number, height: number): VsmPool => {
      const texture = d.createTexture!({ label: `vsm ${name} pool`, size: [width, height], format: "depth32float", usage: TEXTURE.RENDER_ATTACHMENT | TEXTURE.TEXTURE_BINDING });
      return { texture, view: texture.createView({ label: `vsm ${name} pool` }), width, height, columns: width / PAGE_TEXELS };
    };
    this.staticPool = pool("static", tier.staticPool.width, tier.staticPool.height);
    this.compositePool = pool("composite", tier.compositePool.width, tier.compositePool.height);

    // The pools' sizes, once.
    this.params = d.createBuffer({ label: "vsm raster", size: PARAM_WORDS * 4, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    const words = new ArrayBuffer(PARAM_WORDS * 4);
    new Float32Array(words, 0, 4).set([this.staticPool.width, this.staticPool.height, this.compositePool.width, this.compositePool.height]);
    new Uint32Array(words, 16, 2).set([this.staticPool.columns, this.compositePool.columns]);
    d.queue.writeBuffer(this.params, 0, words);

    // A slot a bin, then the cluster pairs' two (static, composite).
    this.drawUniforms = d.createBuffer({ label: "vsm raster draws", size: (options.bins + 2) * DRAW_SLOT_BYTES, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.drawWords = new Uint32Array(DRAW_WORDS);
    this.drawFloats = new Float32Array(this.drawWords.buffer);
    this.bins = new Array<Bin | null>(options.bins).fill(null);
    this.offsets = Array.from({ length: options.bins }, (_, b) => [b * DRAW_SLOT_BYTES]);
    this.clusterOffsets = { static: [options.bins * DRAW_SLOT_BYTES], composite: [(options.bins + 1) * DRAW_SLOT_BYTES] };

    const storage = (binding: number, visibility = STAGE.VERTEX) => ({ binding, visibility, buffer: { type: "read-only-storage" } });
    const uniform = (binding: number, visibility: number, dynamic = false) => ({ binding, visibility, buffer: { type: "uniform", hasDynamicOffset: dynamic } });
    const layout = (entries: object[]) => d.createBindGroupLayout!({ entries });
    this.layouts = {
      caster: layout([uniform(0, STAGE.VERTEX), storage(1), storage(2), storage(3), storage(4), storage(5)]),
      draw: layout([uniform(0, STAGE.VERTEX | STAGE.FRAGMENT, true)]),
      alpha: layout([
        { binding: 0, visibility: STAGE.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 1, visibility: STAGE.FRAGMENT, sampler: { type: "filtering" } },
      ]),
      field: layout([{ binding: 0, visibility: STAGE.VERTEX, texture: { sampleType: "float" } }]),
      quad: layout([uniform(0, STAGE.VERTEX), storage(1), storage(2), storage(3)]),
      compose: layout([uniform(0, STAGE.VERTEX | STAGE.FRAGMENT), storage(1), storage(2), storage(3), { binding: 4, visibility: STAGE.FRAGMENT, texture: { sampleType: "depth" } }]),
      cluster: layout([uniform(0, STAGE.VERTEX), storage(1), storage(2), storage(3)]),
      pull: layout(CLUSTER_DRAW_LAYOUT.entries as unknown as object[]),
      merge: layout([uniform(0, STAGE.VERTEX | STAGE.FRAGMENT), storage(1), storage(2), storage(3), { binding: 4, visibility: STAGE.FRAGMENT, texture: { sampleType: "depth" } }]),
    };
    const b = shadows.buffers;
    const casterGroup = (label: string) =>
      d.createBindGroup({
        label,
        layout: this.layouts.caster,
        entries: [
          { binding: 0, resource: { buffer: this.params } },
          { binding: 1, resource: { buffer: b.pairs } },
          { binding: 2, resource: { buffer: b.casters } },
          { binding: 3, resource: { buffer: b.pageTable } },
          { binding: 4, resource: { buffer: b.maps } },
          { binding: 5, resource: { buffer: b.bins } },
        ],
      });
    // One group serves both pools (the pair says which); two names keep the bundles' state apart.
    const group = casterGroup("vsm casters");
    this.casterGroups = { static: group, composite: group };
    this.drawGroup = d.createBindGroup({ label: "vsm raster draw", layout: this.layouts.draw, entries: [{ binding: 0, resource: { buffer: this.drawUniforms, size: DRAW_WORDS * 4 } }] });
    const quadEntries = [
      { binding: 0, resource: { buffer: this.params } },
      { binding: 1, resource: { buffer: b.lists } },
      { binding: 2, resource: { buffer: b.items } },
      { binding: 3, resource: { buffer: b.pageTable } },
    ];
    this.clearGroup = d.createBindGroup({ label: "vsm raster clear", layout: this.layouts.quad, entries: quadEntries });
    this.composeGroup = d.createBindGroup({ label: "vsm raster compose", layout: this.layouts.compose, entries: [...quadEntries, { binding: 4, resource: this.staticPool.view }] });

    const depth = (compare: string, write = true) => ({ format: "depth32float", depthWriteEnabled: write, depthCompare: compare });
    const clearModule = this.module("vsm raster clear", CLEAR_PROGRAM);
    this.clearPipeline = d.createRenderPipeline({
      label: "vsm raster clear",
      layout: d.createPipelineLayout!({ bindGroupLayouts: [this.layouts.quad] }),
      vertex: { module: clearModule, entryPoint: "vs" },
      primitive: { topology: "triangle-list" },
      depthStencil: depth("always"),
    });
    const composeModule = this.module("vsm raster compose", COMPOSE_PROGRAM);
    this.composePipeline = d.createRenderPipeline({
      label: "vsm raster compose",
      layout: d.createPipelineLayout!({ bindGroupLayouts: [this.layouts.compose] }),
      vertex: { module: composeModule, entryPoint: "vs" },
      fragment: { module: composeModule, entryPoint: "fs", targets: [] },
      primitive: { topology: "triangle-list" },
      depthStencil: depth("always"),
    });
    // The caster programs are compiled now (their pipelines when a layout first appears), so `compiled` covers them.
    for (const program of ["opaque", "cutout", "heightfield"] as const) this.casterModule(program);
    this.clusterModule();
    this.module("vsm page merge", MERGE_PROGRAM);
    this.compiled = Promise.all(this.errors).then((e) => e.flat());
    const attachment = (pool: VsmPool) => ({ label: "vsm raster", colorAttachments: [], depthStencilAttachment: { view: pool.view, depthLoadOp: "load", depthStoreOp: "store" } });
    this.passes = { static: attachment(this.staticPool), composite: attachment(this.compositePool) };
  }

  /**
   * Bin `bin`'s draw (as the core's `addBin` handed it out), or null when it's removed. The bundles are recorded again
   * at the next `encode`; a bin's pipeline is made the first time its layout appears.
   */
  setBin(bin: VsmBinId, draw: VsmRasterBin | null): void {
    if (bin < 0 || bin >= this.bins.length) return;
    this.bundles = null;
    if (!draw) {
      this.bins[bin] = null;
      return;
    }
    const cutout = draw.kind === "cutout" && !!draw.uv && !!draw.alpha;
    const field = draw.kind === "heightfield" ? (draw.field ?? null) : null;
    const w = this.drawWords, f = this.drawFloats;
    w.fill(0);
    w[0] = bin;
    w[1] = cutout ? draw.alpha!.channel : 3;
    f[2] = cutout ? draw.alpha!.cutoff : 0;
    const t = draw.alpha?.transform;
    f[4] = t ? t[0]! : 1;
    f[5] = t ? t[1]! : 1;
    f[6] = t ? t[2]! : 0;
    f[7] = t ? t[3]! : 0;
    if (field) {
      for (let k = 0; k < 4; k++) f[DRAW_FIELD + k] = field.size[k]!;
      for (let k = 0; k < 16; k++) f[DRAW_TO_FIELD + k] = field.toField[k]!;
    }
    this.device.queue.writeBuffer(this.drawUniforms, bin * DRAW_SLOT_BYTES, w);
    const ownGroup = cutout
      ? this.device.createBindGroup({
          label: "vsm alpha",
          layout: this.layouts.alpha,
          entries: [
            { binding: 0, resource: draw.alpha!.view },
            { binding: 1, resource: draw.alpha!.sampler },
          ],
        })
      : field
        ? this.device.createBindGroup({ label: "vsm heights", layout: this.layouts.field, entries: [{ binding: 0, resource: field.view }] })
        : null;
    this.bins[bin] = { draw, pipeline: this.pipeline(cutout ? "cutout" : field ? "heightfield" : "opaque", draw.position, cutout ? draw.uv! : null), ownGroup, cutout };
  }

  /**
   * The cluster pairs to draw after each pool's bins (T25), or null for none. The bundles are recorded again at the next
   * `encode`, and again whenever the cluster buffers are replaced (`buffers.version`).
   */
  setClusters(clusters: VsmRasterClusters | null): void {
    if (clusters === this.clusters) return;
    this.clusters = clusters;
    this.bundles = null;
    this.pullVersion = -1;
    if (!clusters) return;
    const b = this.shadows.buffers;
    this.clusterGroup = this.device.createBindGroup({
      label: "vsm cluster pairs",
      layout: this.layouts.cluster,
      entries: [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 1, resource: { buffer: clusters.pairs } },
        { binding: 2, resource: { buffer: b.pageTable } },
        { binding: 3, resource: { buffer: b.maps } },
      ],
    });
    // Each draw's first pair: the static pool's half, then the composite pool's.
    const w = this.drawWords;
    w.fill(0);
    this.device.queue.writeBuffer(this.drawUniforms, this.clusterOffsets.static[0]!, w);
    w[0] = Math.floor(clusters.capacity / 2);
    this.device.queue.writeBuffer(this.drawUniforms, this.clusterOffsets.composite[0]!, w);
    this.clusterPipeline ??= this.makeClusterPipeline();
  }

  /**
   * The Babylon-path casters' slots to merge into the composite pool after its casters (`pageDraws.ts`, T26), or null
   * for none. The bundles are recorded again at the next `encode` when they change.
   */
  setPageDraws(pages: VsmRasterPages | null): void {
    if (pages?.table === this.pages?.table && pages?.scratch === this.pages?.scratch) return;
    this.pages = pages;
    this.bundles = null;
    this.mergeGroup = null;
    if (!pages) return;
    const b = this.shadows.buffers;
    this.mergeGroup = this.device.createBindGroup({
      label: "vsm page merge",
      layout: this.layouts.merge,
      entries: [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 1, resource: { buffer: b.lists } },
        { binding: 2, resource: { buffer: b.items } },
        { binding: 3, resource: { buffer: pages.table } },
        { binding: 4, resource: pages.scratch },
      ],
    });
    this.mergePipeline ??= this.device.createRenderPipeline({
      label: "vsm page merge",
      layout: this.device.createPipelineLayout!({ bindGroupLayouts: [this.layouts.merge] }),
      vertex: { module: this.module("vsm page merge", MERGE_PROGRAM), entryPoint: "vs" },
      fragment: { module: this.module("vsm page merge", MERGE_PROGRAM), entryPoint: "fs", targets: [] },
      primitive: { topology: "triangle-list" },
      depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less" },
    });
  }

  /**
   * Records the view's raster on `encoder`, after its `encodeView`: the static pool's pass (clear, still casters), then
   * the composite pool's (compose, movers). The bundles are recorded again first when the bins changed.
   */
  encode(encoder: VsmRenderEncoder): void {
    const clusters = this.clusters;
    if (clusters && clusters.buffers.version !== this.pullVersion) {
      this.pullVersion = clusters.buffers.version;
      const buffers = clusters.buffers;
      this.pullGroup = this.device.createBindGroup({ label: "vsm cluster vertices", layout: this.layouts.pull, entries: CLUSTER_DRAW_BINDINGS.map((x) => ({ binding: x.binding, resource: { buffer: buffers[x.buffer] } })) });
      this.bundles = null;
    }
    const bundles = (this.bundles ??= this.record());
    const s = encoder.beginRenderPass(this.passes.static);
    s.executeBundles(bundles.static);
    s.end();
    const c = encoder.beginRenderPass(this.passes.composite);
    c.executeBundles(bundles.composite);
    c.end();
  }

  /** How many pipelines are made (a handful: one per program and vertex layout). */
  get pipelineCount(): number {
    return this.pipelines.size;
  }

  dispose(): void {
    (this.staticPool.texture as { destroy(): void }).destroy();
    (this.compositePool.texture as { destroy(): void }).destroy();
    this.params.destroy();
    this.drawUniforms.destroy();
  }

  /** Both pools' bundles from the bins now. */
  private record(): { static: unknown[]; composite: unknown[] } {
    const args = this.shadows.buffers;
    const make = (pool: "static" | "composite"): unknown[] => {
      const e = this.device.createRenderBundleEncoder({ label: `vsm ${pool}`, colorFormats: [], depthStencilFormat: "depth32float" });
      if (pool === "static") {
        e.setPipeline(this.clearPipeline);
        e.setBindGroup(0, this.clearGroup);
        e.drawIndirect(args.quadArgs, QUADS.CLEAR * QUAD_ARGS.WORDS * 4);
      } else {
        e.setPipeline(this.composePipeline);
        e.setBindGroup(0, this.composeGroup);
        e.drawIndirect(args.quadArgs, QUADS.COMPOSE * QUAD_ARGS.WORDS * 4);
      }
      e.setBindGroup(0, this.casterGroups[pool]);
      for (let b = 0; b < this.bins.length; b++) {
        const bin = this.bins[b];
        if (!bin || bin.draw.pool !== pool) continue;
        e.setPipeline(bin.pipeline);
        e.setBindGroup(1, this.drawGroup, this.offsets[b]);
        if (bin.ownGroup) e.setBindGroup(2, bin.ownGroup);
        e.setVertexBuffer(0, bin.draw.position.buffer, bin.draw.position.offset);
        if (bin.cutout) e.setVertexBuffer(1, bin.draw.uv!.buffer, bin.draw.uv!.offset);
        e.setIndexBuffer(bin.draw.index.buffer, bin.draw.index.format);
        e.drawIndexedIndirect(args.drawArgs, this.shadows.argsOffset(b));
      }
      const c = this.clusters;
      if (c && this.pullGroup) {
        e.setPipeline(this.clusterPipeline);
        e.setBindGroup(0, this.clusterGroup);
        e.setBindGroup(1, this.drawGroup, this.clusterOffsets[pool]);
        e.setBindGroup(2, this.pullGroup);
        e.drawIndirect(c.args, pool === "static" ? 0 : CLUSTER_ARGS_BYTES);
      }
      if (pool === "composite" && this.mergeGroup) {
        e.setPipeline(this.mergePipeline);
        e.setBindGroup(0, this.mergeGroup);
        e.drawIndirect(args.quadArgs, QUADS.COMPOSE * QUAD_ARGS.WORDS * 4);
      }
      return [e.finish({ label: `vsm ${pool}` })];
    };
    return { static: make("static"), composite: make("composite") };
  }

  /** The pipeline of `program` over `position` (and `uv`) layouts, made once. */
  private pipeline(program: Program, position: VsmVertexStream, uv: VsmVertexStream | null): unknown {
    const clip = this.clip === "clipDistances";
    const key = `${program}|${clip}|${position.stride}|${position.format}|${uv ? `${uv.stride}|${uv.format}` : ""}`;
    let p = this.pipelines.get(key);
    if (p) return p;
    const module = this.casterModule(program);
    const buffers: object[] = [{ arrayStride: position.stride, attributes: [{ shaderLocation: 0, offset: 0, format: position.format }] }];
    if (uv) buffers.push({ arrayStride: uv.stride, attributes: [{ shaderLocation: 1, offset: 0, format: uv.format }] });
    const own = program === "cutout" ? this.layouts.alpha : program === "heightfield" ? this.layouts.field : null;
    const groups = own ? [this.layouts.caster, this.layouts.draw, own] : [this.layouts.caster, this.layouts.draw];
    const hasFragment = program === "cutout" || !clip;
    p = this.device.createRenderPipeline({
      label: key,
      layout: this.device.createPipelineLayout!({ bindGroupLayouts: groups }),
      vertex: { module, entryPoint: "vs", buffers },
      ...(hasFragment ? { fragment: { module, entryPoint: "fs", targets: [] } } : {}),
      // Both faces cast (as Babylon's shadow generators draw casters by default): a mesh open to the light still shadows.
      primitive: { topology: "triangle-list", cullMode: "none" },
      depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less" },
    });
    this.pipelines.set(key, p);
    return p;
  }

  /** The cluster pairs' pipeline (no vertex buffers: every vertex is pulled). */
  private makeClusterPipeline(): unknown {
    const clip = this.clip === "clipDistances";
    const module = this.clusterModule();
    return this.device.createRenderPipeline({
      label: `vsm clusters${clip ? " clipped" : ""}`,
      layout: this.device.createPipelineLayout!({ bindGroupLayouts: [this.layouts.cluster, this.layouts.draw, this.layouts.pull] }),
      vertex: { module, entryPoint: "vs", buffers: [] },
      ...(clip ? {} : { fragment: { module, entryPoint: "fs", targets: [] } }),
      primitive: { topology: "triangle-list", cullMode: "none" },
      depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less" },
    });
  }

  private clusterModule(): unknown {
    const clip = this.clip === "clipDistances";
    return this.module(`vsm clusters${clip ? " clipped" : ""}`, clusterProgram(clip));
  }

  private casterModule(program: Program): unknown {
    const clip = this.clip === "clipDistances";
    return this.module(`vsm ${program}${clip ? " clipped" : ""}`, casterProgram(program, clip));
  }

  private module(label: string, code: string): unknown {
    let m = this.modules.get(code);
    if (m) return m;
    m = this.device.createShaderModule({ label, code });
    const info = (m as { getCompilationInfo?: () => Promise<{ messages: { type: string; message: string; lineNum: number }[] }> }).getCompilationInfo;
    if (typeof info === "function") this.errors.push(info.call(m).then((i) => i.messages.filter((x) => x.type === "error").map((x) => `${label} ${x.lineNum}: ${x.message}`)));
    this.modules.set(code, m);
    return m;
  }
}
