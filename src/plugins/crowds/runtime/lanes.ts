/**
 * Crowd lanes (ADR 0786 §4.3): the authored lane graph (`CrowdLanesAsset`) flattened into typed arrays the simulation
 * walks, positions on an edge, and the seeded choice of the next edge at a node. Pure; allocation-free after the build.
 * Internal to the crowds plugin.
 */
import { mulberry32Step, mulberry32Value } from "../../../engine/core/random";
import { LANE_FLAGS, type CrowdLanesAsset, type LaneGraph } from "./types";

/** The lane graph of an authored asset. Throws on an edge whose node doesn't exist, or a zero-length edge. */
export function buildLaneGraph(asset: CrowdLanesAsset): LaneGraph {
  const nodeCount = asset.nodes.length, edgeCount = asset.edges.length;
  const nodes = new Float64Array(nodeCount * 3);
  asset.nodes.forEach((p, i) => nodes.set(p, i * 3));
  const edgeA = new Uint32Array(edgeCount), edgeB = new Uint32Array(edgeCount);
  const edgeWidth = new Float32Array(edgeCount), edgeLength = new Float64Array(edgeCount), edgeFlags = new Uint8Array(edgeCount);
  const degree = new Uint32Array(nodeCount + 1);
  let total = 0;
  asset.edges.forEach(([a, b, width, flags], e) => {
    if (!(a >= 0 && a < nodeCount && b >= 0 && b < nodeCount) || a === b) throw new Error(`crowd lanes: edge ${e} joins nodes ${a} and ${b}, which aren't two nodes of the ${nodeCount}`);
    const length = Math.hypot(nodes[b * 3]! - nodes[a * 3]!, nodes[b * 3 + 1]! - nodes[a * 3 + 1]!, nodes[b * 3 + 2]! - nodes[a * 3 + 2]!);
    if (!(length > 0)) throw new Error(`crowd lanes: edge ${e} has no length`);
    edgeA[e] = a;
    edgeB[e] = b;
    edgeWidth[e] = Math.max(0, width);
    edgeLength[e] = length;
    edgeFlags[e] = (flags ?? 0) & 0xff;
    total += length;
    degree[a]!++;
    degree[b]!++;
  });
  const nodeFirst = new Uint32Array(nodeCount + 1);
  for (let n = 0; n < nodeCount; n++) nodeFirst[n + 1] = nodeFirst[n]! + degree[n]!;
  const nodeEdges = new Uint32Array(nodeFirst[nodeCount]!);
  const fill = nodeFirst.slice(0, nodeCount);
  for (let e = 0; e < edgeCount; e++) {
    nodeEdges[fill[edgeA[e]!]!++] = e;
    nodeEdges[fill[edgeB[e]!]!++] = e;
  }
  return { nodeCount, edgeCount, nodes, edgeA, edgeB, edgeWidth, edgeLength, edgeFlags, nodeFirst, nodeEdges, totalLength: total, agentsPerMetre: asset.agentsPerMetre };
}

/**
 * The point `along` metres from edge `e`'s node `a`, `offset` metres to the right of the walking direction (`direction`
 * +1 walks a → b), written to `out[o..o+2]`; returns the walking direction's yaw (radians about +Y, 0 facing +Z).
 */
export function lanePoint(g: LaneGraph, e: number, along: number, offset: number, direction: number, out: Float64Array, o: number): number {
  const a = g.edgeA[e]! * 3, b = g.edgeB[e]! * 3;
  const len = g.edgeLength[e]!;
  const dx = (g.nodes[b]! - g.nodes[a]!) / len, dy = (g.nodes[b + 1]! - g.nodes[a + 1]!) / len, dz = (g.nodes[b + 2]! - g.nodes[a + 2]!) / len;
  const wx = dx * direction, wz = dz * direction;
  // Right of a walker facing (wx, wz) in a left-handed Y-up frame (+X right of +Z): (wz, −wx).
  const h = Math.sqrt(wx * wx + wz * wz) || 1; // not Math.hypot: its variadic builtin allocates
  const rx = wz / h, rz = -wx / h;
  out[o] = g.nodes[a]! + dx * along + rx * offset;
  out[o + 1] = g.nodes[a + 1]! + dy * along;
  out[o + 2] = g.nodes[a + 2]! + dz * along + rz * offset;
  return Math.atan2(wx, wz);
}

/** Whether a walker may take edge `e` leaving node `n` (a one-way edge only from its `a`). */
export const mayLeaveBy = (g: LaneGraph, e: number, n: number): boolean => (g.edgeFlags[e]! & LANE_FLAGS.ONE_WAY) === 0 || g.edgeA[e] === n;

/**
 * The edge a walker arriving at node `n` by edge `from` takes next, by a seeded draw over the edges it may leave by
 * (not turning back unless it's a dead end). `rng` is a mulberry32 state; returns the edge and writes the stepped state
 * to `state[0]`. −1 when no edge leaves (a one-way dead end).
 */
export function chooseNextEdge(g: LaneGraph, n: number, from: number, state: Uint32Array): number {
  let options = 0;
  for (let k = g.nodeFirst[n]!; k < g.nodeFirst[n + 1]!; k++) {
    const e = g.nodeEdges[k]!;
    if (e !== from && mayLeaveBy(g, e, n)) options++;
  }
  if (options === 0) return from >= 0 && mayLeaveBy(g, from, n) ? from : -1;
  const s = mulberry32Step(state[0]!);
  state[0] = s;
  let pick = Math.floor(mulberry32Value(s) * options);
  for (let k = g.nodeFirst[n]!; k < g.nodeFirst[n + 1]!; k++) {
    const e = g.nodeEdges[k]!;
    if (e === from || !mayLeaveBy(g, e, n)) continue;
    if (pick-- === 0) return e;
  }
  return -1;
}
