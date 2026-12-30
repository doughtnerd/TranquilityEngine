import { describe, expect, it } from "vitest";
import { packDBuffer, unpackDBuffer } from "../../decalPacking";
import { DBUFFER_NEUTRAL_TEXEL, type DBufferSample } from "../../decals";

// The render core has its own WGSL of the DBuffer's packed texel (`native/render/shaders/kinds/decals_resolve.wgsl`,
// `lighting/decals.wgsl`). `decalPacking.ts` is its twin: this writes what the twin answers as the cases
// `render-shader/tests/kernels_decals.rs` runs the WGSL against. `vitest -u` writes the file again after a change of
// the packing; the Rust test then fails until the WGSL follows.

const FILE = "../../../../../native/render/crates/render-shader/tests/decals_cases.txt";

const bits = (values: ArrayLike<number>): string => {
  const words = new Uint32Array(Float32Array.from(values as number[]).buffer);
  return hex(words);
};
const hex = (words: ArrayLike<number>): string => Array.from(words, (w) => (w >>> 0).toString(16)).join(" ");

/** A repeatable 0 to 1 (a multiplicative congruential sequence). */
function sequence(): () => number {
  let state = 48271;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

type Planes = [number[], number[], number[], number[]];

/** Four planes as blends leave them: what a decal of random values adds, over the cleared planes. */
function planes(next: () => number): Planes {
  const share = [next(), next(), next()];
  const normal = [next() * 2 - 1, next() * 2 - 1, next() * 2 - 1];
  const length = Math.hypot(...normal);
  const of = (values: number[], a: number): number[] => [...values.map((v) => v * a), 1 - a];
  return [
    of([next(), next(), next()], share[0]!),
    of(normal.map((v) => (v / length) * 0.5 + 0.5), share[1]!),
    of([next(), next(), next()], share[2]!),
    [next(), next(), next(), 1],
  ];
}

describe("the core's packed DBuffer texel", () => {
  it("has the cases its WGSL is run against as decalPacking.ts answers them", async () => {
    const next = sequence();
    const texels: Planes[] = [
      [[0, 0, 0, 1], [0, 0, 0, 1], [0, 0, 0, 1], [1, 1, 1, 1]], // the cleared planes
      [[1, 1, 1, 0], [0.5, 0.5, 1, 0], [1, 1, 1, 0], [0, 0, 0, 1]], // a decal that covers all
      [[2, -1, 0.002, 0.5], [0.25, 0.25, 0, 0.5], [0, 0.5, 0, 0.5], [1, 0.5, 0, 1]], // out of range; a normal down −z
      ...Array.from({ length: 40 }, () => planes(next)),
    ];
    const lines = [
      "# Written by src/engine/render/core/frame/decalPackingCases.test.ts from decalPacking.ts: words in hexadecimal.",
      "case the packed texel",
    ];
    const words = new Uint32Array(4);
    const sample: DBufferSample = { albedo: [0, 0, 0], albedoWeight: 0, tint: [0, 0, 0], normal: [0, 0, 0], normalWeight: 0, mask: [0, 0, 0], maskWeight: 0 };
    for (const [db0, db1, db2, db3] of texels) {
      // the values the shader is given: 32-bit
      const [a, b, c, d] = [db0, db1, db2, db3].map((plane) => Array.from(Float32Array.from(plane))) as Planes;
      packDBuffer(a, b, c, d, words);
      lines.push(`call pack_planes: ${bits([...a, ...b, ...c, ...d])}: ${hex(words)}`);
      const read = unpackDBuffer(words, 0, sample);
      lines.push(`call decal_albedo: ${hex([words[0]!])}: ${bits([...read.albedo, read.albedoWeight])}`);
      lines.push(`call decal_tint: ${hex([words[1]!])}: ${bits(read.tint)}`);
      lines.push(`call decal_normal: ${hex([words[1]!, words[2]!])}: ${bits([...read.normal, read.normalWeight])}`);
      lines.push(`call decal_mask: ${hex([words[3]!])}: ${bits([...read.mask, read.maskWeight])}`);
    }
    expect(lines[2]!.endsWith(`: ${hex(DBUFFER_NEUTRAL_TEXEL)}`), "the cleared planes pack to the neutral texel").toBe(true);
    await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot(FILE);
  });
});
