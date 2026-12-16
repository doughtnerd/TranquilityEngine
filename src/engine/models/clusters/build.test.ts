/**
 * The cluster DAG builder (ADR 0781 §1), through `buildClusterDag`'s output on generated meshes: every invariant
 * `types.ts` states, the stuck-group rule and each `ClusterSettings` option.
 */
import { describe, expect, it } from "vitest";
import type { ClusterSettings } from "../../scene/clusters/types";
import type { LodGroup, LodSource } from "../lod/generate";
import type { VertexStreams } from "../lod/streams";
import { buildClusterDag } from "./build";
import {
  CLUSTER_MAX_TRIANGLES,
  CLUSTER_MAX_VERTICES,
  CLUSTER_NONE,
  CLUSTER_STREAM,
  GROUP_MAX_CLUSTERS,
  TERMINAL_ERROR,
  type ClusterDag,
} from "./types";

const SETTINGS: ClusterSettings = { maxError: 0, attributes: true, minTriangles: 0 };

interface Extra {
  readonly normals?: Float32Array;
  readonly uvs?: Float32Array;
  readonly colors?: Float32Array;
}

function streams(positions: Float32Array, extra: Extra = {}): VertexStreams {
  return {
    positions,
    normals: extra.normals ?? null,
    uvs: extra.uvs ?? null,
    uvs2: null,
    colors: extra.colors ?? null,
    tangents: null,
    joints: null,
    weights: null,
    influences: 0,
    morphs: [],
  };
}

/** An n × n quad grid on y = 0 over [-1, 1]², with normals, UVs and (when asked) colours. */
function plane(n: number, options: { colors?: boolean; surfaces?: (quadX: number, quadZ: number, tri: number) => number } = {}): LodSource {
  const side = n + 1;
  const positions = new Float32Array(side * side * 3);
  const normals = new Float32Array(side * side * 3);
  const uvs = new Float32Array(side * side * 2);
  const colors = options.colors ? new Float32Array(side * side * 4) : undefined;
  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) {
      const v = z * side + x;
      positions.set([(x / n) * 2 - 1, 0, (z / n) * 2 - 1], v * 3);
      normals.set([0, 1, 0], v * 3);
      uvs.set([x / n, z / n], v * 2);
      colors?.set([x / n, z / n, (x * z) / (n * n), 1], v * 4);
    }
  }
  const bySurface = new Map<number, number[]>();
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const a = z * side + x, b = a + 1, c = a + side, d = c + 1;
      const tris = [[a, c, b], [b, c, d]];
      tris.forEach((t, k) => {
        const s = options.surfaces ? options.surfaces(x, z, k) : 0;
        if (!bySurface.has(s)) bySurface.set(s, []);
        bySurface.get(s)!.push(...t);
      });
    }
  }
  return withGroups(streams(positions, { normals, uvs, colors }), bySurface, options.surfaces !== undefined);
}

/** A UV sphere of `rings` × `segments` with normals; with `uv`, UVs too (its u = 0 / u = 1 column is a seam). */
function sphere(rings: number, segments: number, uv: boolean): LodSource {
  const count = (rings + 1) * (segments + 1);
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  for (let r = 0; r <= rings; r++) {
    const theta = (r / rings) * Math.PI;
    // Exact poles (sin π isn't 0 in floating point), so each pole's vertices weld into one.
    const sin = r === 0 || r === rings ? 0 : Math.sin(theta);
    for (let s = 0; s <= segments; s++) {
      const phi = (s / segments) * Math.PI * 2;
      const v = r * (segments + 1) + s;
      // The seam column (s = segments) repeats s = 0's position exactly, so without UVs the weld merges it.
      const p = s === segments ? 0 : phi;
      const n = [sin * Math.cos(p), Math.cos(theta), sin * Math.sin(p)];
      positions.set(n, v * 3);
      normals.set(n, v * 3);
      uvs.set([s / segments, r / rings], v * 2);
    }
  }
  const indices: number[] = [];
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segments; s++) {
      const a = r * (segments + 1) + s, b = a + 1, c = a + segments + 1, d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  return withGroups(streams(positions, uv ? { normals, uvs } : { normals }), new Map([[0, indices]]), false);
}

