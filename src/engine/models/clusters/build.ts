/**
 * The cluster DAG builder (ADR 0781 §1): meshoptimizer's `clusterlod` (`demo/clusterlod.h`, MIT, `67a14bf`) ported to
 * TypeScript over the meshoptimizer wasm modules the editor ships (ADR 0542) and the vendored clusterizer
 * (`models/vendor/meshopt_clusterizer.*`, for `partitionClusters`). Runs in the editor's import worker and inline in the
 * export; games never load it. Internal: not public API.
 *
 * The pipeline (ADR 0781 §1.1–§1.5), per surface of the source (a group never mixes surfaces; vertices shared with other
 * surfaces are locked, as `lod/generate.ts` does):
 * 1. Weld (`lod/streams.ts`), then split into clusters with `buildMeshletsFlex`: ≤ 128 triangles, ≤ 255 vertices,
 *    aiming for ≥ 42.
 * 2. Partition the clusters into groups of about 16 by shared boundary (`partitionClusters`).
 * 3. Lock each group's border, merge it, simplify it to half with `simplifyWithAttributes` (`Sparse`, `ErrorAbsolute`,
 *    `Permissive` with UV-seam protection; attributes weighted when `settings.attributes`). A group that won't drop below
 *    85 %, or whose error would pass `settings.maxError` × the diagonal, is terminal.
 * 4. Monotonic errors and spheres (`clusterlod.h:822-836`).
 * 5. Split each simplified group into new clusters (their `refined` is the group) and repeat until one cluster is left;
 *    the last level's clusters form terminal groups, so every cluster is in a group.
 *
 * Where the port differs from `clodBuild` (`clusterlod.h:748-870`, run with `clodDefaultConfig(128)`, `:702-730`):
 * - Each surface is a `clodBuild` of its own, its vertices shared with other surfaces locked by position (`vertex_lock`).
 * - `max_vertices` is 255 (the contract's one-byte local index), not 128.
 * - No sloppy fallback (`simplify_fallback_sloppy`, `:424-456`, `:485-490`): a group the attribute-aware simplifier
 *   can't halve is terminal, as ADR 0781 §1.3 says, rather than simplified by a method that ignores attributes.
 * - Simplification and clusterization run on each group's own vertices (copied out and back), because the JS bindings
 *   copy the whole vertex buffer into wasm memory on every call; `Sparse` already makes the C++ work per group.
 * - `maxError`: a group whose error would pass it is terminal (ADR 0781's `ClusterSettings`; clodBuild has no limit).
 */
import { MeshoptClusterizer } from "meshoptimizer/clusterizer";
import { MeshoptSimplifier, type SimplifierFlags } from "meshoptimizer/simplifier";
import type { ClusterSettings } from "../../scene/clusters/types";
import type { Bounds6 } from "../../scene/lod/types";
import type { LodSource } from "../lod/generate";
import { remapIndices, remapStreams, vertexCount, weldRemap, type VertexStreams } from "../lod/streams";
import { MeshoptClusterizer as VendoredClusterizer } from "../vendor/meshopt_clusterizer.js";
import {
  CLUSTER_MAX_TRIANGLES,
  CLUSTER_MAX_VERTICES,
  CLUSTER_MIN_TRIANGLES,
  CLUSTER_NONE,
  CLUSTER_STREAM,
  GROUP_MAX_CLUSTERS,
  GROUP_TARGET_CLUSTERS,
  TERMINAL_ERROR,
  type ClusterDag,
} from "./types";

