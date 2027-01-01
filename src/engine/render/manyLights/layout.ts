/**
 * Every GPU record of the many-lights pipeline (ADR 0783 §2–§5, §10), as 32-bit word offsets, strides and flag bits, and
 * the WGSL structs and constants generated from them, so the light table (`lightTable.ts`), the grid (`lightGrid.ts`),
 * the depth chain, sampling, tracing, shading and the counters' readback read one definition. Renderer-neutral, no
 * Babylon. Internal: not public API.
 *
 * Contract written by the M5 lead before wave 1. A record's constants are word offsets (multiply by 4 for bytes); `WORDS`
 * is its stride. Every record is laid out so WGSL's own rules for a storage-buffer struct put each field at its word (no
 * hidden padding): `wgslStruct` (the cluster pipeline's generator, `clusters/layout.ts`) checks that and throws
 * otherwise. `PARAMS` is bound as a uniform: it holds only scalars, `vec4f`-aligned vectors and matrices, whose uniform
 * layout is their storage layout.
 *
 * **Spaces.** View space is Babylon's left-handed one: +Z forward, so a pixel's view depth is positive and equals the
 * geometry pass's view depth (`babylon/geometryPasses.ts`). Screen pixels run from the internal viewport's corner at the
 * texture's row 0, which is the **bottom** of the view (NDC y = −1), as Babylon's WebGPU render targets store the image
 * (`gridMath.ts`); x right, y up.
 */
import { wgslStruct, wgslWordConstants, type GpuRecord, type RecordField } from "../clusters/layout";

// ---------------------------------------------------------------------------------------------------------------------
// Light table (`lightTable.ts`; one row per local light, uploaded where a row changed; §2).

/**
 * A local light, 96 bytes (ADR 0783 §2).
 * - `POSITION` (vec3f): world position (a rectangle's or disc's centre; a tube's middle).
 * - `RANGE` (f32): metres to where it reaches nothing (glTF falloff); a light with no range gets `UNLIMITED_RANGE`.
 * - `COLOR` (vec3f): linear colour × intensity, in the frame's light units (ADR 0686), before pre-exposure.
 * - `TYPE` (u32): `LIGHT_TYPE`.
 * - `DIRECTION` (vec3f): the unit axis it shines along (a spot's +Z, an area light's emitting normal +Z).
 * - `SOURCE_RADIUS` (f32): the sphere a point or spot sample's point is picked on, metres (`sourceRadius ×
 *   shadowSoftness / 0.3`, §3); 0 for a hard shadow.
 * - `AXIS_X`, `AXIS_Y` (vec3f): an area light's half-axes in world space (half width along the node's X, half height along
 *   its Y; a tube's half length and, as `AXIS_Y`'s length, its radius). A point or spot light with a cookie: its node's
 *   unit X and Y (the cookie's u and v, ADR 0785 §2.3), with `DIRECTION` its node's +Z. Zero otherwise.
 * - `CONE_SCALE`, `CONE_OFFSET` (f32): a spot's glTF cone, as Babylon's `lightAngleScale` and `lightAngleOffset`
 *   (`spotLight.pure.js:331-332`): `saturate(dot(−DIRECTION, L) × scale + offset)²`. A point light has 0 and 1.
 * - `IES` (u32): its row of the IES atlas (`lights/iesAtlas.ts`), `NONE` without a profile.
 * - `COOKIE` (u32): its cookie's rectangle in the atlas (ADR 0785 §2.4, T20), packed as `COOKIE_PACKED` says, `NONE`
 *   without a cookie. The rectangle's sides are powers of two (`lights/cookieAtlas.ts`), so the word holds it whole; its
 *   levels follow from its sides (`cookieMipCount`), the atlas's size is the bound texture's.
 * - `FLAGS` (u32): `LIGHT_FLAGS`, with an area light's shape in `LIGHT_FLAGS.SHAPE_*`.
 * - `VIRTUAL_MAP` (u32): its virtual shadow map's index (0782), `NONE` without one.
 */
