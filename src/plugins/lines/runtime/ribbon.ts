/**
 * Ribbon geometry (ADR 0396), renderer-neutral and pure: a strip along points, with a half width and a colour per
 * point, mitred or rounded joins, square or rounded ends, and UVs by texture mode.
 *
 * The strip is a run of rings, two vertices each (one per side), joined to the next ring by two triangles. A point
 * gives one ring (a mitred join, or an end), or several at the same centre with turning directions (a rounded join);
 * a rounded end adds rings beyond the end point, narrowing to its tip. Each vertex is its ring's centre, its direction
 * (the tangent), its side (−1..1, the multiple of the half width across), and its along-offset (the multiple of the
 * half width along the tangent, for the cap rings).
 *
 * Two outputs:
 * - camera-facing (no `normal`): positions are the centres, with the tangents, sides, half widths and along-offsets as
 *   ribbon data, which the backend turns to each camera in the vertex shader (`DynamicGeometry.ribbon`);
 * - flat (`normal` given: a 3D ribbon facing its node's +Z, or a 2D one in the XY plane): final positions,
 *   `centre + across × halfWidth × side + tangent × halfWidth × along` with `across = normal × tangent`, and the normal
 *   per vertex.
 */
import { ReusedFloats } from "../../../engine/core/reusedFloats";
import type { RibbonData } from "../../../engine/render/dynamicMeshes";
import type { RibbonTextureMode } from "./RibbonRenderer";

/** What a ribbon is built from. */
export interface RibbonInput {
  /** xyz per point, in order. */
  readonly points: ArrayLike<number>;
  /** Joins the last point back to the first. */
  readonly closed?: boolean;
  /** The half width at each point. */
  readonly halfWidths: ArrayLike<number>;
  /** RGBA (0..1 sRGB and alpha) at each point, or null for white. */
  readonly colors: ArrayLike<number> | null;
  /** Extra rings rounding each join (0: mitred). */
  readonly cornerVertices?: number;
  /** Extra rings rounding each end (0: square). */
  readonly capVertices?: number;
  readonly textureMode?: RibbonTextureMode;
  /** x: repeats along (per world unit in `tile`); y: across. */
  readonly textureScale?: readonly [number, number];
  /** A flat ribbon's face normal; absent for a camera-facing ribbon. */
  readonly normal?: readonly [number, number, number] | null;
}

/** A built ribbon (see the file comment). */
export interface RibbonMesh {
  readonly positions: Float32Array;
  readonly uvs: Float32Array;
  readonly colors: Float32Array | null;
  /** Shared between ribbons with the same ring count (so a backend can update buffers in place). */
  readonly indices: Uint32Array;
  /** A flat ribbon's normals; null for a camera-facing one. */
  readonly normals: Float32Array | null;
  /** A camera-facing ribbon's data; null for a flat one. */
  readonly ribbon: RibbonData | null;
  readonly vertexCount: number;
}

/**
 * A ribbon's arrays, kept between builds (ADR 0821 gap 22): `buildRibbon(input, buffers)` writes the ribbon into them
 * and returns the mesh they hold. While the vertex count and the kinds of data (colours; flat or camera-facing) stay
 * the same, that is the same mesh with the same arrays, so a line that moves every frame allocates nothing; a new
 * count gives new views of the same room, which only grows. The meshes of the last few counts are kept, so a trail
 * whose point count goes between two or three values as it moves makes nothing either. The mesh is good until the
 * next build into these buffers.
 */
export class RibbonBuffers {
  private readonly positions = new ReusedFloats();
  private readonly uvs = new ReusedFloats();
  private readonly colors = new ReusedFloats();
  private readonly normals = new ReusedFloats();
  private readonly tangents = new ReusedFloats();
  private readonly extents = new ReusedFloats();
  /** The meshes last held, the latest first: each still made of the arrays the buffers give for its count. */
  private readonly held: RibbonMesh[] = [];

