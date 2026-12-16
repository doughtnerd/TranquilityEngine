import { describe, expect, it } from "vitest";
import type { VertexStreams } from "../lod/streams";
import { packClusterPages } from "./pages";
import {
  CLUSTER_NONE,
  CLUSTER_STREAM,
  CLUSTER_VERTEX,
  PAGE_TARGET_BYTES,
  TANGENT_SIGN_BIT,
  TERMINAL_ERROR,
  pageByteLength,
  type ClusterDag,
  type PackedClusterPages,
} from "./types";

/** A seeded PRNG (mulberry32), so every fixture is the same on every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface ClusterSpec {
  readonly verts: number;
  readonly tris: number;
  /** The index (in the spec list) of the finer group it was made from. */
  readonly refined?: number;
}
interface GroupSpec {
  readonly depth: number;
  readonly center: readonly [number, number, number];
  readonly clusters: readonly ClusterSpec[];
  readonly terminal?: boolean;
}

const ALL_STREAMS =
  CLUSTER_STREAM.NORMAL |
  CLUSTER_STREAM.TANGENT |
  CLUSTER_STREAM.UV |
  CLUSTER_STREAM.LIGHTMAP_UV |
  CLUSTER_STREAM.COLOR;

/** Random unit vector, sometimes an axis or a pole (the octahedron's corners and folds). */
function unit(r: () => number, i: number): [number, number, number] {
  const special: [number, number, number][] = [
    [0, 0, 1],
    [0, 0, -1],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0.5, -0.5, -Math.SQRT1_2],
  ];
  if (i % 11 < special.length && i % 3 === 0) return special[i % 11];
  for (;;) {
    const v: [number, number, number] = [r() * 2 - 1, r() * 2 - 1, r() * 2 - 1];
    const l = Math.hypot(...v);
    if (l > 0.1 && l <= 1) return [v[0] / l, v[1] / l, v[2] / l];
  }
}

/**
 * A DAG built by hand from `specs`: every cluster gets vertices of its own around its group's centre. Clusters are
 * stored in reverse group order, so the input's `firstCluster` doesn't run in group order.
 */