/** `clodDefaultConfig`'s `cluster_split_factor` (`clusterlod.h:713`). */
const SPLIT_FACTOR = 2;
/** Each level aims for half the triangles (`simplify_ratio`, `:720`). */
const SIMPLIFY_RATIO = 0.5;
/** A group kept above this share of its triangles is stuck, so terminal (`simplify_threshold`, `:721`, `:828`). */
const SIMPLIFY_THRESHOLD = 0.85;
/** `simplify_error_clamped` and `simplify_permissive` on (`:724-725`), as `simplify` sets them (`:462-470`). */
const FLAGS: SimplifierFlags[] = ["Sparse", "ErrorAbsolute", "ErrorClamped", "Permissive"];
/** `meshopt_SimplifyVertex_Lock`, `meshopt_SimplifyVertex_Protect`, and `lockBoundary`'s scratch bit 7 (`:368`). */
const LOCK = 1;
const PROTECT = 2;
const SEEN = 128;
/**
 * Attribute weights, as `lod/generate.ts` (ADR 0542): normals at its `Permissive` weight (a whole-mesh-sized cost for a
 * hard edge at weight 1 would cancel `Permissive`), UVs, second UVs and colours 0.5.
 */
const WEIGHT = { normal: 0.1, uv: 0.5, uv2: 0.5, color: 0.5 } as const;

/** A cluster being built: its geometry (welded vertex ids and local triangles), and its own sphere and error. */
interface WorkCluster {
  readonly vertices: Uint32Array;
  readonly triangles: Uint8Array;
  readonly refined: number;
  sphere: readonly number[];
  error: number;
}

type Typed = Float32Array | Uint32Array | Uint16Array | Uint8Array;

/** A typed array that grows as it's pushed to. */
class Growable<T extends Typed> {
  private array: T;
  length = 0;
  constructor(private readonly make: (n: number) => T) {
    this.array = make(1024);
  }
  private reserve(n: number): void {
    if (this.length + n <= this.array.length) return;
    let size = this.array.length * 2;
    while (size < this.length + n) size *= 2;
    const next = this.make(size);
    (next as Uint32Array).set(this.array as Uint32Array);
    this.array = next;
  }
  push(v: number): void {
    this.reserve(1);
    this.array[this.length++] = v;
  }
  pushAll(values: ArrayLike<number>): void {
    this.reserve(values.length);
    (this.array as Uint32Array).set(values, this.length);
    this.length += values.length;
  }
  result(): T {
    return this.array.slice(0, this.length) as T;
  }
}

const f32 = () => new Growable((n) => new Float32Array(n));
const u32 = () => new Growable((n) => new Uint32Array(n));

/** The smallest f32 at or above `x` (≥ 0), so a stored radius never shrinks below the one computed. */
function roundUp(x: number): number {
  const f = Math.fround(x);
  if (f >= x) return f;
  const bits = new Float32Array([f]);
  new Uint32Array(bits.buffer)[0]++;
  return bits[0];
}

/** The output tables, appended group by group (`outputGroup`, `clusterlod.h:527-547`, and the caller's callback). */
class DagWriter {
  readonly clusterBoxes = f32();
  readonly clusterSpheres = f32();
  readonly clusterErrors = f32();
  readonly refined = u32();
  readonly clusterGroup = u32();
  readonly surface = new Growable((n) => new Uint16Array(n));
  readonly vertexStart = u32();
  readonly vertices = u32();
  readonly triangleStart = u32();
  readonly triangles = new Growable((n) => new Uint8Array(n));
  readonly groupBoxes = f32();
  readonly groupSpheres = f32();
  readonly groupErrors = f32();
  readonly firstCluster = u32();
  readonly clusterCount = new Growable((n) => new Uint8Array(n));
  readonly depth = new Growable((n) => new Uint8Array(n));
  groups = 0;
  clusters = 0;
  triangleTotal = 0;
  maxDepth = 0;

  constructor(private readonly positions: Float32Array) {
    this.vertexStart.push(0);
    this.triangleStart.push(0);
  }

