import { describe, expect, it } from "vitest";
import type { SurfaceHandle } from "./feature/surfaceHandle";
import { canvasOf, htmlCanvasOf, surfaceOf } from "./webSurface";

/** A page canvas stand-in: draws through `getContext`, listens to events (a headless test has no DOM). */
const pageCanvas = () => ({ width: 4, height: 4, style: {}, getContext: () => null, addEventListener() {} }) as unknown as HTMLCanvasElement;

/** What a native host would hand over: a window id, not a canvas (design `api-and-models.md` §2.5). */
const nativeHandle = () => ({ kind: "native", window: 42n }) as unknown as SurfaceHandle;

describe("the web host's surface handle", () => {
  it("round-trips a canvas as the same object (no wrapper)", () => {
    const canvas = pageCanvas();
    const handle = surfaceOf(canvas);
    expect(handle as unknown).toBe(canvas);
    expect(canvasOf(handle)).toBe(canvas);
    expect(htmlCanvasOf(handle)).toBe(canvas);
    expect(surfaceOf(htmlCanvasOf(handle))).toBe(handle);
  });

  it("takes an OffscreenCanvas (a worker's surface) as a handle too", () => {
    const offscreen = { width: 4, height: 4, getContext: () => null } as unknown as OffscreenCanvas;
    expect(canvasOf(surfaceOf(offscreen))).toBe(offscreen);
  });

  it("refuses a handle another host made", () => {
    expect(() => canvasOf(nativeHandle())).toThrow(/not made by the web host/);
    expect(() => htmlCanvasOf(nativeHandle())).toThrow(/not made by the web host/);
    expect(() => canvasOf(7 as unknown as SurfaceHandle)).toThrow(/not made by the web host/);
    expect(() => canvasOf(null as unknown as SurfaceHandle)).toThrow(/not made by the web host/);
  });

  it("refuses an OffscreenCanvas where a page canvas (a DOM element) is needed", () => {
    class FakeOffscreen {
      getContext = () => null;
    }
    const original = (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
    (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = FakeOffscreen;
    try {
      const handle = surfaceOf(new FakeOffscreen() as unknown as OffscreenCanvas);
      expect(() => htmlCanvasOf(handle)).toThrow(/OffscreenCanvas/);
      expect(canvasOf(handle)).toBeInstanceOf(FakeOffscreen);
    } finally {
      (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = original;
    }
  });
});
