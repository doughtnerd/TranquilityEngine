// The Scene view's viewport size (ADR 0557): its first measure frames the scene; later ones keep the view.
import { describe, expect, it } from "vitest";
import { setViewportSize, view, viewportSize } from "./spatialScreen";
import { DEFAULT_VIEW } from "./viewTransform";

describe("the Spatial screen's viewport", () => {
  it("frames on the first measure only, even when the viewport is exactly the default size", () => {
    const panned = { cx: 5, cz: -3, ppm: 16 };
    view.value = panned;
    setViewportSize({ width: 800, height: 600 });
    expect(view.value).toEqual(DEFAULT_VIEW); // framed (no scene open: the default view)
    view.value = panned;
    setViewportSize({ width: 900, height: 600 });
    expect(view.value).toBe(panned);
    expect(viewportSize.value).toEqual({ width: 900, height: 600 });
  });
});