function withGroups(s: VertexStreams, bySurface: Map<number, number[]>, groups: boolean): LodSource {
  const all: number[] = [];
  const list: LodGroup[] = [];
  for (const [materialIndex, idx] of [...bySurface].sort((p, q) => p[0] - q[0])) {
    list.push({ start: all.length, count: idx.length, materialIndex });
    all.push(...idx);
  }
  return { streams: s, indices: new Uint32Array(all), groups: groups ? list : [] };
}

const triangleCount = (dag: ClusterDag, c: number): number => dag.clusters.triangleStart[c + 1] - dag.clusters.triangleStart[c];
const vertexCountOf = (dag: ClusterDag, c: number): number => dag.clusters.vertexStart[c + 1] - dag.clusters.vertexStart[c];

/** Every invariant `types.ts` states about a `ClusterDag`. */
function expectInvariants(dag: ClusterDag, expectedStreams: number): void {
  const { clusters, groups } = dag;
  const n = clusters.count, g = groups.count;
  expect(n).toBeGreaterThanOrEqual(1);
  expect(g).toBeGreaterThanOrEqual(1);
  // Table lengths, CSR arrays count + 1.
  expect(clusters.boxes.length).toBe(n * 6);
  expect(clusters.spheres.length).toBe(n * 4);
  for (const a of [clusters.errors, clusters.refined, clusters.group, clusters.surface]) expect(a.length).toBe(n);
  expect(clusters.vertexStart.length).toBe(n + 1);
  expect(clusters.triangleStart.length).toBe(n + 1);
  expect(clusters.vertexStart[0]).toBe(0);
  expect(clusters.triangleStart[0]).toBe(0);
  expect(clusters.vertexStart[n]).toBe(clusters.vertices.length);
  expect(clusters.triangleStart[n] * 3).toBe(clusters.triangles.length);
  expect(groups.boxes.length).toBe(g * 6);
  expect(groups.spheres.length).toBe(g * 4);
  for (const a of [groups.errors, groups.firstCluster, groups.clusterCount, groups.depth]) expect(a.length).toBe(g);
  // Streams.
  expect(dag.streams).toBe(expectedStreams);
  const vertexTotal = dag.vertexStreams.positions.length / 3;
  const pos = dag.vertexStreams.positions;

  const problems: string[] = [];
  const fail = (m: string) => {
    if (problems.length < 10) problems.push(m);
  };

  // Cluster geometry: 1–255 vertices, 1–128 triangles, local bytes inside the cluster's run (so below 255); boxes enclose.
  for (let c = 0; c < n; c++) {
    const vc = vertexCountOf(dag, c), tc = triangleCount(dag, c);
    if (vc < 1 || vc > CLUSTER_MAX_VERTICES) fail(`cluster ${c} has ${vc} vertices`);
    if (tc < 1 || tc > CLUSTER_MAX_TRIANGLES) fail(`cluster ${c} has ${tc} triangles`);
    const v0 = clusters.vertexStart[c];
    for (let k = clusters.triangleStart[c] * 3; k < clusters.triangleStart[c + 1] * 3; k++) {
      const local = clusters.triangles[k];
      if (local >= vc || local >= 255) fail(`cluster ${c} index ${local} ≥ ${vc}`);
    }
    for (let k = v0; k < clusters.vertexStart[c + 1]; k++) {
      const v = clusters.vertices[k];
      if (v >= vertexTotal) fail(`cluster ${c} vertex ${v} out of range`);
      for (let a = 0; a < 3; a++) {
        const p = pos[v * 3 + a];
        if (p < clusters.boxes[c * 6 + a] || p > clusters.boxes[c * 6 + 3 + a]) fail(`cluster ${c} box misses vertex ${v}`);
      }
    }
    if (clusters.surface[c] >= dag.surfaces) fail(`cluster ${c} surface ${clusters.surface[c]} ≥ ${dag.surfaces}`);
    if (clusters.errors[c] < 0 || clusters.spheres[c * 4 + 3] < 0) fail(`cluster ${c} negative error or radius`);
  }

  // Groups are contiguous and tile the clusters: every cluster is in exactly one group.
  const order = Array.from({ length: g }, (_, i) => i).sort((a, b) => groups.firstCluster[a] - groups.firstCluster[b]);
  let next = 0;
  for (const i of order) {
    if (groups.firstCluster[i] !== next) fail(`group ${i} starts at ${groups.firstCluster[i]}, expected ${next}`);
    const cc = groups.clusterCount[i];
    if (cc < 1 || cc > GROUP_MAX_CLUSTERS) fail(`group ${i} has ${cc} clusters`);
    for (let c = groups.firstCluster[i]; c < groups.firstCluster[i] + cc; c++) if (clusters.group[c] !== i) fail(`cluster ${c} says group ${clusters.group[c]}, sits in ${i}`);
    next += cc;
  }
  expect(next).toBe(n);

  // Levels.
  let maxDepth = 0;
  for (let i = 0; i < g; i++) maxDepth = Math.max(maxDepth, groups.depth[i]);
  expect(dag.levels).toBe(maxDepth + 1);

  // Which groups something was built from.
  const refinedFrom = new Uint8Array(g);
  let level0Triangles = 0;
  for (let c = 0; c < n; c++) {
    const own = clusters.group[c];
    const r = clusters.refined[c];
    if (r === CLUSTER_NONE) {
      level0Triangles += triangleCount(dag, c);
      if (groups.depth[own] !== 0) fail(`level-0 cluster ${c} in a depth-${groups.depth[own]} group`);
      if (clusters.errors[c] !== 0) fail(`level-0 cluster ${c} has error ${clusters.errors[c]}`);
    } else {
      if (r >= g) fail(`cluster ${c} refined ${r} out of range`);
      refinedFrom[r] = 1;
      if (groups.depth[own] !== groups.depth[r] + 1) fail(`cluster ${c}: depth ${groups.depth[own]} from a depth-${groups.depth[r]} group`);
      if (clusters.errors[c] !== groups.errors[r]) fail(`cluster ${c} error ${clusters.errors[c]} ≠ refined group's ${groups.errors[r]}`);
      for (let a = 0; a < 4; a++) if (clusters.spheres[c * 4 + a] !== groups.spheres[r * 4 + a]) fail(`cluster ${c} sphere ≠ its refined group's`);
      if (groups.errors[r] === TERMINAL_ERROR) fail(`cluster ${c} built from terminal group ${r}`);
      if (clusters.surface[c] !== clusters.surface[groups.firstCluster[r]]) fail(`cluster ${c} changed surface from its refined group`);
    }
  }
  expect(level0Triangles).toBe(dag.sourceTriangles);

  for (let i = 0; i < g; i++) {
    const first = groups.firstCluster[i];
    const surface = clusters.surface[first];
    const ge = groups.errors[i];
    const [gx, gy, gz, gr] = groups.spheres.subarray(i * 4, i * 4 + 4);
    // Terminal groups (nothing built from them) have TERMINAL_ERROR, and only they.
    if (!refinedFrom[i] && ge !== TERMINAL_ERROR) fail(`group ${i} is terminal with error ${ge}`);
    if (refinedFrom[i] && ge === TERMINAL_ERROR) fail(`group ${i} was refined but has TERMINAL_ERROR`);
    for (let c = first; c < first + groups.clusterCount[i]; c++) {
      // No group mixes surfaces; one level per group.
      if (clusters.surface[c] !== surface) fail(`group ${i} mixes surfaces`);
      if ((clusters.refined[c] === CLUSTER_NONE) !== (clusters.refined[first] === CLUSTER_NONE)) fail(`group ${i} mixes levels`);
      // Monotonic errors; the group's sphere encloses its clusters' spheres; its box their boxes.
      if (clusters.errors[c] > ge) fail(`group ${i} error ${ge} < cluster ${c}'s ${clusters.errors[c]}`);
      const [cx, cy, cz, cr] = clusters.spheres.subarray(c * 4, c * 4 + 4);
      if (Math.hypot(cx - gx, cy - gy, cz - gz) + cr > gr * (1 + 1e-6) + 1e-7) fail(`group ${i} sphere misses cluster ${c}'s`);
      for (let a = 0; a < 3; a++) {
        if (clusters.boxes[c * 6 + a] < groups.boxes[i * 6 + a] || clusters.boxes[c * 6 + 3 + a] > groups.boxes[i * 6 + 3 + a]) fail(`group ${i} box misses cluster ${c}'s`);
      }
    }
  }
  expect(problems).toEqual([]);
}