  /** Writes `group` as one group with the simplified sphere and error; returns its index (what its clusters' children keep). */
  emit(group: readonly WorkCluster[], sphere: readonly number[], error: number, depth: number, surface: number): number {
    const id = this.groups++;
    const p = this.positions;
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const c of group) {
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (let k = 0; k < c.vertices.length; k++) {
        const v = c.vertices[k] * 3;
        const x = p[v], y = p[v + 1], z = p[v + 2];
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (z < z0) z0 = z;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
        if (z > z1) z1 = z;
      }
      const cb = [x0, y0, z0, x1, y1, z1];
      for (let a = 0; a < 3; a++) {
        box[a] = Math.min(box[a], cb[a]);
        box[a + 3] = Math.max(box[a + 3], cb[a + 3]);
      }
      this.clusterBoxes.pushAll(cb);
      this.clusterSpheres.pushAll(c.sphere);
      this.clusterErrors.push(c.error);
      this.refined.push(c.refined);
      this.clusterGroup.push(id);
      this.surface.push(surface);
      this.vertices.pushAll(c.vertices);
      this.vertexStart.push(this.vertices.length);
      this.triangles.pushAll(c.triangles);
      this.triangleStart.push(this.triangles.length / 3);
    }
    this.groupBoxes.pushAll(box);
    this.groupSpheres.pushAll(sphere);
    this.groupErrors.push(error);
    this.firstCluster.push(this.clusters);
    this.clusterCount.push(group.length);
    this.depth.push(depth);
    this.clusters += group.length;
    if (depth > this.maxDepth) this.maxDepth = depth;
    return id;
  }
}

/** The welded mesh every surface's build reads, and the scratch it shares. */
class Builder {
  private readonly positions: Float32Array;
  private readonly attributes: Float32Array;
  private readonly attributeStride: number;
  private readonly weights: number[];
  /** Position-only remap: vertices at one position map to one (`meshopt_generatePositionRemap`, `clusterlod.h:760`). */
  private readonly positionRemap: Uint32Array;
  /** Per vertex: `LOCK` when another surface uses its position (`clodMesh.vertex_lock`). */
  private readonly surfaceLock: Uint8Array;
  /** The simplifier's per-vertex locks: `LOCK` on group borders, `PROTECT` on UV seams (`:763-774`). */
  private readonly locks: Uint8Array;
  /** Welded vertex → local index while a subset is copied out; -1 otherwise. */
  private readonly local: Int32Array;

  constructor(streams: VertexStreams, surfaces: readonly Uint32Array[], weighted: boolean, private readonly out: DagWriter) {
    const count = vertexCount(streams);
    this.positions = streams.positions;
    this.positionRemap = MeshoptSimplifier.generatePositionRemap(streams.positions, 3);
    this.local = new Int32Array(count).fill(-1);
    this.locks = new Uint8Array(count);
    this.surfaceLock = new Uint8Array(count);

    // Positions more than one surface uses are locked in every surface's build, so their shared edges stay closed.
    if (surfaces.length > 1) {
      const first = new Int32Array(count).fill(-1);
      const shared = new Uint8Array(count);
      surfaces.forEach((indices, s) => {
        for (let k = 0; k < indices.length; k++) {
          const r = this.positionRemap[indices[k]];
          if (first[r] < 0) first[r] = s;
          else if (first[r] !== s) shared[r] = 1;
        }
      });
      for (let i = 0; i < count; i++) this.surfaceLock[i] = shared[this.positionRemap[i]] ? LOCK : 0;
    }

    // UV-seam protection for `Permissive` (`attribute_protect_mask`, `:763-774`): a vertex whose UVs differ from those of
    // the canonical vertex at its position may only move along the seam.
    const seams = [streams.uvs, streams.uvs2].filter((s): s is Float32Array => s !== null);
    for (let i = 0; i < count; i++) {
      const r = this.positionRemap[i];
      if (r === i) continue;
      for (const uv of seams) {
        if (uv[i * 2] !== uv[r * 2] || uv[i * 2 + 1] !== uv[r * 2 + 1]) this.locks[i] |= PROTECT;
      }
    }

    // The interleaved attribute buffer (`clodMesh.vertex_attributes`, `attribute_weights`).
    const parts: { array: Float32Array; size: number; weight: number }[] = [];
    if (weighted) {
      if (streams.normals) parts.push({ array: streams.normals, size: 3, weight: WEIGHT.normal });
      if (streams.uvs) parts.push({ array: streams.uvs, size: 2, weight: WEIGHT.uv });
      if (streams.uvs2) parts.push({ array: streams.uvs2, size: 2, weight: WEIGHT.uv2 });
      if (streams.colors) parts.push({ array: streams.colors, size: 4, weight: WEIGHT.color });
    }
    this.attributeStride = parts.reduce((n, p) => n + p.size, 0);
    this.attributes = new Float32Array(count * this.attributeStride);
    let at = 0;
    for (const p of parts) {
      for (let i = 0; i < count; i++) for (let k = 0; k < p.size; k++) this.attributes[i * this.attributeStride + at + k] = p.array[i * p.size + k];
      at += p.size;
    }
    this.weights = parts.flatMap((p) => Array<number>(p.size).fill(p.weight));
  }

