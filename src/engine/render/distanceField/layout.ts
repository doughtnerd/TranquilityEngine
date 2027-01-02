/**
 * Every GPU record of the global distance field (ADR 0784 §2–§3), as 32-bit word offsets, strides and flag bits, and the
 * WGSL structs and constants generated from them, so the CPU tables (`instances.ts`, `atlas.ts`), the kernels
 * (`merge.ts`, wave 2), the trace library (`traceShader.ts`) and the counters (`counters.ts`) read one definition.
 * Renderer-neutral, no Babylon. Internal: not public API.
 *
 * Contract written by the M6 lead before wave 1. A record's constants are word offsets (multiply by 4 for bytes);
 * `WORDS` is its stride. `wgslStruct` (`gpuKernels/wgslRecords.ts`) checks that WGSL's own layout puts each field at its
 * word, in storage and, for the uniform blocks, in the uniform address space.
 *
 * The field's geometry (`clipmapMath.ts` computes it): `FIELD_CLIPMAPS` clipmaps of `size`³ voxels (128, 192 or 256 by
 * tier, decision D36); clipmap `k` spans `CLIPMAP0_EXTENT × 2^k` metres (Lumen's 51.2 m, so clipmap 3 reaches 205 m from
 * the camera), its voxel that over `size`. Each is addressed toroidally: world voxel `v` lives at texel `v mod size`,
 * so a camera step re-merges only the bricks that entered. Origins snap to whole bricks (`BRICK_VOXELS`).
 *
 * References: Lumen (Wright, Narkowicz, Kelly, SIGGRAPH 2022) p. 38–43; Godot 4 `servers/rendering/renderer_rd/
 * environment/gi.cpp:1194-1249` (MIT; cascades that scroll and redraw only what entered).
 */
import { upperSnake, wgslConstant, wgslStruct, wgslWordConstants, type GpuRecord, type WgslConstant } from "../gpuKernels/wgslRecords";

// ---------------------------------------------------------------------------------------------------------------------
// Geometry

/** Clipmaps around the camera (ADR 0784 §2). */
export const FIELD_CLIPMAPS = 4;
/** Voxels along a brick's side: the unit that is merged, stashed and validated. */
export const BRICK_VOXELS = 8;
/** Clipmap 0's side in metres (Lumen's 51.2 m); clipmap `k`'s is this × 2^k. */
export const CLIPMAP0_EXTENT = 51.2;
/** Voxels of distance a clipmap's byte holds on each side of a surface (as a mesh field's). */
export const FIELD_BAND_VOXELS = 4;
/** Mip levels of a clipmap: 0, and 1 and 2 (the coarse field that skips empty space, Lumen p. 42). */
export const FIELD_MIPS = 3;
/** The sizes a clipmap may have (voxels per axis; tier, D36: 128 low and many-lights-only, 192 High, 256 Ultra). */
export const FIELD_SIZES = [128, 192, 256] as const;
export type FieldSize = (typeof FIELD_SIZES)[number];
/** Mesh-field atlas pages at most (one `r8unorm` 3D texture of `ATLAS_PAGE_SIZE`³ each; WebGPU has no 3D arrays). */
export const MAX_ATLAS_PAGES = 8;
/** An atlas page's side in texels (`maxTextureDimension3D`'s default limit). */
export const ATLAS_PAGE_SIZE = 256;
/** "None" in an index field. */
export const NONE = 0xffffffff;

// ---------------------------------------------------------------------------------------------------------------------
// Instance table (one 96-byte row an instance; a row is uploaded when it changes)

