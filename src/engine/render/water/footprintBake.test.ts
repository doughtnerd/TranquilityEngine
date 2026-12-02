// ADR 0665: footprint images, a hull's underside projected straight down.
import { describe, expect, it } from "vitest";
import { bakeFootprintImage, type FootprintImage, type FootprintMesh } from "./footprintBake";

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** A closed box from (x0, y0, z0) to (x1, y1, z1). */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, matrix: number[] = IDENTITY): FootprintMesh {
  const positions: number[] = [];
  for (const z of [z0, z1]) for (const y of [y0, y1]) for (const x of [x0, x1]) positions.push(x, y, z);
  const quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
  return { positions, indices: quads.flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]), matrix };
}

/** The pixel at node-frame (x, z). */
function at(img: FootprintImage, x: number, z: number): number {
  const c = Math.floor(((x - img.offsetX) / img.sizeX + 0.5) * img.width);
  const r = Math.floor((0.5 - (z - img.offsetZ) / img.sizeZ) * img.height); // row 0 is the forward end
  return img.pixels[r * img.width + c]!;
}

describe("footprint images (ADR 0665)", () => {
  it("cover the hull below the waterline plus a margin, white at its deepest", () => {
    const img = bakeFootprintImage([box(-1, -0.8, -3, 1, 1, 3)], { margin: 0.5, resolution: 64 })!;
    expect(img.depth).toBeCloseTo(0.8);
    expect(img.sizeX).toBeCloseTo(3);
    expect(img.sizeZ).toBeCloseTo(7);
    expect(img.height).toBe(64);
    expect(img.width).toBe(Math.round((64 * 3) / 7));
    expect(at(img, 0, 0)).toBeCloseTo(1);
    expect(at(img, 1.3, 0)).toBe(0); // the margin is open water
  });

  it("put the forward end at the top and the node's -X side at the left", () => {
    // A keel that deepens toward the bow (+Z) and is deeper to port (-X): two boxes.
    const img = bakeFootprintImage([box(-1, -0.4, -3, 1, 1, 3), box(-1, -1, 1, 0, 1, 3)], { margin: 0, resolution: 60 })!;
    const topLeft = img.pixels[2 * img.width + 2]!, topRight = img.pixels[2 * img.width + img.width - 3]!;
    const bottomLeft = img.pixels[(img.height - 3) * img.width + 2]!;
    expect(topLeft).toBeCloseTo(1); // bow, port: the deep box
    expect(topRight).toBeCloseTo(0.4);
    expect(bottomLeft).toBeCloseTo(0.4);
  });

  it("take the underside only: a deck overhanging open water, and anything above the waterline, press nothing", () => {
    const img = bakeFootprintImage([box(-1, -1, -2, 1, 0.5, 2), box(-2, 0.9, -2, 2, 1, 2), box(-0.2, 2, -0.2, 0.2, 8, 0.2)], { margin: 0 })!;
    expect(img.sizeX).toBeCloseTo(2); // the deck and the mast don't widen it
    expect(at(img, 0, 0)).toBeCloseTo(1);
  });

  it("follow the matrix it's given, and is null when nothing reaches below the waterline", () => {
    const turned = bakeFootprintImage([box(-1, -1, -3, 1, 1, 3, [0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1])], { margin: 0 })!;
    expect(turned.sizeX).toBeCloseTo(6);
    expect(turned.sizeZ).toBeCloseTo(2);
    expect(bakeFootprintImage([box(-1, 0.5, -1, 1, 2, 1)])).toBeNull();
    expect(bakeFootprintImage([box(-1, -1, -1, 1, 1, 1)], { waterline: -2 })).toBeNull();
  });
});
