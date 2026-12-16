import { describe, expect, it } from "vitest";
import { buildClusterHierarchy } from "./hierarchy";
import {
  BVH_CHILDREN,
  BVH_EMPTY,
  BVH_LEAF,
  TERMINAL_ERROR,
  type ClusterBvh,
  type ClusterGroups,
} from "./types";

/** A seeded PRNG (mulberry32). */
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

interface GroupSpec {
  readonly depth: number;
  readonly center: readonly [number, number, number];
  readonly radius?: number;
  readonly terminal?: boolean;
}

/** Groups built by hand: a box of half-size 1 around each centre, a sphere a little larger, errors growing with depth. */
function makeGroups(specs: readonly GroupSpec[], seed = 1): ClusterGroups {
  const r = rng(seed);
  const n = specs.length;
  const boxes = new Float32Array(n * 6);
  const spheres = new Float32Array(n * 4);
  const errors = new Float32Array(n);
  const firstCluster = new Uint32Array(n);
  const clusterCount = new Uint8Array(n);
  const depth = new Uint8Array(n);
  for (let g = 0; g < n; g++) {
    const s = specs[g];
    const [x, y, z] = s.center;
    boxes.set([x - 1, y - 1, z - 1, x + 1, y + 1, z + 1], g * 6);
    spheres.set(
      [x + r() * 0.2, y - r() * 0.2, z, s.radius ?? 1.8 + r()],
      g * 4,
    );
    errors[g] = s.terminal ? TERMINAL_ERROR : 0.01 * (s.depth + 1) * (1 + r());
    firstCluster[g] = g;
    clusterCount[g] = 1;
    depth[g] = s.depth;
  }
  return {
    count: n,
    boxes,
    spheres,
    errors,
    firstCluster,
    clusterCount,
    depth,
  };
}

/** The groups under each slot (slot index → group list), walking from the root; checks the tree's shape on the way. */
function walk(bvh: ClusterBvh, groups: ClusterGroups): Map<number, number[]> {
  const under = new Map<number, number[]>();
  const seenNodes = new Set<number>();
  const seenGroups = new Set<number>();
  const visit = (node: number): number[] => {
    expect(node).toBeGreaterThanOrEqual(0);
    expect(node).toBeLessThan(bvh.count);
    expect(seenNodes.has(node)).toBe(false);
    seenNodes.add(node);
    const all: number[] = [];
    let used = 0;
    for (let s = 0; s < BVH_CHILDREN; s++) {
      const slot = node * BVH_CHILDREN + s;
      const child = bvh.children[slot];
      if (child === BVH_EMPTY) {
        for (let k = 0; k < 6; k++) expect(bvh.boxes[slot * 6 + k]).toBe(0);
        for (let k = 0; k < 4; k++) expect(bvh.spheres[slot * 4 + k]).toBe(0);
        expect(bvh.errors[slot]).toBe(0);
        continue;
      }
      used++;
      let list: number[];
      if (child & BVH_LEAF) {
        const g = child & ~BVH_LEAF;
        expect(g).toBeLessThan(groups.count);
        expect(seenGroups.has(g)).toBe(false);
        seenGroups.add(g);
        list = [g];
      } else list = visit(child);
      under.set(slot, list);
      all.push(...list);
    }
    expect(used).toBeGreaterThanOrEqual(1);
    return all;
  };
  visit(0);
  expect(seenNodes.size).toBe(bvh.count);
  expect(seenGroups.size).toBe(groups.count);
  return under;
}

/** Every slot's box, sphere and error checked against the groups under it. */
function checkBvh(
  bvh: ClusterBvh,
  groups: ClusterGroups,
): Map<number, number[]> {
  expect(bvh.count).toBeGreaterThanOrEqual(1);
  expect(bvh.boxes.length).toBe(bvh.count * BVH_CHILDREN * 6);
  expect(bvh.spheres.length).toBe(bvh.count * BVH_CHILDREN * 4);
  expect(bvh.errors.length).toBe(bvh.count * BVH_CHILDREN);
  expect(bvh.children.length).toBe(bvh.count * BVH_CHILDREN);
  const under = walk(bvh, groups);
  // Collected rather than asserted one by one: a large tree has millions of (slot, group) pairs.
  const outside: string[] = [];
  for (const [slot, list] of under) {
    let error = 0;
    for (const g of list) {
      error = Math.max(error, groups.errors[g]);
      for (let k = 0; k < 3; k++)
        if (
          bvh.boxes[slot * 6 + k] > groups.boxes[g * 6 + k] ||
          bvh.boxes[slot * 6 + 3 + k] < groups.boxes[g * 6 + 3 + k]
        )
          outside.push(`box of slot ${slot}, group ${g}`);
      const d = Math.hypot(
        groups.spheres[g * 4] - bvh.spheres[slot * 4],
        groups.spheres[g * 4 + 1] - bvh.spheres[slot * 4 + 1],
        groups.spheres[g * 4 + 2] - bvh.spheres[slot * 4 + 2],
      );
      if (d + groups.spheres[g * 4 + 3] > bvh.spheres[slot * 4 + 3])
        outside.push(`sphere of slot ${slot}, group ${g}`);
    }
    if (bvh.errors[slot] !== error) outside.push(`error of slot ${slot}`);
    // A leaf's box and sphere are its group's.
    if (list.length === 1 && bvh.children[slot] & BVH_LEAF) {
      const g = list[0];
      expect(Array.from(bvh.boxes.subarray(slot * 6, slot * 6 + 6))).toEqual(
        Array.from(groups.boxes.subarray(g * 6, g * 6 + 6)),
      );
      expect(Array.from(bvh.spheres.subarray(slot * 4, slot * 4 + 4))).toEqual(
        Array.from(groups.spheres.subarray(g * 4, g * 4 + 4)),
      );
    }
  }
  expect(outside).toEqual([]);
  return under;
}