  /** One surface's DAG (`clodBuild`, `clusterlod.h:748-870`), written to the output. */
  buildSurface(indices: Uint32Array, surface: number, maxError: number): void {
    // Initial clusterization, with precise bounds (`:785-789`).
    let clusters = this.clusterize(indices, CLUSTER_NONE, true);
    let depth = 0;
    // Merge and simplify until one cluster is left (`:800-856`).
    while (clusters.length > 1) {
      const groups = this.partition(clusters);
      this.lockBoundary(groups);
      const pending: WorkCluster[] = [];
      for (const group of groups) {
        const merged = concatenate(group);
        const target = Math.floor((merged.length / 3) * SIMPLIFY_RATIO) * 3;
        // Bounds and error monotonicity: the merged sphere of the clusters' own spheres, the largest of their errors
        // (`boundsMerge`, `:244-254`), never the precise bounds of the merged or simplified mesh (`:820-822`).
        const sphere = this.mergeSpheres(group);
        let error = 0;
        for (const c of group) error = Math.max(error, c.error);
        const simplified = this.simplify(merged, target);
        if (simplified.indices.length > merged.length * SIMPLIFY_THRESHOLD) {
          this.out.emit(group, sphere, TERMINAL_ERROR, depth, surface); // stuck: abandon the merge (`:828-833`)
          continue;
        }
        // `max(previous × merge_previous, current) + current × merge_additive`, with the defaults 1 and 0 (`:836`).
        error = Math.fround(Math.max(error, simplified.error));
        if (maxError > 0 && error > maxError) {
          this.out.emit(group, sphere, TERMINAL_ERROR, depth, surface);
          continue;
        }
        const id = this.out.emit(group, sphere, error, depth, surface);
        // The new clusters take the group's simplified sphere and error (`:845-851`).
        for (const c of this.clusterize(simplified.indices, id, false)) {
          c.sphere = sphere;
          c.error = error;
          pending.push(c);
        }
      }
      clusters = pending;
      depth++;
    }
    // The last cluster is a terminal group of its own (`:860-868`).
    if (clusters.length === 1) this.out.emit(clusters, clusters[0].sphere, TERMINAL_ERROR, depth, surface);
  }

  /**
   * `indices`' vertices copied out: the local index list and the welded id of each local vertex. The JS bindings copy
   * their whole vertex buffer into wasm memory per call, so a group's work runs on its own vertices only.
   */
  private localize(indices: Uint32Array): { local: Uint32Array; ids: Uint32Array } {
    const map = this.local;
    const ids: number[] = [];
    const local = new Uint32Array(indices.length);
    for (let k = 0; k < indices.length; k++) {
      const v = indices[k];
      let l = map[v];
      if (l < 0) {
        l = ids.length;
        map[v] = l;
        ids.push(v);
      }
      local[k] = l;
    }
    for (const v of ids) map[v] = -1;
    return { local, ids: Uint32Array.from(ids) };
  }

