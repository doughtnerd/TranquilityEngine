// What the frame's palette copy allocates (task B8: `reserve` allocates, the frame's copy nothing), in a file of its
// own so no other test has shaped the code's feedback first.
import { afterEach, describe, expect, it } from "vitest";
import { allocationsIn } from "../../tests/allocationProfile";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { PALETTE_JOINT_FLOATS } from "./Palettes";

const capacities: FrameCapacities = { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0 };
const settings: FrameInputs = { frame: 0, dt: 1 / 60, time: 0, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
});

describe("the palette copy allocates nothing in a steady frame", () => {
  it("copies a character's view and a crowd's block each frame without a sampled byte in Palettes.ts", async () => {
    const host = await CoreHost.create([]);
    made.push(host);
    const p = host.palettes;
    const maxBones = 64;
    const block = new Float32Array(100 * maxBones * PALETTE_JOINT_FLOATS).map((_, k) => k / 7);
    const character = block.subarray(0, 50 * PALETTE_JOINT_FLOATS);
    const one = p.allocate(50);
    const crowd = p.allocate(100 * maxBones);
    const padded = Array.from({ length: 60 * PALETTE_JOINT_FLOATS }, (_, k) => k);
    const other = p.allocate(60);
    settings.frame++;
    expect(host.beginFrame(capacities, settings)).toBe(true);
    host.plan();
    let sum = 0;
    const copy = (): void => {
      if (p.writePalette(one, character, 0, 50)) sum++;
      if (p.writePalette(crowd, block, 0, 100 * maxBones)) sum++;
      if (p.writePalette(other, padded, 0, 60)) sum++;
    };
    for (let i = 0; i < 2000; i++) copy();
    const allocated = await allocationsIn(/render\/core\/Palettes\.ts/, () => {
      for (let i = 0; i < 300; i++) copy();
    }, { tries: 20 });
    expect(allocated).toEqual([]);
    expect(sum).toBeGreaterThan(0);
  }, 120_000);
});