export const LIGHT = {
  WORDS: 24,
  POSITION: 0,
  RANGE: 3,
  COLOR: 4,
  TYPE: 7,
  DIRECTION: 8,
  SOURCE_RADIUS: 11,
  AXIS_X: 12,
  CONE_SCALE: 15,
  AXIS_Y: 16,
  CONE_OFFSET: 19,
  IES: 20,
  COOKIE: 21,
  FLAGS: 22,
  VIRTUAL_MAP: 23,
} as const;
/** `LIGHT.TYPE` values. */
export const LIGHT_TYPE = { POINT: 0, SPOT: 1, AREA: 2 } as const;
/**
 * `LIGHT.FLAGS` bits. `SHAPE_SHIFT`/`SHAPE_MASK`: an area light's shape, `lights/areaShapes.ts`'s `AREA_SHAPE_IDS`
 * (rectangle 0, disc 1, tube 2). From bit `FOG_SHIFT` on, a half float: how strongly it lights the fog (the volume's rgb).
 */
export const LIGHT_FLAGS = { CASTS_SHADOWS: 1, VIRTUAL_MAP: 2, SHAPE_SHIFT: 8, SHAPE_MASK: 3, FOG_SHIFT: 16 } as const;
/**
 * Fields of `LIGHT.COOKIE` (ADR 0785 §2.4, T20): the rectangle's corner in atlas texels, x (bits 0–12) and y (bits 13–25),
 * and log₂ of its width and height less log₂ of the smallest side (`COOKIE_MIN_MIP_SIZE`, 4), 3 bits each (bits 26–28
 * and 29–31): sides 4 to 512 texels in an atlas of up to 8192.
 */
export const COOKIE_PACKED = { X_MASK: 0x1fff, Y_SHIFT: 13, SIDE_MASK: 7, WIDTH_SHIFT: 26, HEIGHT_SHIFT: 29, MIN_LOG2: 2 } as const;
/** The range a light with none (`range` 0) is given: Babylon's clustered container bounds such lights at 16 km too. */
export const UNLIMITED_RANGE = 16384;

// ---------------------------------------------------------------------------------------------------------------------
// Light grid (`lightGrid.ts`; per view, every frame; §2).

/** Screen pixels per grid tile side (Godot's tile, `cluster_builder_rd.h:193`). */
export const GRID_TILE = 32;
/** Depth slices of the grid, spaced as the froxel grid's (exponential in view depth, ADR 0771). */
export const GRID_SLICES = 32;
/** The coarse grid's cell is `GRID_COARSE` fine cells along each axis (tiles and slices). */
export const GRID_COARSE = 8;
/** Lights a coarse cell keeps (the coarse pass's list, per coarse cell, in light-index order). */
export const COARSE_CAPACITY = 4096;

/** A grid cell's list: `COUNT` light indices at `OFFSET` in the index pool, ascending. */
export const CELL = { WORDS: 2, OFFSET: 0, COUNT: 1 } as const;
/** A coarse cell's count (its list is `COARSE_CAPACITY` words at `cell × COARSE_CAPACITY` of the coarse pool). */
export const COARSE_CELL = { WORDS: 1, COUNT: 0 } as const;

// ---------------------------------------------------------------------------------------------------------------------
// Samples, visible light lists (`sampling.ts`, `guiding.ts`, `trace.ts`; per view, every frame; §3–§4).

/**
 * One sample: a picked light and its weight (`1 / (probability × samples)`); `NONE` in `LIGHT` when nothing was picked.
 * The point on the light is not stored: trace and shade rebuild it from the pixel, the sample's number and the frame's
 * noise, as sampling picked it.
 */
export const SAMPLE = { WORDS: 2, LIGHT: 0, WEIGHT: 1 } as const;
/**
 * Fields of `SAMPLE.LIGHT`: the light's index (bits 0–19), the area cell its point fell in (bits 20–21, `sampleCell` of
 * `lights/areaShapes.ts`), whether it came from the visible list (bit 22), the source that answered its ray (bits 24–26,
 * `SAMPLE_SOURCE`) and whether that source found it blocked (bit 27).
 */
export const SAMPLE_PACKED = { INDEX_MASK: 0xfffff, CELL_SHIFT: 20, CELL_MASK: 3, LISTED: 1 << 22, SOURCE_SHIFT: 24, SOURCE_MASK: 7, BLOCKED: 1 << 27 } as const;
/** Which tracer answered a sample's ray (`SAMPLE_PACKED.SOURCE_*`); `UNTRACED` for lights that don't cast shadows. */
export const SAMPLE_SOURCE = { UNTRACED: 0, SCREEN: 1, VIRTUAL_MAP: 2, DISTANCE_FIELD: 3, UNKNOWN: 4 } as const;

