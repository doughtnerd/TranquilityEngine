/**
 * The BVH over a cluster mesh's groups (ADR 0781 §1.6): 8 children a node, built level by level as meshoptimizer's
 * `clodBuildHierarchy` (`demo/clusterlod.h:886-936`, MIT) and Bevy's BVH8 (`asset.rs:66-75`, MIT/Apache-2.0). Pure: typed
 * arrays in, typed arrays out. Internal: not public API.
 *
 * Leaves are groups (one a slot). A slot's box encloses everything under it; its sphere encloses the `spheres` of every
 * group under it and its error is the largest of their `errors`, so the GPU's skip test ("the parent error is already
 * under a pixel") is conservative. Node 0 is the root.
 *
 * How, as `clodBuildHierarchy`: each DAG level gets a tree of its own, built bottom-up from its groups. A row of items is
 * ordered spatially by their sphere centres (a k-d split into runs of 8, as `meshopt_spatialClusterPoints` does), each run
 * of 8 becomes a node, and the nodes are the next row, until 8 or fewer are left. Where `clodBuildHierarchy` keeps a
 * forest (one root per level), the level roots here go under one root, consecutive levels together when there are more
 * than 8. A run of one item goes up as it is rather than as a node of one slot. Nodes are numbered breadth first from the
 * root, so a node's children always come after it.
 */
import {
  BVH_CHILDREN,
  BVH_EMPTY,
  BVH_LEAF,
  type ClusterBvh,
  type ClusterGroups,
} from "./types";

/** A slot while the tree is built: a group (a leaf) or a node with its slots. */
interface Item {
  /** minX, minY, minZ, maxX, maxY, maxZ. */
  readonly box: Float64Array;
  /** Centre and radius, already rounded to what an f32 holds (radius rounded up). */
  readonly sphere: Float64Array;
  readonly error: number;
  /** The group for a leaf, −1 for a node. */
  readonly group: number;
  readonly children: readonly Item[];
}

/** The BVH over `groups` (the final, page-ordered groups: leaf slots hold their indices). */
export function buildClusterHierarchy(groups: ClusterGroups): ClusterBvh {
  // One tree a level (`clusterlod.h:895-931`).
  const byLevel: Item[][] = [];
  for (let g = 0; g < groups.count; g++) {
    const leaf: Item = {
      box: Float64Array.from(groups.boxes.subarray(g * 6, g * 6 + 6)),
      sphere: Float64Array.from(groups.spheres.subarray(g * 4, g * 4 + 4)),
      error: groups.errors[g],
      group: g,
      children: [],
    };
    (byLevel[groups.depth[g]] ??= []).push(leaf);
  }
  let roots: Item[] = [];
  for (const row of byLevel) if (row) roots.push(levelTree(row));

  // The level roots under one root, consecutive levels sharing a node when there are more than 8.
  while (roots.length > BVH_CHILDREN) roots = chunk(roots);
  const root =
    roots.length === 1 && roots[0].group < 0 ? roots[0] : merge(roots);
  return emit(root);
}

/** The tree over one level's leaves, reduced to a single item. */
function levelTree(leaves: Item[]): Item {
  let row = leaves;
  while (row.length > BVH_CHILDREN) row = chunk(spatialOrder(row));
  return row.length === 1 ? row[0] : merge(row);
}

/** `row` in runs of 8 (the last may be shorter), each run a node; a run of one goes up as it is. */
function chunk(row: readonly Item[]): Item[] {
  const out: Item[] = [];
  for (let i = 0; i < row.length; i += BVH_CHILDREN) {
    const run = row.slice(i, i + BVH_CHILDREN);
    out.push(run.length === 1 ? run[0] : merge(run));
  }
  return out;
}

/**
 * `items` ordered so each run of 8 is near each other: split at a multiple of 8 near the middle along the axis the
 * centres spread most, recursively (as `meshopt_spatialClusterPoints`: every run but the last is full).
 */
