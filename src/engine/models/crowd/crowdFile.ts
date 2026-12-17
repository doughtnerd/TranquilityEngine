/**
 * The crowd bakes' file container (ADR 0786 §4.2): `<model>.crowdclips` (clip palettes), `.crowdvat` (vertex animation)
 * and `.crowdimpostor` (animated impostor atlases) share one layout, as `.mycomesh` (0090) does: an 8-byte magic, a u32
 * version, a u32 JSON length, the JSON header (UTF-8, padded with spaces to 4 bytes), then the binary sections the
 * header lists (`sections: [[offset, bytes], …]`, offsets from the data's start, each 4-byte aligned). Little-endian.
 * Sections come back as views of the file's bytes (no copy). Pure. Internal: not public API.
 */

/** The current container version. */
export const CROWD_FILE_VERSION = 1;

/** A decoded file: its header and its sections' bytes. */
export interface CrowdFile<H> {
  readonly header: H;
  readonly sections: readonly Uint8Array[];
}

const pad4 = (n: number): number => (n + 3) & ~3;

/** Writes a file of `magic` (8 ASCII characters) with `header` and `sections`. */
export function encodeCrowdFile(magic: string, header: object, sections: readonly ArrayBufferView[]): Uint8Array {
  if (magic.length !== 8) throw new Error(`crowd file: magic "${magic}" isn't 8 characters`);
  const table: [number, number][] = [];
  let at = 0;
  for (const s of sections) {
    table.push([at, s.byteLength]);
    at += pad4(s.byteLength);
  }
  let json = new TextEncoder().encode(JSON.stringify({ ...header, sections: table }));
  const padded = pad4(json.length);
  if (padded !== json.length) {
    const p = new Uint8Array(padded).fill(0x20);
    p.set(json);
    json = p;
  }
  const out = new Uint8Array(16 + json.length + at);
  for (let i = 0; i < 8; i++) out[i] = magic.charCodeAt(i);
  const view = new DataView(out.buffer);
  view.setUint32(8, CROWD_FILE_VERSION, true);
  view.setUint32(12, json.length, true);
  out.set(json, 16);
  const data = 16 + json.length;
  sections.forEach((s, i) => out.set(new Uint8Array(s.buffer, s.byteOffset, s.byteLength), data + table[i]![0]));
  return out;
}

/** Reads a file written by `encodeCrowdFile`; null when its magic or version isn't `magic` and this version, or it's cut short. */
export function decodeCrowdFile<H>(magic: string, bytes: Uint8Array): CrowdFile<H> | null {
  if (bytes.length < 16) return null;
  for (let i = 0; i < 8; i++) if (bytes[i] !== magic.charCodeAt(i)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8, true) !== CROWD_FILE_VERSION) return null;
  const length = view.getUint32(12, true);
  if (16 + length > bytes.length) return null;
  let header: H & { sections?: [number, number][] };
  try {
    header = JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + length)));
  } catch {
    return null;
  }
  const data = 16 + length;
  const sections: Uint8Array[] = [];
  for (const [offset, size] of header.sections ?? []) {
    if (offset % 4 !== 0 || data + offset + size > bytes.length) return null;
    sections.push(bytes.subarray(data + offset, data + offset + size));
  }
  return { header, sections };
}

/** A section's bytes as f32 (copied when they aren't 4-byte aligned in memory). */
export function asFloat32(section: Uint8Array): Float32Array {
  if (section.byteOffset % 4 === 0) return new Float32Array(section.buffer, section.byteOffset, section.byteLength / 4);
  return new Float32Array(section.slice().buffer);
}