function makeDag(
  specs: readonly GroupSpec[],
  streams: number,
  seed = 1,
): ClusterDag {
  const r = rng(seed);
  const order = specs.map((_, i) => i).reverse();
  let clusterCount = 0;
  let vertexCount = 0;
  let triangleCount = 0;
  for (const g of specs)
    for (const c of g.clusters) {
      clusterCount++;
      vertexCount += c.verts;
      triangleCount += c.tris;
    }
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const tangents = new Float32Array(vertexCount * 4);
  const uvs = new Float32Array(vertexCount * 2);
  const uvs2 = new Float32Array(vertexCount * 2);
  const colors = new Float32Array(vertexCount * 4);
  for (let v = 0; v < vertexCount; v++) {
    normals.set(unit(r, v), v * 3);
    tangents.set(unit(r, v + 5), v * 4);
    tangents[v * 4 + 3] = r() < 0.5 ? -1 : 1;
    uvs[v * 2] = r() * 6 - 3;
    uvs[v * 2 + 1] = r() * 6 - 3;
    uvs2[v * 2] = v % 13 === 0 ? 1 : r();
    uvs2[v * 2 + 1] = v % 17 === 0 ? 0 : r();
    for (let k = 0; k < 4; k++) colors[v * 4 + k] = r();
  }

  const n = specs.length;
  const gBoxes = new Float32Array(n * 6);
  const gSpheres = new Float32Array(n * 4);
  const gErrors = new Float32Array(n);
  const gFirst = new Uint32Array(n);
  const gCount = new Uint8Array(n);
  const gDepth = new Uint8Array(n);
  const cBoxes = new Float32Array(clusterCount * 6);
  const cSpheres = new Float32Array(clusterCount * 4);
  const cErrors = new Float32Array(clusterCount);
  const cRefined = new Uint32Array(clusterCount);
  const cGroup = new Uint32Array(clusterCount);
  const cSurface = new Uint16Array(clusterCount);
  const vertexStart = new Uint32Array(clusterCount + 1);
  const vertices = new Uint32Array(vertexCount);
  const triangleStart = new Uint32Array(clusterCount + 1);
  const triangles = new Uint8Array(triangleCount * 3);

  // Group errors first: a cluster's error and sphere come from its refined group.
  for (let g = 0; g < n; g++) {
    const s = specs[g];
    gErrors[g] = s.terminal ? TERMINAL_ERROR : 0.01 * (s.depth + 1) + 0.001 * g;
    gDepth[g] = s.depth;
  }

  let c = 0;
  let v = 0;
  let t = 0;
  for (const g of order) {
    const s = specs[g];
    gFirst[g] = c;
    gCount[g] = s.clusters.length;
    const gb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const cs of s.clusters) {
      vertexStart[c] = v;
      triangleStart[c] = t;
      const box = [
        Infinity,
        Infinity,
        Infinity,
        -Infinity,
        -Infinity,
        -Infinity,
      ];
      for (let i = 0; i < cs.verts; i++, v++) {
        vertices[v] = v;
        for (let k = 0; k < 3; k++) {
          const p = s.center[k] + (r() * 2 - 1);
          positions[v * 3 + k] = p;
          box[k] = Math.min(box[k], Math.fround(p));
          box[k + 3] = Math.max(box[k + 3], Math.fround(p));
        }
      }
      for (let i = 0; i < cs.tris; i++, t++)
        for (let k = 0; k < 3; k++)
          triangles[t * 3 + k] = Math.floor(r() * cs.verts);
      cBoxes.set(box, c * 6);
      for (let k = 0; k < 3; k++) {
        gb[k] = Math.min(gb[k], box[k]);
        gb[k + 3] = Math.max(gb[k + 3], box[k + 3]);
      }
      const ownSphere = [
        (box[0] + box[3]) / 2,
        (box[1] + box[4]) / 2,
        (box[2] + box[5]) / 2,
        1.8,
      ];
      cRefined[c] = cs.refined === undefined ? CLUSTER_NONE : cs.refined;
      cErrors[c] = cs.refined === undefined ? 0 : gErrors[cs.refined];
      cSpheres.set(ownSphere, c * 4);
      cGroup[c] = g;
      cSurface[c] = g % 3;
      c++;
    }
    gBoxes.set(gb, g * 6);
    gSpheres.set([s.center[0], s.center[1], s.center[2], 2 + s.depth], g * 4);
  }
  vertexStart[clusterCount] = v;
  triangleStart[clusterCount] = t;
  // A refined cluster's own sphere is its refined group's.
  for (let i = 0; i < clusterCount; i++)
    if (cRefined[i] !== CLUSTER_NONE)
      cSpheres.set(
        gSpheres.subarray(cRefined[i] * 4, cRefined[i] * 4 + 4),
        i * 4,
      );

  const vertexStreams: VertexStreams = {
    positions,
    normals: streams & CLUSTER_STREAM.NORMAL ? normals : null,
    uvs: streams & CLUSTER_STREAM.UV ? uvs : null,
    uvs2: streams & CLUSTER_STREAM.LIGHTMAP_UV ? uvs2 : null,
    colors: streams & CLUSTER_STREAM.COLOR ? colors : null,
    tangents: streams & CLUSTER_STREAM.TANGENT ? tangents : null,
    joints: null,
    weights: null,
    influences: 0,
    morphs: [],
  };
  let levels = 1;
  for (const s of specs) levels = Math.max(levels, s.depth + 1);
  return {
    bounds: [-1000, -1000, -1000, 1000, 1000, 1000],
    surfaces: 3,
    levels,
    sourceTriangles: triangleCount,
    streams,
    vertexStreams,
    clusters: {
      count: clusterCount,
      boxes: cBoxes,
      spheres: cSpheres,
      errors: cErrors,
      refined: cRefined,
      group: cGroup,
      surface: cSurface,
      vertexStart,
      vertices,
      triangleStart,
      triangles,
    },
    groups: {
      count: n,
      boxes: gBoxes,
      spheres: gSpheres,
      errors: gErrors,
      firstCluster: gFirst,
      clusterCount: gCount,
      depth: gDepth,
    },
  };
}

