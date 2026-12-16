/**
 * The page split of a cluster DAG (ADR 0781 §2): groups of one DAG level that are near each other go into pages of up to
 * `PAGE_TARGET_BYTES`, each page's geometry encoded as `pageByteLength` lays it out (32-byte vertex records, optional
 * colours, byte indices). Pure. Internal: not public API.
 *
 * The result reorders the DAG's groups so each page's groups are contiguous, and its clusters so each group's are, and
 * remaps every index that points at them (`refined`, `group`, `firstCluster`). It fills each page's dependencies (the
 * pages of the coarser groups made from its groups).
 *
 * How: groups are sorted by level, then by the Morton code of their sphere centres within the level's extent, and packed
 * greedily in that order, a new page starting at a level change or where the next group would pass the target (a group
 * larger than the target alone gets a page of its own). Pages as Nanite's (Karis et al., "Nanite: A Deep Dive",
 * SIGGRAPH 2021: whole groups of one level per page, pages depending on their parents'). Normals and tangents are
 * octahedral (Cigolle et al. 2014, "A Survey of Efficient Representations for Independent Unit Vectors", listing 1).
 */
import {
  CLUSTER_NONE,
  CLUSTER_STREAM,
  CLUSTER_VERTEX,
  PAGE_TARGET_BYTES,
  pageByteLength,
  type ClusterDag,
  type ClusterGroups,
  type PackedClusterPages,
} from "./types";

