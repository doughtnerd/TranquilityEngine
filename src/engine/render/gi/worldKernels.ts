/**
 * GI's world kernels (ADR 0784 §4–§5), one WGSL module with five entry points, each a pipeline with its own automatic
 * layout (WebGPU keeps only the bindings an entry point uses, so each stays within the 8 storage buffers a stage may
 * bind). Renderer-neutral, no Babylon. Internal: not public API.
 *
 * - `lightGrid` (T25): one invocation a cell of the world light grid lists the lights whose range reaches it (the
 *   first `cellLights`; Lumen p. 86's light grid, built on the GPU from GI's own table, `lights.ts`), from the lights
 *   its workgroup's 4 × 4 × 4 block of cells found reaching the block first.
 * - `voxelSurface` (T22): one workgroup a brick the field merged this frame finds, for each lighting voxel inside it
 *   and each of its six faces, the instance a ray entering through that face meets first and how deep (Lumen p. 80–83:
 *   24 bits of instance, 8 of depth; here 20 and 6, and 6 for the share of the face that glows, K136), from the
 *   brick's own instance list (`instanceDistance.ts`). Where moving things touch a brick its still faces are kept, a
 *   slot for each of the field's stash behind the clipmaps' words, and the moving things are laid over them each frame;
 *   the last one gone, they come back (`STASH_STILL`, `FROM_STASH`, `RESTORE`; K137).
 * - `voxelLight` (T26): one invocation a face in this frame's phase lights the surface it sees: the sun with a field
 *   shadow ray, `voxelLights` local lights drawn from its grid cell by a weighted reservoir with a shadow ray each, and
 *   the world probes' irradiance (one bounce a frame, so bounces build up over frames, as Lumen's). Emission is not
 *   stored: `giHitLighting` adds the material's at read time, so a sign's flicker shows the next frame. The sun and each
 *   light are multiplied by their cookie at the voxel, at a coarse mip (ADR 0785 §2.4, T23: `giCookieAt`, the rule
 *   `giCookieVoxelLookup`), so field hits (`giHitLighting`, which reads these faces) and the probes see the cookie too.
 * - `probeTrace` (T27): one workgroup a scheduled world probe relocates it out of geometry (thread 0), traces its 64
 *   octahedral directions through the field (`traceFieldHit`; hits lit by `giHitLighting`, misses by the sky), blends
 *   them into its history by its hysteresis, and projects the result onto L1 SH (`octahedral.ts`' convention).
 * - `probePublish` (T28): one invocation a probe copies its SH into its clipmap's probe-volume texture, in 0687's box
 *   layout (`probeVolume/pack.ts`), unwrapping the toroidal grid, so every probe-volume reader reads the world probes.
 *
 * Buffers (storage): `voxelSurface` and `voxelRadiance` hold `4 × 6 × N³` words (faces' slabs side by side, the
 * clipmaps one after another; the surfaces' stash behind them; one word a face: `layout.ts`' `VOXEL_SURFACE`, and radiance as `giPackRadiance`), not
 * 3D textures: 6N exceeds `maxTextureDimension3D` at 48 and up, and a read-write `rgba16float` storage texture isn't
 * core WebGPU. `probeData` holds `PROBE_WORDS` words a probe (64 radiance words, 12 SH floats, the `WORLD_PROBE`
 * state, then its 64 hit distances as 32 pairs of halves: ADR 0784 §5's "radiance and hit distance", which the rays
 * that continue into the probes test against).
 */
import { distanceFieldWgsl } from "../distanceField/layout";
import { fieldInstanceDeclarations, fieldInstanceWgsl } from "../distanceField/instanceDistance";
import { MERGE_RULES } from "../distanceField/mergeRules";
import { fieldShapesWgsl } from "../distanceField/shapes";
import { fieldTraceWgsl } from "../distanceField/traceShader";
import { GI_ALL_READERS, GI_READER_VIEWS, giWgsl, PROBE_OCT_SIZE, WORLD_PROBE } from "./layout";
import { giLightWgsl } from "./lights";
import { octahedralWgsl } from "./octahedral";
import { GI_COOKIE_RULES, GI_WORLD_RULES } from "./worldRules";

/** Words a world probe holds in `probeData`: its 8 × 8 radiance, 12 SH floats, its `WORLD_PROBE` state, its 8 × 8 hit
 * distances two to a word. */
export const PROBE_RADIANCE_WORDS = PROBE_OCT_SIZE * PROBE_OCT_SIZE;
export const PROBE_SH_WORD = PROBE_RADIANCE_WORDS;
export const PROBE_STATE_WORD = PROBE_SH_WORD + 12;
export const PROBE_DISTANCE_WORD = PROBE_STATE_WORD + WORLD_PROBE.WORDS;
export const PROBE_WORDS = PROBE_DISTANCE_WORD + PROBE_RADIANCE_WORDS / 2;

/** A schedule word's top bit: the probe entered with a scroll (its history is the slot's previous probe's). */
export const GI_SCHEDULE_ENTERED = 0x80000000;

/** Workgroup sizes. */
export const GI_WORKGROUP = 64;
/**
 * Faces `voxelLight` relights side by side (ADR 0802): a clipmap relights every `period`-th block of this many faces
 * from its phase, not every `period`-th face, so a workgroup's faces are neighbours (one 64 × 64 slice at Ultra's size)
 * and their field traces read the same bricks. Each face still relights once a period.
 */
export const GI_RELIGHT_BLOCK = 4096;
/**
 * Workgroups a world dispatch has along x (WebGPU's guaranteed `maxComputeWorkgroupsPerDimension`): a bigger one runs in
 * rows of this many, and each kernel reads its linear index from the row and column (a scene's first frame voxelises
 * 64³ bricks, one over the limit).
 */
export const GI_DISPATCH_X = 65535;
/** The most lights a 4 × 4 × 4 block of light grid cells lists before its cells test them (more: they test every light). */
export const GI_BLOCK_LIGHTS = 256;

/** A world probe or lighting voxel read within this many frames is in use (ADR 0804): it updates at its full rate. */
export const GI_USED_FRAMES = 64;

/** A voxel no one read lately relights every this-many-th of its turns; a probe no one read retraces after `GI_UNUSED_FRAMES`. */
export const GI_UNUSED_EVERY = 8;

/** Frames after which a world probe no one read is traced again (8 of the rotation's 16-frame visits at Ultra). */
export const GI_UNUSED_FRAMES = 128;

/** The kernels' entry points. */
export const GI_ENTRY = ["lightGrid", "voxelSurface", "voxelLight", "probeTrace", "probePublish"] as const;
export type GiEntry = (typeof GI_ENTRY)[number];

/** Group 0's bindings (GI's own resources). */
export const GI_BINDINGS = {
  PARAMS: 0,
  MATERIALS: 1,
  LIGHTS: 2,
  CELLS: 3,
  SURFACE: 4,
  RADIANCE: 5,
  PROBES: 6,
  SCHEDULE: 7,
  COUNTERS: 8,
  SKY: 9,
  SKY_SAMPLER: 10,
  BRICKS: 11,
  PAIRS: 12,
  SOLID_ANGLES: 13,
  /** The four probe-volume textures (`rgba16float` 3D storage, write). */
  VOLUMES: 14,
  /** `instanceDistance.ts`' globals from here. */
  INSTANCE: 18,
  /** The cookie atlas (ADR 0785 §2.4, T23: `rgba8unorm-srgb` with mips) and its sampler, after the instances' 13. */
  COOKIE_ATLAS: 31,
  COOKIE_SAMPLER: 32,
  /** When each world probe and lighting voxel was last read (ADR 0804): u32 frame + 1, 0 never. */
  STAMPS: 33,
} as const;

/** Group 1: the field's trace library (`fieldTraceWgsl(1, 0)`). */
export const GI_TRACE_GROUP = 1;