/** Screen pixels per visible-list tile side (one workgroup, §3). */
export const LIST_TILE = 8;
/** Lights a visible list holds at most (`low`'s 8 are its first 8). */
export const LIST_CAPACITY = 16;
/** One tile's visible list: `COUNT` entries (`LIST_ENTRY`), ascending by light index. */
export const LIST = { WORDS: 1 + LIST_CAPACITY, COUNT: 0, ENTRIES: 1 } as const;
/** Fields of a list entry: the light's index (bits 0–19) and an area light's 2 × 2 visibility bitmask (bits 20–23). */
export const LIST_ENTRY = { INDEX_MASK: 0xfffff, AREA_SHIFT: 20, AREA_MASK: 0xf } as const;

/** Most lights a table can address (`SAMPLE_PACKED.INDEX_MASK`). */
export const MAX_LIGHTS = SAMPLE_PACKED.INDEX_MASK;

/**
 * The most lights told of a frame that went, and as many that came. Every pixel looks at each, so this bounds what a frame
 * of many changes costs; the change of the lights past it is found by the filter's own clamp, as a shadow's is.
 */
export const MAX_CHANGES = 256;

// ---------------------------------------------------------------------------------------------------------------------
// View parameters (a uniform per view, every frame).

/**
 * A view's parameters.
 * - `VIEW`, `INVERSE_VIEW` (mat4x4f): world to view and back (column-major; view space +Z forward).
 * - `PREVIOUS_CLIP` (mat4x4f): last frame's world to clip (reprojection, wave 2).
 * - `SIZE`, `INVERSE_SIZE` (vec2f): the internal viewport in pixels, and 1 / it.
 * - `NEAR`, `FAR` (f32): the grid's depth range (the camera's near and far, far clamped by the tier).
 * - `PROJECT_X`, `PROJECT_Y` (f32): view x / z and y / z at the viewport's right and top edges (`tan(fovX / 2)`,
 *   `tan(fovY / 2)`): a pixel's view position is `(ndc.x × PROJECT_X × z, ndc.y × PROJECT_Y × z, z)`.
 * - `JITTER` (vec2f): this frame's sub-pixel jitter in pixels (TAA's or the upscaler's; `mlPixelPosition`, `mlViewPixel`).
 * - `EXPOSURE` (f32): the pre-exposure (ADR 0707) lighting is written at; `THRESHOLD` (f32): a light whose pre-exposed
 *   contribution at a pixel is under it isn't weighed.
 * - `TILES_X`, `TILES_Y`, `COARSE_X`, `COARSE_Y` (u32): the grid's fine and coarse tiles.
 * - `LIGHT_COUNT`, `FRAME` (u32): rows in the table, and the frame number (noise, rotation).
 * - `POOL_CAPACITY`, `CELL_LIGHTS` (u32): the index pool's size, and the most lights one cell keeps (D37).
 * - `GRID_LIGHTS`, `LIST_LIGHTS`, `SAMPLES`, `SAMPLE_STRIDE` (u32): the tier's grid lights weighed, list length,
 *   samples per sample pixel, and 1 (every pixel samples) or 2 (one pixel of each 2 × 2).
 * - `SCREEN_STEPS`, `DEPTH_LEVELS`, `FLAGS` (u32): the screen march's steps, the depth chain's levels, `VIEW_FLAGS`.
 * - `LIST_TILES_X`, `SAMPLE_WIDTH`, `SAMPLE_HEIGHT` (u32): visible-list tiles across, and the sample pixels' grid.
 * - `PREVIOUS_SIZE` (vec2f): last frame's internal viewport in pixels (dynamic resolution moves it), where the history,
 *   the lists and last frame's samples were written (wave 2).
 * - `ORIGIN` (vec2i): where the viewport's first pixel is in the geometry pass's textures (depth, normal, reflectivity,
 *   velocity); every other texture and buffer here is the view's own and starts at 0.
 * - `GONE`, `CAME` (u32): how many lights went and came since the view's last frame, in the table's changes
 *   (`lightChanges.ts`), which the temporal filter takes out of its history and puts into it; 0 after a cut.
 *
 * **Which way the rows run.** `PROJECT_Y` is negative for a target whose first row is the picture's top (the render
 * core's), positive for one whose first row is its bottom (Babylon's); `PREVIOUS_CLIP`'s y is then the row's too.
 */
