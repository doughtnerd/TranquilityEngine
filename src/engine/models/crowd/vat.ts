/**
 * Vertex animation textures for crowd tier 3 (ADR 0786 §4.2 "Vertex animation", §4.4; T24): the far mesh skinned on the
 * CPU at every baked frame of the chosen clips (the walk cycles) from the clip palettes (`palettes.ts`), written as
 * textures of vertices × frames in the layout `render/crowds/impostor.ts` reads (`crowdVatTexel`: a vertex a texel,
 * rows wrapping at `VAT_MAX_WIDTH`, frames stacked). Positions are model space (the agent's feet at the origin, root
 * motion already removed by the palette bake); normals are unit vectors. RGBA32F, the fourth channel 1 for positions
 * and 0 for normals (f16 is 0786's open question, measured in S4). Linear blend skinning with the same maths as
 * `mycoSkin` (0370): `Σ wᵢ · (palette row of joint i) · p`.
 *
 * `<model>.crowdvat` holds the result in the crowd file container (magic `MYCOVAT `). Pure; bake time only. Internal:
 * not public API.
 *
 * References: SideFX Labs "Vertex Animation Textures" (Houdini; positions per vertex per frame in texture rows);
 * Dudash, "Animated Crowd Rendering", GPU Gems 3 ch. 2.
 */
import { vatRowsPerFrame, vatWidth } from "../../render/crowds/impostor";
import { asFloat32, decodeCrowdFile, encodeCrowdFile } from "./crowdFile";
import { CROWD_PALETTE_FLOATS, type ClipPalettes } from "./palettes";

/** A skinned mesh as a bake reads it: joints index the palettes' bones. */
export interface CrowdBakeMesh {
  readonly positions: Float32Array;
  readonly normals: Float32Array | null;
  readonly joints: Uint16Array | Uint32Array;
  readonly weights: Float32Array;
  /** Influences per vertex (4 or 8). */
  readonly influences: number;
}

/** One clip in a VAT: its frames from `firstFrame`. */
export interface VatClip {
  readonly name: string;
  readonly firstFrame: number;
  readonly frames: number;
  readonly duration: number;
  /** In-place root speed, m/s (from the palette bake). */
  readonly speed: number;
}

/** A baked vertex animation. */
export interface CrowdVat {
  readonly vertices: number;
  /** Texels a row, and rows a frame (`crowdVatTexel`). */
  readonly width: number;
  readonly rowsPerFrame: number;
  /** Frames in all, every clip's together. */
  readonly frames: number;
  readonly clips: readonly VatClip[];
  /** RGBA32F, `width × frames × rowsPerFrame` texels: xyz, 1. */
  readonly positions: Float32Array;
  /** RGBA32F, same size: unit normal, 0. */
  readonly normals: Float32Array;
}

export const CROWD_VAT_MAGIC = "MYCOVAT ";

/**
 * Skins vertex `v` of `mesh` by palette frame `frameRow` (the frame's first bone row in `palettes.rows`) into
 * `out[o..o+2]`, and its normal into `nOut[o..o+2]` (unit length; +Y for a mesh without normals).
 */