  /** The mesh for a ribbon of `rings` rings, its arrays ready to be written: one held before when it has that shape. */
  mesh(rings: number, colored: boolean, flat: boolean): RibbonMesh {
    const count = rings * 2;
    const held = this.held;
    const last = held[0];
    if (last && last.vertexCount === count && !!last.colors === colored && !!last.normals === flat) return last;
    const positions = this.positions.sized(count * 3);
    const uvs = this.uvs.sized(count * 2);
    const colors = colored ? this.colors.sized(count * 4) : null;
    const normals = flat ? this.normals.sized(count * 3) : null;
    const tangents = flat ? null : this.tangents.sized(count * 4);
    const extents = flat ? null : this.extents.sized(count * 2);
    // One held before is the same mesh only while every array is the one the buffers give now (their rooms grow apart).
    let found: RibbonMesh | null = null, at = 1;
    for (; at < held.length; at++) {
      const h = held[at]!;
      if (h.positions !== positions || h.uvs !== uvs || h.colors !== colors || h.normals !== normals) continue;
      if (h.ribbon ? h.ribbon.tangents !== tangents || h.ribbon.extents !== extents : !flat) continue;
      found = h;
      break;
    }
    const mesh: RibbonMesh = found ?? {
      positions,
      uvs,
      colors,
      indices: stripIndices(rings),
      normals,
      ribbon: tangents && extents ? { tangents, extents } : null,
      vertexCount: count,
    };
    if (!found && held.length < MESHES_KEPT) held.push(mesh);
    for (let k = Math.min(at, held.length - 1); k > 0; k--) held[k] = held[k - 1]!;
    held[0] = mesh;
    return mesh;
  }
}

/** How many counts' meshes a `RibbonBuffers` keeps (as many as its buffers keep arrays). */
const MESHES_KEPT = 4;

/** How far a mitred join may reach, in half widths, before it is cut back. */
const MITER_LIMIT = 4;
/** Joins and caps are capped at this many extra rings each. */
const MAX_ROUND = 16;

const indexCache = new Map<number, Uint32Array>();

/** The strip's indices for `rings` rings: two triangles between each ring and the next. Cached by ring count. */
function stripIndices(rings: number): Uint32Array {
  let idx = indexCache.get(rings);
  if (idx) return idx;
  idx = new Uint32Array(Math.max(0, rings - 1) * 6);
  for (let r = 0; r < rings - 1; r++) {
    const a = r * 2;
    idx.set([a, a + 1, a + 3, a, a + 3, a + 2], r * 6);
  }
  if (indexCache.size > 512) indexCache.clear();
  indexCache.set(rings, idx);
  return idx;
}

/** A vector's length: `Math.hypot` allocates, and this runs for every point of every line that moves. */
const length = (x: number, y: number, z: number): number => Math.sqrt(x * x + y * y + z * z);

// The builder's working lists, kept between builds and grown when a ribbon needs more (a build allocates nothing):
// the points kept, each segment's direction (xyz) and the distance along the line at each point, and the rings.
let keep = new Int32Array(64);
let dirs = new Float64Array(64 * 3);
let dist = new Float64Array(65);
/** Per ring: the point it belongs to (its centre, width and colour), its tangent (xyz), its side, its along-offset and the texture's u. */
const RING = 7;
let rings = new Float64Array(64 * RING);
let ringCount = 0;
/** A unit vector worked out for one ring (a turned direction, a mitre's bisector, a flat ribbon's across). */
const unit = new Float64Array(3);

function normalizeInto(out: Float64Array, at: number, x: number, y: number, z: number): void {
  const l = length(x, y, z);
  const ok = l > 1e-12;
  out[at] = ok ? x / l : 0;
  out[at + 1] = ok ? y / l : 0;
  out[at + 2] = ok ? z / l : 0;
}

/** Into `unit`: direction `a` of `dirs` turned towards direction `b` by `t` (0..1), unit length (spherical, so a sharp turn rounds evenly). */
function turn(a: number, b: number, t: number): void {
  const ax = dirs[a]!, ay = dirs[a + 1]!, az = dirs[a + 2]!;
  const bx = dirs[b]!, by = dirs[b + 1]!, bz = dirs[b + 2]!;
  const dot = Math.max(-1, Math.min(1, ax * bx + ay * by + az * bz));
  const angle = Math.acos(dot);
  if (angle < 1e-5) {
    unit[0] = ax;
    unit[1] = ay;
    unit[2] = az;
    return;
  }
  const s = Math.sin(angle);
  const wa = Math.sin((1 - t) * angle) / s, wb = Math.sin(t * angle) / s;
  normalizeInto(unit, 0, ax * wa + bx * wb, ay * wa + by * wb, az * wa + bz * wb);
}