const boxKey = (boxes: Float32Array, i: number) =>
  Array.from(boxes.subarray(i * 6, i * 6 + 6)).join(",");

/** Each output cluster's and group's index in the input, matched by their (unique, random) boxes. */
function identify(
  dag: ClusterDag,
  out: PackedClusterPages,
): { cluster: number[]; group: number[] } {
  const cIn = new Map<string, number>();
  for (let i = 0; i < dag.clusters.count; i++)
    cIn.set(boxKey(dag.clusters.boxes, i), i);
  const gIn = new Map<string, number>();
  for (let i = 0; i < dag.groups.count; i++)
    gIn.set(boxKey(dag.groups.boxes, i), i);
  const cluster: number[] = [];
  for (let i = 0; i < out.clusters.count; i++)
    cluster.push(cIn.get(boxKey(out.clusters.boxes, i)) ?? -1);
  const group: number[] = [];
  for (let i = 0; i < out.groups.count; i++)
    group.push(gIn.get(boxKey(out.groups.boxes, i)) ?? -1);
  return { cluster, group };
}

// What the GPU does with a page's words (WGSL `unpack2x16snorm`, `unpack2x16unorm`, `unpack4x8unorm`).
const snorm16 = (bits: number) => Math.max(((bits << 16) >> 16) / 32767, -1);
const unorm16 = (bits: number) => (bits & 0xffff) / 65535;
function octDecode(x: number, y: number): [number, number, number] {
  let z = 1 - Math.abs(x) - Math.abs(y);
  const t = Math.max(-z, 0);
  x += x >= 0 ? -t : t;
  y += y >= 0 ? -t : t;
  const l = Math.hypot(x, y, z);
  z /= l;
  return [x / l, y / l, z];
}
/** The exact (unquantised) octahedral coordinates of a unit vector, the reference the encoding is checked against. */
function octExact(n: readonly number[]): [number, number] {
  const s = Math.abs(n[0]) + Math.abs(n[1]) + Math.abs(n[2]);
  const x = n[0] / s;
  const y = n[1] / s;
  if (n[2] >= 0) return [x, y];
  const sx = x >= 0 ? 1 : -1;
  const sy = y >= 0 ? 1 : -1;
  return [(1 - Math.abs(y)) * sx, (1 - Math.abs(x)) * sy];
}

const STEP = 1 / 32767;

