/**
 * Every GPU record of dynamic GI (ADR 0784 §4–§7), as 32-bit word offsets, strides and flag bits, and the WGSL structs
 * and constants generated from them: GI materials, voxel lighting and its surface volume, world probes, screen probes
 * and the counters. Renderer-neutral, no Babylon. Internal: not public API.
 *
 * Contract written by the M6 lead before wave 1. As `distanceField/layout.ts`: constants are words, `WORDS` the stride,
 * and `wgslStruct` checks WGSL lays each field at its word. Names are prefixed `Gi`/`GI_`.
 *
 * References: Lumen (Wright, Narkowicz, Kelly, SIGGRAPH 2022) p. 80–83 (voxel lighting, the visibility buffer's 24-bit
 * mesh index and 8-bit depth); Wright, "Radiance Caching for Real-time Global Illumination" (SIGGRAPH 2021) s. 33–37
 * (8 × 8 octahedral probes, a probe every 16 pixels); Godot 4 `environment/gi.h:560-569` (MIT; a probe every 8 cells).
 */
import { upperSnake, wgslConstant, wgslStruct, wgslWordConstants, type GpuRecord, type WgslConstant } from "../gpuKernels/wgslRecords";

// ---------------------------------------------------------------------------------------------------------------------
// Geometry

/** A lighting voxel's faces (±X, ±Y, ±Z, in that order), each its own slab of the volume (§4). */
export const VOXEL_FACES = 6;
/** Directions a probe's octahedral map holds per side (8 × 8 = 64, shared by world and screen probes, §5). */
export const PROBE_OCT_SIZE = 8;
/** The map's side with its one-texel border (bilinear filtering across the octahedron's folds). */
export const PROBE_OCT_BORDERED = PROBE_OCT_SIZE + 2;
/** Field voxels between world probes (Godot's `PROBE_DIVISOR`). */
export const PROBE_SPACING_VOXELS = 8;
/** Screen pixels between screen probes along each axis (Wright 2021 s. 34). */
export const SCREEN_PROBE_PIXELS = 16;
/** "None" in an index field. */
export const GI_NONE = 0xffffffff;

// ---------------------------------------------------------------------------------------------------------------------
// Materials (a row per field instance; a row changes when a material value does: a flickering sign costs one row)

/**
 * An instance's GI material (§4): the colours a field hit is lit with.
 * - `ALBEDO` (vec3f): the diffuse colour (linear), the area-weighted mean of its materials' constant colour times their
 *   albedo texture's mean.
 * - `OPACITY` (f32): 1 opaque; a cutout's mean coverage.
 * - `EMISSIVE` (vec3f): the emitted radiance, pre-exposure, in the frame's light units (0686).
 * - `FLAGS` (u32): `GI_MATERIAL_FLAGS`.
 */
export const GI_MATERIAL = { WORDS: 8, ALBEDO: 0, OPACITY: 3, EMISSIVE: 4, FLAGS: 7 } as const;
/** `GI_MATERIAL.FLAGS` bits. */
export const GI_MATERIAL_FLAGS = {
  /** `EMISSIVE` isn't zero. */
  EMISSIVE: 1,
  /** Its faces must relight before the rotation reaches them (§4 "Emissive response"): set by the row's upload. */
  CHANGED: 2,
} as const;

// ---------------------------------------------------------------------------------------------------------------------
// Voxel lighting (§4): `voxelSurface` (r32uint) and `voxelRadiance` (rgba16float), faces' slabs side by side along x

/**
 * A `voxelSurface` texel: the instance a face sees (20 bits, as many as a handle has), how deep inside its voxel (6 bits,
 * 0 near, 63 far), and the share of what the face sees that glows (6 bits, 63 all of it): of an instance that emits
 * (`INSTANCE_FLAGS.EMISSIVE`) a face holds as much of the light as the instance covers of it. Always all for another.
 */
export const VOXEL_SURFACE = {
  INSTANCE_MASK: 0x000fffff,
  DEPTH_SHIFT: 20,
  DEPTH_MASK: 0x3f,
  SHARE_SHIFT: 26,
  SHARE_MASK: 0x3f,
  /** A face that sees nothing (empty). */
  EMPTY: 0xffffffff,
} as const;

