/**
 * Animated impostors for crowd tier 4 (ADR 0786 §4.2 "Animated impostors", §4.4; T24): for each chosen clip, its
 * `frames` phases seen from `directions` yaws, rasterised on the CPU into tiles of a colour-with-coverage atlas and a
 * normal atlas, in the layout `render/crowds/impostor.ts` reads (`crowdImpostorTile`, `crowdImpostorRect`).
 *
 * - **Pose:** the far mesh skinned (`vat.ts`'s `skinVertex`) at the baked frame nearest each phase `f / frames`.
 * - **View:** orthographic, along the ground plane: view `d` looks at the agent from yaw `d × 2π / directions` relative
 *   to its heading (0: from the front), the eye's yaw measured as `atan2(x, z)`; screen right is the walker's right of
 *   the view direction (`lanes.ts`'s convention), screen up is +Y.
 * - **Card:** one box for every tile of the archetype: `halfWidth` metres either side of the agent's axis (the widest
 *   any frame reaches in any direction) and `bottom` to `top` in Y, so the card's size doesn't pulse. Row 0 of a tile is
 *   its top.
 * - **Texels:** colour is the vertex colour (or `baseColor`), alpha is coverage (255 inside the silhouette); normals are
 *   in the view's frame (x right, y up, z toward the eye) as `n × 0.5 + 0.5` bytes, alpha coverage. A nearest-depth
 *   test per texel; triangles of either winding are drawn (a far card has no back faces to cull).
 * Pure; bake time only. Runs in the import worker; tests use tiny tiles. Internal: not public API.
 *
 * References: Kavan et al., "Polypostors: 2D Polygonal Impostors for 3D Crowds" (I3D 2008; views × frames of a walk
 * cycle); 0770's octahedral impostor bake (`models/impostor/`), whose shading these atlases feed.
 */
import { CROWD_FAR_RULES, IMPOSTOR_LAYOUT, impostorGrid } from "../../render/crowds/impostor";
import { decodeCrowdFile, encodeCrowdFile } from "./crowdFile";
import type { ClipPalettes } from "./palettes";
import { skinVertex, type CrowdBakeMesh } from "./vat";

/** A mesh for the impostor bake: the far mesh with its triangles and, optionally, colours. */
export interface ImpostorBakeMesh extends CrowdBakeMesh {
  readonly indices: Uint32Array;
  /** RGBA (0–1) per vertex; none: `baseColor`. */
  readonly colors?: Float32Array | null;
}

export interface ImpostorBakeOptions {
  readonly directions?: number;
  readonly frames?: number;
  readonly tileWidth?: number;
  readonly tileHeight?: number;
  /** Linear RGB 0–1 for a mesh without colours (default mid grey). */
  readonly baseColor?: readonly [number, number, number];
}

/** A baked animated impostor. */
export interface CrowdImpostor {
  readonly directions: number;
  readonly frames: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly columns: number;
  readonly rows: number;
  /** Atlas size, texels. */
  readonly width: number;
  readonly height: number;
  /** Clips in tile order (clip `i` is `crowdImpostorTile`'s `clip`). */
  readonly clips: readonly { readonly name: string; readonly duration: number; readonly speed: number }[];
  /** The card, metres: half its width, and its bottom and top in Y. */
  readonly halfWidth: number;
  readonly bottom: number;
  readonly top: number;
  /** RGBA8: colour, coverage. */
  readonly color: Uint8Array;
  /** RGBA8: view-space normal × 0.5 + 0.5, coverage. */
  readonly normal: Uint8Array;
}

export const CROWD_IMPOSTOR_MAGIC = "MYCOIMPO";

const rules = CROWD_FAR_RULES.js();
const tileOf = rules.fn("crowdImpostorTile") as unknown as (clip: number, direction: number, frame: number, directions: number, frames: number) => number;