/** Every invariant of the packed result checked against the DAG it came from. */
function checkPacked(dag: ClusterDag, out: PackedClusterPages): void {
  const { clusters, groups, pages, pageBytes } = out;
  const colors = (dag.streams & CLUSTER_STREAM.COLOR) !== 0;
  expect(clusters.count).toBe(dag.clusters.count);
  expect(groups.count).toBe(dag.groups.count);
  expect(pages.count).toBeGreaterThanOrEqual(1);

  // A permutation of the input's clusters and groups.
  const id = identify(dag, out);
  expect(new Set(id.cluster).size).toBe(clusters.count);
  expect(id.cluster).not.toContain(-1);
  expect(new Set(id.group).size).toBe(groups.count);
  expect(id.group).not.toContain(-1);
  const newGroup = new Map<number, number>();
  id.group.forEach((old, g) => newGroup.set(old, g));

  // Groups: contiguous clusters, fields carried over, indices remapped.
  let next = 0;
  for (let g = 0; g < groups.count; g++) {
    const old = id.group[g];
    expect(groups.firstCluster[g]).toBe(next);
    expect(groups.clusterCount[g]).toBe(dag.groups.clusterCount[old]);
    expect(groups.depth[g]).toBe(dag.groups.depth[old]);
    expect(groups.errors[g]).toBe(dag.groups.errors[old]);
    expect(Array.from(groups.spheres.subarray(g * 4, g * 4 + 4))).toEqual(
      Array.from(dag.groups.spheres.subarray(old * 4, old * 4 + 4)),
    );
    for (let c = next; c < next + groups.clusterCount[g]; c++) {
      expect(clusters.group[c]).toBe(g);
      expect(dag.clusters.group[id.cluster[c]]).toBe(old);
    }
    next += groups.clusterCount[g];
  }
  expect(next).toBe(clusters.count);

  // Clusters: fields carried over, `refined` remapped.
  for (let c = 0; c < clusters.count; c++) {
    const old = id.cluster[c];
    expect(clusters.errors[c]).toBe(dag.clusters.errors[old]);
    expect(clusters.surface[c]).toBe(dag.clusters.surface[old]);
    expect(Array.from(clusters.spheres.subarray(c * 4, c * 4 + 4))).toEqual(
      Array.from(dag.clusters.spheres.subarray(old * 4, old * 4 + 4)),
    );
    const refined = dag.clusters.refined[old];
    expect(clusters.refined[c]).toBe(
      refined === CLUSTER_NONE ? CLUSTER_NONE : newGroup.get(refined),
    );
    expect(clusters.vertexCount[c]).toBe(
      dag.clusters.vertexStart[old + 1] - dag.clusters.vertexStart[old],
    );
    expect(clusters.triangleCount[c]).toBe(
      dag.clusters.triangleStart[old + 1] - dag.clusters.triangleStart[old],
    );
  }

  // Pages: contiguous groups of one level, byte ranges back to back and 4-aligned.
  let group = 0;
  let offset = 0;
  for (let p = 0; p < pages.count; p++) {
    expect(pages.firstGroup[p]).toBe(group);
    expect(pages.groupCount[p]).toBeGreaterThanOrEqual(1);
    expect(pages.byteOffset[p]).toBe(offset);
    expect(pages.byteOffset[p] % 4).toBe(0);
    expect(pages.byteLength[p]).toBe(
      pageByteLength(pages.vertices[p], pages.triangles[p], colors),
    );
    expect(pages.byteLength[p] % 4).toBe(0);
    let vertices = 0;
    let triangles = 0;
    for (let g = group; g < group + pages.groupCount[p]; g++) {
      expect(groups.page[g]).toBe(p);
      expect(groups.depth[g]).toBe(pages.level[p]);
      for (
        let c = groups.firstCluster[g];
        c < groups.firstCluster[g] + groups.clusterCount[g];
        c++
      ) {
        expect(clusters.vertexOffset[c]).toBe(vertices);
        expect(clusters.indexOffset[c]).toBe(triangles * 3);
        vertices += clusters.vertexCount[c];
        triangles += clusters.triangleCount[c];
      }
    }
    expect(pages.vertices[p]).toBe(vertices);
    expect(pages.triangles[p]).toBe(triangles);
    // The index padding is zeros.
    const indexEnd =
      pages.byteOffset[p] +
      vertices * (CLUSTER_VERTEX.BYTES + (colors ? 4 : 0)) +
      triangles * 3;
    for (let b = indexEnd; b < pages.byteOffset[p] + pages.byteLength[p]; b++)
      expect(pageBytes[b]).toBe(0);
    group += pages.groupCount[p];
    offset += pages.byteLength[p];
  }
  expect(group).toBe(groups.count);
  expect(pageBytes.byteLength).toBe(offset);

  // Dependencies: exactly the pages of the coarser groups made from this page's groups, sorted, without repeats.
  const expected: Set<number>[] = Array.from(
    { length: pages.count },
    () => new Set(),
  );
  for (let c = 0; c < clusters.count; c++)
    if (clusters.refined[c] !== CLUSTER_NONE)
      expected[groups.page[clusters.refined[c]]].add(
        groups.page[clusters.group[c]],
      );
  expect(pages.dependencyStart[0]).toBe(0);
  expect(pages.dependencyStart[pages.count]).toBe(pages.dependencies.length);
  for (let p = 0; p < pages.count; p++) {
    const deps = Array.from(
      pages.dependencies.subarray(
        pages.dependencyStart[p],
        pages.dependencyStart[p + 1],
      ),
    );
    expect(deps).toEqual([...expected[p]].sort((a, b) => a - b));
  }
}