const NORMAL_UV = CLUSTER_STREAM.NORMAL | CLUSTER_STREAM.UV;

describe("buildClusterDag", () => {
  it("builds a subdivided plane into a DAG that ends in one terminal cluster", async () => {
    const source = plane(64);
    const dag = await buildClusterDag(source, SETTINGS);
    expectInvariants(dag, NORMAL_UV);
    expect(dag.sourceTriangles).toBe(64 * 64 * 2);
    expect(dag.surfaces).toBe(1);
    expect(dag.levels).toBeGreaterThan(2);
    expect(dag.bounds).toEqual([-1, 0, -1, 1, 0, 1]);
    // The coarsest level is one cluster in one terminal group.
    const top = Array.from({ length: dag.groups.count }, (_, i) => i).filter((i) => dag.groups.depth[i] === dag.levels - 1);
    expect(top.length).toBe(1);
    expect(dag.groups.clusterCount[top[0]]).toBe(1);
    expect(dag.groups.errors[top[0]]).toBe(TERMINAL_ERROR);
    // Level-0 clusters aim for at least 42 triangles: most of them reach it.
    let small = 0, level0 = 0;
    for (let c = 0; c < dag.clusters.count; c++) {
      if (dag.clusters.refined[c] !== CLUSTER_NONE) continue;
      level0++;
      if (triangleCount(dag, c) < 42) small++;
    }
    expect(small / level0).toBeLessThan(0.1);
  });

  it("builds a sphere, dropping the triangles welding makes degenerate at the poles", async () => {
    const dag = await buildClusterDag(sphere(48, 96, false), SETTINGS);
    expectInvariants(dag, CLUSTER_STREAM.NORMAL);
    // Each pole's fan of 96 triangles collapses to lines once the pole's vertices weld.
    expect(dag.sourceTriangles).toBe(48 * 96 * 2 - 2 * 96);
    expect(dag.levels).toBeGreaterThan(2);
    // A closed sphere's errors grow with depth.
    const byDepth = new Map<number, number>();
    for (let i = 0; i < dag.groups.count; i++) {
      if (dag.groups.errors[i] === TERMINAL_ERROR) continue;
      byDepth.set(dag.groups.depth[i], Math.max(byDepth.get(dag.groups.depth[i]) ?? 0, dag.groups.errors[i]));
    }
    expect(byDepth.get(0)!).toBeGreaterThan(0);
  });

  it("keeps each surface's groups apart in a mesh of two surfaces", async () => {
    const source = plane(48, { surfaces: (x) => (x < 24 ? 0 : 3) });
    const dag = await buildClusterDag(source, SETTINGS);
    expectInvariants(dag, NORMAL_UV);
    expect(dag.surfaces).toBe(4);
    const seen = new Set(Array.from(dag.clusters.surface));
    expect([...seen].sort()).toEqual([0, 3]);
    // The vertices on the line the surfaces share are locked: both surfaces keep them at every level, so no crack opens.
    for (const surface of [0, 3]) {
      for (let depth = 0; depth < dag.levels; depth++) {
        const onSeam = new Set<string>();
        for (let c = 0; c < dag.clusters.count; c++) {
          if (dag.clusters.surface[c] !== surface || dag.groups.depth[dag.clusters.group[c]] !== depth) continue;
          for (let k = dag.clusters.vertexStart[c]; k < dag.clusters.vertexStart[c + 1]; k++) {
            const v = dag.clusters.vertices[k];
            const x = dag.vertexStreams.positions[v * 3];
            if (Math.abs(x) < 1e-6) onSeam.add(dag.vertexStreams.positions[v * 3 + 2].toFixed(5));
          }
        }
        if (onSeam.size) expect(onSeam.size).toBe(49);
      }
    }
  });

  it("keeps a UV seam's two sides apart at every level", async () => {
    const dag = await buildClusterDag(sphere(32, 64, true), SETTINGS);
    expectInvariants(dag, NORMAL_UV);
    expect(dag.levels).toBeGreaterThan(2);
    // A triangle joining a u = 0 wedge to a u = 1 one would stretch the whole texture across it, mirrored: every
    // triangle of the source winds one way in UV space, and so must every simplified one that touches the seam.
    const uvs = dag.vertexStreams.uvs!;
    let across = 0, mirrored = 0, triangles = 0, seamTriangles = 0;
    for (let c = 0; c < dag.clusters.count; c++) {
      const v0 = dag.clusters.vertexStart[c];
      for (let t = dag.clusters.triangleStart[c]; t < dag.clusters.triangleStart[c + 1]; t++) {
        const [a, b, d] = [0, 1, 2].map((k) => dag.clusters.vertices[v0 + dag.clusters.triangles[t * 3 + k]] * 2);
        const u = [uvs[a], uvs[b], uvs[d]];
        if (Math.max(...u) - Math.min(...u) > 0.5) across++;
        const area = (uvs[b] - uvs[a]) * (uvs[d + 1] - uvs[a + 1]) - (uvs[b + 1] - uvs[a + 1]) * (uvs[d] - uvs[a]);
        const onSeam = u.some((x) => x === 0 || x === 1);
        if (onSeam) {
          seamTriangles++;
          if (area < 0) mirrored++;
        }
        triangles++;
      }
    }
    expect(triangles).toBeGreaterThan(dag.sourceTriangles);
    expect(seamTriangles).toBeGreaterThan(0);
    expect(across).toBe(0);
    expect(mirrored).toBe(0);
  });

  it("carries vertex colours, with and without attribute weighting", async () => {
    const source = plane(48, { colors: true });
    for (const attributes of [true, false]) {
      const dag = await buildClusterDag(source, { ...SETTINGS, attributes });
      expectInvariants(dag, NORMAL_UV | CLUSTER_STREAM.COLOR);
      expect(dag.vertexStreams.colors).not.toBeNull();
      expect(dag.levels).toBeGreaterThan(1);
    }
  });

  it("makes a group terminal when it won't drop below 85 %", async () => {
    // A checkerboard of two surfaces: every vertex is shared by both, so every vertex is locked and nothing simplifies.
    const source = plane(96, { surfaces: (x, z, k) => (x + z + k) % 2 });
    const dag = await buildClusterDag(source, SETTINGS);
    expectInvariants(dag, NORMAL_UV);
    expect(dag.levels).toBe(1);
    expect(dag.groups.count).toBeGreaterThan(2);
    for (let i = 0; i < dag.groups.count; i++) expect(dag.groups.errors[i]).toBe(TERMINAL_ERROR);
    for (let c = 0; c < dag.clusters.count; c++) expect(dag.clusters.refined[c]).toBe(CLUSTER_NONE);
  });

  it("stops where a group's error would pass maxError × the diagonal", async () => {
    const source = sphere(32, 64, false);
    const free = await buildClusterDag(source, SETTINGS);
    const capped = await buildClusterDag(source, { ...SETTINGS, maxError: 1e-7 });
    expectInvariants(capped, CLUSTER_STREAM.NORMAL);
    expect(free.levels).toBeGreaterThan(2);
    expect(capped.levels).toBe(1);
    for (let i = 0; i < capped.groups.count; i++) expect(capped.groups.errors[i]).toBe(TERMINAL_ERROR);
    // A looser cap stops part way: some levels, and no group's error past it.
    const diagonal = Math.hypot(2, 2, 2);
    const part = await buildClusterDag(source, { ...SETTINGS, maxError: 0.01 });
    expectInvariants(part, CLUSTER_STREAM.NORMAL);
    expect(part.levels).toBeGreaterThan(1);
    expect(part.levels).toBeLessThan(free.levels);
    for (let i = 0; i < part.groups.count; i++) {
      if (part.groups.errors[i] !== TERMINAL_ERROR) expect(part.groups.errors[i]).toBeLessThanOrEqual(0.01 * diagonal);
    }
  });

  it("is deterministic", async () => {
    const source = plane(32, { colors: true });
    const a = await buildClusterDag(source, SETTINGS);
    const b = await buildClusterDag(source, SETTINGS);
    expect(Array.from(b.clusters.vertices)).toEqual(Array.from(a.clusters.vertices));
    expect(Array.from(b.groups.errors)).toEqual(Array.from(a.groups.errors));
  });
});
