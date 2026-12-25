// What the renderer's own stores into `Graphics.frameStats` allocate (`BabylonRenderer.writeFrameStats` writes every
// field each frame; its comment says it allocates nothing). In a file of its own so no other test has shaped the code's
// feedback first. The object must stay in V8's fast mode: in dictionary mode each number stored into it is a heap box.
import { describe, expect, it } from "vitest";
import { allocationsIn } from "../tests/allocationProfile";
import { createFrameStats, takeGpuMsRead, takeLightEnergyRead, writeLightStats, type MutableFrameStats } from "./frameStats";

/** The many-lights counters the renderer reads from its feature: one object, as the feature keeps its own. */
const counters = { lights: 0, gridIndices: 0, pagesRequested: 0, energy: 0, referenceFrames: 0, late: 2 };

/** Every store of `writeFrameStats`, with a number that is a new double each time. */
function writeLikeTheRenderer(s: MutableFrameStats, n: number): void {
  const x = n * 0.37 + 0.5;
  s.cpuMs = x;
  s.gpuMs = x + 1;
  s.passMs = null;
  s.frameMs = x + 2;
  s.syncMs = x + 3;
  s.syncParts = "";
  s.prepareMs = x + 4;
  s.passesMs = x + 5;
  s.submitMs = x + 6;
  s.drawListsMs = x + 7;
  s.coreSeamMs = x + 8;
  s.shadersMade = n & 7;
  s.pipelinesMade = n & 3;
  s.drawCalls = n;
  s.triangles = n * 3;
  s.internalWidth = x + 9;
  s.internalHeight = x + 10;
  s.outputWidth = x + 11;
  s.outputHeight = x + 12;
  s.scale = x / 1000;
  s.backend = "webgpu";
  s.clusterInstances = n;
  s.clusters = n;
  s.clusterTriangles = n;
  counters.lights = n;
  counters.gridIndices = n;
  counters.pagesRequested = n;
  counters.energy = x + 13;
  counters.referenceFrames = n & 63;
  writeLightStats(s, counters);
}

describe("the renderer's stores into the frame stats", () => {
  it("allocate nothing, the three observed members' included", async () => {
    const stats = createFrameStats();
    let n = 0;
    const frame = (): void => {
      writeLikeTheRenderer(stats, ++n);
      takeGpuMsRead(stats);
      takeLightEnergyRead(stats);
    };
    for (let i = 0; i < 4000; i++) frame();
    const allocated = await allocationsIn(/render\/(frameStats|frameStats\.allocation\.test)\.ts/, () => {
      for (let i = 0; i < 400; i++) frame();
    }, { tries: 40 });
    expect(allocated).toEqual([]);
    expect(stats.cpuMs).toBeGreaterThan(0);
  }, 120_000);

  it("still notes a read of gpuMs, passMs and lightEnergy, and keeps its numbers", () => {
    const stats = createFrameStats();
    takeGpuMsRead(stats);
    stats.gpuMs = 4.5;
    stats.lightEnergy = 0.25;
    expect(takeGpuMsRead(stats)).toBe(false); // a store is no read
    expect(takeLightEnergyRead(stats)).toBe(false);
    expect([stats.gpuMs, stats.lightEnergy]).toEqual([4.5, 0.25]);
    expect(takeGpuMsRead(stats)).toBe(true);
    expect(takeLightEnergyRead(stats)).toBe(true);
    void stats.passMs;
    expect(takeGpuMsRead(stats)).toBe(true);
  });
});