/** `dag`'s clusters and groups in page order, with their geometry encoded into pages. */
export function packClusterPages(dag: ClusterDag): PackedClusterPages {
  const dc = dag.clusters;
  const dg = dag.groups;
  const colors = (dag.streams & CLUSTER_STREAM.COLOR) !== 0;

  // Groups in page order (new → old), and each one's vertex and triangle totals.
  const order = groupOrder(dg);
  const groupVertices = new Uint32Array(dg.count);
  const groupTriangles = new Uint32Array(dg.count);
  for (let g = 0; g < dg.count; g++)
    for (
      let c = dg.firstCluster[g], end = c + dg.clusterCount[g];
      c < end;
      c++
    ) {
      groupVertices[g] += dc.vertexStart[c + 1] - dc.vertexStart[c];
      groupTriangles[g] += dc.triangleStart[c + 1] - dc.triangleStart[c];
    }

  // Greedy split: a page closes at a level change or where the next group would pass the target.
  const firstGroups: number[] = [];
  const pageVertices: number[] = [];
  const pageTriangles: number[] = [];
  for (let i = 0; i < dg.count; i++) {
    const g = order[i];
    const p = firstGroups.length - 1;
    const fits =
      p >= 0 &&
      dg.depth[order[firstGroups[p]]] === dg.depth[g] &&
      pageByteLength(
        pageVertices[p] + groupVertices[g],
        pageTriangles[p] + groupTriangles[g],
        colors,
      ) <= PAGE_TARGET_BYTES;
    if (fits) {
      pageVertices[p] += groupVertices[g];
      pageTriangles[p] += groupTriangles[g];
    } else {
      firstGroups.push(i);
      pageVertices.push(groupVertices[g]);
      pageTriangles.push(groupTriangles[g]);
    }
  }
  const pageCount = firstGroups.length;

  // The page table.
  const byteOffset = new Uint32Array(pageCount);
  const byteLength = new Uint32Array(pageCount);
  const vertices = new Uint32Array(pageVertices);
  const triangles = new Uint32Array(pageTriangles);
  const firstGroup = new Uint32Array(firstGroups);
  const groupCount = new Uint32Array(pageCount);
  const level = new Uint8Array(pageCount);
  let total = 0;
  for (let p = 0; p < pageCount; p++) {
    byteOffset[p] = total;
    byteLength[p] = pageByteLength(vertices[p], triangles[p], colors);
    total += byteLength[p];
    groupCount[p] =
      (p + 1 < pageCount ? firstGroups[p + 1] : dg.count) - firstGroups[p];
    level[p] = dg.depth[order[firstGroups[p]]];
  }

  // Groups and clusters in the new order.
  const newGroup = new Uint32Array(dg.count);
  for (let i = 0; i < dg.count; i++) newGroup[order[i]] = i;
  const gBoxes = new Float32Array(dg.count * 6);
  const gSpheres = new Float32Array(dg.count * 4);
  const gErrors = new Float32Array(dg.count);
  const gFirst = new Uint32Array(dg.count);
  const gCount = new Uint8Array(dg.count);
  const gDepth = new Uint8Array(dg.count);
  const gPage = new Uint32Array(dg.count);
  const n = dc.count;
  const cBoxes = new Float32Array(n * 6);
  const cSpheres = new Float32Array(n * 4);
  const cErrors = new Float32Array(n);
  const cRefined = new Uint32Array(n);
  const cGroup = new Uint32Array(n);
  const cSurface = new Uint16Array(n);
  const cVertexOffset = new Uint32Array(n);
  const cVertexCount = new Uint8Array(n);
  const cIndexOffset = new Uint32Array(n);
  const cTriangleCount = new Uint8Array(n);
  const oldCluster = new Uint32Array(n);

  let c = 0;
  for (let p = 0; p < pageCount; p++) {
    let vertex = 0;
    let index = 0;
    for (let i = firstGroup[p], end = i + groupCount[p]; i < end; i++) {
      const g = order[i];
      gBoxes.set(dg.boxes.subarray(g * 6, g * 6 + 6), i * 6);
      gSpheres.set(dg.spheres.subarray(g * 4, g * 4 + 4), i * 4);
      gErrors[i] = dg.errors[g];
      gFirst[i] = c;
      gCount[i] = dg.clusterCount[g];
      gDepth[i] = dg.depth[g];
      gPage[i] = p;
      for (
        let o = dg.firstCluster[g], oEnd = o + dg.clusterCount[g];
        o < oEnd;
        o++, c++
      ) {
        oldCluster[c] = o;
        cBoxes.set(dc.boxes.subarray(o * 6, o * 6 + 6), c * 6);
        cSpheres.set(dc.spheres.subarray(o * 4, o * 4 + 4), c * 4);
        cErrors[c] = dc.errors[o];
        cRefined[c] =
          dc.refined[o] === CLUSTER_NONE
            ? CLUSTER_NONE
            : newGroup[dc.refined[o]];
        cGroup[c] = i;
        cSurface[c] = dc.surface[o];
        const vc = dc.vertexStart[o + 1] - dc.vertexStart[o];
        const tc = dc.triangleStart[o + 1] - dc.triangleStart[o];
        cVertexOffset[c] = vertex;
        cVertexCount[c] = vc;
        cIndexOffset[c] = index;
        cTriangleCount[c] = tc;
        vertex += vc;
        index += tc * 3;
      }
    }
  }

  // Each page's geometry.
  const pageBytes = new Uint8Array(total);
  const view = new DataView(pageBytes.buffer);
  const s = dag.vertexStreams;
  const normals = dag.streams & CLUSTER_STREAM.NORMAL ? s.normals : null;
  const tangents = dag.streams & CLUSTER_STREAM.TANGENT ? s.tangents : null;
  const uvs = dag.streams & CLUSTER_STREAM.UV ? s.uvs : null;
  const uvs2 = dag.streams & CLUSTER_STREAM.LIGHTMAP_UV ? s.uvs2 : null;
  const rgba = colors ? s.colors : null;
  for (let p = 0; p < pageCount; p++) {
    const base = byteOffset[p];
    const colorBase = base + vertices[p] * CLUSTER_VERTEX.BYTES;
    const indexBase = colorBase + (colors ? vertices[p] * 4 : 0);
    const first = gFirst[firstGroup[p]];
    const last = firstGroup[p] + groupCount[p] - 1;
    const end = gFirst[last] + gCount[last];
    for (let k = first; k < end; k++) {
      const o = oldCluster[k];
      for (let i = 0; i < cVertexCount[k]; i++) {
        const v = dc.vertices[dc.vertexStart[o] + i];
        const vertex = cVertexOffset[k] + i;
        const at = base + vertex * CLUSTER_VERTEX.BYTES;
        for (let a = 0; a < 3; a++)
          view.setFloat32(
            at + (CLUSTER_VERTEX.POSITION + a) * 4,
            s.positions[v * 3 + a],
            true,
          );
        if (normals)
          view.setUint32(
            at + CLUSTER_VERTEX.NORMAL * 4,
            octahedral(
              normals[v * 3],
              normals[v * 3 + 1],
              normals[v * 3 + 2],
              -1,
            ),
            true,
          );
        if (uvs) {
          view.setFloat32(at + CLUSTER_VERTEX.UV * 4, uvs[v * 2], true);
          view.setFloat32(
            at + (CLUSTER_VERTEX.UV + 1) * 4,
            uvs[v * 2 + 1],
            true,
          );
        }
        if (tangents) {
          // The bitangent sign is the y half's lowest bit (`TANGENT_SIGN_BIT`): the encoding rounds y to that parity.
          const sign = tangents[v * 4 + 3] < 0 ? 1 : 0;
          view.setUint32(
            at + CLUSTER_VERTEX.TANGENT * 4,
            octahedral(
              tangents[v * 4],
              tangents[v * 4 + 1],
              tangents[v * 4 + 2],
              sign,
            ),
            true,
          );
        }
        if (uvs2)
          view.setUint32(
            at + CLUSTER_VERTEX.LIGHTMAP_UV * 4,
            (unorm(uvs2[v * 2], 65535) |
              (unorm(uvs2[v * 2 + 1], 65535) << 16)) >>>
              0,
            true,
          );
        if (rgba) {
          const word =
            unorm(rgba[v * 4], 255) |
            (unorm(rgba[v * 4 + 1], 255) << 8) |
            (unorm(rgba[v * 4 + 2], 255) << 16) |
            (unorm(rgba[v * 4 + 3], 255) << 24);
          view.setUint32(colorBase + vertex * 4, word >>> 0, true);
        }
      }
      const t = dc.triangleStart[o] * 3;
      pageBytes.set(
        dc.triangles.subarray(t, t + cTriangleCount[k] * 3),
        indexBase + cIndexOffset[k],
      );
    }
  }

  // Dependencies: a coarser cluster's page is needed by the page of the group it was simplified from.
  const needs: Set<number>[] = Array.from(
    { length: pageCount },
    () => new Set<number>(),
  );
  for (let k = 0; k < n; k++)
    if (cRefined[k] !== CLUSTER_NONE)
      needs[gPage[cRefined[k]]].add(gPage[cGroup[k]]);
  const dependencyStart = new Uint32Array(pageCount + 1);
  const list: number[] = [];
  for (let p = 0; p < pageCount; p++) {
    dependencyStart[p] = list.length;
    list.push(...[...needs[p]].sort((a, b) => a - b));
  }
  dependencyStart[pageCount] = list.length;

  return {
    clusters: {
      count: n,
      boxes: cBoxes,
      spheres: cSpheres,
      errors: cErrors,
      refined: cRefined,
      group: cGroup,
      surface: cSurface,
      vertexOffset: cVertexOffset,
      vertexCount: cVertexCount,
      indexOffset: cIndexOffset,
      triangleCount: cTriangleCount,
    },
    groups: {
      count: dg.count,
      boxes: gBoxes,
      spheres: gSpheres,
      errors: gErrors,
      firstCluster: gFirst,
      clusterCount: gCount,
      depth: gDepth,
      page: gPage,
    },
    pages: {
      count: pageCount,
      byteOffset,
      byteLength,
      vertices,
      triangles,
      firstGroup,
      groupCount,
      level,
      dependencyStart,
      dependencies: new Uint32Array(list),
    },
    pageBytes,
  };
}

