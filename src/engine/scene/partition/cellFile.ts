/**
 * The partition's built files (ADR 0786 §1.3): `cells.mycocells`, one archive holding every cell, read by HTTP range;
 * and each cell's entry inside it. Little-endian, as `.mycomesh`. Pure; renderer-free; runs in the cell loader worker
 * (wave 2, T13), the editor build (T12) and tests. Internal: not public API.
 *
 * **Archive** (0351's package layout): the magic `MYCOCELS`, a u32 version, a u32 entry count, then the TOC
 * (`ARCHIVE_TOC_ENTRY_BYTES` per entry: the cell key as an f64, the entry's byte offset as an f64, its stored length,
 * its raw length, flags, a reserved word), then each entry at a 16-byte-aligned offset. An entry with
 * `ARCHIVE_FLAGS.DEFLATE` is stored deflated (`CompressionStream("deflate")`; the worker inflates it with
 * `DecompressionStream`, as the terrain plugin does for pngs).
 *
 * **Cell entry** (inflated): the magic `MYCOCELL`, a u32 version (1), a u32 JSON length, the JSON header
 * (`CellHeader`), padding to 16 bytes, then its sections, each 16-byte aligned, where the header's `sections` say.
 * Binary sections are rows of `DRAW_ROW` and `COLLIDER_ROW`; the rest are UTF-8 JSON.
 *
 * Contract (types, magic, version, row layouts) written by the M8 lead before wave 1; read and write are T2's.
 */
import type { CellKey } from "./types";

/** The archive's magic and version. */
export const ARCHIVE_MAGIC = "MYCOCELS";
export const ARCHIVE_VERSION = 1;
/** A cell entry's magic and version. */
export const CELL_MAGIC = "MYCOCELL";
export const CELL_VERSION = 1;

/** Bytes before the archive's TOC: magic, version, count. */
export const ARCHIVE_HEADER_BYTES = 16;
/** Bytes of one TOC entry. */
export const ARCHIVE_TOC_ENTRY_BYTES = 32;
/** Entries and sections start at multiples of this. */
export const ENTRY_ALIGN = 16;

/** A TOC entry's flags. */
export const ARCHIVE_FLAGS = { DEFLATE: 1 } as const;

/** One entry of the archive's TOC. */
export interface ArchiveEntry {
  readonly key: CellKey;
  /** From the archive's start. */
  readonly offset: number;
  /** Bytes as stored (deflated or not). */
  readonly storedLength: number;
  /** Bytes once inflated. */
  readonly rawLength: number;
  readonly flags: number;
}

/** The archive's TOC. */
export interface ArchiveToc {
  readonly version: number;
  readonly entries: readonly ArchiveEntry[];
}

/** What a cell entry's sections hold. */
export type CellSectionKind =
  /** `DRAW_ROW` rows: static draws. */
  | "draws"
  /** JSON: LOD groups, as 0542's runtime records (levels' heights and member rows). */
  | "lodGroups"
  /** `COLLIDER_ROW` rows: static colliders. */
  | "colliders"
  /** JSON: the collider shapes table (boxes, capsules, convex and trimesh references to model assets). */
  | "shapes"
  /** JSON: static lights, decals, probes and fog volumes, their component fields as the scene format writes them. */
  | "statics"
  /** JSON: the cell's actor nodes as a scene fragment (prefab references intact). */
  | "actors"
  /** Crowd lanes and density (§4.3), binary. */
  | "lanes"
  /** Terrain tiles (§1.9), binary. */
  | "terrain";

/** Where one section lies in an entry. */
export interface CellSectionInfo {
  readonly kind: CellSectionKind;
  /** From the entry's start; a multiple of `ENTRY_ALIGN`. */
  readonly offset: number;
  readonly length: number;
}

/** A cell entry's JSON header. */
export interface CellHeader {
  /** `"L,x,z"`. */
  readonly key: string;
  /** The cell's origin, world space, double precision (§3): row matrices are relative to it. */
  readonly origin: readonly [number, number, number];
  readonly counts: { readonly draws: number; readonly lodGroups: number; readonly colliders: number; readonly shapes: number; readonly actors: number };
  /** The cell's asset table: indices into `PartitionManifest.assets`. A row's asset index is into this table. */
  readonly assets: readonly number[];
  readonly sections: readonly CellSectionInfo[];
}