/** `GiWorldParams`, in words. */
export const GI_PARAMS = {
  WORDS: 152 + GI_READER_VIEWS * 16,
  VOXEL_CLIPMAPS: 0,
  PROBE_CLIPMAPS: 48,
  SUN_DIRECTION: 96,
  SUN_CONE_TAN: 99,
  SUN_COLOR: 100,
  PRE_EXPOSURE: 103,
  GRID_ORIGIN: 104,
  GRID_CELL: 107,
  GRID_SIZE: 108,
  CELL_LIGHTS: 111,
  LIGHT_COUNT: 112,
  VOXEL_LIGHTS: 113,
  FRAME: 114,
  FACE_TOTAL: 115,
  FACE_FIRST: 116,
  SCHEDULED: 120,
  PROBES_PER_CLIPMAP: 121,
  SKY_INTENSITY: 122,
  HYSTERESIS: 123,
  BRICKS: 124,
  VOXELS_PER_BRICK: 125,
  SKY_MIPS: 126,
  SKY_RGBD: 127,
  /** The sun's cookie row (five vec4s, `lights/cookieRows.ts`; its kind, word 7 of it, 0 without one). */
  SUN_COOKIE: 128,
  /** The probe volumes' reader views (ADR 0805): their count (`GI_ALL_READERS`: every probe seen), then four planes each. */
  READER_VIEWS: 148,
  /** The environment's turn about +Y (its cosine and sine): a direction is turned back by it before the sky is read. */
  SKY_TURN: 150,
  READER_PLANES: 152,
} as const;

/**
 * Which group-0 bindings each entry point reads, in binding order (its automatic layout has exactly these), and
 * whether it traces the field (group 1).
 */
export const GI_ENTRY_BINDINGS: Readonly<Record<GiEntry, { readonly group0: readonly number[]; readonly traces: boolean }>> = {
  lightGrid: { group0: [GI_BINDINGS.PARAMS, GI_BINDINGS.LIGHTS, GI_BINDINGS.CELLS], traces: false },
  voxelSurface: {
    group0: [GI_BINDINGS.PARAMS, GI_BINDINGS.SURFACE, GI_BINDINGS.BRICKS, GI_BINDINGS.PAIRS, ...Array.from({ length: 13 }, (_, i) => GI_BINDINGS.INSTANCE + i)],
    traces: false,
  },
  voxelLight: {
    group0: [GI_BINDINGS.PARAMS, GI_BINDINGS.MATERIALS, GI_BINDINGS.LIGHTS, GI_BINDINGS.CELLS, GI_BINDINGS.SURFACE, GI_BINDINGS.RADIANCE, GI_BINDINGS.PROBES, GI_BINDINGS.COUNTERS, GI_BINDINGS.COOKIE_ATLAS, GI_BINDINGS.COOKIE_SAMPLER, GI_BINDINGS.STAMPS],
    traces: true,
  },
  probeTrace: {
    group0: [GI_BINDINGS.PARAMS, GI_BINDINGS.MATERIALS, GI_BINDINGS.SURFACE, GI_BINDINGS.RADIANCE, GI_BINDINGS.PROBES, GI_BINDINGS.SCHEDULE, GI_BINDINGS.COUNTERS, GI_BINDINGS.SKY, GI_BINDINGS.SKY_SAMPLER, GI_BINDINGS.SOLID_ANGLES, GI_BINDINGS.STAMPS],
    traces: true,
  },
  probePublish: { group0: [GI_BINDINGS.PARAMS, GI_BINDINGS.PROBES, GI_BINDINGS.VOLUMES, GI_BINDINGS.VOLUMES + 1, GI_BINDINGS.VOLUMES + 2, GI_BINDINGS.VOLUMES + 3], traces: false },
};

