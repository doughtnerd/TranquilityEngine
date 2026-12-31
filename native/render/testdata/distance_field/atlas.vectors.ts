// The mesh fields' atlas (CM4 task D8c1). Drives the real `MeshFieldAtlas` (`src/engine/render/distanceField/atlas.ts`)
// over seeded meshes and writes what it decides (`atlas.vectors.txt`, beside this file);
// `render-core/tests/distance_field_vectors.rs` holds the core's to it. Commands: `schedule.vectors.ts`.
//
// One record a line, floats as f32 bits in hex:
//   case NAME PAGES BUDGET
//   field MESH MIN(3) VOXEL DIMS(3)          a mesh's field, by the slot the atlas gave it
//   none MESH                                it has none any more
//   want MESH INSTANCES DISTANCE             its instances near the camera and the nearest's distance
//   update                                   `update`, then everything it lists is uploaded
//   counts BYTES AT_MIP DROPPED REPACKS
//   sums ENTRIES UPLOADS                     FNV-1a: every mesh's row that has a field, by slot; the uploads
//                                            (slot, level), by slot
import { fileURLToPath } from "node:url";
import { it } from "vitest";
import type { MeshField } from "../../../../src/engine/models/distanceField/format";
import { MeshFieldAtlas } from "../../../../src/engine/render/distanceField/atlas";
import { ATLAS_PAGE_SIZE, FIELD_ENTRY } from "../../../../src/engine/render/distanceField/layout";
import { Sequence, bits, bitsList, checkOrWrite } from "../harness";

const OUT = fileURLToPath(new URL("./atlas.vectors.txt", import.meta.url));

const sum = (words: Iterable<number>): string => {
  let h = 0x811c9dc5;
  for (const w of words) h = Math.imul(h ^ w, 0x01000193) >>> 0;
  return h.toString(16);
};

type Vec3 = [number, number, number];
const EMPTY = new Uint8Array(0);

function field(r: Sequence, large: number): MeshField {
  const side = (): number => (r.below(6) === 0 ? 24 + r.below(large) : 4 + r.below(28));
  const dims: Vec3 = [side(), side(), side()];
  return { dims, mipDims: dims.map((d) => Math.ceil(d / 2)) as Vec3, min: [r.in(-3, 0), r.in(-3, 0), r.in(-3, 0)], voxel: r.in(0.02, 0.3), flags: 0, triangles: 1, voxels: EMPTY, mip: EMPTY };
}

function run(name: string, seed: number, o: { pages: number; budget: number; meshes: number; large: number; frames: number }): string {
  const r = new Sequence(seed);
  const atlas = new MeshFieldAtlas({ pages: o.pages, budgetBytes: o.budget });
  const out = [`case ${name} ${o.pages} ${o.budget}`];
  const slots: number[] = [], have: number[] = [];
  const add = (): void => {
    const f = field(r, o.large), slot = atlas.register(f);
    slots.push(slot);
    have[slot] = 0;
    out.push(`field ${slot} ${bitsList(f.min)} ${bits(f.voxel)} ${f.dims.join(" ")}`);
  };
  const want = (slot: number, instances: number, distance: number): void => {
    for (; have[slot]! < instances; have[slot]!++) atlas.retain(slot);
    for (; have[slot]! > instances; have[slot]!--) atlas.release(slot);
    atlas.setDistance(slot, distance);
    out.push(`want ${slot} ${instances} ${bits(distance)}`);
  };
  for (let i = 0; i < o.meshes; i++) add();
  for (const slot of slots) want(slot, 1 + r.below(3), r.in(0, 200));
  for (let f = 0; f < o.frames; f++) {
    for (let i = 0; i < 4; i++) want(slots[r.below(slots.length)]!, r.below(3), r.below(9) === 0 ? 50 : r.in(0, 200));
    if (f % 5 === 2) add(), want(slots[slots.length - 1]!, 1, r.in(0, 200));
    if (f % 7 === 3) {
      const [slot] = slots.splice(r.below(slots.length), 1);
      atlas.unregister(slot!);
      out.push(`none ${slot}`);
    }
    atlas.update();
    out.push("update", `counts ${atlas.bytes} ${atlas.meshesAtMip} ${atlas.meshesDropped} ${atlas.repacks}`);
    const live = [...slots].sort((a, b) => a - b);
    const entries = live.flatMap((s) => [...atlas.entriesU32.subarray(s * FIELD_ENTRY.WORDS, (s + 1) * FIELD_ENTRY.WORDS)]);
    // A box placed, then lost to a repack, is listed twice; one of a mesh that went again is listed for nothing.
    const listed = new Set<number>();
    for (let i = 0; i < atlas.uploadCount; i++) listed.add(atlas.uploads[i * 2]! * 2 + atlas.uploads[i * 2 + 1]!);
    out.push(`sums ${sum(entries)} ${sum([...listed].sort((a, b) => a - b))}`);
    atlas.takeChanges();
  }
  return out.join("\n");
}

it("writes what the atlas decides", () => {
  const page = ATLAS_PAGE_SIZE ** 3;
  const cases = [
    run("roomy", 3, { pages: 2, budget: 2 * page, meshes: 60, large: 30, frames: 40 }),
    // The budget holds some at their mip and leaves others out.
    run("budget", 5, { pages: 1, budget: 40_000, meshes: 80, large: 40, frames: 60 }),
    // The pages' room runs out before the budget: packed anew, again and again.
    run("full", 8, { pages: 1, budget: page, meshes: 260, large: 100, frames: 60 }),
  ];
  checkOrWrite(OUT, `${cases.join("\n")}\n`, "`atlas.ts`");
});
