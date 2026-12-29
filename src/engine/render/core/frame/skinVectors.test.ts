/**
 * The skin kernel's vectors (task D14 part 1): what the old kernel's CPU path (`render/skinning/skinRuns.ts`'s
 * `JsSkinRuns`, the kernel's JavaScript) answers for a few small meshes, beside the bytes the core is handed for the
 * same meshes (`meshBytes.ts`), in one text file both sides read:
 * `native/render/crates/render-core/tests/skin_vectors.txt`. This test holds the file to the old kernel and to the
 * mesh bytes, bit for bit; render-core's `skin_twin.rs` commits the file's bytes to the core, runs a frame and holds
 * the core's CPU twin of its kernel (`skin/twin.rs`, the WGSL's steps line for line) to the file's answers. So the
 * new kernel's behaviour is pinned to the old one's without either side running the other's code.
 *
 * The file: a case a block. `case NAME`, then `layout` (the `mesh_alloc` word), `vertices`, `joints` (the palette's),
 * `mesh` (the vertex bytes as 32-bit words), `palette` (12 floats a joint), `weights` (the morph weights) and `out`
 * (12 floats a vertex: position, normal, tangent), every number a 32-bit word in hex.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { MeshData } from "../../../scene/models";
import type { MeshSkin, MorphTargetData, SkinGeometry } from "../../skinning/skinData";
import { JsSkinRuns } from "../../skinning/skinRuns";
import { fillMesh, meshLayoutWord, meshVertexBytes } from "./meshBytes";

const FILE = fileURLToPath(new URL("../../../../../native/render/crates/render-core/tests/skin_vectors.txt", import.meta.url));

interface Case {
  readonly name: string;
  readonly positions: number[];
  readonly normals: number[];
  readonly tangents: number[] | null;
  readonly skin: MeshSkin | null;
  readonly morphTargets: MorphTargetData[];
  /** 12 floats a joint, row-major 3 × 4. */
  readonly palette: number[];
  readonly weights: number[];
}

const unit = (x: number, y: number, z: number): number[] => {
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
};
/** A joint: a turn about z by `angle`, scaled by `scale`, then moved by `t`. */
const joint = (angle: number, scale: number, t: [number, number, number]): number[] => {
  const c = Math.cos(angle) * scale, s = Math.sin(angle) * scale;
  return [c, -s, 0, t[0], s, c, 0, t[1], 0, 0, scale, t[2]];
};
const IDENTITY = joint(0, 1, [0, 0, 0]);

const POSITIONS = [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0.5];
const NORMALS = [...unit(0, 0, 1), ...unit(0, 1, 1), ...unit(1, 0, 1), ...unit(1, 1, 1)];
const TANGENTS = [1, 0, 0, 1, 1, 0, 0, -1, ...unit(1, 0, -1), 1, ...unit(1, -1, 0), -1];

const CASES: Case[] = [
  {
    // four influences: one joint, two, weights that do not add up to one, and a vertex no joint moves
    name: "four",
    positions: POSITIONS,
    normals: NORMALS,
    tangents: TANGENTS,
    skin: {
      influences: 4,
      joints: [1, 0, 0, 0, 1, 2, 0, 0, 2, 1, 0, 3, 0, 0, 0, 0],
      weights: [1, 0, 0, 0, 0.75, 0.25, 0, 0, 0.5, 0.25, 0, 0.5, 0, 0, 0, 0],
    },
    morphTargets: [],
    palette: [...IDENTITY, ...joint(0.5, 1, [0.25, 0, 0]), ...joint(-1.25, 1.5, [0, 1, -0.5]), ...joint(2, 0.5, [-1, -1, 2])],
    weights: [],
  },
  {
    // eight influences and two morph targets, the second with no normal deltas; no tangents
    name: "eight",
    positions: POSITIONS,
    normals: NORMALS,
    tangents: null,
    skin: {
      influences: 8,
      joints: [0, 1, 2, 3, 4, 0, 0, 0, 4, 3, 2, 1, 0, 1, 2, 3, 2, 0, 0, 0, 0, 0, 0, 4, 1, 1, 0, 0, 0, 0, 0, 0],
      weights: [0.125, 0.125, 0.25, 0.25, 0.25, 0, 0, 0, 0.125, 0.125, 0.125, 0.125, 0.125, 0.125, 0.125, 0.125, 0.5, 0, 0, 0, 0, 0, 0, 0.5, 0.5, 0.5, 0, 0, 0, 0, 0, 0],
    },
    morphTargets: [
      { name: "a", positions: new Float32Array([0.5, 0, 0, 0, 0.5, 0, 0, 0, 0.5, -0.25, 0.25, 1]), normals: new Float32Array([0.5, 0, 0, 0, -0.5, 0, 0.25, 0.25, 0, 0, 0, -0.5]) },
      { name: "b", positions: new Float32Array([0, 0, 1, 0, 0, -1, 1, 1, 0, 0, 0, 0]), normals: null },
    ],
    palette: [...joint(0.25, 1, [0, 0, 0.5]), ...joint(1, 1, [1, 0, 0]), ...joint(-0.5, 2, [0, -1, 0]), ...joint(3, 1, [0.5, 0.5, 0.5]), ...joint(-2, 0.75, [0, 0, -1])],
    weights: [0.75, -0.5],
  },
  {
    // morphs alone: no skin, so the morphed rest pose, the tangents kept as they are
    name: "morphs",
    positions: POSITIONS,
    normals: NORMALS,
    tangents: TANGENTS,
    skin: null,
    morphTargets: [{ name: "a", positions: new Float32Array([0, 0, 0.25, 0.5, 0, 0, 0, -0.5, 0, 1, 1, 1]), normals: new Float32Array([0, 0.5, 0, 0, 0, 0, -1, 0, 0, 0.25, -0.25, 0.5]) }],
    palette: [...IDENTITY],
    weights: [0.5],
  },
];