  private gather(source: Float32Array, size: number, ids: Uint32Array): Float32Array {
    const out = new Float32Array(ids.length * size);
    for (let i = 0; i < ids.length; i++) for (let k = 0; k < size; k++) out[i * size + k] = source[ids[i] * size + k];
    return out;
  }

  /** `indices` split into clusters (`clusterize`, `clusterlod.h:256-306`), with precise spheres when `bounds`. */
  private clusterize(indices: Uint32Array, refined: number, bounds: boolean): WorkCluster[] {
    const { local, ids } = this.localize(indices);
    const positions = this.gather(this.positions, 3, ids);
    // `buildMeshletsFlex` also runs `meshopt_optimizeMeshlet` on each (`optimize_clusters`, `:290-291`).
    const m = MeshoptClusterizer.buildMeshletsFlex(local, positions, 3, CLUSTER_MAX_VERTICES, CLUSTER_MIN_TRIANGLES, CLUSTER_MAX_TRIANGLES, 0, SPLIT_FACTOR);
    // Initial clusters get precise bounds (`boundsCompute`, `:237-242`, `:788-789`); later ones their group's (`:851`).
    const spheres = bounds ? MeshoptClusterizer.computeMeshletBounds(m, positions, 3) : null;
    const out: WorkCluster[] = [];
    for (let i = 0; i < m.meshletCount; i++) {
      const vertexOffset = m.meshlets[i * 4], triangleOffset = m.meshlets[i * 4 + 1];
      const vertexCount = m.meshlets[i * 4 + 2], triangleCount = m.meshlets[i * 4 + 3];
      const vertices = new Uint32Array(vertexCount);
      for (let k = 0; k < vertexCount; k++) vertices[k] = ids[m.vertices[vertexOffset + k]];
      const b = spheres?.[i];
      out.push({
        vertices,
        triangles: m.triangles.slice(triangleOffset, triangleOffset + triangleCount * 3),
        refined,
        sphere: b ? [b.centerX, b.centerY, b.centerZ, b.radius] : [0, 0, 0, 0],
        error: 0,
      });
    }
    return out;
  }

  /**
   * Clusters partitioned into groups of about 16 by shared boundary and position (`partition`, `clusterlod.h:308-364`,
   * `partition_spatial` on, `partition_sort` off), connectivity by position (`remap`). A group is kept to 32 clusters.
   */
  private partition(clusters: WorkCluster[]): WorkCluster[][] {
    if (clusters.length <= GROUP_TARGET_CLUSTERS) return [clusters];
    const lists = clusters.map((c) => {
      const indices = expand(c);
      for (let k = 0; k < indices.length; k++) indices[k] = this.positionRemap[indices[k]];
      return indices;
    });
    const [part, count] = VendoredClusterizer.partitionClusters(lists, this.positions, 3, GROUP_TARGET_CLUSTERS);
    const groups: WorkCluster[][] = Array.from({ length: count }, () => []);
    clusters.forEach((c, i) => groups[part[i]].push(c));
    const out: WorkCluster[][] = [];
    for (const g of groups) for (let at = 0; at < g.length; at += GROUP_MAX_CLUSTERS) out.push(g.slice(at, at + GROUP_MAX_CLUSTERS));
    return out;
  }

