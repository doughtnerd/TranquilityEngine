/**
 * The light probe volume file, `.lpv` (ADR 0687 §1): a bake saved beside its scene as `<scene>.probes/<node-id>.lpv`.
 * Little-endian:
 *
 *     0  "MLPV"                magic
 *     4  u16 version (1)       6  u16 flags (0)
 *     8  u16 nx, ny, nz        14 u16 bounces the bake ran
 *     16 f32 size x, y, z      28 u32 reserved (0)
 *     32 per probe (index i + nx·(j + ny·k)): 12 half-float SH coefficients (`sh.ts`'s layout), then a half-float validity
 *
 * so 26 bytes a probe: a full 32,768-probe volume is about 850 KB.
 */
import { gridOf, PROBE_VOLUME_MAX_PER_AXIS, type ProbeGrid } from "./grid";
import { fromHalf, toHalf } from "./halfFloat";
import { SH_FLOATS } from "./sh";

/** A volume's baked probes: its grid, coefficients (`SH_FLOATS` per probe) and validity (one per probe). */
export interface ProbeVolumeData {
  readonly grid: ProbeGrid;
  readonly coeffs: Float32Array;
  readonly validity: Float32Array;
  /** How many bounces the bake ran. */
  readonly bounces: number;
}

const MAGIC = [0x4d, 0x4c, 0x50, 0x56]; // "MLPV"
/** The format version this module writes and reads. */
export const LPV_FORMAT_VERSION = 1;
const HEADER = 32;
const PROBE_BYTES = (SH_FLOATS + 1) * 2;

/** `data` as an `.lpv` file. */
export function encodeProbeVolume(data: ProbeVolumeData): Uint8Array {
  const { grid } = data;
  if (data.coeffs.length !== grid.count * SH_FLOATS || data.validity.length !== grid.count) throw new Error("Probe volume data doesn't match its grid");
  const bytes = new Uint8Array(HEADER + grid.count * PROBE_BYTES);
  const view = new DataView(bytes.buffer);
  bytes.set(MAGIC, 0);
  view.setUint16(4, LPV_FORMAT_VERSION, true);
  view.setUint16(6, 0, true);
  for (let c = 0; c < 3; c++) view.setUint16(8 + c * 2, grid.counts[c]!, true);
  view.setUint16(14, Math.max(0, Math.min(0xffff, Math.round(data.bounces))), true);
  for (let c = 0; c < 3; c++) view.setFloat32(16 + c * 4, grid.size[c]!, true);
  view.setUint32(28, 0, true);
  let o = HEADER;
  for (let p = 0; p < grid.count; p++) {
    for (let s = 0; s < SH_FLOATS; s++, o += 2) view.setUint16(o, toHalf(data.coeffs[p * SH_FLOATS + s]!), true);
    view.setUint16(o, toHalf(data.validity[p]!), true);
    o += 2;
  }
  return bytes;
}

/** An `.lpv` file read back. Throws a clear error on anything that isn't a whole, valid file of this format. */
export function decodeProbeVolume(bytes: Uint8Array): ProbeVolumeData {
  const bad = (why: string): never => {
    throw new Error(`Not a valid light probe volume file (.lpv): ${why}`);
  };
  if (!(bytes instanceof Uint8Array)) bad("expected bytes");
  if (bytes.length < HEADER) bad(`too short (${bytes.length} bytes)`);
  for (let i = 0; i < 4; i++) if (bytes[i] !== MAGIC[i]) bad("wrong magic number");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(4, true);
  if (version !== LPV_FORMAT_VERSION) bad(`unsupported version ${version}`);
  const counts: [number, number, number] = [view.getUint16(8, true), view.getUint16(10, true), view.getUint16(12, true)];
  for (const n of counts) if (n < 2 || n > PROBE_VOLUME_MAX_PER_AXIS) bad(`a grid of ${counts.join("×")} probes`);
  const size: [number, number, number] = [view.getFloat32(16, true), view.getFloat32(20, true), view.getFloat32(24, true)];
  for (const s of size) if (!(s >= 0 && Number.isFinite(s))) bad(`a box of ${size.join("×")} metres`);
  const grid = gridOf(counts, size);
  if (bytes.length !== HEADER + grid.count * PROBE_BYTES) bad(`${bytes.length} bytes for ${grid.count} probes`);
  const coeffs = new Float32Array(grid.count * SH_FLOATS), validity = new Float32Array(grid.count);
  let o = HEADER;
  for (let p = 0; p < grid.count; p++) {
    for (let s = 0; s < SH_FLOATS; s++, o += 2) coeffs[p * SH_FLOATS + s] = fromHalf(view.getUint16(o, true));
    validity[p] = fromHalf(view.getUint16(o, true));
    o += 2;
  }
  return { grid, coeffs, validity, bounces: view.getUint16(14, true) };
}
