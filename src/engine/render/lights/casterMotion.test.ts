// ADR 0782 §3 (T10): 0741's mover rule, out of the cascade cache, shared by it and the virtual shadow maps' caster feed.
import { describe, expect, it } from "vitest";
import { CASTER_SETTLE_FRAMES, casterMotion, resetCasterMotion, settleAgain, stepCasterMotion } from "./casterMotion";

describe("the mover rule (ADR 0741, 0782 §3)", () => {
  it("counts a caster first seen as still, and a mover for its settle frames after it moves", () => {
    const m = casterMotion(10);
    expect(stepCasterMotion(m, 10, false, false)).toBe(true);
    expect(stepCasterMotion(m, 11, true, false)).toBe(false);
    // Moving from a first sight is moving again after settling: twice the base.
    const settle = 2 * CASTER_SETTLE_FRAMES;
    for (let f = 12; f < 11 + settle; f++) expect(stepCasterMotion(m, f, false, false)).toBe(false);
    expect(stepCasterMotion(m, 11 + settle, false, false)).toBe(true);
  });

  it("doubles the settle frames each time it moves again after settling, up to 16 times the base", () => {
    expect(settleAgain(CASTER_SETTLE_FRAMES)).toBe(2 * CASTER_SETTLE_FRAMES);
    expect(settleAgain(16 * CASTER_SETTLE_FRAMES)).toBe(16 * CASTER_SETTLE_FRAMES);
    const m = casterMotion(0);
    let frame = 0;
    stepCasterMotion(m, frame, false, false);
    const lengths: number[] = [];
    for (let k = 0; k < 6; k++) {
      stepCasterMotion(m, ++frame, true, false);
      let n = 1;
      while (!stepCasterMotion(m, ++frame, false, false)) n++;
      lengths.push(n);
    }
    expect(lengths).toEqual([2, 4, 8, 16, 16, 16].map((k) => k * CASTER_SETTLE_FRAMES));
  });

  it("keeps moving inside its settle frames without doubling again", () => {
    const m = casterMotion(0);
    stepCasterMotion(m, 0, false, false);
    stepCasterMotion(m, 1, true, false);
    for (let f = 2; f < 20; f++) stepCasterMotion(m, f, true, false);
    expect(m.settle).toBe(2 * CASTER_SETTLE_FRAMES);
  });

  it("counts one whose vertices always move as a mover whatever its matrix does, and doesn't double its settle", () => {
    const m = casterMotion(0);
    for (let f = 0; f < 100; f++) expect(stepCasterMotion(m, f, false, true)).toBe(false);
    expect(m.settle).toBe(CASTER_SETTLE_FRAMES);
    expect(stepCasterMotion(m, 100, false, false)).toBe(true);
  });

  it("sets a reused record back to a first sight", () => {
    const m = casterMotion(0);
    stepCasterMotion(m, 0, false, false);
    stepCasterMotion(m, 1, true, false);
    resetCasterMotion(m, 50);
    expect(m.settle).toBe(CASTER_SETTLE_FRAMES);
    expect(stepCasterMotion(m, 50, false, false)).toBe(true);
  });
});