  /** Locks every position more than one group uses, so simplified groups still meet (`lockBoundary`, `:366-422`). */
  private lockBoundary(groups: readonly WorkCluster[][]): void {
    const locks = this.locks, remap = this.positionRemap;
    for (let i = 0; i < locks.length; i++) locks[i] &= ~(LOCK | SEEN);
    for (const group of groups) {
      // Lock what a prior group has seen, then mark this group's positions seen.
      for (const c of group) for (let k = 0; k < c.vertices.length; k++) locks[remap[c.vertices[k]]] |= locks[remap[c.vertices[k]]] >> 7;
      for (const c of group) for (let k = 0; k < c.vertices.length; k++) locks[remap[c.vertices[k]]] |= SEEN;
    }
    // Lock every vertex at a locked position alike; keep the protect bit; add the surface locks.
    for (let i = 0; i < locks.length; i++) locks[i] = (locks[remap[i]] & LOCK) | (locks[i] & PROTECT) | this.surfaceLock[i];
  }

  /** The merged triangles simplified towards `target` indices (`simplify`, `clusterlod.h:458-525`); error absolute. */
  private simplify(merged: Uint32Array, target: number): { indices: Uint32Array; error: number } {
    const { local, ids } = this.localize(merged);
    const positions = this.gather(this.positions, 3, ids);
    const attributes = this.gather(this.attributes, this.attributeStride, ids);
    const locks = new Uint8Array(ids.length);
    for (let i = 0; i < ids.length; i++) locks[i] = this.locks[ids[i]];
    const [result, error] = MeshoptSimplifier.simplifyWithAttributes(local, positions, 3, attributes, this.attributeStride, this.weights, locks, target, TERMINAL_ERROR, FLAGS);
    // An empty result keeps the first triangle, so no cluster is empty (`:492-494`).
    const kept = result.length === 0 && local.length > 0 ? local.subarray(0, 3) : result;
    const indices = new Uint32Array(kept.length);
    for (let k = 0; k < kept.length; k++) indices[k] = ids[kept[k]];
    return { indices, error };
  }

  /**
   * The sphere enclosing `group`'s spheres (`boundsMerge`, `:244-254`, through `meshopt_computeSphereBounds`), its radius
   * grown where f32 rounding would leave a cluster's sphere poking out.
   */
  private mergeSpheres(group: readonly WorkCluster[]): readonly number[] {
    if (group.length === 1) return group[0].sphere;
    const centres = new Float32Array(group.length * 3);
    const radii = new Float32Array(group.length);
    group.forEach((c, i) => {
      centres.set(c.sphere.slice(0, 3), i * 3);
      radii[i] = c.sphere[3];
    });
    const b = MeshoptClusterizer.computeSphereBounds(centres, 3, radii, 1);
    const cx = Math.fround(b.centerX), cy = Math.fround(b.centerY), cz = Math.fround(b.centerZ);
    let r = b.radius;
    for (const c of group) r = Math.max(r, Math.hypot(c.sphere[0] - cx, c.sphere[1] - cy, c.sphere[2] - cz) + c.sphere[3]);
    return [cx, cy, cz, roundUp(r)];
  }
}

/** A cluster's triangles as welded vertex ids. */
function expand(c: WorkCluster): Uint32Array {
  const out = new Uint32Array(c.triangles.length);
  for (let k = 0; k < out.length; k++) out[k] = c.vertices[c.triangles[k]];
  return out;
}

/** A group's triangles, laid end to end. */
function concatenate(group: readonly WorkCluster[]): Uint32Array {
  const out = new Uint32Array(group.reduce((n, c) => n + c.triangles.length, 0));
  let at = 0;
  for (const c of group) {
    out.set(expand(c), at);
    at += c.triangles.length;
  }
  return out;
}

/** The welded triangles of each surface slot, degenerate ones (two corners welded together) dropped, slots ascending. */
function surfaceTriangles(source: LodSource, indices: Uint32Array): { slot: number; indices: Uint32Array }[] {
  const ranges = source.groups.length ? source.groups : [{ start: 0, count: indices.length, materialIndex: 0 }];
  const bySlot = new Map<number, number[]>();
  for (const g of ranges) {
    let list = bySlot.get(g.materialIndex);
    if (!list) bySlot.set(g.materialIndex, (list = []));
    const end = g.start + g.count - (g.count % 3);
    for (let k = g.start; k < end; k += 3) {
      const a = indices[k], b = indices[k + 1], c = indices[k + 2];
      if (a !== b && b !== c && a !== c) list.push(a, b, c);
    }
  }
  return [...bySlot]
    .filter(([, list]) => list.length > 0)
    .sort((p, q) => p[0] - q[0])
    .map(([slot, list]) => ({ slot, indices: Uint32Array.from(list) }));
}