export const PARAMS = {
  WORDS: 84,
  VIEW: 0,
  INVERSE_VIEW: 16,
  PREVIOUS_CLIP: 32,
  SIZE: 48,
  INVERSE_SIZE: 50,
  NEAR: 52,
  FAR: 53,
  PROJECT_X: 54,
  PROJECT_Y: 55,
  JITTER: 56,
  EXPOSURE: 58,
  THRESHOLD: 59,
  TILES_X: 60,
  TILES_Y: 61,
  COARSE_X: 62,
  COARSE_Y: 63,
  LIGHT_COUNT: 64,
  FRAME: 65,
  POOL_CAPACITY: 66,
  CELL_LIGHTS: 67,
  GRID_LIGHTS: 68,
  LIST_LIGHTS: 69,
  SAMPLES: 70,
  SAMPLE_STRIDE: 71,
  SCREEN_STEPS: 72,
  DEPTH_LEVELS: 73,
  FLAGS: 74,
  LIST_TILES_X: 75,
  SAMPLE_WIDTH: 76,
  SAMPLE_HEIGHT: 77,
  PREVIOUS_SIZE: 78,
  ORIGIN: 80,
  GONE: 82,
  CAME: 83,
} as const;
/** `PARAMS.FLAGS` bits: the history was cut (no reprojection: lists empty, unlisted share 50 %); the depth chain is valid. */
export const VIEW_FLAGS = { CUT: 1, DEPTH_SKIP: 2 } as const;

// ---------------------------------------------------------------------------------------------------------------------
// Counters (per view, read back late; §10).

/**
 * A view's counters, cleared each frame and added to atomically by the kernels.
 * - `GRID_INDICES`: the index pool's cursor, indices the grid asked for (past `POOL_CAPACITY` the pool overflowed);
 *   `CAPPED_CELLS`: cells with more lights than `CELL_LIGHTS` (D37); `POOL_OVERFLOW_CELLS`: cells cut short because the
 *   pool was full; `SKIPPED_CELLS`: cells behind (or before) the depth chain.
 * - `SAMPLES`: samples picked; `RAYS_*`: rays by the source that answered (§4), `RAYS_DUPLICATE` rays shared (§3).
 * - `PAGES_REQUESTED`: virtual-map pages the samples asked for (wave 3).
 * - `LIST_ENTRIES`, `LIST_TILES`: visible-list entries written and tiles with a list (their mean length).
 * - `HISTORY_RESETS`: pixels whose history was rejected (wave 2).
 * - `ENERGY`: the lighting's mean luminance per 8 × 8 block, fixed point, summed (`energy.ts`; only while measured).
 */
export const COUNTERS = {
  WORDS: 16,
  GRID_INDICES: 0,
  CAPPED_CELLS: 1,
  POOL_OVERFLOW_CELLS: 2,
  SKIPPED_CELLS: 3,
  SAMPLES: 4,
  RAYS_SCREEN_BLOCKED: 5,
  RAYS_SCREEN_CLEAR: 6,
  RAYS_VIRTUAL_MAP: 7,
  RAYS_DISTANCE_FIELD: 8,
  RAYS_UNKNOWN: 9,
  RAYS_DUPLICATE: 10,
  PAGES_REQUESTED: 11,
  LIST_ENTRIES: 12,
  LIST_TILES: 13,
  HISTORY_RESETS: 14,
  ENERGY: 15,
} as const;

/** "No index" in any record. */
export const NONE = 0xffffffff;

// ---------------------------------------------------------------------------------------------------------------------
// Records as WGSL.

const u32 = (name: string, word: number, atomic = false): RecordField => ({ name, word, type: "u32", atomic });
const f32 = (name: string, word: number): RecordField => ({ name, word, type: "f32" });