const hex = (words: Uint32Array): string => Array.from(words, (w) => w.toString(16).padStart(8, "0")).join(" ");
const floatsHex = (floats: ArrayLike<number>): string => hex(new Uint32Array(new Float32Array(Array.from(floats)).buffer));

/** A case's block of the file. */
function block(c: Case): string {
  const data = { positions: new Float32Array(c.positions), normals: new Float32Array(c.normals), uvs: null, indices: new Uint32Array([0, 1, 2, 1, 3, 2]), groups: [] } as unknown as MeshData;
  const tangents = c.tangents ? new Float32Array(c.tangents) : null;
  const deform = { skin: c.skin, morphTargets: c.morphTargets };
  const bytes = new ArrayBuffer(meshVertexBytes(data, tangents, deform));
  fillMesh(data, new Float32Array(bytes), tangents, deform);
  // the old kernel's CPU path over the same mesh
  const geometry: SkinGeometry = { positions: data.positions as Float32Array, normals: data.normals as Float32Array, tangents, skin: c.skin, morphTargets: c.morphTargets };
  const runs = new JsSkinRuns();
  const palette = runs.palette(c.name);
  palette.upload(new Float32Array(c.palette));
  const run = runs.run(geometry);
  run.setPalette(palette);
  run.setMorphWeights(c.weights);
  run.dispatch();
  return [
    `case ${c.name}`,
    `layout ${meshLayoutWord(data, tangents, deform).toString(16).padStart(8, "0")}`,
    `vertices ${c.positions.length / 3}`,
    `joints ${c.palette.length / 12}`,
    `mesh ${hex(new Uint32Array(bytes))}`,
    `palette ${floatsHex(c.palette)}`,
    `weights ${floatsHex(c.weights)}`,
    `out ${floatsHex(run.output)}`,
    "",
  ]
    .map((line) => line.trimEnd())
    .join("\n");
}

describe("the skin kernel's vectors (task D14 part 1)", () => {
  it("the file is what the old kernel's CPU path answers for the mesh bytes the core is handed", () => {
    const made = CASES.map(block).join("\n");
    expect(readFileSync(FILE, "utf8").replace(/\r\n/g, "\n")).toBe(made);
  });

  it("the old kernel moves what the cases say it moves", () => {
    const file = readFileSync(FILE, "utf8");
    const out = (name: string): Float32Array => {
      const line = file.split(`case ${name}\n`)[1]!.split("\n").find((l) => l.startsWith("out "))!;
      return new Float32Array(new Uint32Array(line.slice(4).split(" ").map((w) => parseInt(w, 16))).buffer);
    };
    // "four": vertex 0 by joint 1 alone (a turn of 0.5 about z, then 0.25 along x): the origin lands on the move
    const four = out("four");
    expect(Array.from(four.subarray(0, 4))).toEqual([0.25, 0, 0, 1]);
    // its last vertex has no weight: where it was, its tangent's handedness kept
    expect(Array.from(four.subarray(36, 40))).toEqual([1, 1, 0.5, 1]);
    expect(four[47]).toBe(-1);
    // "morphs": half of the target's delta, no joint
    const morphs = out("morphs");
    expect(Array.from(morphs.subarray(0, 3))).toEqual([0, 0, 0.125]);
    expect(Array.from(morphs.subarray(12, 15))).toEqual([1.25, 0, 0]);
  });
});
