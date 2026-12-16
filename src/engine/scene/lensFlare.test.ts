import { describe, it } from "vitest";

describe("lens flare assets (ADR 0785 §4.2)", () => {
  it.todo("defaultLensFlareElement gives every field its default, for each element type");
  it.todo("parseLensFlare round-trips lensFlareJSON for every element type and distribution");
  it.todo("a missing field reads its default with no problem; a bad value is reported and read as its default (each field)");
  it.todo("an unknown type or distribution is reported; counts, sides and ranges are held to their limits with a problem");
  it.todo("a wrong or missing header fails with checkFormat's message and ok false");
  it.todo("formatLensFlare writes formatJson text, format first, colours as hex");
});
