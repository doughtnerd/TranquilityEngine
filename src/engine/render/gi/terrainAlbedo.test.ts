// A terrain's one colour for GI's material rows: its layers' tint × texture mean, weighted by their splat shares.
import { describe, expect, it } from "vitest";
import { terrainAlbedo } from "./terrainAlbedo";

const fill = (n: number, rgba: number[]) => Uint8Array.from({ length: n * 4 }, (_, i) => rgba[i % 4]!);
const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 4));

describe("terrainAlbedo", () => {
  it("weights each layer's tint times its texture's sRGB-decoded mean by its splat share", () => {
    // 2 × 2 splat: three texels all layer 0, one all layer 1. Layer 0 white texture × tint 0.5; layer 1 grey 128 × 1.
    const splat = { resolution: 2, maps: [Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0])] };
    const grey = 0.21586; // srgbToLinear(128 / 255)
    const out = terrainAlbedo(
      [
        { tint: [0.5, 0.5, 0.5], texels: fill(4, [255, 255, 255, 255]) },
        { tint: [1, 1, 1], texels: fill(4, [128, 128, 128, 255]) },
      ],
      splat,
      [0, 0, 0],
    );
    close(out, [0.75 * 0.5 + 0.25 * grey, 0.75 * 0.5 + 0.25 * grey, 0.75 * 0.5 + 0.25 * grey]);
  });

  it("counts an unpainted texel as the first layer, a layer without a texture as its tint, and no layers as the fallback", () => {
    const blank = { resolution: 1, maps: [new Uint8Array(4)] };
    close(terrainAlbedo([{ tint: [0.1, 0.2, 0.3], texels: null }, { tint: [1, 1, 1], texels: null }], blank, [0, 0, 0]), [0.1, 0.2, 0.3]);
    close(terrainAlbedo([{ tint: [0.1, 0.2, 0.3], texels: null }], null, [0, 0, 0]), [0.1, 0.2, 0.3]);
    close(terrainAlbedo([], null, [0.5, 0.5, 0.5]), [0.5, 0.5, 0.5]);
  });

  it("reads a fifth layer's weight from the second splat map", () => {
    const maps = [new Uint8Array(4), Uint8Array.from([255, 0, 0, 0])];
    const layers = [0, 1, 2, 3, 4].map((i) => ({ tint: [i / 10, 0, 0] as [number, number, number], texels: null }));
    close(terrainAlbedo(layers, { resolution: 1, maps }, [0, 0, 0]), [0.4, 0, 0]);
  });
});
