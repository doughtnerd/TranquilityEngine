// What `Transforms` allocates in a steady frame (task B12), in a file of its own so no other test has shaped the code's
// feedback first: moved and still drawables written from doubles and through the writer's part, and the origin moving
// back and forth, with no sampled byte in the transform columns' or the mesh writer's functions.
import { describe, expect, it } from "vitest";
import { allocationsIn } from "../../tests/allocationProfile";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";

const DRAWABLES = 64;

function capacities(): FrameCapacities {
  return { drawables: DRAWABLES, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0 };
}

describe("Transforms allocates nothing in a steady frame", () => {
  it("writes moved and still drawables and rebases without a sampled byte", async () => {
    const host = await CoreHost.create([]);
    try {
      const settings: FrameInputs = { frame: 0, dt: 1 / 60, time: 0, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
      const caps = capacities();
      expect(host.beginFrame(caps, settings)).toBe(true);
      const t = host.transforms;
      const handles = new Uint32Array(DRAWABLES);
      for (let i = 0; i < DRAWABLES; i++) handles[i] = host.drawables.create(i + 1);
      const worlds = new Float64Array(DRAWABLES * 16);
      const relative = new Float32Array(16);
      relative[0] = relative[5] = relative[10] = relative[15] = 1;
      const origins = [Float64Array.of(0, 0, 0), Float64Array.of(1_000_448, 0, -1_000_448)];
      for (let i = 0; i < DRAWABLES; i++) {
        const at = i * 16;
        worlds[at] = worlds[at + 5] = worlds[at + 10] = worlds[at + 15] = 1;
        worlds[at + 12] = 1_000_000 + i;
      }
      let n = 0;
      const frame = (): void => {
        n++;
        t.setOrigin(origins[(n >> 3) & 1]!); // a rebase every eighth frame
        for (let i = 0; i < DRAWABLES; i++) {
          if (i < DRAWABLES / 2) worlds[i * 16 + 13] = n; // half move, half stand still
          t.writeWorld(handles[i]!, worlds, i * 16);
        }
        relative[12] = n & 1;
        host.drawables.setTransform(handles[0]!, 1, relative, 0);
        host.plan();
        settings.frame = n;
        host.beginFrame(caps, settings);
      };
      for (let i = 0; i < 4000; i++) frame();
      const allocated = await allocationsIn(/render\/core\/(Transforms|MeshWriter)\.ts/, () => {
        for (let i = 0; i < 400; i++) frame();
      }, { tries: 40 });
      expect(allocated).toEqual([]);
    } finally {
      host.dispose();
    }
  }, 120_000);
});
