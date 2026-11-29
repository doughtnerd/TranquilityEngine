// The shared time window (ADR 0488, 0501): the rules every zoomable time view builds with its own min span and follow.
// The Studio's instance is covered in `studio/components/timelineView.test.ts`, the mix timeline's in
// `plugins/audio/editor/mix/timelineModel.test.ts`.
import { describe, expect, it } from "vitest";
import { PAGE_FOLLOW, timelineModel, wheelZoomFactor } from "./timeWindow";

const w = timelineModel({ minSpan: 0.01, follow: PAGE_FOLLOW });
const share = (at: number, v: { start: number; end: number }) => (at - v.start) / (v.end - v.start);

describe("the time window", () => {
  it("keeps the zoom's time under the same pixel when the span stops at the narrowest", () => {
    const v = { start: 2, end: 6 };
    const z = w.zoom(v, 1e9, 3, 10);
    expect(z.end - z.start).toBeCloseTo(0.01, 12);
    expect(share(3, z)).toBeCloseTo(share(3, v), 9);
  });

  it("zooms out to the whole limit and back about the same time", () => {
    const out = w.zoom({ start: 4, end: 6 }, 1e-9, 5, 10);
    expect(out).toEqual({ start: 0, end: 10 });
    const v = { start: 4, end: 6 };
    const back = w.zoom(w.zoom(v, 0.5, 5, 10), 2, 5, 10);
    expect(back.start).toBeCloseTo(4, 9);
    expect(back.end).toBeCloseTo(6, 9);
  });

  it("ignores a zoom factor that isn't a positive finite number", () => {
    const v = { start: 2, end: 4 };
    for (const f of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) expect(w.zoom(v, f, 3, 10)).toEqual(v);
  });

  it("reads a limit that isn't a positive number as 0", () => {
    for (const limit of [0, -5, Number.NaN]) expect(w.clamp({ start: 3, end: 5 }, limit)).toEqual({ start: 0, end: 0.01 });
  });

  it("pins the view's end to the limit, keeping the span", () => {
    expect(w.pinEnd({ start: 0, end: 4 }, 10)).toEqual({ start: 6, end: 10 });
    expect(w.pinEnd({ start: 0, end: 40 }, 10)).toEqual({ start: 0, end: 10 });
    expect(w.pinEnd({ start: 2, end: 4 }, 0.001)).toEqual({ start: 0, end: 0.01 });
  });

  it("zooms a wheel's 100 px notch by e^0.2", () => {
    expect(wheelZoomFactor(-100)).toBeCloseTo(Math.exp(0.2), 12);
    expect(wheelZoomFactor(100) * wheelZoomFactor(-100)).toBeCloseTo(1, 12);
  });
});
