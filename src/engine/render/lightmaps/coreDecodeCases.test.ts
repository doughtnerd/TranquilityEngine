import { describe, expect, it } from "vitest";
import { decodeDirection, shadeDirectional } from "./directional";
import { decodeRGBD } from "./rgbd";

// The render core has its own WGSL of the lightmap's decode (`native/render/shaders/lighting/lightmap.wgsl`). The two
// files beside this one are its twins: this writes what they answer as the cases `render-shader/tests/lightmap.rs` runs
// the WGSL against. `vitest -u` writes the file again after a change of the encoding; the Rust test then fails until the
// WGSL follows.

const FILE = "../../../../native/render/crates/render-shader/tests/lightmap_cases.txt";

const hex = (words: ArrayLike<number>): string => Array.from(words, (w) => (w >>> 0).toString(16)).join(" ");
const bits = (values: readonly number[]): string => hex(new Uint32Array(Float32Array.from(values).buffer));

/** What the surface gets: the light of `light`'s bytes times 2^`power`, and by `direction`'s when it has one, for `normal`. */
function answer(light: readonly number[], power: number, direction: readonly number[] | null, normal: readonly [number, number, number]): number[] {
  const rgb = [0, 0, 0], way = [0, 0, 0, 0];
  decodeRGBD(light, 0, rgb, 2 ** power);
  if (direction === null) return rgb;
  decodeDirection(direction, 0, way);
  const share = shadeDirectional(way, ...normal);
  return rgb.map((v) => v * share);
}

function cases(): string {
  const lines = ["# Written by src/engine/render/lightmaps/coreDecodeCases.test.ts: bytes, a power, a normal, then the light, in hexadecimal."];
  const add = (light: number[], power: number, direction: number[] | null, normal: [number, number, number]): void => {
    lines.push(`call decoded: ${hex(light)} ${hex([power])} ${hex(direction ?? [0, 0, 0, 0])} ${hex([direction ? 1 : 0])} ${bits(normal)}: ${bits(answer(light, power, direction, normal))}`);
  };
  const up: [number, number, number] = [0, 1, 0];
  lines.push("case every byte of the light's channels, and of its divisor");
  // (each channel goes through the 256 bytes in an order of its own)
  for (let i = 0; i < 256; i++) add([i, (i * 7 + 3) & 255, 255 - i, (i * 37) & 255], 0, null, up);
  lines.push("case every power of the scale");
  for (let i = 0; i < 32; i++) add([255 - i * 8, 128, 1, 255], i, null, up);
  lines.push("case every byte of the direction and of its weight");
  for (let i = 0; i < 256; i++) {
    const a = i * 2.399963, y = 1 - (2 * i + 1) / 256, r = Math.sqrt(1 - y * y);
    add([200, 100, 50, 128], 2, [i, (i * 7 + 3) & 255, 255 - i, (i * 37) & 255], [r * Math.cos(a), y, r * Math.sin(a)]);
  }
  return `${lines.join("\n")}\n`;
}

describe("the render core's lightmap decode", () => {
  it("is run against what the engine's own decode gives", async () => {
    await expect(cases()).toMatchFileSnapshot(FILE);
  });
});
