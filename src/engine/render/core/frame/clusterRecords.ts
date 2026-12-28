/**
 * @internal A cluster mesh's node, group and cluster records as one block of words, the way they cross to the render
 * core (`cluster_records`; CM3 task D8b″). The block is the core store's
 * (`native/render/crates/render-core/src/clusters/store.rs`; `layouts.md` section 15, "The clusters' records"):
 *
 * - a header of {@link HEADER_WORDS} words: {@link RECORDS_MAGIC}, then the nodes, groups, clusters, pages and
 *   surfaces the mesh has, and two words of zero;
 * - the nodes, `NODE_CHILDREN` slots of `NODE_SLOT` each; the groups (`GROUP`); the clusters (`CLUSTER`); all in
 *   `render/clusters/layout.ts`' words, as `render/clusters/tables.ts` packs them for the TypeScript renderer, with
 *   **the mesh's own indices** (the core adds where it put the mesh) and no page resident. A cluster's `VERTEX` and
 *   `INDEX` words say where its vertex block (in words) and its index bytes start **in its page**: the core adds
 *   where it put the page;
 * - the pages, {@link PAGE_WORDS} words each: the first group and how many groups.
 */
import type { ClusterMesh } from "../../../models/clusters/types";
import { CLUSTER, CLUSTER_PACKED, GROUP, NODE_CHILDREN, NODE_SLOT } from "../../clusters/layout";

/** The block's first word ("CLR1"). */
export const RECORDS_MAGIC = 0x3152_4c43;
export const HEADER_WORDS = 8;
export const PAGE_WORDS = 2;

/** How many words {@link clusterRecords} writes for `mesh`. */
export function clusterRecordsWords(mesh: ClusterMesh): number {
  return HEADER_WORDS + mesh.bvh.count * NODE_CHILDREN * NODE_SLOT.WORDS + mesh.groups.count * GROUP.WORDS + mesh.clusters.count * CLUSTER.WORDS + mesh.pages.count * PAGE_WORDS;
}

/** `mesh`'s records as the block the header describes. */
export function clusterRecords(mesh: ClusterMesh): Uint32Array {
  const bvh = mesh.bvh, g = mesh.groups, c = mesh.clusters, pages = mesh.pages;
  const u32 = new Uint32Array(clusterRecordsWords(mesh));
  const f32 = new Float32Array(u32.buffer);
  u32[0] = RECORDS_MAGIC;
  u32[1] = bvh.count;
  u32[2] = g.count;
  u32[3] = c.count;
  u32[4] = pages.count;
  u32[5] = mesh.surfaces;
  let at = HEADER_WORDS;
  for (let s = 0, slots = bvh.count * NODE_CHILDREN; s < slots; s++, at += NODE_SLOT.WORDS) {
    for (let k = 0; k < 4; k++) f32[at + NODE_SLOT.SPHERE + k] = bvh.spheres[s * 4 + k]!;
    for (let k = 0; k < 3; k++) {
      f32[at + NODE_SLOT.BOX_MIN + k] = bvh.boxes[s * 6 + k]!;
      f32[at + NODE_SLOT.BOX_MAX + k] = bvh.boxes[s * 6 + 3 + k]!;
    }
    f32[at + NODE_SLOT.ERROR] = bvh.errors[s]!;
    // a node of the mesh, a group of the mesh behind the leaf bit, or the empty slot: as the mesh has it
    u32[at + NODE_SLOT.CHILD] = bvh.children[s]!;
  }
  for (let i = 0; i < g.count; i++, at += GROUP.WORDS) {
    u32[at + GROUP.FIRST_CLUSTER] = g.firstCluster[i]!;
    u32[at + GROUP.CLUSTERS] = g.clusterCount[i]!;
    u32[at + GROUP.PAGE] = g.page[i]!;
    u32[at + GROUP.FLAGS] = 0;
  }
  for (let i = 0; i < c.count; i++, at += CLUSTER.WORDS) {
    for (let k = 0; k < 4; k++) f32[at + CLUSTER.SPHERE + k] = c.spheres[i * 4 + k]!;
    for (let k = 0; k < 3; k++) {
      f32[at + CLUSTER.BOX_MIN + k] = c.boxes[i * 6 + k]!;
      f32[at + CLUSTER.BOX_MAX + k] = c.boxes[i * 6 + 3 + k]!;
    }
    f32[at + CLUSTER.ERROR] = c.errors[i]!;
    const level = Math.min(g.depth[c.group[i]!]!, CLUSTER_PACKED.LEVEL_MASK);
    u32[at + CLUSTER.PACKED] =
      (c.triangleCount[i]! & CLUSTER_PACKED.TRIANGLES_MASK) | ((c.surface[i]! & CLUSTER_PACKED.SURFACE_MASK) << CLUSTER_PACKED.SURFACE_SHIFT) | (level << CLUSTER_PACKED.LEVEL_SHIFT);
    u32[at + CLUSTER.VERTEX] = c.vertexOffset[i]!;
    u32[at + CLUSTER.INDEX] = c.indexOffset[i]!;
    u32[at + CLUSTER.GROUP] = c.group[i]!;
    u32[at + CLUSTER.REFINED] = c.refined[i]!;
  }
  for (let i = 0; i < pages.count; i++, at += PAGE_WORDS) {
    u32[at] = pages.firstGroup[i]!;
    u32[at + 1] = pages.groupCount[i]!;
  }
  return u32;
}