/** Bakes `clips` (names in `palettes`; default every clip) of `mesh` (see the module comment). */
export function bakeImpostor(palettes: ClipPalettes, mesh: ImpostorBakeMesh, clips?: readonly string[], options: ImpostorBakeOptions = {}): CrowdImpostor {
  const directions = options.directions ?? IMPOSTOR_LAYOUT.directions;
  const frames = options.frames ?? IMPOSTOR_LAYOUT.frames;
  const tileWidth = options.tileWidth ?? IMPOSTOR_LAYOUT.tileWidth;
  const tileHeight = options.tileHeight ?? IMPOSTOR_LAYOUT.tileHeight;
  const base = options.baseColor ?? [0.5, 0.5, 0.5];
  const chosen = (clips ?? palettes.clips.map((c) => c.name)).map((name) => {
    const c = palettes.clips.find((k) => k.name === name);
    if (!c) throw new Error(`crowd bake: no baked clip "${name}"`);
    return c;
  });
  const vertices = mesh.positions.length / 3;
  // Every pose first: the card is the box around all of them.
  const poses = chosen.map((c) =>
    Array.from({ length: frames }, (_, f) => {
      const baked = Math.min(c.frames - 1, Math.round((f / frames) * (c.frames - 1)));
      const p = new Float32Array(vertices * 3), n = new Float32Array(vertices * 3);
      for (let v = 0; v < vertices; v++) skinVertex(mesh, palettes, c.firstRow + baked * palettes.bones, v, p, n, v * 3);
      return { p, n };
    }),
  );
  let halfWidth = 0, bottom = Infinity, top = -Infinity;
  for (const clip of poses) {
    for (const { p } of clip) {
      for (let v = 0; v < vertices; v++) {
        halfWidth = Math.max(halfWidth, Math.sqrt(p[v * 3]! ** 2 + p[v * 3 + 2]! ** 2));
        bottom = Math.min(bottom, p[v * 3 + 1]!);
        top = Math.max(top, p[v * 3 + 1]!);
      }
    }
  }
  if (!(top > bottom)) top = bottom + 1;
  if (!(halfWidth > 0)) halfWidth = 0.5;
  const { columns, rows } = impostorGrid(chosen.length * directions * frames, tileWidth, tileHeight);
  const width = columns * tileWidth, height = rows * tileHeight;
  const color = new Uint8Array(width * height * 4), normal = new Uint8Array(width * height * 4);
  const depth = new Float32Array(tileWidth * tileHeight);
  const sx = new Float32Array(vertices), sy = new Float32Array(vertices), sz = new Float32Array(vertices);
  chosen.forEach((_, ci) => {
    for (let f = 0; f < frames; f++) {
      const { p, n } = poses[ci]![f]!;
      for (let d = 0; d < directions; d++) {
        const yaw = (d * 2 * Math.PI) / directions;
        const ex = Math.sin(yaw), ez = Math.cos(yaw); // toward the eye
        const rx = -ez, rz = ex; // screen right: the walker's right of the view direction −eye
        for (let v = 0; v < vertices; v++) {
          const x = p[v * 3]!, y = p[v * 3 + 1]!, z = p[v * 3 + 2]!;
          sx[v] = ((x * rx + z * rz + halfWidth) / (2 * halfWidth)) * tileWidth;
          sy[v] = ((top - y) / (top - bottom)) * tileHeight;
          sz[v] = x * ex + z * ez;
        }
        const tile = tileOf(ci, d, f, directions, frames);
        const ox = (tile % columns) * tileWidth, oy = Math.floor(tile / columns) * tileHeight;
        depth.fill(-Infinity);
        for (let t = 0; t + 2 < mesh.indices.length; t += 3) {
          const a = mesh.indices[t]!, b = mesh.indices[t + 1]!, c = mesh.indices[t + 2]!;
          const area = (sx[b]! - sx[a]!) * (sy[c]! - sy[a]!) - (sx[c]! - sx[a]!) * (sy[b]! - sy[a]!);
          if (Math.abs(area) < 1e-12) continue;
          const x0 = Math.max(0, Math.floor(Math.min(sx[a]!, sx[b]!, sx[c]!))), x1 = Math.min(tileWidth - 1, Math.ceil(Math.max(sx[a]!, sx[b]!, sx[c]!)));
          const y0 = Math.max(0, Math.floor(Math.min(sy[a]!, sy[b]!, sy[c]!))), y1 = Math.min(tileHeight - 1, Math.ceil(Math.max(sy[a]!, sy[b]!, sy[c]!)));
          for (let py = y0; py <= y1; py++) {
            for (let px = x0; px <= x1; px++) {
              const cx = px + 0.5, cy = py + 0.5;
              const wa = ((sx[b]! - cx) * (sy[c]! - cy) - (sx[c]! - cx) * (sy[b]! - cy)) / area;
              const wb = ((sx[c]! - cx) * (sy[a]! - cy) - (sx[a]! - cx) * (sy[c]! - cy)) / area;
              const wc = 1 - wa - wb;
              if (wa < 0 || wb < 0 || wc < 0) continue;
              const z = wa * sz[a]! + wb * sz[b]! + wc * sz[c]!;
              const k = py * tileWidth + px;
              if (z <= depth[k]!) continue;
              depth[k] = z;
              const o = ((oy + py) * width + ox + px) * 4;
              for (let ch = 0; ch < 3; ch++) {
                const col = mesh.colors ? wa * mesh.colors[a * 4 + ch]! + wb * mesh.colors[b * 4 + ch]! + wc * mesh.colors[c * 4 + ch]! : base[ch]!;
                color[o + ch] = Math.round(Math.min(1, Math.max(0, col)) * 255);
              }
              color[o + 3] = 255;
              let nx = 0, ny = 0, nz = 0;
              for (const [v, w] of [[a, wa], [b, wb], [c, wc]] as const) {
                nx += w * n[v * 3]!;
                ny += w * n[v * 3 + 1]!;
                nz += w * n[v * 3 + 2]!;
              }
              const vx = nx * rx + nz * rz, vz = nx * ex + nz * ez, len = Math.sqrt(vx * vx + ny * ny + vz * vz) || 1;
              normal[o] = Math.round((vx / len) * 127.5 + 127.5);
              normal[o + 1] = Math.round((ny / len) * 127.5 + 127.5);
              normal[o + 2] = Math.round((vz / len) * 127.5 + 127.5);
              normal[o + 3] = 255;
            }
          }
        }
      }
    }
  });
  return {
    directions, frames, tileWidth, tileHeight, columns, rows, width, height,
    clips: chosen.map((c) => ({ name: c.name, duration: c.duration, speed: c.speed })),
    halfWidth, bottom, top, color, normal,
  };
}

export function encodeImpostor(imp: CrowdImpostor): Uint8Array {
  const { color, normal, ...header } = imp;
  return encodeCrowdFile(CROWD_IMPOSTOR_MAGIC, header, [color, normal]);
}

/** Null when the bytes aren't an impostor file of this version. */
export function decodeImpostor(bytes: Uint8Array): CrowdImpostor | null {
  const f = decodeCrowdFile<Omit<CrowdImpostor, "color" | "normal"> & { sections?: unknown }>(CROWD_IMPOSTOR_MAGIC, bytes);
  if (!f || f.sections.length < 2) return null;
  const { sections: _sections, ...header } = f.header;
  return { ...header, color: f.sections[0]!, normal: f.sections[1]! };
}