/** A cell header before its sections are placed (what the build hands `writeCellEntry`). */
export type CellHeaderInput = Omit<CellHeader, "sections">;

/** A section's bytes, by kind. */
export interface CellSection {
  readonly kind: CellSectionKind;
  readonly bytes: Uint8Array;
}

/** A read cell entry: its header and its sections as views over the entry's bytes (no copies). */
export interface CellEntry {
  readonly header: CellHeader;
  readonly sections: readonly CellSection[];
}

/**
 * A static draw row (§1.3), 64 bytes: words of u32 then a row-major 3 × 4 f32 matrix relative to the cell's origin.
 * - `ASSET` (u32): index into the cell's asset table.
 * - `MESH` (u32): the mesh within the model.
 * - `MATERIAL` (u32): a material-override index into the cell's asset table, or `NO_INDEX`.
 * - `FLAGS` (u32): `DRAW_FLAGS`.
 * - `MATRIX` (12 × f32): rows 0–2 of the node's world matrix minus the cell origin, row-major (translation in the 4th
 *   column, as 0370's palettes).
 */
export const DRAW_ROW = { BYTES: 64, WORDS: 16, ASSET: 0, MESH: 1, MATERIAL: 2, FLAGS: 3, MATRIX: 4 } as const;

/** `DRAW_ROW.FLAGS` bits: casts and receives shadows, the layer mask (bits 8–15), the LOD group (bits 16–31, id + 1; 0 none). */
export const DRAW_FLAGS = { CASTS: 1, RECEIVES: 2, LAYER_SHIFT: 8, LAYER_MASK: 0xff00, LOD_SHIFT: 16 } as const;

/**
 * A static collider row (§1.3), 64 bytes.
 * - `SHAPE` (u32): index into the `shapes` section.
 * - `LAYER` (u32), `MATERIAL` (u32): the collider's layer and physics material index.
 * - `FLAGS` (u32): `COLLIDER_FLAGS`.
 * - `MATRIX` (12 × f32): as `DRAW_ROW.MATRIX`.
 */
export const COLLIDER_ROW = { BYTES: 64, WORDS: 16, SHAPE: 0, LAYER: 1, MATERIAL: 2, FLAGS: 3, MATRIX: 4 } as const;

/** `COLLIDER_ROW.FLAGS` bits. */
export const COLLIDER_FLAGS = { TRIGGER: 1 } as const;

/** "None" in a u32 index field. */
export const NO_INDEX = 0xffffffff;

const NOT_BUILT = "partition cell file: not built yet (ADR 0786 T2)";

/** One cell entry's bytes: the magic, version, JSON header, then `sections` 16-byte aligned. */
export function writeCellEntry(header: CellHeaderInput, sections: readonly CellSection[]): Uint8Array {
  void header;
  void sections;
  throw new Error(NOT_BUILT);
}

/** Reads a cell entry. Throws on a wrong magic, an unknown version or a section past the end. */
export function readCellEntry(bytes: Uint8Array): CellEntry {
  void bytes;
  throw new Error(NOT_BUILT);
}

/** The archive of `entries`, each deflated when `deflate` (default true), in key order. */
export async function writeCellArchive(entries: readonly { readonly key: CellKey; readonly bytes: Uint8Array }[], deflate = true): Promise<Uint8Array> {
  void entries;
  void deflate;
  throw new Error(NOT_BUILT);
}

/** How many bytes of the archive's start hold its TOC, from its first `ARCHIVE_HEADER_BYTES` (for a range read). */
export function archiveTocLength(head: Uint8Array): number {
  void head;
  throw new Error(NOT_BUILT);
}

/** The archive's TOC, from at least its first `archiveTocLength` bytes. */
export function readArchiveToc(bytes: Uint8Array): ArchiveToc {
  void bytes;
  throw new Error(NOT_BUILT);
}

/** An entry's bytes as stored → the cell entry's raw bytes (inflated when the entry is deflated). */
export async function inflateEntry(stored: Uint8Array, entry: ArchiveEntry): Promise<Uint8Array> {
  void stored;
  void entry;
  throw new Error(NOT_BUILT);
}