/**
 * An instance in the field.
 * - `WORLD_TO_LOCAL` (array<vec4f, 3>): the inverse of its model-to-world matrix as three rows (x, y, z; the fourth row
 *   is 0 0 0 1), so `local = (dot(r0, p1), dot(r1, p1), dot(r2, p1))` with `p1 = vec4(world, 1)`.
 * - `BOX_MIN`, `BOX_MAX` (vec3f): its world box (its mesh field's box, or its shape's, through the world matrix).
 * - `SCALE_MIN`, `SCALE_MAX` (f32): the world matrix's smallest and largest axis scale. A local distance times
 *   `SCALE_MIN` is a lower bound of the world distance under non-uniform scale, bounded below by the distance to the
 *   box (Lumen p. 42).
 * - `SOURCE` (u32): what it is in the field, `INSTANCE_SOURCE`: a mesh field (the `FIELD_ENTRY` row it reads), an
 *   analytic shape (`shapes.ts`), a heightmap, or none.
 * - `COVERAGE` (f32): 1 for opaque; under 1 lowers the expand and lets rays through stochastically (§2, foliage).
 * - `FLAGS` (u32): `INSTANCE_FLAGS`.
 * - `MATERIAL` (u32): its row in GI's material table (`gi/layout.ts`'s `GI_MATERIAL`), `NONE` without.
 *
 * ADR 0784 §2 puts "the mesh field's atlas box" in this row. It sits in the `FIELD_ENTRY` row `SOURCE` names instead,
 * so a mesh's thousands of instances don't repeat it and moving a mesh in the atlas rewrites one row.
 */
export const INSTANCE = { WORDS: 24, WORLD_TO_LOCAL: 0, BOX_MIN: 12, SCALE_MIN: 15, BOX_MAX: 16, SCALE_MAX: 19, SOURCE: 20, COVERAGE: 21, FLAGS: 22, MATERIAL: 23 } as const;

/** `INSTANCE.SOURCE`: a kind in the top 4 bits, an index below. */
export const INSTANCE_SOURCE = {
  KIND_SHIFT: 28,
  INDEX_MASK: 0x0fffffff,
  /** Nothing in the field (a mesh whose field isn't resident, or one with none). */
  NONE: 0,
  /** A mesh field: the index is its `FIELD_ENTRY` row. */
  MESH: 1,
  /** Built-in shapes, unit-sized as `scene/builtinMeshes.ts` (Unity's sizes): `shapes.ts`. */
  BOX: 2,
  SPHERE: 3,
  CAPSULE: 4,
  CYLINDER: 5,
  /** The 10 m ground plane (a sheet in local xz). */
  PLANE: 6,
  /** The 1 m quad (a sheet in local xy). */
  QUAD: 7,
  /** A terrain heightmap: the index is its heightmap row (wave 2). */
  HEIGHTMAP: 8,
} as const;

/** `INSTANCE.FLAGS` bits. */
export const INSTANCE_FLAGS = {
  /** Its matrix changed within the last `STILL_FRAMES` frames: merged over the stash each frame (§2 "Moving objects"). */
  MOVING: 1,
  /** Built two-sided (a thin sheet). */
  TWO_SIDED: 2,
  /** A cutout surface (coverage applies). */
  CUTOUT: 4,
  /** Reserved for 0784's open question: an emissive instance lit as a sampled light (its emissive left out of gathers). */
  SAMPLED_EMITTER: 8,
  /** It emits, or did: the faces of GI's lighting voxels hold the share of them it covers (`gi/layout.ts`' `VOXEL_SURFACE`). */
  EMISSIVE: 16,
} as const;

/** Frames an instance's matrix must stay unchanged before it is still again (0741 and 0782's rule for casters). */
export const STILL_FRAMES = 30;

// ---------------------------------------------------------------------------------------------------------------------
// Mesh-field entries (one row per resident mesh field; `atlas.ts` writes them)

/**
 * A mesh field placed in the atlas.
 * - `LOCAL_MIN` (vec3f), `VOXEL` (f32): the field box's minimum corner in mesh space and level 0's voxel size
 *   (`models/distanceField/format.ts`'s `MeshField.min`, `voxel`).
 * - `TEXEL` (vec3u), `PAGE` (u32): level 0's first texel in atlas page `PAGE`, `NONE` while only the mip is resident.
 * - `DIMS` (vec3u): level 0's voxels per axis (the mip's are `ceil(DIMS / 2)`).
 * - `FLAGS` (u32): `FIELD_ENTRY_FLAGS`.
 * - `MIP_TEXEL` (vec3u), `MIP_PAGE` (u32): the half-resolution mip's first texel and page.
 */