/** Decodes every cluster's vertices and triangles from the page bytes and checks them against the DAG's streams. */
function checkGeometry(dag: ClusterDag, out: PackedClusterPages): void {
  const { clusters, groups, pages, pageBytes } = out;
  const s = dag.vertexStreams;
  const colors = (dag.streams & CLUSTER_STREAM.COLOR) !== 0;
  const view = new DataView(
    pageBytes.buffer,
    pageBytes.byteOffset,
    pageBytes.byteLength,
  );
  const id = identify(dag, out);
  // Collected rather than asserted one by one: a fixture has tens of thousands of values.
  const bad: string[] = [];
  let where = "";
  const check = (ok: boolean, what: string) => {
    if (!ok && bad.length < 20) bad.push(`${where}: ${what}`);
  };
  for (let c = 0; c < clusters.count; c++) {
    const old = id.cluster[c];
    const p = groups.page[clusters.group[c]];
    const base = pages.byteOffset[p];
    const indexBase =
      base + pages.vertices[p] * (CLUSTER_VERTEX.BYTES + (colors ? 4 : 0));
    const t0 = dag.clusters.triangleStart[old];
    where = `cluster ${c}`;
    for (let i = 0; i < clusters.triangleCount[c] * 3; i++)
      check(
        pageBytes[indexBase + clusters.indexOffset[c] + i] ===
          dag.clusters.triangles[t0 * 3 + i],
        `index ${i}`,
      );
    for (let i = 0; i < clusters.vertexCount[c]; i++) {
      where = `cluster ${c} vertex ${i}`;
      const src = dag.clusters.vertices[dag.clusters.vertexStart[old] + i];
      const vtx = clusters.vertexOffset[c] + i;
      const at = base + vtx * CLUSTER_VERTEX.BYTES;
      const word = (w: number) => view.getUint32(at + w * 4, true);
      for (let k = 0; k < 3; k++)
        check(
          view.getFloat32(at + (CLUSTER_VERTEX.POSITION + k) * 4, true) ===
            s.positions[src * 3 + k],
          `position ${k}`,
        );
      if (s.uvs) {
        check(
          view.getFloat32(at + CLUSTER_VERTEX.UV * 4, true) === s.uvs[src * 2],
          "u",
        );
        check(
          view.getFloat32(at + (CLUSTER_VERTEX.UV + 1) * 4, true) ===
            s.uvs[src * 2 + 1],
          "v",
        );
      } else {
        check(word(CLUSTER_VERTEX.UV) === 0, "no u");
        check(word(CLUSTER_VERTEX.UV + 1) === 0, "no v");
      }
      if (s.normals) {
        const w = word(CLUSTER_VERTEX.NORMAL);
        const n = Array.from(s.normals.subarray(src * 3, src * 3 + 3));
        const [ex, ey] = octExact(n);
        check(Math.abs(snorm16(w & 0xffff) - ex) <= STEP, "octahedral x");
        check(Math.abs(snorm16(w >>> 16) - ey) <= STEP, "octahedral y");
        const d = octDecode(snorm16(w & 0xffff), snorm16(w >>> 16));
        for (let k = 0; k < 3; k++)
          check(Math.abs(d[k] - n[k]) <= 4 * STEP, `normal ${k}`);
      } else check(word(CLUSTER_VERTEX.NORMAL) === 0, "no normal");
      if (s.tangents) {
        const w = word(CLUSTER_VERTEX.TANGENT);
        const tg = Array.from(s.tangents.subarray(src * 4, src * 4 + 3));
        const [ex, ey] = octExact(tg);
        check(Math.abs(snorm16(w & 0xffff) - ex) <= STEP, "octahedral x");
        check(Math.abs(snorm16(w >>> 16) - ey) <= STEP, "octahedral y");
        const d = octDecode(snorm16(w & 0xffff), snorm16(w >>> 16));
        for (let k = 0; k < 3; k++)
          check(Math.abs(d[k] - tg[k]) <= 4 * STEP, `tangent ${k}`);
        check(
          ((w & TANGENT_SIGN_BIT) !== 0) === s.tangents[src * 4 + 3] < 0,
          "bitangent sign",
        );
      } else check(word(CLUSTER_VERTEX.TANGENT) === 0, "no tangent");
      if (s.uvs2) {
        const w = word(CLUSTER_VERTEX.LIGHTMAP_UV);
        check(
          Math.abs(unorm16(w) - s.uvs2[src * 2]) <= 0.5 / 65535 + 1e-9,
          "lightmap u",
        );
        check(
          Math.abs(unorm16(w >>> 16) - s.uvs2[src * 2 + 1]) <=
            0.5 / 65535 + 1e-9,
          "lightmap v",
        );
      } else check(word(CLUSTER_VERTEX.LIGHTMAP_UV) === 0, "no lightmap UV");
      if (colors && s.colors) {
        const w = view.getUint32(
          base + pages.vertices[p] * CLUSTER_VERTEX.BYTES + vtx * 4,
          true,
        );
        for (let k = 0; k < 4; k++)
          check(
            Math.abs(((w >>> (8 * k)) & 0xff) / 255 - s.colors[src * 4 + k]) <=
              0.5 / 255 + 1e-9,
            `colour ${k}`,
          );
      }
    }
  }
  expect(bad).toEqual([]);
}

