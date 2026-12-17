import { describe, expect, it } from "vitest";
import { Graphics } from "./Graphics";
import { defaultGraphics } from "../core/graphics";
import { createFrameStats, takeGpuMsRead } from "./frameStats";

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
      clusterInstances: 0,
      clusters: 0,
      clusterTriangles: 0,
    });
  });

  // The renderer times the GPU only while someone reads `gpuMs` (each timed pass costs a read-back).
  it("notes reads of gpuMs, and only of gpuMs, for the renderer to ask once a frame", () => {
    const stats = Graphics.frameStats;
    takeGpuMsRead(stats);
    expect(takeGpuMsRead(stats)).toBe(false);
    void stats.cpuMs;
    void stats.triangles;
    expect(takeGpuMsRead(stats)).toBe(false);
    void stats.gpuMs;
    expect(takeGpuMsRead(stats)).toBe(true);
    expect(takeGpuMsRead(stats)).toBe(false); // asked: cleared
    void { ...stats }; // a copy (the editor's Stats view) reads it too
    expect(takeGpuMsRead(stats)).toBe(true);
  });

  it("keeps the value the renderer writes, and a write isn't a read", () => {
    const stats = createFrameStats();
    stats.gpuMs = 4.5;
    expect(takeGpuMsRead(stats)).toBe(false);
    expect(stats.gpuMs).toBe(4.5);
    expect(JSON.parse(JSON.stringify(stats)).gpuMs).toBe(4.5);
  });
});
