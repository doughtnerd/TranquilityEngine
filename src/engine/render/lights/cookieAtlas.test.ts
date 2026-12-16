import { describe, it } from "vitest";

describe("the cookie atlas's allocator (ADR 0785 §2.2)", () => {
  it.todo("cookieTexels: rounds each side up to a power of two; scales a cookie above 512 down to 512 on its larger side, keeping its aspect; at least 4 a side");
  it.todo("cookieMipCount: down to the level whose shorter side is 4 texels (512² → 8 levels, 512 × 64 → 5)");
  it.todo("place: rectangles never overlap, keep a 4-texel border from each other and the atlas's edge, and stay inside the atlas");
  it.todo("place: the same id at the same size keeps its rectangle (and rectOf returns it) without a version change");
  it.todo("place: when full, evicts the least recently touched cookies first, reports them in `evicted`, and never one touched on the current frame");
  it.todo("place: returns null when the cookie can't fit even after evicting every cookie it may");
  it.todo("evict and clear free the space for new cookies, and change version");
  it.todo("every atlas size the tier allows (1024, 2048, 4096) fills with 512² cookies to its capacity");
  it.todo("allocates nothing on a repeated place of a placed cookie");
});