export function skinVertex(mesh: CrowdBakeMesh, palettes: ClipPalettes, frameRow: number, v: number, out: Float32Array, nOut: Float32Array, o: number): void {
  const rows = palettes.rows, p = mesh.positions, n = mesh.normals, k = mesh.influences;
  const x = p[v * 3]!, y = p[v * 3 + 1]!, z = p[v * 3 + 2]!;
  const nx = n ? n[v * 3]! : 0, ny = n ? n[v * 3 + 1]! : 1, nz = n ? n[v * 3 + 2]! : 0;
  let px = 0, py = 0, pz = 0, qx = 0, qy = 0, qz = 0, total = 0;
  for (let i = 0; i < k; i++) {
    const w = mesh.weights[v * k + i]!;
    if (!(w > 0)) continue;
    const bone = mesh.joints[v * k + i]!;
    if (bone >= palettes.bones) throw new Error(`crowd bake: vertex ${v} names bone ${bone} of ${palettes.bones}`);
    const m = (frameRow + bone) * CROWD_PALETTE_FLOATS;
    px += w * (rows[m]! * x + rows[m + 1]! * y + rows[m + 2]! * z + rows[m + 3]!);
    py += w * (rows[m + 4]! * x + rows[m + 5]! * y + rows[m + 6]! * z + rows[m + 7]!);
    pz += w * (rows[m + 8]! * x + rows[m + 9]! * y + rows[m + 10]! * z + rows[m + 11]!);
    qx += w * (rows[m]! * nx + rows[m + 1]! * ny + rows[m + 2]! * nz);
    qy += w * (rows[m + 4]! * nx + rows[m + 5]! * ny + rows[m + 6]! * nz);
    qz += w * (rows[m + 8]! * nx + rows[m + 9]! * ny + rows[m + 10]! * nz);
    total += w;
  }
  if (total <= 0) {
    // Unweighted: the bind pose.
    px = x; py = y; pz = z; qx = nx; qy = ny; qz = nz;
  } else if (Math.abs(total - 1) > 1e-6) {
    px /= total; py /= total; pz /= total;
  }
  const len = Math.sqrt(qx * qx + qy * qy + qz * qz) || 1;
  out[o] = px; out[o + 1] = py; out[o + 2] = pz;
  nOut[o] = qx / len; nOut[o + 1] = qy / len; nOut[o + 2] = qz / len;
}

/** Bakes `clips` (names in `palettes`; default every clip) of `mesh` into a VAT. */
export function bakeVat(palettes: ClipPalettes, mesh: CrowdBakeMesh, clips?: readonly string[]): CrowdVat {
  const vertices = mesh.positions.length / 3;
  if (!Number.isInteger(vertices) || vertices === 0) throw new Error("crowd bake: the far mesh has no vertices");
  if (mesh.joints.length !== vertices * mesh.influences || mesh.weights.length !== vertices * mesh.influences) throw new Error("crowd bake: the far mesh's joints and weights must hold `influences` entries a vertex");
  const chosen = (clips ?? palettes.clips.map((c) => c.name)).map((name) => {
    const c = palettes.clips.find((k) => k.name === name);
    if (!c) throw new Error(`crowd bake: no baked clip "${name}"`);
    return c;
  });
  const width = vatWidth(vertices), rowsPerFrame = vatRowsPerFrame(vertices, width);
  const frames = chosen.reduce((s, c) => s + c.frames, 0);
  const texels = width * rowsPerFrame * frames;
  const positions = new Float32Array(texels * 4), normals = new Float32Array(texels * 4);
  const p = new Float32Array(3), n = new Float32Array(3);
  const out: VatClip[] = [];
  let frame = 0;
  for (const c of chosen) {
    out.push({ name: c.name, firstFrame: frame, frames: c.frames, duration: c.duration, speed: c.speed });
    for (let f = 0; f < c.frames; f++, frame++) {
      const row = c.firstRow + f * palettes.bones;
      for (let v = 0; v < vertices; v++) {
        skinVertex(mesh, palettes, row, v, p, n, 0);
        const t = ((frame * rowsPerFrame + Math.floor(v / width)) * width + (v % width)) * 4;
        positions[t] = p[0]!; positions[t + 1] = p[1]!; positions[t + 2] = p[2]!; positions[t + 3] = 1;
        normals[t] = n[0]!; normals[t + 1] = n[1]!; normals[t + 2] = n[2]!;
      }
    }
  }
  return { vertices, width, rowsPerFrame, frames, clips: out, positions, normals };
}

export function encodeVat(vat: CrowdVat): Uint8Array {
  const { positions, normals, ...header } = vat;
  return encodeCrowdFile(CROWD_VAT_MAGIC, header, [positions, normals]);
}

/** Null when the bytes aren't a VAT of this version. */
export function decodeVat(bytes: Uint8Array): CrowdVat | null {
  const f = decodeCrowdFile<Omit<CrowdVat, "positions" | "normals">>(CROWD_VAT_MAGIC, bytes);
  if (!f || f.sections.length < 2) return null;
  const { vertices, width, rowsPerFrame, frames, clips } = f.header;
  return { vertices, width, rowsPerFrame, frames, clips, positions: asFloat32(f.sections[0]!), normals: asFloat32(f.sections[1]!) };
}