export const FIELD_ENTRY = { WORDS: 16, LOCAL_MIN: 0, VOXEL: 3, TEXEL: 4, PAGE: 7, DIMS: 8, FLAGS: 11, MIP_TEXEL: 12, MIP_PAGE: 15 } as const;

/** `FIELD_ENTRY.FLAGS` bits. */
export const FIELD_ENTRY_FLAGS = {
  /** Level 0 is resident. */
  RESIDENT: 1,
  /** Only the mip is resident (dropped under atlas pressure, §2): everything reads the mip. */
  MIP_ONLY: 2,
} as const;

// ---------------------------------------------------------------------------------------------------------------------
// Uniforms (one block: the clipmaps and the globals; the trace library binds it)

/**
 * A clipmap, uniform.
 * - `ORIGIN` (vec3f), `VOXEL` (f32): the world position of its minimum corner (snapped to whole bricks) and its voxel.
 * - `ORIGIN_VOXEL` (vec3i), `SIZE` (u32): that corner in whole voxels of this clipmap (world voxel `v` is at texel
 *   `(v mod SIZE)`) and its voxels per axis.
 * - `VALID_MIN` (vec3f), `INV_VOXEL` (f32): the corner of the box whose bricks are all valid, and `1 / VOXEL`.
 * - `VALID_MAX` (vec3f), `FLAGS` (u32): the box's far corner and `CLIPMAP_FLAGS`. A point outside the valid box reads
 *   as unknown (§2: a camera cut rebuilds over several frames; rays through bricks not yet valid answer unknown).
 */
export const CLIPMAP = { WORDS: 16, ORIGIN: 0, VOXEL: 3, ORIGIN_VOXEL: 4, SIZE: 7, VALID_MIN: 8, INV_VOXEL: 11, VALID_MAX: 12, FLAGS: 15 } as const;
/** `CLIPMAP.FLAGS` bits. */
export const CLIPMAP_FLAGS = {
  /** Some of it is valid (its valid box isn't empty). */
  VALID: 1,
} as const;

/**
 * The trace library's globals, uniform.
 * - `CLIPMAP_COUNT` (u32): clipmaps in use (`FIELD_CLIPMAPS`, fewer while the far ones are first built).
 * - `STEPS` (u32): the most steps a ray takes (`fieldSteps`: 64; 32 at `low`).
 * - `COARSE_DISTANCE` (f32): past this distance along a ray only the coarse mip is read (§3's lever; 8 m).
 * - `FRAME` (u32): the frame number (stochastic coverage, jitter).
 * - `COUNT_RAYS` (u32): 1 while something reads the counters (`readCounters`): the trace library then adds its rays to
 *   `FIELD_COUNTERS` (atomics, so off otherwise). `SPARE` pads the block to 16 bytes.
 */
export const FIELD_GLOBALS = { WORDS: 8, CLIPMAP_COUNT: 0, STEPS: 1, COARSE_DISTANCE: 2, FRAME: 3, COUNT_RAYS: 4, SPARE: 5 } as const;

/** The uniform block `FieldUniforms`: `FIELD_CLIPMAPS` clipmaps, then the globals. */
export const FIELD_UNIFORMS = { WORDS: FIELD_CLIPMAPS * CLIPMAP.WORDS + FIELD_GLOBALS.WORDS, CLIPMAPS: 0, GLOBALS: FIELD_CLIPMAPS * CLIPMAP.WORDS } as const;

// ---------------------------------------------------------------------------------------------------------------------
// Merge work (wave 2's `merge.ts`)

/**
 * A brick to merge this frame.
 * - `COORD` (u32): `BRICK_COORD`: its brick in the clipmap's texels (x, y, z) and the clipmap.
 * - `FIRST_PAIR` (u32), `PAIRS` (u32): its instances, a range of the brick-instance list (`array<u32>` of instance rows).
 * - `STASH` (u32): its stash slot, `NONE` without one.
 */
