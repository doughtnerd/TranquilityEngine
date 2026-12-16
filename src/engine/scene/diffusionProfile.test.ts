import { describe, it } from "vitest";

describe("diffusion profile assets (ADR 0785 §5.1)", () => {
  it.todo("defaultDiffusionProfile is the record's skin defaults (#d1593a, 3 mm, world scale 1, IOR 1.4, postScatter, power 1, black border, thick, white tint, 0.2–5 mm)");
  it.todo("the built-ins: skin as the default; foliage thin with short green scattering; wax; an unknown builtin: ref is null; each call a copy");
  it.todo("parseDiffusionProfile round-trips diffusionProfileJSON with every texturing and transmission mode");
  it.todo("a missing field reads its default; a bad value (worldScale ≤ 0, an unknown mode, a reversed thickness range) is reported and read as its default");
  it.todo("a wrong or missing header fails with checkFormat's message and ok false");
});