function scattered(count: number, levels: number, seed: number): GroupSpec[] {
  const r = rng(seed);
  const specs: GroupSpec[] = [];
  for (let i = 0; i < count; i++)
    specs.push({
      depth: Math.floor((i * levels) / count),
      center: [r() * 100 - 50, r() * 40, r() * 100 - 50],
      terminal: i === count - 1,
    });
  return specs;
}

describe("buildClusterHierarchy", () => {
  it("is one root node for one group", () => {
    const groups = makeGroups([
      { depth: 0, center: [1, 2, 3], terminal: true },
    ]);
    const bvh = buildClusterHierarchy(groups);
    checkBvh(bvh, groups);
    expect(bvh.count).toBe(1);
    expect(bvh.children[0]).toBe((BVH_LEAF | 0) >>> 0);
    expect(bvh.errors[0]).toBe(TERMINAL_ERROR);
    for (let s = 1; s < BVH_CHILDREN; s++)
      expect(bvh.children[s]).toBe(BVH_EMPTY);
  });

  it("puts up to eight groups of one level in the root", () => {
    const groups = makeGroups(scattered(8, 1, 2));
    const bvh = buildClusterHierarchy(groups);
    checkBvh(bvh, groups);
    expect(bvh.count).toBe(1);
  });

  it("covers every group once with conservative boxes, spheres and errors", () => {
    for (const [count, levels] of [
      [9, 1],
      [64, 1],
      [65, 2],
      [300, 3],
      [1000, 12],
      [5000, 5],
    ]) {
      const groups = makeGroups(scattered(count, levels, count), count);
      const bvh = buildClusterHierarchy(groups);
      checkBvh(bvh, groups);
      // Nodes are nearly full: no more than a full tree's per level plus a partial node a row.
      expect(bvh.count).toBeLessThanOrEqual(
        Math.ceil(count / 7) + levels * 4 + 2,
      );
    }
  });

  it("builds each level's tree apart: below the level roots, a node's groups are all of one level", () => {
    const groups = makeGroups(scattered(400, 3, 8), 8);
    const bvh = buildClusterHierarchy(groups);
    const under = checkBvh(bvh, groups);
    let mixedOutsideRoot = 0;
    for (const [slot, list] of under) {
      if (slot < BVH_CHILDREN) continue;
      if (new Set(list.map((g) => groups.depth[g])).size > 1)
        mixedOutsideRoot++;
    }
    expect(mixedOutsideRoot).toBe(0);
    // The root's slots are the three level roots.
    const rootLevels = [...Array(BVH_CHILDREN).keys()].filter(
      (s) => bvh.children[s] !== BVH_EMPTY,
    );
    expect(rootLevels.length).toBe(3);
  });

  it("groups near each other share nodes", () => {
    // Eight clumps of eight groups along a line, their groups shuffled.
    const r = rng(4);
    const specs: GroupSpec[] = [];
    for (let i = 0; i < 64; i++) {
      const clump = (i * 5) % 8;
      specs.push({
        depth: 0,
        center: [
          clump * 100 + r() * 3,
          r() * 3,
          clump % 2 === 0 ? r() * 3 : 40 + r() * 3,
        ],
      });
    }
    const groups = makeGroups(specs, 4);
    const bvh = buildClusterHierarchy(groups);
    const under = checkBvh(bvh, groups);
    expect(bvh.count).toBe(9);
    for (let s = 0; s < BVH_CHILDREN; s++) {
      const list = under.get(s);
      expect(list?.length).toBe(8);
      expect(
        new Set(list?.map((g) => Math.floor(groups.spheres[g * 4] / 100 + 0.5)))
          .size,
      ).toBe(1);
    }
  });

  it("keeps sphere containment when the spheres are huge or far off the origin", () => {
    const specs: GroupSpec[] = [];
    for (let i = 0; i < 50; i++)
      specs.push({
        depth: 0,
        center: [1e5 + i * 0.01, -2e4, 3e4 + (i % 7)],
        radius: i === 3 ? 5000 : 0.001,
      });
    const groups = makeGroups(specs, 9);
    checkBvh(buildClusterHierarchy(groups), groups);
  });
});