function spatialOrder(items: readonly Item[]): Item[] {
  const out = items.slice();
  const split = (lo: number, hi: number): void => {
    const count = hi - lo;
    if (count <= BVH_CHILDREN) return;
    let axis = 0;
    let widest = -1;
    for (let a = 0; a < 3; a++) {
      let min = Infinity;
      let max = -Infinity;
      for (let i = lo; i < hi; i++) {
        const x = out[i].sphere[a];
        if (x < min) min = x;
        if (x > max) max = x;
      }
      if (max - min > widest) {
        widest = max - min;
        axis = a;
      }
    }
    const part = out
      .slice(lo, hi)
      .sort((p, q) => p.sphere[axis] - q.sphere[axis] || p.group - q.group);
    for (let i = 0; i < count; i++) out[lo + i] = part[i];
    const left = Math.ceil(count / (2 * BVH_CHILDREN)) * BVH_CHILDREN;
    split(lo, lo + left);
    split(lo + left, hi);
  };
  split(0, out.length);
  return out;
}

/** A node over `children`: the union of their boxes, a sphere enclosing theirs, the largest error. */
function merge(children: readonly Item[]): Item {
  const box = new Float64Array([
    Infinity,
    Infinity,
    Infinity,
    -Infinity,
    -Infinity,
    -Infinity,
  ]);
  let error = 0;
  for (const c of children) {
    for (let a = 0; a < 3; a++) {
      box[a] = Math.min(box[a], c.box[a]);
      box[a + 3] = Math.max(box[a + 3], c.box[a + 3]);
    }
    error = Math.max(error, c.error);
  }
  return { box, sphere: enclose(children), error, group: -1, children };
}

/**
 * A sphere enclosing every child's sphere: grown from the largest one to take in each of the others in turn (Ritter's
 * method for spheres, as `meshopt_computeSphereBounds`), then its centre rounded to f32 and its radius set to the exact
 * farthest reach from that centre, rounded up to f32, so the stored sphere still encloses them.
 */
function enclose(children: readonly Item[]): Float64Array {
  let first = children[0];
  for (const c of children) if (c.sphere[3] > first.sphere[3]) first = c;
  let cx = first.sphere[0];
  let cy = first.sphere[1];
  let cz = first.sphere[2];
  let r = first.sphere[3];
  for (let pass = 0; pass < 2; pass++)
    for (const c of children) {
      const dx = c.sphere[0] - cx;
      const dy = c.sphere[1] - cy;
      const dz = c.sphere[2] - cz;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d + c.sphere[3] <= r) continue;
      if (d < 1e-30) {
        r = c.sphere[3];
        continue;
      }
      const grown = (r + d + c.sphere[3]) / 2;
      const t = (grown - r) / d;
      cx += dx * t;
      cy += dy * t;
      cz += dz * t;
      r = grown;
    }
  cx = Math.fround(cx);
  cy = Math.fround(cy);
  cz = Math.fround(cz);
  let reach = 0;
  for (const c of children) {
    const d = Math.hypot(c.sphere[0] - cx, c.sphere[1] - cy, c.sphere[2] - cz);
    reach = Math.max(reach, d + c.sphere[3]);
  }
  return new Float64Array([cx, cy, cz, f32Up(reach * (1 + 1e-12))]);
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
/** The smallest f32 ≥ `x` (x ≥ 0). */
function f32Up(x: number): number {
  f32[0] = x;
  if (f32[0] >= x) return f32[0];
  u32[0]++;
  return f32[0];
}

/** The tree as the BVH's arrays, nodes numbered breadth first from `root` (node 0). */
function emit(root: Item): ClusterBvh {
  const nodes: Item[] = [root];
  for (let i = 0; i < nodes.length; i++)
    for (const c of nodes[i].children) if (c.group < 0) nodes.push(c);
  const count = nodes.length;
  const slots = count * BVH_CHILDREN;
  const boxes = new Float32Array(slots * 6);
  const spheres = new Float32Array(slots * 4);
  const errors = new Float32Array(slots);
  const children = new Uint32Array(slots).fill(BVH_EMPTY);
  let next = 1;
  for (let n = 0; n < count; n++) {
    const kids = nodes[n].children;
    for (let s = 0; s < kids.length; s++) {
      const c = kids[s];
      const slot = n * BVH_CHILDREN + s;
      boxes.set(c.box, slot * 6);
      spheres.set(c.sphere, slot * 4);
      errors[slot] = c.error;
      children[slot] = c.group >= 0 ? (BVH_LEAF | c.group) >>> 0 : next++;
    }
  }
  return { count, boxes, spheres, errors, children };
}
