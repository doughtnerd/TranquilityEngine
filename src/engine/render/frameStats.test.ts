import { describe, expect, it } from "vitest";
import { Graphics } from "./Graphics";
import { defaultGraphics } from "../core/graphics";
import { createFrameStats, takeGpuMsRead, takeLightEnergyRead, writeLightStats } from "./frameStats";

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
      passMs: null,
      frameMs: 0,
      syncMs: 0,
      syncParts: "",
      prepareMs: 0,
      passesMs: 0,
      submitMs: 0,
      drawListsMs: 0,
      coreSeamMs: 0,
      shadersMade: 0,
      pipelinesMade: 0,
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
      sampledLights: 0,
      lightGridIndices: 0,
      lightPagesRequested: 0,
      lightEnergy: 0,
      lightReferenceFrames: 0,
      lightCountersLate: 0,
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

  // ADR 0825: the passes are timed with the GPU, so reading them asks for the timing too, and they keep what the renderer wrote.
  it("notes reads of passMs as reads of the GPU timing, and hands back the record the renderer wrote", () => {
    const stats = createFrameStats();
    expect(takeGpuMsRead(stats)).toBe(false);
    expect(stats.passMs).toBeNull();
    expect(takeGpuMsRead(stats)).toBe(true);
    const record = { "gi / gi.trace": 2.5 };
    stats.passMs = record;
    expect(stats.passMs).toBe(record);
    expect(JSON.parse(JSON.stringify(stats)).passMs).toEqual(record);
  });

  // ADR 0783 §11: the many-lights pass measures its lighting's energy only while someone reads it.
  it("notes reads of lightEnergy apart from gpuMs, and carries the many-lights counters (zeros without them)", () => {
    const stats = createFrameStats();
    writeLightStats(stats, { lights: 520, gridIndices: 9000, pagesRequested: 40, energy: 1.25, referenceFrames: 64, late: 3 });
    expect(takeLightEnergyRead(stats)).toBe(false); // a write isn't a read
    expect([stats.sampledLights, stats.lightGridIndices, stats.lightPagesRequested, stats.lightReferenceFrames, stats.lightCountersLate]).toEqual([520, 9000, 40, 64, 3]);
    expect(takeLightEnergyRead(stats)).toBe(false);
    void stats.gpuMs;
    expect(takeLightEnergyRead(stats)).toBe(false);
    expect(stats.lightEnergy).toBe(1.25);
    expect(takeLightEnergyRead(stats)).toBe(true);
    expect(takeLightEnergyRead(stats)).toBe(false);
    writeLightStats(stats, null);
    expect({ ...stats }).toMatchObject({ sampledLights: 0, lightGridIndices: 0, lightPagesRequested: 0, lightEnergy: 0, lightReferenceFrames: 0, lightCountersLate: 0 });
  });

  it("keeps the value the renderer writes, and a write isn't a read", () => {
    const stats = createFrameStats();
    stats.gpuMs = 4.5;
    expect(takeGpuMsRead(stats)).toBe(false);
    expect(stats.gpuMs).toBe(4.5);
    expect(JSON.parse(JSON.stringify(stats)).gpuMs).toBe(4.5);
  });
});