/**
 * A voxel-lighting clipmap, uniform (aligned with the field's clipmap of the same index).
 * - `ORIGIN` (vec3f), `VOXEL` (f32): its minimum corner and voxel (the field's clipmap's corner; voxel 4 × the field's
 *   at High: 0.8 m in clipmap 0).
 * - `ORIGIN_VOXEL` (vec3i), `SIZE` (u32): the corner in whole voxels (toroidal, as the field) and voxels per axis.
 * - `PERIOD` (u32), `PHASE` (u32): it relights a `1 / PERIOD` share of its faces a frame (4, 8, 16, 32 frames for
 *   clipmaps 0–3), this frame's share being `PHASE`.
 * - `FLAGS` (u32): `GI_CLIPMAP_FLAGS`.
 */
export const VOXEL_CLIPMAP = { WORDS: 12, ORIGIN: 0, VOXEL: 3, ORIGIN_VOXEL: 4, SIZE: 7, PERIOD: 8, PHASE: 9, FLAGS: 10, PAD: 11 } as const;

/**
 * A world-probe clipmap, uniform (§5).
 * - `ORIGIN` (vec3f), `SPACING` (f32): its first probe's world position and the distance between probes along x and z
 *   (y is half as tall: `SPACING / 2`, Godot's Y scale).
 * - `ORIGIN_PROBE` (vec3i), `PROBES` (u32): the first probe's own number, in whole probes from the World's origin, and the
 *   count. A probe's slot is its number's (toroidal), so it keeps its slot wherever the render origin moves, which
 *   `ORIGIN` is counted from.
 * - `GRID` (vec3u), `FLAGS` (u32): probes per axis and `GI_CLIPMAP_FLAGS`.
 */
export const PROBE_CLIPMAP = { WORDS: 12, ORIGIN: 0, SPACING: 3, ORIGIN_PROBE: 4, PROBES: 7, GRID: 8, FLAGS: 11 } as const;

/** `VOXEL_CLIPMAP.FLAGS` and `PROBE_CLIPMAP.FLAGS` bits. */
export const GI_CLIPMAP_FLAGS = {
  VALID: 1,
  /** It scrolled this frame: what entered is new. */
  SCROLLED: 2,
} as const;

/**
 * A world probe's state (§5).
 * - `OFFSET` (vec3f): where relocation moved it from its grid point (at most half a spacing).
 * - `FLAGS` (u32): `WORLD_PROBE_FLAGS`.
 * - `LAST_FRAME` (u32): the frame it was last traced. `PRIORITY` (f32): this frame's (new first, then near surfaces and
 *   the view, then the longest unvisited). `HYSTERESIS` (f32): the blend weight of its history, shortened where light
 *   changed (DDGI's rule).
 */
export const WORLD_PROBE = { WORDS: 8, OFFSET: 0, FLAGS: 3, LAST_FRAME: 4, PRIORITY: 5, HYSTERESIS: 6, PAD: 7 } as const;
/** `WORLD_PROBE.FLAGS` bits. */
export const WORLD_PROBE_FLAGS = {
  /** Traced at least once since it entered. */
  VALID: 1,
  /** Relocated out of geometry. */
  MOVED: 2,
  /** Inside geometry even after relocation: not traced, left out of interpolation. */
  INVALID: 4,
  /** Farther than two spacings from any surface: traced at a quarter of the rate. */
  FAR: 8,
  /** Entered with a scroll and not yet traced. */
  NEW: 16,
} as const;

/**
 * A screen probe (§6), one per 16 × 16 cell, then the adaptive ones.
 * - `PIXEL` (u32): its pixel, x in the low 16 bits, y in the high.
 * - `DEPTH` (f32): view depth at it. `NORMAL` (u32): its normal, octahedral, 16 bits a coordinate (snorm).
 * - `FLAGS` (u32): `SCREEN_PROBE_FLAGS`.
 */
