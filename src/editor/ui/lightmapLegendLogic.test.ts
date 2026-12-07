// ADR 0690 §8: the lightmap views' legend labels and swatch colours.
import { describe, expect, it } from "vitest";
import { atlasColor, DENSITY_RAMP } from "../../engine/editor";
import { atlasLegend, densityLabel, hexCss } from "./lightmapLegendLogic";

describe("the lightmap legend (ADR 0690 §8)", () => {
  it("labels the density ramp's stops by their ratio to the target, the ends open", () => {
    expect(DENSITY_RAMP.map((s, i) => densityLabel(s.ratio, i, DENSITY_RAMP.length))).toEqual(["≤ ¼×", "½×", "1×", "2×", "≥ 4×"]);
  });

  it("writes colours as CSS hex and lists the first atlases in the charts view's colours", () => {
    expect(hexCss(0x35c43a)).toBe("#35c43a");
    expect(hexCss(0x00000f)).toBe("#00000f");
    expect(atlasLegend(2)).toEqual([
      { label: "Atlas 0", color: atlasColor(0) },
      { label: "Atlas 1", color: atlasColor(1) },
    ]);
  });
});
