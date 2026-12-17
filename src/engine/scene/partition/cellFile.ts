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
  /**
   * The content layers' runs (wave 2, T12): the build writes draw and collider rows grouped by content layer, run after
   * run, each `{ layer, draws, colliders }` (a manifest layer index and its row counts); actor groups and `statics`
   * entries carry their own `layer`. Absent: every row is on the default layer.
   */
  readonly layerRuns?: readonly LayerRun[];
}

/** One content layer's run of rows in a cell (`CellHeader.layerRuns`). */
export interface LayerRun {
  /** Index into `PartitionManifest.layers`. */
  readonly layer: number;
  readonly draws: number;
  readonly colliders: number;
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

/**
 * `DRAW_ROW.FLAGS` bits: casts and receives shadows; `MATERIAL_SET`: `MATERIAL` indexes the `statics` section's
 * `materialSets` (a material per slot) instead of the asset table; `NO_DECALS` (`MeshRenderer.receiveDecals` off) and
 * `NO_DISTANCE_FIELD` (`MeshRenderer.distanceField` off); `MeshRenderer.occlusion` in bits 5–6 (`OCCLUSION_ROLES`'
 * index); the node's render layer (bits 8–15); the LOD group (bits 16–31, its index in the `lodGroups` section + 1;
 * 0 none). `MATERIAL_SET` to the occlusion bits are wave 2's (T12).
 */
export const DRAW_FLAGS = { CASTS: 1, RECEIVES: 2, MATERIAL_SET: 4, NO_DECALS: 8, NO_DISTANCE_FIELD: 16, OCCLUSION_SHIFT: 5, OCCLUSION_MASK: 0x60, LAYER_SHIFT: 8, LAYER_MASK: 0xff00, LOD_SHIFT: 16 } as const;

/** `MeshRenderer.occlusion`'s values, in the order `DRAW_FLAGS`' occlusion bits number them. */
export const OCCLUSION_ROLES = ["auto", "occluder", "occludee", "none"] as const;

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

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

const align = (n: number): number => Math.ceil(n / ENTRY_ALIGN) * ENTRY_ALIGN;

function magicAt(bytes: Uint8Array, magic: string): boolean {
  if (bytes.byteLength < magic.length) return false;
  for (let i = 0; i < magic.length; i++) if (bytes[i] !== magic.charCodeAt(i)) return false;
  return true;
}

const viewOf = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** Bytes before a cell entry's JSON: magic, version, JSON length. */
const ENTRY_PREFIX = 16;

/** One cell entry's bytes: the magic, version, JSON header, then `sections` 16-byte aligned. */
export function writeCellEntry(header: CellHeaderInput, sections: readonly CellSection[]): Uint8Array {
  // Section offsets are from the entry's start, so they depend on the JSON's length, which depends on them: settle it.
  let dataStart = align(ENTRY_PREFIX + 2);
  let json: Uint8Array;
  let infos: CellSectionInfo[];
  for (;;) {
    let at = dataStart;
    infos = sections.map((sec) => {
      const info = { kind: sec.kind, offset: at, length: sec.bytes.byteLength };
      at = align(at + sec.bytes.byteLength);
      return info;
    });
    json = enc.encode(JSON.stringify({ ...header, sections: infos } satisfies CellHeader));
    const needed = align(ENTRY_PREFIX + json.byteLength);
    if (needed === dataStart) break;
    dataStart = needed;
  }
  const last = infos[infos.length - 1];
  const out = new Uint8Array(last ? last.offset + last.length : dataStart);
  for (let i = 0; i < CELL_MAGIC.length; i++) out[i] = CELL_MAGIC.charCodeAt(i);
  const view = viewOf(out);
  view.setUint32(8, CELL_VERSION, true);
  view.setUint32(12, json.byteLength, true);
  out.set(json, ENTRY_PREFIX);
  sections.forEach((sec, i) => out.set(sec.bytes, infos[i]!.offset));
  return out;
}

/** Reads a cell entry. Throws on a wrong magic, an unknown version or a section past the end. */
export function readCellEntry(bytes: Uint8Array): CellEntry {
  if (bytes.byteLength < ENTRY_PREFIX || !magicAt(bytes, CELL_MAGIC)) throw new Error("partition cell file: not a cell entry (no MYCOCELL magic)");
  const view = viewOf(bytes);
  const version = view.getUint32(8, true);
  if (version !== CELL_VERSION) throw new Error(`partition cell file: cell entry version ${version} isn't one this engine reads (${CELL_VERSION})`);
  const jsonLength = view.getUint32(12, true);
  if (ENTRY_PREFIX + jsonLength > bytes.byteLength) throw new Error("partition cell file: the cell header runs past the entry's end");
  const header = JSON.parse(dec.decode(bytes.subarray(ENTRY_PREFIX, ENTRY_PREFIX + jsonLength))) as CellHeader;
  if (!header || !Array.isArray(header.sections)) throw new Error("partition cell file: the cell header has no sections");
  const sections = header.sections.map((info) => {
    if (!(info.offset >= ENTRY_PREFIX + jsonLength) || info.offset % ENTRY_ALIGN !== 0 || !(info.length >= 0) || info.offset + info.length > bytes.byteLength) {
      throw new Error(`partition cell file: section "${info.kind}" lies outside the entry`);
    }
    return { kind: info.kind, bytes: bytes.subarray(info.offset, info.offset + info.length) };
  });
  return { header, sections };
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

/**
 * The archive of `entries` in key order. Each is deflated when `deflate` (default true) and deflating makes it smaller;
 * otherwise stored as is. Two entries with one key throw.
 */
export async function writeCellArchive(entries: readonly { readonly key: CellKey; readonly bytes: Uint8Array }[], deflate = true): Promise<Uint8Array> {
  const sorted = [...entries].sort((a, b) => a.key - b.key);
  for (let i = 1; i < sorted.length; i++) if (sorted[i]!.key === sorted[i - 1]!.key) throw new Error(`partition cell file: two entries for cell key ${sorted[i]!.key}`);
  const stored = await Promise.all(
    sorted.map(async (e) => {
      if (!deflate) return { bytes: e.bytes, flags: 0 };
      const packed = await pipe(e.bytes, new CompressionStream("deflate"));
      return packed.byteLength < e.bytes.byteLength ? { bytes: packed, flags: ARCHIVE_FLAGS.DEFLATE } : { bytes: e.bytes, flags: 0 };
    }),
  );
  let at = align(ARCHIVE_HEADER_BYTES + sorted.length * ARCHIVE_TOC_ENTRY_BYTES);
  const offsets = stored.map((s) => {
    const o = at;
    at = align(at + s.bytes.byteLength);
    return o;
  });
  const lastIndex = stored.length - 1;
  const out = new Uint8Array(lastIndex >= 0 ? offsets[lastIndex]! + stored[lastIndex]!.bytes.byteLength : at);
  for (let i = 0; i < ARCHIVE_MAGIC.length; i++) out[i] = ARCHIVE_MAGIC.charCodeAt(i);
  const view = viewOf(out);
  view.setUint32(8, ARCHIVE_VERSION, true);
  view.setUint32(12, sorted.length, true);
  sorted.forEach((e, i) => {
    const t = ARCHIVE_HEADER_BYTES + i * ARCHIVE_TOC_ENTRY_BYTES;
    view.setFloat64(t, e.key, true);
    view.setFloat64(t + 8, offsets[i]!, true);
    view.setUint32(t + 16, stored[i]!.bytes.byteLength, true);
    view.setUint32(t + 20, e.bytes.byteLength, true);
    view.setUint32(t + 24, stored[i]!.flags, true);
    out.set(stored[i]!.bytes, offsets[i]!);
  });
  return out;
}

function archiveHead(head: Uint8Array): number {
  if (head.byteLength < ARCHIVE_HEADER_BYTES || !magicAt(head, ARCHIVE_MAGIC)) throw new Error("partition cell file: not a cell archive (no MYCOCELS magic)");
  const view = viewOf(head);
  const version = view.getUint32(8, true);
  if (version !== ARCHIVE_VERSION) throw new Error(`partition cell file: archive version ${version} isn't one this engine reads (${ARCHIVE_VERSION})`);
  return view.getUint32(12, true);
}

/** How many bytes of the archive's start hold its TOC, from its first `ARCHIVE_HEADER_BYTES` (for a range read). */
export function archiveTocLength(head: Uint8Array): number {
  return ARCHIVE_HEADER_BYTES + archiveHead(head) * ARCHIVE_TOC_ENTRY_BYTES;
}

/** The archive's TOC, from at least its first `archiveTocLength` bytes. */
export function readArchiveToc(bytes: Uint8Array): ArchiveToc {
  const count = archiveHead(bytes);
  if (bytes.byteLength < ARCHIVE_HEADER_BYTES + count * ARCHIVE_TOC_ENTRY_BYTES) throw new Error("partition cell file: the archive's TOC is cut short");
  const view = viewOf(bytes);
  const entries: ArchiveEntry[] = [];
  for (let i = 0; i < count; i++) {
    const t = ARCHIVE_HEADER_BYTES + i * ARCHIVE_TOC_ENTRY_BYTES;
    entries.push({ key: view.getFloat64(t, true), offset: view.getFloat64(t + 8, true), storedLength: view.getUint32(t + 16, true), rawLength: view.getUint32(t + 20, true), flags: view.getUint32(t + 24, true) });
  }
  return { version: ARCHIVE_VERSION, entries };
}

/** An entry's bytes as stored → the cell entry's raw bytes (inflated when the entry is deflated). Throws when the length is wrong. */
export async function inflateEntry(stored: Uint8Array, entry: ArchiveEntry): Promise<Uint8Array> {
  if (stored.byteLength !== entry.storedLength) throw new Error(`partition cell file: entry of cell ${entry.key} is ${stored.byteLength} bytes, not ${entry.storedLength}`);
  const raw = entry.flags & ARCHIVE_FLAGS.DEFLATE ? await pipe(stored, new DecompressionStream("deflate")) : stored;
  if (raw.byteLength !== entry.rawLength) throw new Error(`partition cell file: entry of cell ${entry.key} inflates to ${raw.byteLength} bytes, not ${entry.rawLength}`);
  return raw;
}

/** A row section's bytes as u32 and f32 views over the same memory, and its row count (`DRAW_ROW` and `COLLIDER_ROW` are 64 bytes). No copy. */
export function sectionRows(bytes: Uint8Array, rowBytes: number = DRAW_ROW.BYTES): { readonly words: Uint32Array; readonly floats: Float32Array; readonly rows: number } {
  if (bytes.byteOffset % 4 !== 0 || bytes.byteLength % rowBytes !== 0) throw new Error(`partition cell file: a row section of ${bytes.byteLength} bytes at byte ${bytes.byteOffset} isn't whole ${rowBytes}-byte rows`);
  const n = bytes.byteLength / 4;
  return { words: new Uint32Array(bytes.buffer, bytes.byteOffset, n), floats: new Float32Array(bytes.buffer, bytes.byteOffset, n), rows: bytes.byteLength / rowBytes };
}
