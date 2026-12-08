// ADR 0696: the editor's layer dropdowns, Unity's way: the Layer dropdown lists named layers by number, a mask dropdown
// reads Nothing, Everything, one name or Mixed, and ticking the last named layer gives Everything.
import { describe, expect, it } from "vitest";
import { layerChoices, maskLabel, withLayer } from "./layerChoices";

const LAYERS = ["Default", "TransparentFX", "", "", "Water"];

describe("layer dropdowns (ADR 0696)", () => {
  it("lists the named layers by number, plus an unnamed one a node is on", () => {
    expect(layerChoices(LAYERS).map((c) => c.label)).toEqual(["0: Default", "1: TransparentFX", "4: Water"]);
    expect(layerChoices(LAYERS, [7, 4]).map((c) => c.label)).toEqual(["0: Default", "1: TransparentFX", "4: Water", "Layer 7"]);
  });

  it("labels a mask as Unity does", () => {
    expect(maskLabel(0, LAYERS)).toBe("Nothing");
    expect(maskLabel(-1, LAYERS)).toBe("Everything");
    expect(maskLabel(1 | 2 | 16, LAYERS)).toBe("Everything"); // every named layer
    expect(maskLabel(16, LAYERS)).toBe("Water");
    expect(maskLabel(16 | 4, LAYERS)).toBe("Water"); // an unnamed layer's bit doesn't show
    expect(maskLabel(1 | 16, LAYERS)).toBe("Mixed…");
  });

  it("toggles one layer, and the last named one gives Everything", () => {
    expect(withLayer(-1, 4, false, LAYERS)).toBe(~16);
    expect(withLayer(0, 4, true, LAYERS)).toBe(16);
    expect(withLayer(1 | 2, 4, true, LAYERS)).toBe(-1);
  });
});