/** The groups in page order (new index → old): by level, then by the Morton code of their sphere centres in the level's extent. */
function groupOrder(groups: ClusterGroups): Uint32Array {
  const n = groups.count;
  let levels = 0;
  for (let g = 0; g < n; g++) levels = Math.max(levels, groups.depth[g] + 1);
  const lo = new Float64Array(levels * 3).fill(Infinity);
  const hi = new Float64Array(levels * 3).fill(-Infinity);
  for (let g = 0; g < n; g++)
    for (let a = 0; a < 3; a++) {
      const x = groups.spheres[g * 4 + a];
      const l = groups.depth[g] * 3 + a;
      if (x < lo[l]) lo[l] = x;
      if (x > hi[l]) hi[l] = x;
    }
  const codes = new Uint32Array(n);
  for (let g = 0; g < n; g++) {
    let code = 0;
    for (let a = 0; a < 3; a++) {
      const l = groups.depth[g] * 3 + a;
      const extent = hi[l] - lo[l];
      const q =
        extent > 0
          ? Math.min(
              1023,
              Math.floor(((groups.spheres[g * 4 + a] - lo[l]) / extent) * 1024),
            )
          : 0;
      code |= spread10(q) << a;
    }
    codes[g] = code >>> 0;
  }
  const order = Array.from({ length: n }, (_, g) => g);
  order.sort(
    (a, b) => groups.depth[a] - groups.depth[b] || codes[a] - codes[b] || a - b,
  );
  return new Uint32Array(order);
}

/** `x`'s 10 bits spread to every third bit (bit i to bit 3i), for a 30-bit Morton code. */
function spread10(x: number): number {
  x &= 0x3ff;
  x = (x | (x << 16)) & 0x030000ff;
  x = (x | (x << 8)) & 0x0300f00f;
  x = (x | (x << 4)) & 0x030c30c3;
  x = (x | (x << 2)) & 0x09249249;
  return x;
}

/** `x` clamped to 0–1 as an unsigned integer of `max` steps. */
const unorm = (x: number, max: number): number =>
  Math.round(Math.min(Math.max(x, 0), 1) * max) | 0;

/**
 * A unit vector, octahedral, as two snorm16 halves (x low, y high). `parity` 0 or 1 forces the y half's lowest bit to it
 * (the tangent's sign bit), choosing the nearest value with that bit, so the error stays within one snorm16 step;
 * −1 rounds y to nearest. A zero vector is 0.
 */
function octahedral(x: number, y: number, z: number, parity: number): number {
  const sum = Math.abs(x) + Math.abs(y) + Math.abs(z);
  if (!(sum > 0)) return 0;
  let u = x / sum;
  let v = y / sum;
  if (z < 0) {
    const fu = (1 - Math.abs(v)) * (u >= 0 ? 1 : -1);
    const fv = (1 - Math.abs(u)) * (v >= 0 ? 1 : -1);
    u = fu;
    v = fv;
  }
  const qu = Math.round(Math.min(Math.max(u, -1), 1) * 32767);
  const f = Math.min(Math.max(v, -1), 1) * 32767;
  let qv: number;
  if (parity < 0) qv = Math.round(f);
  else {
    qv = 2 * Math.round((f - parity) / 2) + parity;
    if (qv > 32767) qv -= 2;
    else if (qv < -32767) qv += 2;
  }
  return ((qu & 0xffff) | ((qv & 0xffff) << 16)) >>> 0;
}