/** Every record, as its WGSL struct is generated. */
export const RECORDS: readonly GpuRecord[] = [
  {
    name: "MlLight",
    words: LIGHT.WORDS,
    fields: [
      { name: "position", word: LIGHT.POSITION, type: "vec3f" },
      f32("range", LIGHT.RANGE),
      { name: "color", word: LIGHT.COLOR, type: "vec3f" },
      u32("kind", LIGHT.TYPE),
      { name: "direction", word: LIGHT.DIRECTION, type: "vec3f" },
      f32("sourceRadius", LIGHT.SOURCE_RADIUS),
      { name: "axisX", word: LIGHT.AXIS_X, type: "vec3f" },
      f32("coneScale", LIGHT.CONE_SCALE),
      { name: "axisY", word: LIGHT.AXIS_Y, type: "vec3f" },
      f32("coneOffset", LIGHT.CONE_OFFSET),
      u32("ies", LIGHT.IES),
      u32("cookie", LIGHT.COOKIE),
      u32("flags", LIGHT.FLAGS),
      u32("virtualMap", LIGHT.VIRTUAL_MAP),
    ],
  },
  { name: "MlCell", words: CELL.WORDS, fields: [u32("offset", CELL.OFFSET), u32("count", CELL.COUNT)] },
  { name: "MlSample", words: SAMPLE.WORDS, fields: [u32("light", SAMPLE.LIGHT), f32("weight", SAMPLE.WEIGHT)] },
  { name: "MlList", words: LIST.WORDS, fields: [u32("count", LIST.COUNT), { name: "entries", word: LIST.ENTRIES, type: `array<u32, ${LIST_CAPACITY}>` }] },
  {
    name: "MlParams",
    words: PARAMS.WORDS,
    fields: [
      { name: "view", word: PARAMS.VIEW, type: "mat4x4f" },
      { name: "inverseView", word: PARAMS.INVERSE_VIEW, type: "mat4x4f" },
      { name: "previousClip", word: PARAMS.PREVIOUS_CLIP, type: "mat4x4f" },
      { name: "size", word: PARAMS.SIZE, type: "vec2f" },
      { name: "inverseSize", word: PARAMS.INVERSE_SIZE, type: "vec2f" },
      f32("near", PARAMS.NEAR),
      f32("far", PARAMS.FAR),
      f32("projectX", PARAMS.PROJECT_X),
      f32("projectY", PARAMS.PROJECT_Y),
      { name: "jitter", word: PARAMS.JITTER, type: "vec2f" },
      f32("exposure", PARAMS.EXPOSURE),
      f32("threshold", PARAMS.THRESHOLD),
      u32("tilesX", PARAMS.TILES_X),
      u32("tilesY", PARAMS.TILES_Y),
      u32("coarseX", PARAMS.COARSE_X),
      u32("coarseY", PARAMS.COARSE_Y),
      u32("lightCount", PARAMS.LIGHT_COUNT),
      u32("frame", PARAMS.FRAME),
      u32("poolCapacity", PARAMS.POOL_CAPACITY),
      u32("cellLights", PARAMS.CELL_LIGHTS),
      u32("gridLights", PARAMS.GRID_LIGHTS),
      u32("listLights", PARAMS.LIST_LIGHTS),
      u32("samples", PARAMS.SAMPLES),
      u32("sampleStride", PARAMS.SAMPLE_STRIDE),
      u32("screenSteps", PARAMS.SCREEN_STEPS),
      u32("depthLevels", PARAMS.DEPTH_LEVELS),
      u32("flags", PARAMS.FLAGS),
      u32("listTilesX", PARAMS.LIST_TILES_X),
      u32("sampleWidth", PARAMS.SAMPLE_WIDTH),
      u32("sampleHeight", PARAMS.SAMPLE_HEIGHT),
      { name: "previousSize", word: PARAMS.PREVIOUS_SIZE, type: "vec2f" },
      { name: "origin", word: PARAMS.ORIGIN, type: "vec2i" },
      u32("gone", PARAMS.GONE),
      u32("came", PARAMS.CAME),
    ],
  },
  {
    name: "MlCounters",
    words: COUNTERS.WORDS,
    fields: [
      u32("gridIndices", COUNTERS.GRID_INDICES, true),
      u32("cappedCells", COUNTERS.CAPPED_CELLS, true),
      u32("poolOverflowCells", COUNTERS.POOL_OVERFLOW_CELLS, true),
      u32("skippedCells", COUNTERS.SKIPPED_CELLS, true),
      u32("samples", COUNTERS.SAMPLES, true),
      u32("raysScreenBlocked", COUNTERS.RAYS_SCREEN_BLOCKED, true),
      u32("raysScreenClear", COUNTERS.RAYS_SCREEN_CLEAR, true),
      u32("raysVirtualMap", COUNTERS.RAYS_VIRTUAL_MAP, true),
      u32("raysDistanceField", COUNTERS.RAYS_DISTANCE_FIELD, true),
      u32("raysUnknown", COUNTERS.RAYS_UNKNOWN, true),
      u32("raysDuplicate", COUNTERS.RAYS_DUPLICATE, true),
      u32("pagesRequested", COUNTERS.PAGES_REQUESTED, true),
      u32("listEntries", COUNTERS.LIST_ENTRIES, true),
      u32("listTiles", COUNTERS.LIST_TILES, true),
      u32("historyResets", COUNTERS.HISTORY_RESETS, true),
      u32("energy", COUNTERS.ENERGY, true),
    ],
  },
];