export const BRICK = { WORDS: 4, COORD: 0, FIRST_PAIR: 1, PAIRS: 2, STASH: 3 } as const;
/** `BRICK.COORD` and `STASH.COORD`: x, y, z in bricks (8 bits each, up to 32 at 256³), clipmap, and work flags. */
export const BRICK_COORD = {
  AXIS_BITS: 8,
  AXIS_MASK: 0xff,
  CLIPMAP_SHIFT: 24,
  CLIPMAP_MASK: 0x3,
  /** Copy the brick's still content into its stash slot before merging movers over it. */
  STASH_STILL: 1 << 26,
  /** Start from the stash slot's still content (not from empty). */
  FROM_STASH: 1 << 27,
  /** Copy the stash back and free the slot (the last mover left). */
  RESTORE: 1 << 28,
} as const;

/**
 * A stash slot: a brick whose still content is kept apart while moving instances touch it (§2 "Moving objects").
 * - `COORD` (u32): the brick (`BRICK_COORD`). `SLOT` (u32): its slot in the stash pool.
 * - `MOVERS` (u32): moving instances touching it this frame. `IDLE_FRAMES` (u32): frames since one last did.
 */
export const STASH = { WORDS: 4, COORD: 0, SLOT: 1, MOVERS: 2, IDLE_FRAMES: 3 } as const;

/**
 * A stash slot's content in the stash pool (`array<u32>`, one slot after another): a brick's still bytes at each level,
 * four to a word, x fastest: level 0's 8³ (`MIP0`, 128 words), level 1's 4³ (`MIP1`, 16 words), level 2's 2³ (`MIP2`,
 * 2 words).
 */
export const STASH_BRICK = { WORDS: 146, MIP0: 0, MIP1: 128, MIP2: 144 } as const;

/**
 * A terrain heightmap in the field (`INSTANCE_SOURCE.HEIGHTMAP`; wave 2). Its instance's local space has the heightmap's
 * first sample at (0, ·, 0), x along columns and z along rows, heights in y.
 * - `FIRST` (u32): its first height in the heights buffer (`array<f32>`, row-major, x fastest).
 * - `COLUMNS`, `ROWS` (u32): samples per row and rows (2 at least each). `CELL` (f32): the spacing, local units.
 */
export const HEIGHTMAP = { WORDS: 4, FIRST: 0, COLUMNS: 1, ROWS: 2, CELL: 3 } as const;

// ---------------------------------------------------------------------------------------------------------------------
// GPU counters (atomic u32, reset each frame, read back late by `counters.ts`)

/**
 * The field's GPU counters, a frame.
 * - Bricks: `BRICKS_MERGED`, `BRICKS_STASHED` (still content copied to a stash), `BRICKS_RESTORED`, `BRICKS_PENDING`
 *   (dirty bricks left for later frames by `bricksPerFrame`).
 * - Culling: `PAIRS_TESTED` (brick-instance pairs the GPU tested), `PAIRS_KEPT`.
 * - `VOXELS_WRITTEN`.
 * - Rays: `RAYS_SHADOW` (`traceDistanceField`), `RAYS_RADIANCE` (`traceFieldHit`), `RAY_STEPS` (steps of both),
 *   `RAYS_UNKNOWN` (left the field or crossed invalid bricks), `RAYS_MISSED` (radiance rays that hit nothing).
 */
export const FIELD_COUNTERS = {
  WORDS: 12,
  BRICKS_MERGED: 0,
  BRICKS_STASHED: 1,
  BRICKS_RESTORED: 2,
  BRICKS_PENDING: 3,
  PAIRS_TESTED: 4,
  PAIRS_KEPT: 5,
  VOXELS_WRITTEN: 6,
  RAYS_SHADOW: 7,
  RAYS_RADIANCE: 8,
  RAY_STEPS: 9,
  RAYS_UNKNOWN: 10,
  RAYS_MISSED: 11,
} as const;

// ---------------------------------------------------------------------------------------------------------------------
// The records as WGSL

const field = (name: string, word: number, type: GpuRecord["fields"][number]["type"], atomic = false) => ({ name, word, type, ...(atomic ? { atomic } : {}) });

