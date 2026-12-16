import { describe, it } from "vitest";

describe("the DBuffer's packed texel (ADR 0785 §6.4–6.5)", () => {
  it.todo("packDBuffer of the cleared planes (DBUFFER_LAYOUT's clear values) is DBUFFER_NEUTRAL_TEXEL");
  it.todo("unpackDBuffer inverts packDBuffer within 8 bits per channel (albedo through sRGB) and 16 bits per octahedral axis");
  it.todo("the normal's length isn't stored: Nd = direction × (1 − normal weight)");
  it.todo("words follow DBUFFER_PACK_WORDS, bytes lowest first");
  it.todo("unpack allocates nothing (writes the caller's DBufferSample)");
  it.todo("the KSL twins (DBUFFER_KSL) match these mirrors through shaderSource's JS evaluation");
});