/** A two-level DAG: 6 level-0 groups and 2 level-1 groups made from them, and a terminal level-2 group. */
function smallSpecs(): GroupSpec[] {
  const c = (verts: number, tris: number, refined?: number): ClusterSpec => ({
    verts,
    tris,
    refined,
  });
  return [
    {
      depth: 1,
      center: [0, 0, 0],
      clusters: [c(40, 30, 2), c(33, 20, 3), c(20, 11, 4)],
    },
    {
      depth: 2,
      center: [0, 0, 0],
      clusters: [c(60, 50, 0), c(10, 5, 7)],
      terminal: true,
    },
    { depth: 0, center: [-5, 0, 0], clusters: [c(30, 40), c(255, 128)] },
    { depth: 0, center: [-4, 1, 0], clusters: [c(12, 10)] },
    { depth: 0, center: [-3, 0, 2], clusters: [c(3, 1), c(7, 5), c(9, 9)] },
    { depth: 0, center: [5, 0, 0], clusters: [c(64, 64)] },
    { depth: 0, center: [6, 2, 0], clusters: [c(17, 13), c(18, 14)] },
    { depth: 1, center: [5, 1, 0], clusters: [c(40, 30, 5), c(41, 31, 6)] },
  ];
}

describe("packClusterPages", () => {
  it("reorders groups and clusters, remaps indices and encodes every stream", () => {
    const dag = makeDag(smallSpecs(), ALL_STREAMS);
    const out = packClusterPages(dag);
    checkPacked(dag, out);
    checkGeometry(dag, out);
    // Three levels: at least one page each, and pages of a level never hold another level's groups.
    expect(new Set(out.pages.level).size).toBe(3);
  });

  it("leaves absent streams zero and carries no colours without COLOR", () => {
    for (const streams of [
      0,
      CLUSTER_STREAM.NORMAL | CLUSTER_STREAM.UV,
      CLUSTER_STREAM.TANGENT | CLUSTER_STREAM.LIGHTMAP_UV,
      ALL_STREAMS & ~CLUSTER_STREAM.COLOR,
    ]) {
      const dag = makeDag(smallSpecs(), streams, 7);
      const out = packClusterPages(dag);
      checkPacked(dag, out);
      checkGeometry(dag, out);
      let vertices = 0;
      let triangles = 0;
      for (let p = 0; p < out.pages.count; p++) {
        vertices += out.pages.vertices[p];
        expect(out.pages.byteLength[p]).toBe(
          pageByteLength(out.pages.vertices[p], out.pages.triangles[p], false),
        );
        triangles += out.pages.triangles[p];
      }
      expect(vertices).toBe(dag.vertexStreams.positions.length / 3);
      expect(triangles).toBe(dag.sourceTriangles);
    }
  });

  it("encodes octahedral normals and tangents within one snorm16 step, with the bitangent sign", () => {
    const specs: GroupSpec[] = [];
    for (let g = 0; g < 8; g++)
      specs.push({
        depth: 0,
        center: [g * 3, 0, 0],
        clusters: Array.from({ length: 4 }, () => ({ verts: 255, tris: 4 })),
      });
    const dag = makeDag(specs, ALL_STREAMS, 99);
    const out = packClusterPages(dag);
    checkGeometry(dag, out);
  });

  it("keeps every page under the target unless it holds one group, and packs small groups together", () => {
    for (const colorStreams of [
      ALL_STREAMS,
      ALL_STREAMS & ~CLUSTER_STREAM.COLOR,
    ]) {
      const full = (): ClusterSpec => ({ verts: 255, tris: 128 });
      const specs: GroupSpec[] = [];
      // 12 groups of about 34 KB: three or so to a page.
      for (let g = 0; g < 12; g++)
        specs.push({
          depth: 0,
          center: [g, g % 3, 0],
          clusters: [full(), full(), full(), full()],
        });
      // One group past the target on its own.
      specs.push({
        depth: 0,
        center: [3, 3, 3],
        clusters: Array.from({ length: 20 }, full),
      });
      // A coarser level of the same kind.
      for (let g = 0; g < 6; g++)
        specs.push({
          depth: 1,
          center: [g, 0, 1],
          clusters: [
            full(),
            full(),
            { ...full(), refined: 2 * g },
            { ...full(), refined: 2 * g + 1 },
          ],
        });
      const dag = makeDag(specs, colorStreams, 3);
      const out = packClusterPages(dag);
      checkPacked(dag, out);
      let huge = 0;
      for (let p = 0; p < out.pages.count; p++) {
        if (out.pages.groupCount[p] > 1)
          expect(out.pages.byteLength[p]).toBeLessThanOrEqual(
            PAGE_TARGET_BYTES,
          );
        if (out.pages.byteLength[p] > PAGE_TARGET_BYTES) {
          expect(out.pages.groupCount[p]).toBe(1);
          huge++;
        }
      }
      expect(huge).toBe(1);
      expect(out.pages.count).toBeLessThan(out.groups.count / 2);
    }
  });

  it("keeps groups that are near each other in the same pages", () => {
    // Two clumps of one level, far apart, their groups interleaved in the input.
    const specs: GroupSpec[] = [];
    for (let g = 0; g < 24; g++) {
      const far = g % 2 === 1;
      specs.push({
        depth: 0,
        center: [far ? 500 + (g % 5) : g % 5, (g * 7) % 3, far ? 300 : 0],
        clusters: [
          { verts: 255, tris: 128 },
          { verts: 255, tris: 128 },
        ],
      });
    }
    const dag = makeDag(specs, ALL_STREAMS, 5);
    const out = packClusterPages(dag);
    checkPacked(dag, out);
    let mixed = 0;
    for (let p = 0; p < out.pages.count; p++) {
      const sides = new Set<boolean>();
      for (
        let g = out.pages.firstGroup[p];
        g < out.pages.firstGroup[p] + out.pages.groupCount[p];
        g++
      )
        sides.add(out.groups.spheres[g * 4] > 250);
      if (sides.size > 1) mixed++;
    }
    expect(mixed).toBeLessThanOrEqual(1);
    expect(out.pages.count).toBeGreaterThan(2);
  });

  it("packs a DAG of one cluster into one page", () => {
    const dag = makeDag(
      [
        {
          depth: 0,
          center: [0, 0, 0],
          clusters: [{ verts: 3, tris: 1 }],
          terminal: true,
        },
      ],
      ALL_STREAMS,
      11,
    );
    const out = packClusterPages(dag);
    checkPacked(dag, out);
    checkGeometry(dag, out);
    expect(out.pages.count).toBe(1);
    expect(out.pages.byteLength[0]).toBe(3 * 36 + 4);
    expect(out.pages.dependencyStart[1]).toBe(0);
  });
});
