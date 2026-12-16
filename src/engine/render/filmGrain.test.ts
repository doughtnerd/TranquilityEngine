import { describe, expect, it } from "vitest";
import { FILM_GRAIN_DEFAULT_INTENSITY, FILM_GRAIN_DEFAULT_RESPONSE, FILM_GRAIN_PRESETS, FILM_GRAIN_TYPES } from "./filmGrain";

describe("film grain (ADR 0785 §4.5)", () => {
  it("has HDRP's choices and the record's preset sizes and defaults", () => {
    expect(FILM_GRAIN_TYPES).toEqual(["off", "fine", "medium", "large", "custom"]);
    expect(FILM_GRAIN_PRESETS).toEqual({ fine: 1, medium: 1.5, large: 2.5 });
    expect([FILM_GRAIN_DEFAULT_INTENSITY, FILM_GRAIN_DEFAULT_RESPONSE]).toEqual([0.3, 0.8]);
  });

  it.todo("grainSize scales each preset with the output's height (1080p as given, 4K twice)");
  it.todo("grainResponse: 1 at response 0; 1 − √luma at response 1; between, a lerp");
  it.todo("applyGrain: grain 0.5 changes nothing; black stays black; the change is c × (grain − 0.5) × 2 × intensity × response");
  it.todo("grainSeed and grainTextureOffset are the same for the same frame and differ between frames");
  it.todo("grainNoise is in 0–1, uniform enough over a tile, and the same for the same pixel and seed");
  it.todo("the KSL twins (FILM_GRAIN_KSL) match these mirrors through shaderSource's JS evaluation");
});