export const SCREEN_PROBE = { WORDS: 4, PIXEL: 0, DEPTH: 1, NORMAL: 2, FLAGS: 3 } as const;
/** `SCREEN_PROBE.FLAGS` bits. */
export const SCREEN_PROBE_FLAGS = {
  /** Placed on the sky or past the far plane: no rays. */
  EMPTY: 1,
  /** An adaptive probe (8 or 4 pixels) placed where the grid's interpolation failed. */
  ADAPTIVE: 2,
} as const;

// ---------------------------------------------------------------------------------------------------------------------
// GPU counters (atomic u32, a frame, read back late by `counters.ts`)

/**
 * GI's GPU counters, a frame: voxel faces lit; world probes traced, moved, invalid; gather rays by the source that
 * answered (screen, field, world probe, sky); reflection rays; temporal history resets; screen probes placed (grid and
 * adaptive); voxel faces and world probes skipped as no one read them lately (ADR 0804).
 */
/**
 * The most views GI is told read its probe volumes (fog, blended draws, planar views; ADR 0805): each four side planes.
 * More, or none told, and every probe counts as seen.
 */
export const GI_READER_VIEWS = 8;
/** `readerViews` when every probe counts as seen. */
export const GI_ALL_READERS = 0xffffffff;

export const GI_COUNTERS = {
  WORDS: 14,
  FACES_LIT: 0,
  PROBES_TRACED: 1,
  PROBES_MOVED: 2,
  PROBES_INVALID: 3,
  RAYS_SCREEN: 4,
  RAYS_FIELD: 5,
  RAYS_WORLD_PROBE: 6,
  RAYS_SKY: 7,
  REFLECTION_RAYS: 8,
  HISTORY_RESETS: 9,
  SCREEN_PROBES: 10,
  ADAPTIVE_PROBES: 11,
  FACES_SKIPPED: 12,
  PROBES_SKIPPED: 13,
} as const;

// ---------------------------------------------------------------------------------------------------------------------
// The records as WGSL

const field = (name: string, word: number, type: GpuRecord["fields"][number]["type"], atomic = false) => ({ name, word, type, ...(atomic ? { atomic } : {}) });
const camel = (key: string): string => key.toLowerCase().replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** Every storage record, in the prelude's order. */
export const RECORDS: readonly GpuRecord[] = [
  {
    name: "GiMaterial",
    words: GI_MATERIAL.WORDS,
    fields: [field("albedo", GI_MATERIAL.ALBEDO, "vec3f"), field("opacity", GI_MATERIAL.OPACITY, "f32"), field("emissive", GI_MATERIAL.EMISSIVE, "vec3f"), field("flags", GI_MATERIAL.FLAGS, "u32")],
  },
  {
    name: "GiWorldProbe",
    words: WORLD_PROBE.WORDS,
    fields: [
      field("offset", WORLD_PROBE.OFFSET, "vec3f"),
      field("flags", WORLD_PROBE.FLAGS, "u32"),
      field("lastFrame", WORLD_PROBE.LAST_FRAME, "u32"),
      field("priority", WORLD_PROBE.PRIORITY, "f32"),
      field("hysteresis", WORLD_PROBE.HYSTERESIS, "f32"),
      field("pad", WORLD_PROBE.PAD, "u32"),
    ],
  },
  {
    name: "GiScreenProbe",
    words: SCREEN_PROBE.WORDS,
    fields: [field("pixel", SCREEN_PROBE.PIXEL, "u32"), field("depth", SCREEN_PROBE.DEPTH, "f32"), field("normal", SCREEN_PROBE.NORMAL, "u32"), field("flags", SCREEN_PROBE.FLAGS, "u32")],
  },
  {
    name: "GiCounters",
    words: GI_COUNTERS.WORDS,
    fields: (Object.keys(GI_COUNTERS) as (keyof typeof GI_COUNTERS)[]).filter((k) => k !== "WORDS").map((k) => field(camel(k), GI_COUNTERS[k], "u32", true)),
  },
];