/** The model-space box of the vertices the surfaces use. */
function boundsOf(positions: Float32Array, surfaces: readonly { indices: Uint32Array }[]): Bounds6 {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const s of surfaces) {
    for (let k = 0; k < s.indices.length; k++) {
      const v = s.indices[k] * 3;
      for (let a = 0; a < 3; a++) {
        b[a] = Math.min(b[a], positions[v + a]);
        b[a + 3] = Math.max(b[a + 3], positions[v + a]);
      }
    }
  }
  return [b[0], b[1], b[2], b[3], b[4], b[5]];
}

/** `CLUSTER_STREAM` bits of the streams `s` has. */
function streamBits(s: VertexStreams): number {
  return (
    (s.normals ? CLUSTER_STREAM.NORMAL : 0) |
    (s.tangents ? CLUSTER_STREAM.TANGENT : 0) |
    (s.uvs ? CLUSTER_STREAM.UV : 0) |
    (s.uvs2 ? CLUSTER_STREAM.LIGHTMAP_UV : 0) |
    (s.colors ? CLUSTER_STREAM.COLOR : 0)
  );
}

/**
 * The cluster DAG of `source` built with `settings`. Rejects when meshoptimizer can't load, or when the source has no
 * triangle left after welding. Doesn't check `settings.minTriangles` (the caller, `buildClusterMesh`, does).
 */
export async function buildClusterDag(source: LodSource, settings: ClusterSettings): Promise<ClusterDag> {
  await Promise.all([MeshoptSimplifier.ready, MeshoptClusterizer.ready, VendoredClusterizer.ready]);
  const welded = weldRemap(source.streams);
  const streams = remapStreams(source.streams, welded.remap, welded.unique);
  const surfaces = surfaceTriangles(source, remapIndices(source.indices, welded.remap));
  if (surfaces.length === 0) throw new Error("buildClusterDag: the mesh has no triangles");
  const bounds = boundsOf(streams.positions, surfaces);
  const diagonal = Math.hypot(bounds[3] - bounds[0], bounds[4] - bounds[1], bounds[5] - bounds[2]);

  const out = new DagWriter(streams.positions);
  const builder = new Builder(streams, surfaces.map((s) => s.indices), settings.attributes, out);
  for (const s of surfaces) builder.buildSurface(s.indices, s.slot, settings.maxError * diagonal);

  return {
    bounds,
    surfaces: surfaces[surfaces.length - 1].slot + 1,
    levels: out.maxDepth + 1,
    sourceTriangles: surfaces.reduce((n, s) => n + s.indices.length / 3, 0),
    streams: streamBits(streams),
    vertexStreams: streams,
    clusters: {
      count: out.clusters,
      boxes: out.clusterBoxes.result(),
      spheres: out.clusterSpheres.result(),
      errors: out.clusterErrors.result(),
      refined: out.refined.result(),
      group: out.clusterGroup.result(),
      surface: out.surface.result(),
      vertexStart: out.vertexStart.result(),
      vertices: out.vertices.result(),
      triangleStart: out.triangleStart.result(),
      triangles: out.triangles.result(),
    },
    groups: {
      count: out.groups,
      boxes: out.groupBoxes.result(),
      spheres: out.groupSpheres.result(),
      errors: out.groupErrors.result(),
      firstCluster: out.firstCluster.result(),
      clusterCount: out.clusterCount.result(),
      depth: out.depth.result(),
    },
  };
}