/** Every storage record, in the prelude's order. */
export const RECORDS: readonly GpuRecord[] = [
  {
    name: "FieldInstance",
    words: INSTANCE.WORDS,
    fields: [
      field("worldToLocal", INSTANCE.WORLD_TO_LOCAL, "array<vec4f, 3>"),
      field("boxMin", INSTANCE.BOX_MIN, "vec3f"),
      field("scaleMin", INSTANCE.SCALE_MIN, "f32"),
      field("boxMax", INSTANCE.BOX_MAX, "vec3f"),
      field("scaleMax", INSTANCE.SCALE_MAX, "f32"),
      field("source", INSTANCE.SOURCE, "u32"),
      field("coverage", INSTANCE.COVERAGE, "f32"),
      field("flags", INSTANCE.FLAGS, "u32"),
      field("material", INSTANCE.MATERIAL, "u32"),
    ],
  },
  {
    name: "FieldEntry",
    words: FIELD_ENTRY.WORDS,
    fields: [
      field("localMin", FIELD_ENTRY.LOCAL_MIN, "vec3f"),
      field("voxel", FIELD_ENTRY.VOXEL, "f32"),
      field("texel", FIELD_ENTRY.TEXEL, "vec3u"),
      field("page", FIELD_ENTRY.PAGE, "u32"),
      field("dims", FIELD_ENTRY.DIMS, "vec3u"),
      field("flags", FIELD_ENTRY.FLAGS, "u32"),
      field("mipTexel", FIELD_ENTRY.MIP_TEXEL, "vec3u"),
      field("mipPage", FIELD_ENTRY.MIP_PAGE, "u32"),
    ],
  },
  {
    name: "FieldBrick",
    words: BRICK.WORDS,
    fields: [field("coord", BRICK.COORD, "u32"), field("firstPair", BRICK.FIRST_PAIR, "u32"), field("pairs", BRICK.PAIRS, "u32"), field("stash", BRICK.STASH, "u32")],
  },
  {
    name: "FieldHeightmap",
    words: HEIGHTMAP.WORDS,
    fields: [field("first", HEIGHTMAP.FIRST, "u32"), field("columns", HEIGHTMAP.COLUMNS, "u32"), field("rows", HEIGHTMAP.ROWS, "u32"), field("cell", HEIGHTMAP.CELL, "f32")],
  },
  {
    name: "FieldStash",
    words: STASH.WORDS,
    fields: [field("coord", STASH.COORD, "u32"), field("slot", STASH.SLOT, "u32"), field("movers", STASH.MOVERS, "u32"), field("idleFrames", STASH.IDLE_FRAMES, "u32")],
  },
  {
    name: "FieldCounters",
    words: FIELD_COUNTERS.WORDS,
    fields: (Object.keys(FIELD_COUNTERS) as (keyof typeof FIELD_COUNTERS)[])
      .filter((k) => k !== "WORDS")
      .map((k) => field(k.toLowerCase().replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()), FIELD_COUNTERS[k], "u32", true)),
  },
];

/** The uniform records (checked under the uniform address space's rules). */
export const UNIFORM_RECORDS: readonly GpuRecord[] = [
  {
    name: "FieldClipmap",
    words: CLIPMAP.WORDS,
    fields: [
      field("origin", CLIPMAP.ORIGIN, "vec3f"),
      field("voxel", CLIPMAP.VOXEL, "f32"),
      field("originVoxel", CLIPMAP.ORIGIN_VOXEL, "vec3i"),
      field("size", CLIPMAP.SIZE, "u32"),
      field("validMin", CLIPMAP.VALID_MIN, "vec3f"),
      field("invVoxel", CLIPMAP.INV_VOXEL, "f32"),
      field("validMax", CLIPMAP.VALID_MAX, "vec3f"),
      field("flags", CLIPMAP.FLAGS, "u32"),
    ],
  },
  {
    name: "FieldGlobals",
    words: FIELD_GLOBALS.WORDS,
    fields: [
      field("clipmapCount", FIELD_GLOBALS.CLIPMAP_COUNT, "u32"),
      field("steps", FIELD_GLOBALS.STEPS, "u32"),
      field("coarseDistance", FIELD_GLOBALS.COARSE_DISTANCE, "f32"),
      field("frame", FIELD_GLOBALS.FRAME, "u32"),
      field("countRays", FIELD_GLOBALS.COUNT_RAYS, "u32"),
      field("spare0", FIELD_GLOBALS.SPARE, "u32"),
      field("spare1", FIELD_GLOBALS.SPARE + 1, "u32"),
      field("spare2", FIELD_GLOBALS.SPARE + 2, "u32"),
    ],
  },
];