/** The uniform records. */
export const UNIFORM_RECORDS: readonly GpuRecord[] = [
  {
    name: "GiVoxelClipmap",
    words: VOXEL_CLIPMAP.WORDS,
    fields: [
      field("origin", VOXEL_CLIPMAP.ORIGIN, "vec3f"),
      field("voxel", VOXEL_CLIPMAP.VOXEL, "f32"),
      field("originVoxel", VOXEL_CLIPMAP.ORIGIN_VOXEL, "vec3i"),
      field("size", VOXEL_CLIPMAP.SIZE, "u32"),
      field("period", VOXEL_CLIPMAP.PERIOD, "u32"),
      field("phase", VOXEL_CLIPMAP.PHASE, "u32"),
      field("flags", VOXEL_CLIPMAP.FLAGS, "u32"),
      field("pad", VOXEL_CLIPMAP.PAD, "u32"),
    ],
  },
  {
    name: "GiProbeClipmap",
    words: PROBE_CLIPMAP.WORDS,
    fields: [
      field("origin", PROBE_CLIPMAP.ORIGIN, "vec3f"),
      field("spacing", PROBE_CLIPMAP.SPACING, "f32"),
      field("originProbe", PROBE_CLIPMAP.ORIGIN_PROBE, "vec3i"),
      field("probes", PROBE_CLIPMAP.PROBES, "u32"),
      field("grid", PROBE_CLIPMAP.GRID, "vec3u"),
      field("flags", PROBE_CLIPMAP.FLAGS, "u32"),
    ],
  },
];

/** The shared constants, as WGSL. */
const CONSTANTS: readonly WgslConstant[] = [
  ["GI_VOXEL_FACES", VOXEL_FACES, "u32"],
  ["GI_PROBE_OCT_SIZE", PROBE_OCT_SIZE, "u32"],
  ["GI_PROBE_OCT_BORDERED", PROBE_OCT_BORDERED, "u32"],
  ["GI_PROBE_SPACING_VOXELS", PROBE_SPACING_VOXELS, "u32"],
  ["GI_SCREEN_PROBE_PIXELS", SCREEN_PROBE_PIXELS, "u32"],
  ["GI_NONE", GI_NONE, "u32"],
  ...(Object.keys(GI_MATERIAL_FLAGS) as (keyof typeof GI_MATERIAL_FLAGS)[]).map((k): WgslConstant => [`GI_MATERIAL_FLAG_${k}`, GI_MATERIAL_FLAGS[k], "u32"]),
  ...(Object.keys(VOXEL_SURFACE) as (keyof typeof VOXEL_SURFACE)[]).map((k): WgslConstant => [`GI_SURFACE_${k}`, VOXEL_SURFACE[k], "u32"]),
  ...(Object.keys(GI_CLIPMAP_FLAGS) as (keyof typeof GI_CLIPMAP_FLAGS)[]).map((k): WgslConstant => [`GI_CLIPMAP_${k}`, GI_CLIPMAP_FLAGS[k], "u32"]),
  ...(Object.keys(WORLD_PROBE_FLAGS) as (keyof typeof WORLD_PROBE_FLAGS)[]).map((k): WgslConstant => [`GI_PROBE_${k}`, WORLD_PROBE_FLAGS[k], "u32"]),
  ...(Object.keys(SCREEN_PROBE_FLAGS) as (keyof typeof SCREEN_PROBE_FLAGS)[]).map((k): WgslConstant => [`GI_SCREEN_PROBE_FLAG_${k}`, SCREEN_PROBE_FLAGS[k], "u32"]),
];

let prelude: string | null = null;

/** The WGSL every GI shader starts with (after `distanceFieldWgsl()` where it traces the field). Generated once. */
export function giWgsl(): string {
  prelude ??= [
    ...RECORDS.flatMap((r) => [wgslStruct(r), ...(r.fields.some((f) => f.atomic) ? [wgslStruct(r, { atomics: true })] : []), wgslWordConstants(r, upperSnake(r.name))]),
    ...UNIFORM_RECORDS.map((r) => wgslStruct(r, { space: "uniform" })),
    ...CONSTANTS.map(wgslConstant),
  ].join("\n\n");
  return prelude;
}