function ring(p: number, tx: number, ty: number, tz: number, side: number, along: number, u: number): void {
  if ((ringCount + 1) * RING > rings.length) {
    const grown = new Float64Array(rings.length * 2);
    grown.set(rings);
    rings = grown;
  }
  const o = ringCount++ * RING;
  rings[o] = p;
  rings[o + 1] = tx;
  rings[o + 2] = ty;
  rings[o + 3] = tz;
  rings[o + 4] = side;
  rings[o + 5] = along;
  rings[o + 6] = u;
}

/** A ring with direction `d` of `dirs`. */
function ringAlong(p: number, d: number, side: number, along: number, u: number): void {
  ring(p, dirs[d]!, dirs[d + 1]!, dirs[d + 2]!, side, along, u);
}

/**
 * Build a ribbon, or null with fewer than two distinct points. With `buffers` it is written into their arrays (see
 * `RibbonBuffers`); without, into new ones.
 */
export function buildRibbon(input: RibbonInput, buffers: RibbonBuffers = new RibbonBuffers()): RibbonMesh | null {
  // Distinct points only (a zero-length segment has no direction), keeping each kept point's width and colour.
  const src = input.points;
  if (keep.length * 3 < src.length) keep = new Int32Array(Math.max(keep.length * 2, Math.ceil(src.length / 3)));
  let n = 0;
  for (let i = 0; i * 3 + 2 < src.length; i++) {
    if (n > 0) {
      const last = keep[n - 1]!;
      if (length(src[i * 3]! - src[last * 3]!, src[i * 3 + 1]! - src[last * 3 + 1]!, src[i * 3 + 2]! - src[last * 3 + 2]!) < 1e-6) continue;
    }
    keep[n++] = i;
  }
  let closed = !!input.closed;
  if (closed && n > 2) {
    const a = keep[0]!, b = keep[n - 1]!;
    if (length(src[a * 3]! - src[b * 3]!, src[a * 3 + 1]! - src[b * 3 + 1]!, src[a * 3 + 2]! - src[b * 3 + 2]!) < 1e-6) n--;
  }
  if (n < 2) return null;
  if (n < 3) closed = false;

  // Segment directions and distances along the line.
  const segments = closed ? n : n - 1;
  if (dirs.length < segments * 3) dirs = new Float64Array(Math.max(dirs.length * 2, segments * 3));
  if (dist.length < n + 1) dist = new Float64Array(Math.max(dist.length * 2, n + 1));
  dist[0] = 0;
  for (let s = 0; s < segments; s++) {
    const a = keep[s]! * 3, b = keep[(s + 1) % n]! * 3;
    const dx = src[b]! - src[a]!, dy = src[b + 1]! - src[a + 1]!, dz = src[b + 2]! - src[a + 2]!;
    normalizeInto(dirs, s * 3, dx, dy, dz);
    dist[s + 1] = dist[s]! + length(dx, dy, dz);
  }
  const total = dist[segments]!;

  const mode = input.textureMode ?? "stretch";
  const scale = input.textureScale;
  const scaleU = scale ? scale[0] : 1, scaleV = scale ? scale[1] : 1;

  const corners = Math.max(0, Math.min(MAX_ROUND, Math.floor(input.cornerVertices ?? 0)));
  const caps = closed ? 0 : Math.max(0, Math.min(MAX_ROUND, Math.floor(input.capVertices ?? 0)));
  ringCount = 0;

  // `k` runs over the points in order; a closed line visits point 0 again at the end (k = n), so its texture wraps.
  const last = closed ? n : n - 1;
  for (let k = 0; k <= last; k++) {
    const p = k % n;
    const u =
      mode === "tile" ? dist[k]! * scaleU
      : mode === "distributePerSegment" ? (k / segments) * scaleU
      : mode === "repeatPerSegment" ? k * scaleU
      : total > 0 ? (dist[k]! / total) * scaleU : 0;
    if (!closed && k === 0) {
      for (let j = 0; j < caps; j++) {
        const a = (j / caps) * (Math.PI / 2);
        ringAlong(p, 0, Math.sin(a), -Math.cos(a), u);
      }
      ringAlong(p, 0, 1, 0, u);
      continue;
    }
    if (!closed && k === last) {
      const t = (segments - 1) * 3;
      ringAlong(p, t, 1, 0, u);
      for (let j = caps - 1; j >= 0; j--) {
        const a = (j / caps) * (Math.PI / 2);
        ringAlong(p, t, Math.sin(a), Math.cos(a), u);
      }
      continue;
    }
    const tin = ((k - 1 + segments) % segments) * 3, tout = (k % segments) * 3;
    if (corners > 0) {
      ringAlong(p, tin, 1, 0, u);
      for (let j = 1; j <= corners; j++) {
        turn(tin, tout, j / (corners + 1));
        ring(p, unit[0]!, unit[1]!, unit[2]!, 1, 0, u);
      }
      ringAlong(p, tout, 1, 0, u);
      continue;
    }
    // Mitred: across the bisector, widened so the edges meet (cut back past the limit).
    normalizeInto(unit, 0, dirs[tin]! + dirs[tout]!, dirs[tin + 1]! + dirs[tout + 1]!, dirs[tin + 2]! + dirs[tout + 2]!);
    let tx = unit[0]!, ty = unit[1]!, tz = unit[2]!;
    if (tx === 0 && ty === 0 && tz === 0) {
      // it turns straight back
      tx = dirs[tout]!;
      ty = dirs[tout + 1]!;
      tz = dirs[tout + 2]!;
    }
    const cos = tx * dirs[tin]! + ty * dirs[tin + 1]! + tz * dirs[tin + 2]!;
    ring(p, tx, ty, tz, Math.min(MITER_LIMIT, 1 / Math.max(cos, 1 / MITER_LIMIT)), 0, u);
  }

  const flat = input.normal ?? null;
  const mesh = buffers.mesh(ringCount, !!input.colors, !!flat);
  const { positions, uvs, colors, normals } = mesh;
  const tangents = mesh.ribbon?.tangents ?? null, extents = mesh.ribbon?.extents ?? null;
  for (let r = 0; r < ringCount; r++) {
    const o = r * RING;
    const point = keep[rings[o]!]!;
    const gx = rings[o + 1]!, gy = rings[o + 2]!, gz = rings[o + 3]!, gside = rings[o + 4]!, galong = rings[o + 5]!, gu = rings[o + 6]!;
    const cx = src[point * 3]!, cy = src[point * 3 + 1]!, cz = src[point * 3 + 2]!;
    const hw = input.halfWidths[point] ?? 0;
    // across = normal × tangent
    if (flat) normalizeInto(unit, 0, flat[1] * gz - flat[2] * gy, flat[2] * gx - flat[0] * gz, flat[0] * gy - flat[1] * gx);
    for (let s = 0; s < 2; s++) {
      const v = r * 2 + s;
      const side = s === 0 ? -gside : gside;
      uvs[v * 2] = gu;
      uvs[v * 2 + 1] = s === 0 ? 0 : scaleV;
      if (colors) for (let c = 0; c < 4; c++) colors[v * 4 + c] = input.colors![point * 4 + c] ?? 1;
      if (flat) {
        positions[v * 3] = cx + (unit[0]! * side + gx * galong) * hw;
        positions[v * 3 + 1] = cy + (unit[1]! * side + gy * galong) * hw;
        positions[v * 3 + 2] = cz + (unit[2]! * side + gz * galong) * hw;
        normals![v * 3] = flat[0];
        normals![v * 3 + 1] = flat[1];
        normals![v * 3 + 2] = flat[2];
      } else {
        positions[v * 3] = cx;
        positions[v * 3 + 1] = cy;
        positions[v * 3 + 2] = cz;
        tangents![v * 4] = gx;
        tangents![v * 4 + 1] = gy;
        tangents![v * 4 + 2] = gz;
        tangents![v * 4 + 3] = side;
        extents![v * 2] = hw;
        extents![v * 2 + 1] = galong;
      }
    }
  }
  return mesh;
}