/** The WGSL constants every many-lights shader shares, beside the records' word offsets. */
const CONSTANTS: readonly (readonly [string, number, "u32" | "f32"])[] = [
  ["ML_NONE", NONE, "u32"],
  ["ML_LIGHT_POINT", LIGHT_TYPE.POINT, "u32"],
  ["ML_LIGHT_SPOT", LIGHT_TYPE.SPOT, "u32"],
  ["ML_LIGHT_AREA", LIGHT_TYPE.AREA, "u32"],
  ["ML_LIGHT_FLAG_CASTS_SHADOWS", LIGHT_FLAGS.CASTS_SHADOWS, "u32"],
  ["ML_LIGHT_FLAG_VIRTUAL_MAP", LIGHT_FLAGS.VIRTUAL_MAP, "u32"],
  ["ML_LIGHT_FLAG_SHAPE_SHIFT", LIGHT_FLAGS.SHAPE_SHIFT, "u32"],
  ["ML_LIGHT_FLAG_SHAPE_MASK", LIGHT_FLAGS.SHAPE_MASK, "u32"],
  ["ML_GRID_TILE", GRID_TILE, "u32"],
  ["ML_GRID_SLICES", GRID_SLICES, "u32"],
  ["ML_GRID_COARSE", GRID_COARSE, "u32"],
  ["ML_COARSE_CAPACITY", COARSE_CAPACITY, "u32"],
  ["ML_SAMPLE_INDEX_MASK", SAMPLE_PACKED.INDEX_MASK, "u32"],
  ["ML_SAMPLE_CELL_SHIFT", SAMPLE_PACKED.CELL_SHIFT, "u32"],
  ["ML_SAMPLE_CELL_MASK", SAMPLE_PACKED.CELL_MASK, "u32"],
  ["ML_SAMPLE_LISTED", SAMPLE_PACKED.LISTED, "u32"],
  ["ML_SAMPLE_SOURCE_SHIFT", SAMPLE_PACKED.SOURCE_SHIFT, "u32"],
  ["ML_SAMPLE_SOURCE_MASK", SAMPLE_PACKED.SOURCE_MASK, "u32"],
  ["ML_SAMPLE_BLOCKED", SAMPLE_PACKED.BLOCKED, "u32"],
  ["ML_SOURCE_UNTRACED", SAMPLE_SOURCE.UNTRACED, "u32"],
  ["ML_SOURCE_SCREEN", SAMPLE_SOURCE.SCREEN, "u32"],
  ["ML_SOURCE_VIRTUAL_MAP", SAMPLE_SOURCE.VIRTUAL_MAP, "u32"],
  ["ML_SOURCE_DISTANCE_FIELD", SAMPLE_SOURCE.DISTANCE_FIELD, "u32"],
  ["ML_SOURCE_UNKNOWN", SAMPLE_SOURCE.UNKNOWN, "u32"],
  ["ML_LIST_TILE", LIST_TILE, "u32"],
  ["ML_LIST_CAPACITY", LIST_CAPACITY, "u32"],
  ["ML_LIST_INDEX_MASK", LIST_ENTRY.INDEX_MASK, "u32"],
  ["ML_LIST_AREA_SHIFT", LIST_ENTRY.AREA_SHIFT, "u32"],
  ["ML_LIST_AREA_MASK", LIST_ENTRY.AREA_MASK, "u32"],
  ["ML_VIEW_CUT", VIEW_FLAGS.CUT, "u32"],
  ["ML_VIEW_DEPTH_SKIP", VIEW_FLAGS.DEPTH_SKIP, "u32"],
  ["ML_UNLIMITED_RANGE", UNLIMITED_RANGE, "f32"],
];

const constantText = ([name, value, type]: readonly [string, number, "u32" | "f32"]): string =>
  type === "u32" ? `const ${name}: u32 = 0x${(value >>> 0).toString(16)}u;` : `const ${name}: f32 = ${value.toExponential()};`;

let prelude: string | null = null;

/**
 * The WGSL every many-lights kernel starts with: each record's struct, its atomic form where it has atomic fields, its
 * word constants, and the shared constants (`ML_NONE`, types, flags, masks, grid sizes). Generated once.
 */
export function manyLightsWgsl(): string {
  prelude ??= [
    ...RECORDS.flatMap((r) => [wgslStruct(r), ...(r.fields.some((f) => f.atomic) ? [wgslStruct(r, true)] : []), wgslWordConstants(r)]),
    ...CONSTANTS.map(constantText),
  ].join("\n\n");
  return prelude;
}
