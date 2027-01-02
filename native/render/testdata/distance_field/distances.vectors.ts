// What a point of the distance field is from the things of a small scene (CM4 task D8c1): the merge kernel's
// `fieldInstanceDistance` over the rows the TypeScript's own instance table and atlas write, against the TypeScript's
// rules (`mergeRules.ts`, run as JavaScript) and shapes (`shapes.ts`). Written to `distances.vectors.txt` beside this
// file in the form `render-core/tests/kernel_vectors.rs` says; `render-shader/tests/kernels_distance_field.rs` runs the
// generated kernel text on it. `bind atlas_page` is the bytes of a page's corner (`CORNER` texels, x fastest):
// what the test samples. Commands: `schedule.vectors.ts`.
import { fileURLToPath } from "node:url";
import { it } from "vitest";
import type { MeshField } from "../../../../src/engine/models/distanceField/format";
import { MeshFieldAtlas } from "../../../../src/engine/render/distanceField/atlas";
import { FieldInstanceTable } from "../../../../src/engine/render/distanceField/instances";
import { ATLAS_PAGE_SIZE, FIELD_ENTRY, INSTANCE, INSTANCE_SOURCE, NONE } from "../../../../src/engine/render/distanceField/layout";
import { MERGE_RULES } from "../../../../src/engine/render/distanceField/mergeRules";
import { heightfieldDistance, sampleHeightmap, sdShape, type LocalPoint } from "../../../../src/engine/render/distanceField/shapes";
import { Sequence, bits, checkOrWrite } from "../harness";

const OUT = fileURLToPath(new URL("./distances.vectors.txt", import.meta.url));
/** The corner of the page the meshes are in. */
const CORNER = [48, 12, 12] as const;
const FAR = 1e9;
type Vec3 = [number, number, number];

const rules = MERGE_RULES.js();
const rule = <T>(name: string) => rules.fn(name) as unknown as T;
const boxDistance = rule<(p: Vec3, lo: Vec3, hi: Vec3) => number>("fieldBoxDistance");
const sheetBox = rule<(box: number, voxel: number) => number>("fieldSheetBoxDistance");
const thickness = rule<(voxel: number, scaleMin: number) => number>("fieldSheetThickness");
const bound = rule<(local: number, scaleMin: number, box: number) => number>("fieldInstanceBound");
const meshLocal = rule<(value: number, voxel: number, outside: number) => number>("fieldMeshLocal");
const ownBox = rule<(over: Vec3, x: Vec3, y: Vec3, z: Vec3) => number>("fieldOwnBoxDistance");
const useMip = rule<(clipmap: number, flags: number) => boolean>("fieldUseMeshMip");

/** A turned, unevenly scaled and moved matrix, column-major. */
function matrix(at: Vec3, turn: number, tilt: number, scale: Vec3): number[] {
  const c = Math.cos(turn), s = Math.sin(turn), d = Math.cos(tilt), t = Math.sin(tilt);
  const x = [c, 0, -s], y = [s * t, d, c * t], z = [s * d, -t, c * d];
  return [...x.map((v) => v * scale[0]), 0, ...y.map((v) => v * scale[1]), 0, ...z.map((v) => v * scale[2]), 0, ...at, 1].map(Math.fround);
}

