import { describe, expect, it } from "vitest";
import { Graphics } from "./Graphics";
import { defaultGraphics } from "../core/graphics";

// ADR 0780 §3.3: `Graphics.frameStats` is one public object, reused for every frame (the renderer writes it in place,
// which `BabylonRenderer` does after each game frame; the night-city bench reads it through this getter).
describe("Graphics.frameStats", () => {
  it("is one object, the same at every read and across tier changes, empty before anything has drawn", () => {
    const stats = Graphics.frameStats;
    expect(Graphics.frameStats).toBe(stats);
    Graphics._configure(defaultGraphics());
    Graphics._apply("Low");
    expect(Graphics.frameStats).toBe(stats);
    expect(stats).toEqual({
      cpuMs: 0,
      gpuMs: Number.NaN,
      frameMs: 0,
      drawCalls: 0,
      triangles: 0,
      internalWidth: 0,
      internalHeight: 0,
      outputWidth: 0,
      outputHeight: 0,
      scale: 1,
      backend: "none",
    });
  });
});
