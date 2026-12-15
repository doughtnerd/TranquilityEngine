// ADR 0766 §1: transparent texels take the colour of their nearest visible neighbours, so filtering blends in the
// edge's own colour rather than whatever was under the alpha; alpha, and the visible texels, are left as they were.
import { describe, expect, it } from "vitest";
import { dilateTransparent, TRANSPARENT_BELOW } from "./dilate";

/** An RGBA8 image from a function of the texel. */
function image(width: number, height: number, texel: (x: number, y: number) => [number, number, number, number]): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(texel(x, y), (y * width + x) * 4);
  return data;
}

const at = (data: Uint8Array, width: number, x: number, y: number) => [...data.slice((y * width + x) * 4, (y * width + x) * 4 + 4)];

describe("colour dilation into transparent texels (ADR 0766)", () => {
  it("fills a hair cap's white ground with the hair's brown, all the way out, keeping alpha", () => {
    // A brown disc (opaque) on a white, fully transparent ground: the demo's hair texture in small.
    const w = 32, h = 24;
    const data = image(w, h, (x, y) => (Math.hypot(x - 10, y - 12) < 6 ? [90, 60, 40, 255] : [255, 255, 255, 0]));
    const alpha = data.filter((_, i) => i % 4 === 3);
    dilateTransparent(w, h, data);
    for (let i = 0; i < w * h; i++) expect([...data.slice(i * 4, i * 4 + 3)]).toEqual([90, 60, 40]);
    expect(data.filter((_, i) => i % 4 === 3)).toEqual(alpha);
  });

  it("gives each transparent texel its nearest visible colour, and leaves the visible texels alone", () => {
    // Left half red, right half blue, a transparent black band between them.
    const w = 9, h = 3;
    const data = image(w, h, (x) => (x < 3 ? [200, 0, 0, 255] : x >= 6 ? [0, 0, 200, 255] : [0, 0, 0, 0]));
    dilateTransparent(w, h, data);
    expect(at(data, w, 0, 1)).toEqual([200, 0, 0, 255]);
    expect(at(data, w, 8, 1)).toEqual([0, 0, 200, 255]);
    expect(at(data, w, 3, 1)).toEqual([200, 0, 0, 0]); // beside the red
    expect(at(data, w, 5, 1)).toEqual([0, 0, 200, 0]); // beside the blue
    expect(at(data, w, 4, 1)).toEqual([100, 0, 100, 0]); // as far from both: their average
  });

  it("counts near-zero alpha (lossy compression's noise) as transparent, and partial alpha above it as visible", () => {
    const data = new Uint8Array([90, 60, 40, 255, 255, 255, 255, TRANSPARENT_BELOW - 1, 255, 255, 255, TRANSPARENT_BELOW]);
    dilateTransparent(3, 1, data);
    expect(at(data, 3, 1, 0)).toEqual([173, 158, 148, TRANSPARENT_BELOW - 1]); // the average of its two visible neighbours
    expect(at(data, 3, 2, 0)).toEqual([255, 255, 255, TRANSPARENT_BELOW]);
  });

  it("leaves an image with no visible texels, or none transparent, as it is", () => {
    const clear = image(4, 4, (x) => [x * 10, 0, 0, 0]);
    const copy = clear.slice();
    dilateTransparent(4, 4, clear);
    expect(clear).toEqual(copy);
    const opaque = image(4, 4, (x, y) => [x * 10, y * 10, 5, 255]);
    const copy2 = opaque.slice();
    dilateTransparent(4, 4, opaque);
    expect(opaque).toEqual(copy2);
  });
});