/** The shared constants, as WGSL. */
const CONSTANTS: readonly WgslConstant[] = [
  ["FIELD_CLIPMAPS", FIELD_CLIPMAPS, "u32"],
  ["FIELD_BRICK_VOXELS", BRICK_VOXELS, "u32"],
  ["FIELD_BAND_VOXELS", FIELD_BAND_VOXELS, "f32"],
  ["FIELD_CLIPMAP0_EXTENT", CLIPMAP0_EXTENT, "f32"],
  ["FIELD_MAX_ATLAS_PAGES", MAX_ATLAS_PAGES, "u32"],
  ["FIELD_NONE", NONE, "u32"],
  ["FIELD_STASH_BRICK_WORDS", STASH_BRICK.WORDS, "u32"],
  ["FIELD_STASH_MIP1", STASH_BRICK.MIP1, "u32"],
  ["FIELD_STASH_MIP2", STASH_BRICK.MIP2, "u32"],
  ["FIELD_ATLAS_PAGE_SIZE", ATLAS_PAGE_SIZE, "u32"],
  ...(Object.keys(INSTANCE_SOURCE) as (keyof typeof INSTANCE_SOURCE)[]).map((k): WgslConstant => [`FIELD_SOURCE_${k}`, INSTANCE_SOURCE[k], "u32"]),
  ...(Object.keys(INSTANCE_FLAGS) as (keyof typeof INSTANCE_FLAGS)[]).map((k): WgslConstant => [`FIELD_INSTANCE_FLAG_${k}`, INSTANCE_FLAGS[k], "u32"]),
  ...(Object.keys(FIELD_ENTRY_FLAGS) as (keyof typeof FIELD_ENTRY_FLAGS)[]).map((k): WgslConstant => [`FIELD_ENTRY_FLAG_${k}`, FIELD_ENTRY_FLAGS[k], "u32"]),
  ...(Object.keys(CLIPMAP_FLAGS) as (keyof typeof CLIPMAP_FLAGS)[]).map((k): WgslConstant => [`FIELD_CLIPMAP_${k}`, CLIPMAP_FLAGS[k], "u32"]),
  ...(Object.keys(BRICK_COORD) as (keyof typeof BRICK_COORD)[]).map((k): WgslConstant => [`FIELD_BRICK_${k}`, BRICK_COORD[k], "u32"]),
];

/** The uniform block's struct (the clipmaps array, then the globals). */
const UNIFORM_BLOCK = `struct FieldUniforms {\n  clipmaps: array<FieldClipmap, ${FIELD_CLIPMAPS}>,\n  globals: FieldGlobals,\n}`;

let prelude: string | null = null;

/**
 * The WGSL every distance-field shader starts with: each record's struct (and its atomic form where it has atomic
 * fields), its word constants (`FIELD_INSTANCE_WORDS`, …), the uniform structs and `FieldUniforms`, and the shared
 * constants. Generated once. Names are prefixed `Field`/`FIELD_` so a caller can include it beside its own.
 */
export function distanceFieldWgsl(): string {
  prelude ??= [
    ...RECORDS.flatMap((r) => [wgslStruct(r), ...(r.fields.some((f) => f.atomic) ? [wgslStruct(r, { atomics: true })] : []), wgslWordConstants(r, upperSnake(r.name))]),
    ...UNIFORM_RECORDS.map((r) => wgslStruct(r, { space: "uniform" })),
    UNIFORM_BLOCK,
    ...CONSTANTS.map(wgslConstant),
  ].join("\n\n");
  return prelude;
}