const BODY = /* wgsl */ `
struct GiWorldParams {
  voxelClipmaps: array<GiVoxelClipmap, 4>,
  probeClipmaps: array<GiProbeClipmap, 4>,
  sunDirection: vec3f,
  sunConeTan: f32,
  sunColor: vec3f,
  preExposure: f32,
  gridOrigin: vec3f,
  gridCell: f32,
  gridSize: vec3u,
  cellLights: u32,
  lightCount: u32,
  voxelLights: u32,
  frame: u32,
  faceTotal: u32,
  faceFirst: vec4u,
  scheduled: u32,
  probesPerClipmap: u32,
  skyIntensity: f32,
  hysteresis: f32,
  bricks: u32,
  voxelsPerBrick: u32,
  skyMips: f32,
  skyRgbd: u32,
  sunCookie: array<vec4f, 5>,
  readerViews: u32,
  skyTurn: vec2f,
  readerPlanes: array<vec4f, ${GI_READER_VIEWS * 4}>,
}

const GI_PROBE_WORDS: u32 = ${PROBE_WORDS}u;
const GI_PROBE_SH: u32 = ${PROBE_SH_WORD}u;
const GI_PROBE_STATE: u32 = ${PROBE_STATE_WORD}u;
const GI_PROBE_DISTANCE: u32 = ${PROBE_DISTANCE_WORD}u;
const GI_SKY_FAR: f32 = 1.0e4;
// A probe ray that hit nothing, as a stored hit distance (a half float holds it).
const GI_PROBE_FAR_DISTANCE: f32 = 1.0e4;
const GI_SCHEDULE_ENTERED: u32 = 0x80000000u;
const GI_SCHEDULE_SLOT_MASK: u32 = 0x7fffffffu;

@group(0) @binding(${GI_BINDINGS.PARAMS}) var<uniform> params: GiWorldParams;
@group(0) @binding(${GI_BINDINGS.MATERIALS}) var<storage, read> materials: array<GiMaterial>;
@group(0) @binding(${GI_BINDINGS.LIGHTS}) var<storage, read> lights: array<GiLight>;
@group(0) @binding(${GI_BINDINGS.CELLS}) var<storage, read_write> cells: array<u32>;
@group(0) @binding(${GI_BINDINGS.SURFACE}) var<storage, read_write> surfaceWords: array<u32>;
@group(0) @binding(${GI_BINDINGS.RADIANCE}) var<storage, read_write> radianceWords: array<u32>;
@group(0) @binding(${GI_BINDINGS.PROBES}) var<storage, read_write> probeData: array<u32>;
@group(0) @binding(${GI_BINDINGS.SCHEDULE}) var<storage, read> schedule: array<u32>;
@group(0) @binding(${GI_BINDINGS.COUNTERS}) var<storage, read_write> giCounters: GiCountersAtomic;
@group(0) @binding(${GI_BINDINGS.STAMPS}) var<storage, read_write> stamps: array<u32>;
@group(0) @binding(${GI_BINDINGS.SKY}) var skyTexture: texture_cube<f32>;
@group(0) @binding(${GI_BINDINGS.SKY_SAMPLER}) var skySampler: sampler;
@group(0) @binding(${GI_BINDINGS.BRICKS}) var<storage, read> bricks: array<FieldBrick>;
@group(0) @binding(${GI_BINDINGS.PAIRS}) var<storage, read> pairs: array<u32>;
@group(0) @binding(${GI_BINDINGS.SOLID_ANGLES}) var<storage, read> solidAngles: array<f32>;
@group(0) @binding(${GI_BINDINGS.VOLUMES}) var volume0: texture_storage_3d<rgba16float, write>;
@group(0) @binding(${GI_BINDINGS.VOLUMES + 1}) var volume1: texture_storage_3d<rgba16float, write>;
@group(0) @binding(${GI_BINDINGS.VOLUMES + 2}) var volume2: texture_storage_3d<rgba16float, write>;
@group(0) @binding(${GI_BINDINGS.VOLUMES + 3}) var volume3: texture_storage_3d<rgba16float, write>;
@group(0) @binding(${GI_BINDINGS.COOKIE_ATLAS}) var cookieAtlas: texture_2d<f32>;
@group(0) @binding(${GI_BINDINGS.COOKIE_SAMPLER}) var cookieSampler: sampler;

// --- Lighting voxels ------------------------------------------------------------------------------------------------

fn giVoxelCount(k: u32) -> u32 {
  let n = params.voxelClipmaps[k].size;
  return n * n * n;
}

// Clipmap k's first word in voxelSurface and voxelRadiance.
fn giClipmapBase(k: u32) -> u32 {
  var base = 0u;
  for (var c = 0u; c < k; c++) {
    base += ${"GI_VOXEL_FACES"} * giVoxelCount(c);
  }
  return base;
}

// The word of world voxel w's face f in clipmap k (toroidal).
fn giFaceWord(k: u32, w: vec3i, f: u32) -> u32 {
  let n = i32(params.voxelClipmaps[k].size);
  let t = vec3u(u32(giWrap(w.x, n)), u32(giWrap(w.y, n)), u32(giWrap(w.z, n)));
  let un = u32(n);
  return giClipmapBase(k) + f * un * un * un + t.x + un * (t.y + un * t.z);
}

// --- Feedback (ADR 0804) ---------------------------------------------------------------------------------------------
// When each world probe (its slot) and lighting voxel (toroidal, its six faces together) was last read: frame + 1, 0
// never. The probes' slots come first, then each voxel clipmap's voxels.

fn giStamp(at: u32) {
  if (stamps[at] != params.frame + 1u) {
    stamps[at] = params.frame + 1u;
  }
}

fn giWasRead(at: u32) -> bool {
  return giStampRecent(params.frame, stamps[at], ${GI_USED_FRAMES}u);
}

// Whether a view that reads the probe volumes sees within reach of p (ADR 0805): inside its four side planes.
fn giSeenByReader(p: vec3f, reach: f32) -> bool {
  if (params.readerViews == ${GI_ALL_READERS}u) {
    return true;
  }
  for (var v = 0u; v < min(params.readerViews, ${GI_READER_VIEWS}u); v++) {
    var inside = true;
    for (var j = 0u; j < 4u; j++) {
      let plane = params.readerPlanes[v * 4u + j];
      if (dot(plane.xyz, p) + plane.w < -reach) {
        inside = false;
      }
    }
    if (inside) {
      return true;
    }
  }
  return false;
}

// A face's surface word: the instance it sees, how deep (0 near, 1 far), and the share of it that glows.
fn giSurfaceWord(row: u32, depth: f32, share: f32) -> u32 {
  return (row & GI_SURFACE_INSTANCE_MASK) |
    (u32(round(clamp(depth, 0.0, 1.0) * f32(GI_SURFACE_DEPTH_MASK))) << GI_SURFACE_DEPTH_SHIFT) |
    (u32(round(clamp(share, 0.0, 1.0) * f32(GI_SURFACE_SHARE_MASK))) << GI_SURFACE_SHARE_SHIFT);
}

fn giSurfaceDepth(surface: u32) -> f32 {
  return f32((surface >> GI_SURFACE_DEPTH_SHIFT) & GI_SURFACE_DEPTH_MASK) / f32(GI_SURFACE_DEPTH_MASK);
}

fn giSurfaceShare(surface: u32) -> f32 {
  return f32((surface >> GI_SURFACE_SHARE_SHIFT) & GI_SURFACE_SHARE_MASK) / f32(GI_SURFACE_SHARE_MASK);
}

// Voxel stamp of toroidal texel t of clipmap k.
fn giVoxelStamp(k: u32, t: vec3u) -> u32 {
  let n = params.voxelClipmaps[k].size;
  return 4u * params.probesPerClipmap + k * n * n * n + t.x + n * (t.y + n * t.z);
}

fn giVoxelStampWorld(k: u32, w: vec3i) -> u32 {
  let n = i32(params.voxelClipmaps[k].size);
  return giVoxelStamp(k, vec3u(u32(giWrap(w.x, n)), u32(giWrap(w.y, n)), u32(giWrap(w.z, n))));
}

// Whether clipmap k holds world voxel w.
fn giHoldsVoxel(k: u32, w: vec3i) -> bool {
  let c = params.voxelClipmaps[k];
  let rel = w - c.originVoxel;
  let n = i32(c.size);
  return (c.flags & GI_CLIPMAP_VALID) != 0u && all(rel >= vec3i(0)) && all(rel < vec3i(n));
}

// The finest clipmap whose voxels hold p with a voxel to spare, or 4.
fn giClipmapAt(p: vec3f) -> u32 {
  for (var k = 0u; k < 4u; k++) {
    let c = params.voxelClipmaps[k];
    let q = p / c.voxel - vec3f(c.originVoxel);
    let n = f32(c.size);
    if ((c.flags & GI_CLIPMAP_VALID) != 0u && all(q >= vec3f(1.0)) && all(q < vec3f(n - 1.0))) {
      return k;
    }
  }
  return 4u;
}

// The light a ray in direction dir finds at p (a field hit): the lighting voxels' faces facing back along dir,
// trilinear between voxel centres, each face weighted by dir's component squared, empty faces left out; the hit's
// emission added from its material (pre-exposed). Black outside the voxels. With mark, the voxels read are stamped.
fn giHitLighting(p: vec3f, dir: vec3f, mark: bool) -> vec3f {
  let k = giClipmapAt(p);
  if (k == 4u) {
    return vec3f(0.0);
  }
  let voxel = params.voxelClipmaps[k].voxel;
  let q = p / voxel - vec3f(0.5);
  let base = vec3i(floor(q));
  let frac = q - floor(q);
  let axisWeight = dir * dir;
  var sum = vec3f(0.0);
  var weight = 0.0;
  for (var corner = 0u; corner < 8u; corner++) {
    let o = vec3i(i32(corner & 1u), i32((corner >> 1u) & 1u), i32((corner >> 2u) & 1u));
    let wt = select(1.0 - frac.x, frac.x, o.x == 1) * select(1.0 - frac.y, frac.y, o.y == 1) * select(1.0 - frac.z, frac.z, o.z == 1);
    let w = base + o;
    if (mark) {
      giStamp(giVoxelStampWorld(k, w));
    }
    for (var a = 0u; a < 3u; a++) {
      let f = giFaceFacing(dir, a);
      let word = giFaceWord(k, w, f);
      let surface = surfaceWords[word];
      if (surface == GI_SURFACE_EMPTY) {
        continue;
      }
      let ww = wt * axisWeight[a];
      let row = surface & GI_SURFACE_INSTANCE_MASK;
      var emitted = vec3f(0.0);
      if (row < arrayLength(&materials)) {
        emitted = materials[row].emissive * (params.preExposure * giSurfaceShare(surface));
      }
      sum += (giUnpackRadiance(radianceWords[word]) + emitted) * ww;
      weight += ww;
    }
  }
  if (weight <= 0.0) {
    return vec3f(0.0);
  }
  return sum / weight;
}

// --- World probes ---------------------------------------------------------------------------------------------------

fn giProbeSpacing(k: u32) -> vec3f {
  let s = params.probeClipmaps[k].spacing;
  return vec3f(s, s, s);
}

// Probe slot (toroidal texel t) of clipmap k: its world probe coordinate.
fn giWorldProbe(k: u32, t: vec3u) -> vec3i {
  let c = params.probeClipmaps[k];
  let g = vec3i(c.grid);
  let rel = vec3i(giWrap(i32(t.x) - c.originProbe.x, g.x), giWrap(i32(t.y) - c.originProbe.y, g.y), giWrap(i32(t.z) - c.originProbe.z, g.z));
  return c.originProbe + rel;
}

fn giProbeSlot(k: u32, w: vec3i) -> u32 {
  let g = vec3i(params.probeClipmaps[k].grid);
  let t = vec3u(u32(giWrap(w.x, g.x)), u32(giWrap(w.y, g.y)), u32(giWrap(w.z, g.z)));
  return k * params.probesPerClipmap + t.x + u32(g.x) * (t.y + u32(g.y) * t.z);
}

// Where probe w of the clipmap stands. Its own number counts from the World's origin, the metres from the render origin
// (PROBE_CLIPMAP.ORIGIN_PROBE), so the way from the clipmap's first probe is all there is of it.
fn giProbePosition(k: u32, w: vec3i) -> vec3f {
  let c = params.probeClipmaps[k];
  return c.origin + vec3f(w - c.originProbe) * c.spacing;
}

// A probe's position: its grid point plus its relocation offset (WORLD_PROBE.OFFSET).
fn giWorldProbeAt(k: u32, w: vec3i, slot: u32) -> vec3f {
  let at = slot * GI_PROBE_WORDS + GI_PROBE_STATE + ${WORLD_PROBE.OFFSET}u;
  return giProbePosition(k, w) + vec3f(bitcast<f32>(probeData[at]), bitcast<f32>(probeData[at + 1u]), bitcast<f32>(probeData[at + 2u]));
}

// How far a probe's rays in the octahedral texel's directions went before they hit (GI_SKY_FAR: none).
fn giProbeHitDistance(slot: u32, texel: vec2u) -> f32 {
  let i = texel.x + texel.y * ${PROBE_OCT_SIZE}u;
  let pair = unpack2x16float(probeData[slot * GI_PROBE_WORDS + GI_PROBE_DISTANCE + i / 2u]);
  return select(pair.x, pair.y, (i & 1u) == 1u);
}

fn giProbeSh(slot: u32, c: u32) -> vec4f {
  let at = slot * GI_PROBE_WORDS + GI_PROBE_SH + c * 4u;
  return vec4f(bitcast<f32>(probeData[at]), bitcast<f32>(probeData[at + 1u]), bitcast<f32>(probeData[at + 2u]), bitcast<f32>(probeData[at + 3u]));
}

// A world probe's weight for a surface at p of normal n, over its trilinear one (giProbeSurfaceWeight): the four texels
// around the direction to p say how much of the probe's view that way reaches the surface, weighed bilinearly so the
// weight has no step where the direction crosses into the next texel.
fn giWorldProbeSurfaceWeight(slot: u32, probe: vec3f, p: vec3f, n: vec3f, spacing: f32) -> f32 {
  let height = dot(probe - p, n);
  let front = giProbeFrontWeight(height, spacing);
  var seen = 0.0;
  if (front > 0.0) {
    let d = length(p - probe);
    let at = (giOctEncode((p - probe) / d) * 0.5 + vec2f(0.5)) * ${PROBE_OCT_SIZE}.0 + vec2f(0.5); // in the bordered map
    let base = floor(at);
    let f = at - base;
    for (var c = 0u; c < 4u; c++) {
      let o = vec2u(c & 1u, c >> 1u);
      let texel = giOctBorderSource(vec2u(base) + o, ${PROBE_OCT_SIZE}u) - vec2u(1u);
      let reach = giProbeHitDistance(slot, texel);
      let above = height + reach * dot(giOctTexelDirection(texel, ${PROBE_OCT_SIZE}u), n);
      seen += select(1.0 - f.x, f.x, o.x == 1u) * select(1.0 - f.y, f.y, o.y == 1u) * giProbeReachesSurface(reach, d, above, height, spacing);
    }
  }
  return giProbeSurfaceWeight(front, seen);
}

// The world probes' irradiance on a surface at p of normal n, looked up at at (p, or a point off the surface), for the
// cosine lobe about dir (n for the surface's own): over the finest probe clipmap holding at, trilinear, each probe
// weighed by how well it stands for the surface (giWorldProbeSurfaceWeight), invalid ones left out. Black outside them.
// With mark, the probes read are stamped.
fn giProbeIrradiance(p: vec3f, n: vec3f, at: vec3f, dir: vec3f, mark: bool) -> vec3f {
  for (var k = 0u; k < 4u; k++) {
    let c = params.probeClipmaps[k];
    if ((c.flags & GI_CLIPMAP_VALID) == 0u) {
      continue;
    }
    let q = (at - c.origin) / c.spacing;
    let rel = vec3i(floor(q));
    let base = c.originProbe + rel;
    if (any(rel < vec3i(0)) || any(rel >= vec3i(c.grid) - vec3i(1))) {
      continue;
    }
    let frac = q - floor(q);
    var sum = vec3f(0.0);
    var weight = 0.0;
    for (var corner = 0u; corner < 8u; corner++) {
      let o = vec3i(i32(corner & 1u), i32((corner >> 1u) & 1u), i32((corner >> 2u) & 1u));
      let slot = giProbeSlot(k, base + o);
      if (mark) {
        giStamp(slot);
      }
      let state = probeData[slot * GI_PROBE_WORDS + GI_PROBE_STATE + ${WORLD_PROBE.FLAGS}u];
      if ((state & GI_PROBE_VALID) == 0u || (state & GI_PROBE_INVALID) != 0u) {
        continue;
      }
      let wt = select(1.0 - frac.x, frac.x, o.x == 1) * select(1.0 - frac.y, frac.y, o.y == 1) * select(1.0 - frac.z, frac.z, o.z == 1)
        * giWorldProbeSurfaceWeight(slot, giWorldProbeAt(k, base + o, slot), p, n, c.spacing);
      sum += vec3f(giShL1Evaluate(giProbeSh(slot, 0u), dir), giShL1Evaluate(giProbeSh(slot, 1u), dir), giShL1Evaluate(giProbeSh(slot, 2u), dir)) * wt;
      weight += wt;
    }
    if (weight > 0.0) {
      return sum / weight;
    }
    return vec3f(0.0);
  }
  return vec3f(0.0);
}

// Where the environment, turned about +Y by params.skyTurn, is looked up for the world direction dir.
fn giSkyDirection(dir: vec3f) -> vec3f {
  let c = params.skyTurn.x;
  let s = params.skyTurn.y;
  return vec3f(dir.x * c - dir.z * s, dir.y, dir.x * s + dir.z * c);
}

fn giSky(dir: vec3f) -> vec3f {
  let s = textureSampleLevel(skyTexture, skySampler, giSkyDirection(dir), params.skyMips);
  var rgb = s.rgb;
  if (params.skyRgbd != 0u) {
    rgb = pow(s.rgb, vec3f(2.2)) / max(s.a, 1.0 / 255.0);
  }
  return rgb * params.skyIntensity * params.preExposure;
}

// --- lightGrid ------------------------------------------------------------------------------------------------------

var<workgroup> gridScan: array<u32, ${GI_WORKGROUP}>;
var<workgroup> blockLights: array<u32, ${GI_BLOCK_LIGHTS}>;

/** The exclusive prefix of \`v\` over the workgroup; \`gridScan[${GI_WORKGROUP - 1}]\` holds the total after. */
fn gridPrefix(l: u32, v: u32) -> u32 {
  workgroupBarrier();
  gridScan[l] = v;
  workgroupBarrier();
  for (var o = 1u; o < ${GI_WORKGROUP}u; o = o << 1u) {
    var add = 0u;
    if (l >= o) {
      add = gridScan[l - o];
    }
    workgroupBarrier();
    gridScan[l] = gridScan[l] + add;
    workgroupBarrier();
  }
  return gridScan[l] - v;
}

fn lightTouches(i: u32, lo: vec3f, hi: vec3f) -> bool {
  let l = lights[i];
  return l.range <= 0.0 || giSphereTouchesBox(l.position, l.range, lo, hi);
}

/**
 * One workgroup a block of 4 × 4 × 4 cells: the lights reaching the block are listed first, in light order, then each
 * cell tests only those (a block that more lights reach than its list holds tests them all), as the many-lights grid's
 * coarse cells do. A cell keeps the first \`cellLights\` in light order either way.
 */
@compute @workgroup_size(${GI_WORKGROUP})
fn lightGrid(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) lid: u32) {
  let g = params.gridSize;
  let blocks = (g + vec3u(3u)) / 4u;
  let block = wg.y * ${GI_DISPATCH_X}u + wg.x;
  if (block >= blocks.x * blocks.y * blocks.z) {
    return;
  }
  let b = vec3u(block % blocks.x, (block / blocks.x) % blocks.y, block / (blocks.x * blocks.y));
  let blockLo = params.gridOrigin + vec3f(b * 4u) * params.gridCell;
  let blockHi = blockLo + vec3f(params.gridCell * 4.0);
  var found = 0u;
  for (var base = 0u; base < params.lightCount; base = base + ${GI_WORKGROUP}u) {
    let i = base + lid;
    var hit = 0u;
    if (i < params.lightCount && lightTouches(i, blockLo, blockHi)) {
      hit = 1u;
    }
    let at = found + gridPrefix(lid, hit);
    if (hit == 1u && at < ${GI_BLOCK_LIGHTS}u) {
      blockLights[at] = i;
    }
    found = found + gridScan[${GI_WORKGROUP - 1}u];
  }
  workgroupBarrier();
  let c = b * 4u + vec3u(lid % 4u, (lid / 4u) % 4u, lid / 16u);
  if (any(c >= g)) {
    return;
  }
  let cell = c.x + g.x * (c.y + g.y * c.z);
  let lo = params.gridOrigin + vec3f(c) * params.gridCell;
  let hi = lo + vec3f(params.gridCell);
  let first = cell * (params.cellLights + 1u);
  var count = 0u;
  if (found <= ${GI_BLOCK_LIGHTS}u) {
    for (var k = 0u; k < found && count < params.cellLights; k++) {
      let i = blockLights[k];
      if (lightTouches(i, lo, hi)) {
        cells[first + 1u + count] = i;
        count++;
      }
    }
  } else {
    for (var i = 0u; i < params.lightCount && count < params.cellLights; i++) {
      if (lightTouches(i, lo, hi)) {
        cells[first + 1u + count] = i;
        count++;
      }
    }
  }
  cells[first] = count;
}

// --- voxelSurface ---------------------------------------------------------------------------------------------------

// Which instances of a brick's list a face is asked of.
const GI_SEE_ALL: u32 = 0u;
const GI_SEE_STILL: u32 = 1u;
const GI_SEE_MOVING: u32 = 2u;

// What a face sees: its surface word, and the share of the face that sees anything at all.
struct GiSeen {
  word: u32,
  covered: f32,
}

fn giIsSeen(row: u32, which: u32) -> bool {
  return which == GI_SEE_ALL || ((instances[row].flags & FIELD_INSTANCE_FLAG_MOVING) != 0u) == (which == GI_SEE_MOVING);
}

fn giIsEmitter(row: u32) -> bool {
  return (instances[row].flags & FIELD_INSTANCE_FLAG_EMISSIVE) != 0u;
}

// The instance of a brick's list nearest to p (x; GI_NONE: none within cap) and its distance's bits (y).
fn giNearestInstance(first: u32, count: u32, k: u32, p: vec3f, fieldVoxel: f32, cap: f32, which: u32) -> vec2u {
  var nearest = cap;
  var row = GI_NONE;
  for (var i = 0u; i < count; i++) {
    let r = pairs[first + i];
    if (!giIsSeen(r, which)) {
      continue;
    }
    let d = fieldInstanceDistance(r, p, fieldVoxel, cap, k);
    if (d < nearest) {
      nearest = d;
      row = r;
    }
  }
  return vec2u(row, bitcast<u32>(nearest));
}

// Rays a side across a face an emitter is in, and the most steps of one.
const GI_SHARE_RAYS: u32 = 8u;
const GI_SHARE_STEPS: u32 = 24u;

// What the face f of the voxel (voxel metres wide, in clipmap k) whose middle is entry sees, from the brick's list of
// count instances from first, of which only those which says: a VOXEL_SURFACE word. The instance the ray through its middle meets first, to half a
// field voxel; but where an emitter stands in the voxel, rays all over the face say how much of what it sees is the
// emitter, and a face that sees any of it is the emitter's, by that share. So the light a World takes of a panel is its
// area's wherever it stands on the grid (K136): by the middle alone a 1.4 m2 panel was 1.1 to 4.6 m2 of 1 m voxels.
fn giFaceSurface(first: u32, count: u32, k: u32, entry: vec3f, f: u32, fieldVoxel: f32, voxel: f32, which: u32) -> GiSeen {
  let normal = giFaceNormal(f);
  let cap = voxel * 2.0;
  var found = GI_SURFACE_EMPTY;
  var t = 0.0;
  for (var step = 0u; step < 8u && t <= voxel; step++) {
    let at = giNearestInstance(first, count, k, entry - normal * t, fieldVoxel, cap, which);
    let nearest = bitcast<f32>(at.y);
    if (at.x != GI_NONE && nearest < fieldVoxel * 0.5) {
      found = giSurfaceWord(at.x, t / voxel, 1.0);
      break;
    }
    t += max(nearest, voxel * 0.125);
  }
  // Whether an emitter's box reaches the voxel.
  let middle = entry - normal * (voxel * 0.5);
  let reach = vec3f(voxel * 0.5 + fieldVoxel * 0.5);
  var glows = false;
  for (var i = 0u; i < count; i++) {
    let r = pairs[first + i];
    if (giIsEmitter(r) && giIsSeen(r, which)) {
      glows = glows || (all(instances[r].boxMin <= middle + reach) && all(instances[r].boxMax >= middle - reach));
    }
  }
  if (!glows) {
    return GiSeen(found, select(1.0, 0.0, found == GI_SURFACE_EMPTY));
  }
  let across = abs(normal.yzx);
  let up = abs(normal.zxy);
  // Each ray goes on to a tenth of a field voxel: at the half the middle's stops at, a panel is wider than it is.
  var seen = 0.0;
  var lit = 0.0;
  var depths = 0.0;
  var emitter = GI_NONE; // the emitter most of the lit rays meet, by their majority vote
  var votes = 0u;
  for (var ray = 0u; ray < GI_SHARE_RAYS * GI_SHARE_RAYS; ray++) {
    let cell = (vec2f(f32(ray % GI_SHARE_RAYS), f32(ray / GI_SHARE_RAYS)) + vec2f(0.5)) / f32(GI_SHARE_RAYS) - vec2f(0.5);
    let start = entry + (across * cell.x + up * cell.y) * voxel;
    var s = 0.0;
    var at = vec2u(GI_NONE, 0u);
    for (var step = 0u; step < GI_SHARE_STEPS; step++) {
      at = giNearestInstance(first, count, k, start - normal * s, fieldVoxel, cap, which);
      if (bitcast<f32>(at.y) < fieldVoxel * 0.1 || s >= voxel) {
        break;
      }
      s = min(s + max(bitcast<f32>(at.y), voxel / 32.0), voxel);
    }
    if (at.x == GI_NONE || bitcast<f32>(at.y) >= fieldVoxel * 0.5) {
      continue;
    }
    seen += 1.0;
    if (!giIsEmitter(at.x)) {
      continue;
    }
    lit += 1.0;
    depths += s;
    if (votes == 0u) {
      emitter = at.x;
    }
    if (emitter == at.x) {
      votes += 1u;
    } else {
      votes -= 1u;
    }
  }
  let covered = seen / f32(GI_SHARE_RAYS * GI_SHARE_RAYS);
  if (lit == 0.0) {
    // The middle's ray may have stopped beside the emitter, half a field voxel off its edge.
    if (found != GI_SURFACE_EMPTY && giIsEmitter(found & GI_SURFACE_INSTANCE_MASK)) {
      return GiSeen(giSurfaceWord(found, giSurfaceDepth(found), 0.0), covered);
    }
    return GiSeen(found, covered);
  }
  return GiSeen(giSurfaceWord(emitter, depths / (lit * voxel), lit / seen), covered);
}

// The surface word of a face that sees still of the still things and moving of those that move: the nearer one's; but an
// emitter is not lost behind or before another thing that fills the rest of the face, so it holds the face by its share.
fn giSurfaceOver(still: u32, moving: GiSeen) -> u32 {
  if (moving.word == GI_SURFACE_EMPTY) {
    return still;
  }
  if (still == GI_SURFACE_EMPTY) {
    return moving.word;
  }
  let depth = giSurfaceDepth(moving.word);
  if (giIsEmitter(moving.word & GI_SURFACE_INSTANCE_MASK)) {
    let share = giSurfaceShare(moving.word) * moving.covered;
    if (giIsEmitter(still & GI_SURFACE_INSTANCE_MASK) && giSurfaceShare(still) > share) {
      return still;
    }
    return giSurfaceWord(moving.word, depth, share);
  }
  return select(still, moving.word, depth <= giSurfaceDepth(still));
}

@compute @workgroup_size(${GI_WORKGROUP})
fn voxelSurface(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) lid: u32) {
  let wid = vec3u(wg.y * ${GI_DISPATCH_X}u + wg.x, 0u, 0u);
  if (wid.x >= params.bricks) {
    return;
  }
  let brick = bricks[wid.x];
  let fromStash = (brick.coord & FIELD_BRICK_FROM_STASH) != 0u;
  let stashStill = (brick.coord & FIELD_BRICK_STASH_STILL) != 0u;
  let restore = (brick.coord & FIELD_BRICK_RESTORE) != 0u;
  let coord = fieldUnpackBrickCoord(brick.coord);
  let k = coord.w;
  let c = params.voxelClipmaps[k];
  let m = params.voxelsPerBrick;
  let n = i32(c.size);
  let bricksPerAxis = n / i32(m);
  let originBrick = c.originVoxel / i32(m);
  let worldBrick = vec3i(
    fieldWorldBrick(i32(coord.x), originBrick.x, bricksPerAxis),
    fieldWorldBrick(i32(coord.y), originBrick.y, bricksPerAxis),
    fieldWorldBrick(i32(coord.z), originBrick.z, bricksPerAxis));
  let fieldVoxel = c.voxel / (8.0 / f32(m));
  let tasks = m * m * m * GI_VOXEL_FACES;
  for (var task = lid; task < tasks; task += ${GI_WORKGROUP}u) {
    let f = task % GI_VOXEL_FACES;
    let v = task / GI_VOXEL_FACES;
    let local = vec3i(i32(v % m), i32((v / m) % m), i32(v / (m * m)));
    let w = worldBrick * i32(m) + local;
    let normal = giFaceNormal(f);
    let entry = (vec3f(w) + vec3f(0.5) + normal * 0.5) * c.voxel;
    let word = giFaceWord(k, w, f);
    if (!(fromStash || stashStill || restore)) {
      surfaceWords[word] = giFaceSurface(brick.firstPair, brick.pairs, k, entry, f, fieldVoxel, c.voxel, GI_SEE_ALL).word;
      continue;
    }
    // A brick the field keeps the still content of: so are its still faces kept, and the moving things are laid over
    // them each frame (K137).
    let kept = giClipmapBase(4u) + brick.stash * tasks + task;
    if (stashStill) {
      surfaceWords[kept] = giFaceSurface(brick.firstPair, brick.pairs, k, entry, f, fieldVoxel, c.voxel, GI_SEE_STILL).word;
    }
    let still = surfaceWords[kept];
    if (restore) {
      surfaceWords[word] = still;
    } else {
      surfaceWords[word] = giSurfaceOver(still, giFaceSurface(brick.firstPair, brick.pairs, k, entry, f, fieldVoxel, c.voxel, GI_SEE_MOVING));
    }
  }
}

// The most local lights a face samples (the high tier's voxelLights).
const GI_VOXEL_LIGHTS_MAX: u32 = 4u;

// --- voxelLight -----------------------------------------------------------------------------------------------------

// A sun or light's visibility from p toward goal: 1 unblocked, or where the field doesn't know.
fn giVisible(p: vec3f, goal: vec3f, coneTan: f32) -> f32 {
  let v = traceDistanceField(p, goal, coneTan);
  if (!v.known) {
    return 1.0;
  }
  return 1.0 - v.blocked;
}

// A cookie row's colour at p, for a voxel voxel metres wide (ADR 0785 §2.4, T23): 1 without a cookie (kind, c[1].w, 0).
fn giCookieAt(c: array<vec4f, 5>, p: vec3f, voxel: f32) -> vec3f {
  if (c[1].w < 0.5) {
    return vec3f(1.0);
  }
  let l = giCookieVoxelLookup(c[0], c[1], c[2], c[3], c[4], p, voxel);
  return mycoCookieValue(textureSampleLevel(cookieAtlas, cookieSampler, l.xy, l.z)) * l.w;
}

// Light l's irradiance at p on normal n, unshadowed, through its cookie (read for a voxel voxel metres wide). One with a
// size is a disc as large, seen from its axis: 1 / (d^2 + r^2) in the place of 1 / d^2.
fn giLightAt(l: GiLight, p: vec3f, n: vec3f, voxel: f32) -> vec3f {
  let toLight = l.position - p;
  let d = length(toLight);
  let dir = toLight / max(d, 1.0e-4);
  let ndl = max(dot(n, dir), 0.0);
  var cone = 1.0;
  if (l.kind == GI_LIGHT_KIND_SPOT) {
    cone = giSpotCone(dot(-dir, l.direction), l.cosOuter, l.cosInner);
  }
  if (ndl <= 0.0 || cone <= 0.0) {
    return vec3f(0.0);
  }
  let near = select(1.0, d * d / (d * d + l.source), l.source > 0.0);
  return l.color * giCookieAt(l.cookie, p, voxel) * (giLightFalloff(d, l.range) * near * cone * ndl);
}

// The most points a side of a face a light is taken at.
const GI_LIGHT_POINTS: f32 = 8.0;

// Light l's irradiance on the face round p of normal n, voxel metres wide: its mean over the face, unshadowed, through
// its cookie. Taken at points no further apart than the light is from the face, a quarter of its range and half the
// radius a spot's cone covers there, which is as fast as its light changes; so one that is far is asked for once, at p. At p alone a World's lamps
// near its walls were lost or counted many times over by where they stood on the grid (K140).
fn giLightOnFace(l: GiLight, p: vec3f, n: vec3f, voxel: f32) -> vec3f {
  let toLight = l.position - p;
  let height = dot(toLight, n);
  if (height <= 0.0) {
    return vec3f(0.0);
  }
  let beside = max(abs(toLight - n * height) - (vec3f(1.0) - abs(n)) * (voxel * 0.5), vec3f(0.0));
  let near = sqrt(height * height + dot(beside, beside));
  if (l.range > 0.0 && near >= l.range) {
    return vec3f(0.0);
  }
  var scale = near;
  if (l.range > 0.0) {
    scale = min(scale, l.range * 0.25);
  }
  if (l.kind == GI_LIGHT_KIND_SPOT) {
    scale = min(scale, near * 0.5 * sqrt(max(1.0 - l.cosOuter * l.cosOuter, 0.0)));
  }
  let points = clamp(ceil(voxel / max(scale, 1.0e-4)), 1.0, GI_LIGHT_POINTS);
  let across = abs(n.yzx);
  let up = abs(n.zxy);
  var sum = vec3f(0.0);
  for (var i = 0u; i < u32(points * points); i++) {
    let cell = (vec2f(f32(i % u32(points)), f32(i / u32(points))) + vec2f(0.5)) / points - vec2f(0.5);
    sum += giLightAt(l, p + (across * cell.x + up * cell.y) * voxel, n, voxel / points);
  }
  return sum / (points * points);
}

fn giInstanceAlbedo(surface: u32) -> vec3f {
  let row = surface & GI_SURFACE_INSTANCE_MASK;
  if (row < arrayLength(&materials)) {
    return materials[row].albedo;
  }
  return vec3f(1.0);
}

// The albedo of world voxel w's face f, whose surface word is surface. A face an emitter covers a part of holds the
// emitter alone, so the rest of it is as the faces beside it that see none (a black panel doesn't blacken the ceiling
// it hangs from); the emitter's own where there is none.
fn giFaceAlbedo(k: u32, w: vec3i, f: u32, surface: u32) -> vec3f {
  let own = giInstanceAlbedo(surface);
  let share = giSurfaceShare(surface);
  if (share >= 1.0) {
    return own;
  }
  let axis = vec3i(abs(giFaceNormal(f)));
  var sum = vec3f(0.0);
  var beside = 0.0;
  for (var i = 0u; i < 4u; i++) {
    let way = select(axis.yzx, axis.zxy, i >= 2u) * select(-1, 1, (i & 1u) == 0u);
    if (!giHoldsVoxel(k, w + way)) {
      continue;
    }
    let other = surfaceWords[giFaceWord(k, w + way, f)];
    if (other != GI_SURFACE_EMPTY && giSurfaceShare(other) >= 1.0 && (other & GI_SURFACE_INSTANCE_MASK) != (surface & GI_SURFACE_INSTANCE_MASK)) {
      sum += giInstanceAlbedo(other);
      beside += 1.0;
    }
  }
  if (beside == 0.0) {
    return own;
  }
  return mix(sum / beside, own, share);
}

@compute @workgroup_size(${GI_WORKGROUP})
fn voxelLight(@builtin(global_invocation_id) gid: vec3u) {
  let id = vec3u(gid.y * ${GI_DISPATCH_X * GI_WORKGROUP}u + gid.x, 0u, 0u);
  let g = id.x;
  if (g >= params.faceTotal) {
    return;
  }
  var k = 0u;
  for (var c = 1u; c < 4u; c++) {
    if (g >= params.faceFirst[c]) {
      k = c;
    }
  }
  let clip = params.voxelClipmaps[k];
  let local = g - params.faceFirst[k];
  // This frame's blocks of GI_RELIGHT_BLOCK neighbouring faces: every period-th block from the phase.
  let i = ((local / ${GI_RELIGHT_BLOCK}u) * max(clip.period, 1u) + clip.phase) * ${GI_RELIGHT_BLOCK}u + local % ${GI_RELIGHT_BLOCK}u;
  let count = giVoxelCount(k);
  if (i >= GI_VOXEL_FACES * count) {
    return;
  }
  let word = giClipmapBase(k) + i;
  let surface = surfaceWords[word];
  if (surface == GI_SURFACE_EMPTY) {
    radianceWords[word] = 0u;
    return;
  }
  let f = i / count;
  let linear = i % count;
  let un = clip.size;
  let t = vec3i(i32(linear % un), i32((linear / un) % un), i32(linear / (un * un)));
  let n = i32(un);
  // A voxel no one read lately (ADR 0804) relights every GI_UNUSED_EVERY-th turn of its block, its light kept between.
  let used = giWasRead(giVoxelStamp(k, vec3u(t)));
  if (!used && !giUnreadTurn(params.frame, clip.period, i / ${GI_RELIGHT_BLOCK}u, ${GI_UNUSED_EVERY}u)) {
    atomicAdd(&giCounters.facesSkipped, 1u);
    return;
  }
  let w = clip.originVoxel + vec3i(giWrap(t.x - clip.originVoxel.x, n), giWrap(t.y - clip.originVoxel.y, n), giWrap(t.z - clip.originVoxel.z, n));
  let normal = giFaceNormal(f);
  let depth = giSurfaceDepth(surface);
  let p = (vec3f(w) + vec3f(0.5) + normal * (0.5 - depth)) * clip.voxel;
  let origin = p + normal * (clip.voxel * 0.5);
  var direct = vec3f(0.0); // E: the sun and the local lights (giFaceRadiance divides it by π)
  // The sun.
  let ndl = dot(normal, params.sunDirection);
  if (ndl > 0.0 && any(params.sunColor > vec3f(0.0))) {
    direct += params.sunColor * giCookieAt(params.sunCookie, p, clip.voxel) * (ndl * giVisible(origin, origin + params.sunDirection * GI_SKY_FAR, params.sunConeTan));
  }
  // Local lights: voxelLights picks from the cell's list, each by its own weighted reservoir, one shadow ray each. The
  // reservoirs stream the list together, so each light is evaluated once however many picks (ADR 0792).
  let cellPos = (p - params.gridOrigin) / params.gridCell;
  if (params.lightCount > 0u && all(cellPos >= vec3f(0.0)) && all(cellPos < vec3f(params.gridSize))) {
    let cell = vec3u(cellPos);
    let first = (cell.x + params.gridSize.x * (cell.y + params.gridSize.y * cell.z)) * (params.cellLights + 1u);
    let listed = cells[first];
    let picks = min(params.voxelLights, GI_VOXEL_LIGHTS_MAX);
    var pick = array<u32, GI_VOXEL_LIGHTS_MAX>(GI_NONE, GI_NONE, GI_NONE, GI_NONE);
    var pickLight: array<vec3f, GI_VOXEL_LIGHTS_MAX>;
    var pickWeight = array<f32, GI_VOXEL_LIGHTS_MAX>(0.0, 0.0, 0.0, 0.0);
    var sum = 0.0;
    for (var j = 0u; j < listed; j++) {
      let index = cells[first + 1u + j];
      let e = giLightOnFace(lights[index], p, normal, clip.voxel);
      let wj = dot(e, vec3f(0.2126, 0.7152, 0.0722));
      if (wj <= 0.0) {
        continue;
      }
      sum += wj;
      for (var s = 0u; s < picks; s++) {
        if (giReservoirTake(sum, wj, giHash(word * 7919u + params.frame * 131u + s * 31u + j))) {
          pick[s] = index;
          pickLight[s] = e;
          pickWeight[s] = wj;
        }
      }
    }
    for (var s = 0u; s < picks; s++) {
      if (pick[s] != GI_NONE && pickWeight[s] > 0.0) {
        let l = lights[pick[s]];
        var vis = 1.0;
        if ((l.flags & GI_LIGHT_FLAG_SHADOWS) != 0u) {
          vis = giVisible(origin, l.position, 0.0);
        }
        direct += pickLight[s] * (vis * sum / pickWeight[s] / f32(picks));
      }
    }
  }
  // One bounce: the world probes' irradiance (last frames' light); a voxel in use stamps the probes it reads.
  let bounced = giProbeIrradiance(p, normal, origin, normal, used);
  let albedo = giFaceAlbedo(k, w, f, surface);
  radianceWords[word] = giPackRadiance(giFaceRadiance(albedo, direct, bounced));
  atomicAdd(&giCounters.facesLit, 1u);
}

// --- probeTrace -----------------------------------------------------------------------------------------------------

var<workgroup> probeOrigin: vec3f;
var<workgroup> probeSkip: u32;
var<workgroup> probeMarks: u32;
var<workgroup> probeBlend: f32;
var<workgroup> shR: array<vec4f, ${PROBE_RADIANCE_WORDS}>;
var<workgroup> probeDistance: array<f32, ${PROBE_RADIANCE_WORDS}>;
var<workgroup> shG: array<vec4f, ${PROBE_RADIANCE_WORDS}>;
var<workgroup> shB: array<vec4f, ${PROBE_RADIANCE_WORDS}>;

@compute @workgroup_size(${PROBE_RADIANCE_WORDS})
fn probeTrace(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) lid: u32) {
  let wid = vec3u(wg.y * ${GI_DISPATCH_X}u + wg.x, 0u, 0u);
  if (wid.x >= params.scheduled) { return; } // the last row's spare workgroups (uniform across the workgroup)
  // A schedule word: the probe slot, and in the top bit whether it entered with a scroll (its history is another probe's).
  let scheduled = schedule[min(wid.x, params.scheduled - 1u)];
  let slot = scheduled & GI_SCHEDULE_SLOT_MASK;
  let entered = (scheduled & GI_SCHEDULE_ENTERED) != 0u;
  let k = slot / params.probesPerClipmap;
  let local = slot % params.probesPerClipmap;
  let grid = params.probeClipmaps[k].grid;
  let t = vec3u(local % grid.x, (local / grid.x) % grid.y, local / (grid.x * grid.y));
  let spacing = params.probeClipmaps[k].spacing;
  let stateAt = slot * GI_PROBE_WORDS + GI_PROBE_STATE;
  if (lid == 0u) {
    let home = giProbePosition(k, giWorldProbe(k, t));
    var flags = select(probeData[stateAt + ${WORLD_PROBE.FLAGS}u], 0u, entered);
    // Relocation: out of geometry along the axis that leads farthest from it (DDGI's relocation, Majercik et al. 2021).
    var best = home;
    var bestDistance = fieldDistance(home);
    if (bestDistance < spacing * 0.25) {
      for (var a = 0u; a < 6u; a++) {
        let candidate = home + giFaceNormal(a) * (spacing * 0.45);
        let d = fieldDistance(candidate);
        if (d > bestDistance) {
          bestDistance = d;
          best = candidate;
        }
      }
    }
    flags &= ~(GI_PROBE_MOVED | GI_PROBE_INVALID | GI_PROBE_FAR);
    if (any(best != home)) {
      flags |= GI_PROBE_MOVED;
      atomicAdd(&giCounters.probesMoved, 1u);
    }
    if (bestDistance < spacing * 0.05) {
      flags |= GI_PROBE_INVALID;
      atomicAdd(&giCounters.probesInvalid, 1u);
    }
    if (bestDistance > spacing * 2.0) {
      flags |= GI_PROBE_FAR;
    }
    // A far probe is traced a frame in four (its slot's turn).
    let farSkip = (flags & GI_PROBE_FAR) != 0u && (flags & GI_PROBE_VALID) != 0u && ((params.frame + slot) % 4u) != 0u;
    let fresh = entered || (flags & GI_PROBE_VALID) == 0u || (flags & GI_PROBE_NEW) != 0u;
    // A probe no one read lately (ADR 0804) is traced once its light is GI_UNUSED_FRAMES old, and its rays stamp nothing.
    // The probe volumes' readers (fog, blended draws, planar views) read what their views see: within a cell of the probe
    // (ADR 0805).
    let read = giWasRead(slot) || giSeenByReader(home, spacing * 1.7320508);
    let idle = !read && !fresh && params.frame - probeData[stateAt + ${WORLD_PROBE.LAST_FRAME}u] < ${GI_UNUSED_FRAMES}u;
    let skip = farSkip || (flags & GI_PROBE_INVALID) != 0u || idle;
    if (idle && !farSkip && (flags & GI_PROBE_INVALID) == 0u) {
      atomicAdd(&giCounters.probesSkipped, 1u);
    }
    probeMarks = select(0u, 1u, read);
    probeBlend = select(params.hysteresis, 0.0, fresh);
    probeOrigin = best;
    probeSkip = select(0u, 1u, skip);
    if (!skip) {
      flags = (flags | GI_PROBE_VALID) & ~GI_PROBE_NEW;
      probeData[stateAt + ${WORLD_PROBE.LAST_FRAME}u] = params.frame;
      atomicAdd(&giCounters.probesTraced, 1u);
    }
    let offset = best - home;
    probeData[stateAt + ${WORLD_PROBE.OFFSET}u] = bitcast<u32>(offset.x);
    probeData[stateAt + ${WORLD_PROBE.OFFSET + 1}u] = bitcast<u32>(offset.y);
    probeData[stateAt + ${WORLD_PROBE.OFFSET + 2}u] = bitcast<u32>(offset.z);
    probeData[stateAt + ${WORLD_PROBE.FLAGS}u] = flags;
    probeData[stateAt + ${WORLD_PROBE.HYSTERESIS}u] = bitcast<u32>(probeBlend);
  }
  if (workgroupUniformLoad(&probeSkip) != 0u || wid.x >= params.scheduled) {
    return;
  }
  let texel = vec2u(lid % ${PROBE_OCT_SIZE}u, lid / ${PROBE_OCT_SIZE}u);
  let dir = giOctTexelDirection(texel, ${PROBE_OCT_SIZE}u);
  let origin = probeOrigin;
  let hit = traceFieldHit(origin, dir, GI_SKY_FAR, FIELD_RAY_EXPAND);
  var radiance = vec3f(0.0);
  if (hit.hit) {
    radiance = giHitLighting(origin + dir * hit.t, dir, probeMarks != 0u);
  } else {
    radiance = giSky(dir);
  }
  let at = slot * GI_PROBE_WORDS + lid;
  let blended = mix(radiance, giUnpackRadiance(probeData[at]), probeBlend);
  probeData[at] = giPackRadiance(max(blended, vec3f(0.0)));
  // The hit distance, blended as the radiance is (DDGI's), for the rays that continue into the probe (ADR 0784 §5).
  let traced = select(GI_PROBE_FAR_DISTANCE, min(hit.t, GI_PROBE_FAR_DISTANCE), hit.hit);
  probeDistance[lid] = mix(traced, giProbeHitDistance(slot, texel), probeBlend);
  // L1 SH: the solid-angle-weighted sums of radiance and radiance times direction, then 0687's convolution.
  let w = solidAngles[lid];
  shR[lid] = vec4f(1.0, dir) * (blended.x * w);
  shG[lid] = vec4f(1.0, dir) * (blended.y * w);
  shB[lid] = vec4f(1.0, dir) * (blended.z * w);
  workgroupBarrier();
  // Two distances a word: the even texel writes its pair once both are in (each was read before the barrier).
  if ((lid & 1u) == 0u) {
    probeData[slot * GI_PROBE_WORDS + GI_PROBE_DISTANCE + lid / 2u] = pack2x16float(vec2f(probeDistance[lid], probeDistance[lid + 1u]));
  }
  if (lid == 0u) {
    var r = vec4f(0.0);
    var gg = vec4f(0.0);
    var b = vec4f(0.0);
    for (var j = 0u; j < ${PROBE_RADIANCE_WORDS}u; j++) {
      r += shR[j];
      gg += shG[j];
      b += shB[j];
    }
    // Y00² and (2/3)·Y1² (octahedral.ts' projectOctToL1).
    let scale = vec4f(0.07957747154594767, 0.15915494309189535, 0.15915494309189535, 0.15915494309189535);
    let sh = array<vec4f, 3>(r * scale, gg * scale, b * scale);
    let shAt = slot * GI_PROBE_WORDS + GI_PROBE_SH;
    for (var c = 0u; c < 3u; c++) {
      for (var s = 0u; s < 4u; s++) {
        probeData[shAt + c * 4u + s] = bitcast<u32>(sh[c][s]);
      }
    }
  }
}

// --- probePublish ---------------------------------------------------------------------------------------------------

fn giWriteVolume(k: u32, texel: vec3u, value: vec4f) {
  switch k {
    case 0u: { textureStore(volume0, texel, value); }
    case 1u: { textureStore(volume1, texel, value); }
    case 2u: { textureStore(volume2, texel, value); }
    default: { textureStore(volume3, texel, value); }
  }
}

fn giProbeStands(slot: u32) -> bool {
  let state = probeData[slot * GI_PROBE_WORDS + GI_PROBE_STATE + ${WORLD_PROBE.FLAGS}u];
  return (state & GI_PROBE_VALID) != 0u && (state & GI_PROBE_INVALID) == 0u;
}

/** What a surface's blend of eight probes finds at probe b of clipmap k (counted from its first): the probe's own light,
 *  and for one in a wall, or not traced yet, the mean of the probes round it (0687's fillInvalidProbes), so that a wall
 *  is not darkened by the probes inside it. Any cell with one probe that stands has eight of them so. */
fn giVolumeSh(k: u32, b: vec3i) -> array<vec4f, 3> {
  let c = params.probeClipmaps[k];
  let own = giProbeSlot(k, c.originProbe + b);
  if (giProbeStands(own)) {
    return array<vec4f, 3>(giProbeSh(own, 0u), giProbeSh(own, 1u), giProbeSh(own, 2u));
  }
  var sum = array<vec4f, 3>();
  var count = 0.0;
  let lo = max(b - vec3i(1), vec3i(0));
  let hi = min(b + vec3i(1), vec3i(c.grid) - vec3i(1));
  for (var z = lo.z; z <= hi.z; z++) {
    for (var y = lo.y; y <= hi.y; y++) {
      for (var x = lo.x; x <= hi.x; x++) {
        let slot = giProbeSlot(k, c.originProbe + vec3i(x, y, z));
        if (giProbeStands(slot)) {
          for (var ch = 0u; ch < 3u; ch++) {
            sum[ch] += giProbeSh(slot, ch);
          }
          count += 1.0;
        }
      }
    }
  }
  for (var ch = 0u; ch < 3u; ch++) {
    sum[ch] /= max(count, 1.0);
  }
  return sum;
}

@compute @workgroup_size(${GI_WORKGROUP})
fn probePublish(@builtin(global_invocation_id) gid: vec3u) {
  let id = vec3u(gid.y * ${GI_DISPATCH_X * GI_WORKGROUP}u + gid.x, 0u, 0u);
  let k = id.x / params.probesPerClipmap;
  if (k >= 4u) {
    return;
  }
  let c = params.probeClipmaps[k];
  let i = id.x % params.probesPerClipmap;
  // Box order: probe (x, y, z) counted from the clipmap's first probe.
  let b = vec3u(i % c.grid.x, (i / c.grid.x) % c.grid.y, i / (c.grid.x * c.grid.y));
  let light = giVolumeSh(k, vec3i(b));
  giWriteVolume(k, b, light[0]);
  giWriteVolume(k, vec3u(c.grid.x + b.x, b.y, b.z), light[1]);
  giWriteVolume(k, vec3u(2u * c.grid.x + b.x, b.y, b.z), light[2]);
}
`;

let code: string | null = null;

/** The module (entry points `GI_ENTRY`). */
export function giWorldKernelWgsl(): string {
  code ??= [
    distanceFieldWgsl(),
    fieldShapesWgsl(),
    MERGE_RULES.text("wgsl"),
    fieldInstanceDeclarations(0, GI_BINDINGS.INSTANCE),
    fieldInstanceWgsl(),
    fieldTraceWgsl(GI_TRACE_GROUP, 0),
    giWgsl(),
    giLightWgsl(),
    GI_WORLD_RULES.text("wgsl"),
    GI_COOKIE_RULES.text("wgsl"),
    octahedralWgsl(),
    BODY,
  ].join("\n\n");
  return code;
}
