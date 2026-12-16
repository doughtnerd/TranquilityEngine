import { describe, it } from "vitest";

describe("lens flare layout and brightness (ADR 0785 §4.2)", () => {
  it.todo("layoutFlareElement: position 0 at the light, 1 at the centre, 2 mirrored; one copy writes LENS_FLARE_COPY_FLOATS floats");
  it.todo("layoutFlareElement: uniform copies spread evenly over `spread`; random ones are the same every call for a seed and differ by seed; curve follows positionCurve and scaleCurve");
  it.todo("layoutFlareElement: count is held to LENS_FLARE_MAX_COUNT; autoRotate adds the axis's angle to rotation");
  it.todo("lensFlareFade: the distance fade from start to end; none when start ≥ end; the screen-edge fade reaches 0 at the edge");
  it.todo("lensFlareLightScale: min(1, luminance), 0 for negative and NaN");
  it.todo("allocates nothing: layout writes into the caller's array");
});