it("writes how far a point is from each thing", () => {
  const r = new Sequence(11), table = new FieldInstanceTable(16), atlas = new MeshFieldAtlas({ pages: 1, budgetBytes: ATLAS_PAGE_SIZE ** 3 });
  const page = new Uint8Array(CORNER[0] * CORNER[1] * CORNER[2]);
  const place = (at: number, dims: readonly number[], bytes: Uint8Array): void => {
    const texel = [0, 1, 2].map((k) => atlas.entriesU32[at + k]!);
    for (let z = 0; z < dims[2]!; z++) for (let y = 0; y < dims[1]!; y++) for (let x = 0; x < dims[0]!; x++) {
      if (texel[0]! + x >= CORNER[0] || texel[1]! + y >= CORNER[1] || texel[2]! + z >= CORNER[2]) throw new Error("the page's corner is too small");
      page[texel[0]! + x + CORNER[0] * (texel[1]! + y + CORNER[1] * (texel[2]! + z))] = bytes[x + dims[0]! * (y + dims[1]! * z)]!;
    }
  };
  // two meshes: a ball's bytes, and one of bytes no shape has
  const field = (dims: Vec3, voxel: number, byte: (p: Vec3) => number): MeshField => {
    const mip = dims.map((d) => Math.ceil(d / 2)) as Vec3, bytes = (n: Vec3, step: number): Uint8Array => {
      const out = new Uint8Array(n[0] * n[1] * n[2]);
      for (let z = 0; z < n[2]; z++) for (let y = 0; y < n[1]; y++) for (let x = 0; x < n[0]; x++) out[x + n[0] * (y + n[1] * z)] = byte([x * step, y * step, z * step]);
      return out;
    };
    return { dims, mipDims: mip, min: [-dims[0] * voxel / 2, -0.4, -dims[2] * voxel / 2], voxel, flags: 0, triangles: 1, voxels: bytes(dims, 1), mip: bytes(mip, 2) };
  };
  const meshes = [
    field([9, 10, 11], 0.125, (p) => Math.min(255, Math.max(0, Math.round(127 + 32 * (Math.hypot(p[0] - 4, p[1] - 5, p[2] - 5) - 3.5))))),
    field([7, 5, 6], 0.25, (p) => (p[0] * 37 + p[1] * 91 + p[2] * 53) % 256),
  ];
  const slots = meshes.map((m) => atlas.register(m));
  for (const slot of slots) atlas.retain(slot);
  atlas.update();
  slots.forEach((slot, i) => {
    const at = slot * FIELD_ENTRY.WORDS, m = meshes[i]!;
    if (atlas.entriesU32[at + FIELD_ENTRY.PAGE] !== 0 || atlas.entriesU32[at + FIELD_ENTRY.MIP_PAGE] !== 0) throw new Error("both levels are to be there");
    place(at + FIELD_ENTRY.TEXEL, m.dims, m.voxels);
    place(at + FIELD_ENTRY.MIP_TEXEL, m.mipDims, m.mip);
  });
  const heights = Float32Array.from({ length: 5 * 4 }, () => r.in(-2, 3)), map = { columns: 5, rows: 4, cell: 1.5 };

  const boxes: Record<number, number[]> = {
    [INSTANCE_SOURCE.BOX]: [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5],
    [INSTANCE_SOURCE.SPHERE]: [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5],
    [INSTANCE_SOURCE.CAPSULE]: [-0.5, -1, -0.5, 0.5, 1, 0.5],
    [INSTANCE_SOURCE.CYLINDER]: [-0.5, -1, -0.5, 0.5, 1, 0.5],
    [INSTANCE_SOURCE.PLANE]: [-5, 0, -5, 5, 0, 5],
    [INSTANCE_SOURCE.QUAD]: [-0.5, -0.5, 0, 0.5, 0.5, 0],
    [INSTANCE_SOURCE.HEIGHTMAP]: [0, -2, 0, 6, 3, 4.5],
  };
  const rows: { kind: number; index: number; at: number[]; box: number[] }[] = [];
  const add = (kind: number, index: number, box: number[], m: number[]): void => {
    rows[table.add(m, { source: (kind << INSTANCE_SOURCE.KIND_SHIFT) | index, localBox: box, coverage: 1, flags: 0, material: NONE })] = { kind, index, at: m.slice(12, 15), box };
  };
  for (const kind of Object.keys(boxes).map(Number)) {
    const uneven = kind !== INSTANCE_SOURCE.HEIGHTMAP;
    add(kind, 0, boxes[kind]!, matrix([r.in(-3, 3), r.in(-1, 2), r.in(-3, 3)], r.in(-2, 2), uneven ? r.in(-1, 1) : 0, uneven ? [r.in(0.5, 2), r.in(0.5, 2), r.in(0.5, 2)] : [1, 1, 1]));
  }
  slots.forEach((slot, i) => {
    const m = meshes[i]!, size = m.dims.map((d) => d * m.voxel);
    add(INSTANCE_SOURCE.MESH, slot, [...m.min, ...m.min.map((v, k) => v + size[k]!)], matrix([i * 2 - 1, 0.5, 1], 0.7, 0.3, [1, 1.5, 1.25]));
  });
  add(INSTANCE_SOURCE.NONE, 0, [0, 0, 0, 1, 1, 1], matrix([0, 0, 0], 0, 0, [1, 1, 1]));

  const sampled = (q: Vec3): number => {
    const at = q.map((v) => v - 0.5), lo = at.map(Math.floor), f = at.map((v, k) => v - lo[k]!);
    let sum = 0;
    for (let c = 0; c < 8; c++) {
      const [x, y, z] = [0, 1, 2].map((k) => lo[k]! + ((c >> k) & 1)) as Vec3;
      let w = 1;
      for (let k = 0; k < 3; k++) w *= (c >> k) & 1 ? f[k]! : 1 - f[k]!;
      if (w > 0) sum += (w * page[x + CORNER[0] * (y + CORNER[1] * z)]!) / 255;
    }
    return sum;
  };
  const distance = (row: number, p: Vec3, voxel: number, cap: number, clipmap: number): number => {
    const at = row * INSTANCE.WORDS, f = table.f32, { kind, index, box: local0 } = rows[row]!;
    const vec = (word: number): Vec3 => [f[at + word]!, f[at + word + 1]!, f[at + word + 2]!];
    let box = boxDistance(p, vec(INSTANCE.BOX_MIN), vec(INSTANCE.BOX_MAX));
    if (kind === INSTANCE_SOURCE.PLANE || kind === INSTANCE_SOURCE.QUAD) box = sheetBox(box, voxel);
    if (box >= cap) return box;
    const local = [0, 1, 2].map((k) => p.reduce((sum, v, c) => sum + v * f[at + k * 4 + c]!, f[at + k * 4 + 3]!)) as unknown as LocalPoint;
    const scaleMin = f[at + INSTANCE.SCALE_MIN]!;
    let d = FAR;
    if (kind === INSTANCE_SOURCE.MESH) {
      const m = meshes[index]!, entry = index * FIELD_ENTRY.WORDS, mip = useMip(clipmap, atlas.entriesU32[entry + FIELD_ENTRY.FLAGS]!);
      const dims = mip ? m.mipDims : m.dims, step = mip ? m.voxel * 2 : m.voxel, from = entry + (mip ? FIELD_ENTRY.MIP_TEXEL : FIELD_ENTRY.TEXEL);
      const c = local.map((v, k) => (v - m.min[k]!) / step - 0.5), held = c.map((v, k) => Math.min(Math.max(v, 0), dims[k]! - 1));
      const outside = Math.hypot(...c.map((v, k) => v - held[k]!)) * step;
      d = meshLocal(sampled(held.map((v, k) => atlas.entriesU32[from + k]! + v + 0.5) as Vec3), step, outside);
    } else if (kind === INSTANCE_SOURCE.HEIGHTMAP) {
      const [h, gx, gz] = sampleHeightmap(heights, map.columns, map.rows, map.cell, local[0], local[2], [0, 0, 0]);
      d = heightfieldDistance(local[1], h, gx, gz);
    } else if (kind !== INSTANCE_SOURCE.NONE) d = sdShape(kind, local, thickness(voxel, scaleMin));
    if (d >= FAR / 2) return FAR;
    // off its own box, that box's distance (a terrain's is its world box')
    const over = local.map((v, k) => (kind === INSTANCE_SOURCE.HEIGHTMAP ? 0 : Math.max(local0[k]! - v, v - local0[k + 3]!, 0))) as Vec3;
    let own = ownBox(over, vec(INSTANCE.WORLD_TO_LOCAL), vec(INSTANCE.WORLD_TO_LOCAL + 4), vec(INSTANCE.WORLD_TO_LOCAL + 8));
    if (kind === INSTANCE_SOURCE.PLANE || kind === INSTANCE_SOURCE.QUAD) own = sheetBox(own, voxel);
    return bound(d, scaleMin, Math.max(box, own));
  };

  const hex = (words: ArrayLike<number>): string => Array.from(words, (w) => (w >>> 0).toString(16)).join(" ");
  const asFloats = (values: ArrayLike<number>): string => Array.from(values, (v) => bits(v)).join(" ");
  const out = [
    "case a small scene",
    `bind instances: ${hex(table.u32.subarray(0, rows.length * INSTANCE.WORDS))}`,
    `bind entries: ${hex(atlas.entriesU32.subarray(0, slots.length * FIELD_ENTRY.WORDS))}`,
    `bind heightmaps: ${hex([0, map.columns, map.rows])} ${bits(map.cell)}`,
    `bind heights: ${asFloats(heights)}`,
    `bind atlas_page: ${hex(page)}`,
  ];
  for (let n = 0; n < 40; n++) {
    const clipmap = n % 4, voxel = 0.2 * 2 ** clipmap, reach = 3 + clipmap * 2;
    // anywhere in the scene, then near one of its things
    const { at } = rows[n % rows.length]!, spread = n % 2 === 0 ? [reach, 2.5, reach] : [0.5, 0.5, 0.5], from = n % 2 === 0 ? [0, 0.5, 0] : at;
    const p = from.map((v, k) => Math.fround(v + r.in(-spread[k]!, spread[k]!))) as Vec3;
    rows.forEach((_, row) => {
      const cap = row % 5 === 4 ? 2 : FAR;
      out.push(`call fieldInstanceDistance: ${hex([row])} ${asFloats([...p, voxel, cap])} ${hex([clipmap])}: ${bits(distance(row, p, Math.fround(voxel), cap, clipmap))}`);
    });
  }
  checkOrWrite(OUT, `${out.join("\n")}\n`, "`mergeRules.ts` or `shapes.ts`");
});
