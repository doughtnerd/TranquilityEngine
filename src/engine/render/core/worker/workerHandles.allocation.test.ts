// What mapping the page's handles in the worker's rows allocates (D2: it runs each packet), in a file of its own so no
// other test has shaped the code's feedback first: frames whose packet wrote rows of every mapped table, then frames
// in which a map moved and every row that names a page handle is written again.
import { afterEach, describe, expect, it } from "vitest";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { CROWD_ARCHETYPE, LIGHTMAP, MATERIAL, MATERIAL_SURFACE_OPAQUE, STATUS_OK } from "../abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "../CoreHost";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { WorkerAssets } from "./workerAssets";
import { HandleMap } from "./workerHandles";

const ROWS = 32;
const PAGE_BUFFER = 41;

let host: CoreHost | null = null;
afterEach(() => {
  host?.dispose();
  host = null;
});

describe("mapping the page's handles in the worker's rows", () => {
  it.each([
    ["the packet wrote rows", false],
    ["a map moved as well", true],
  ])("allocates nothing, per row or per packet, when %s", { timeout: 120_000 }, async (_, moves) => {
    const core = (host = await CoreHost.create([], { device: "null", wholeFrame: true }));
    expect(core.attachNullDevice()).toBe(STATUS_OK);
    const buffers = new HandleMap();
    buffers.set(PAGE_BUFFER, 7);
    const assets = new WorkerAssets(buffers);
    const capacities: FrameCapacities = { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: ROWS + 1, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0, crowdArchetypes: ROWS + 1, lightmaps: ROWS + 1 };
    const settings: FrameInputs = { frame: 0, dt: 1 / 60, time: 0, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
    const materials: number[] = [], crowds: number[] = [], lightmaps: number[] = [];
    let handle = 7;
    const frame = (): void => {
      settings.frame++;
      core.beginFrame(capacities, settings);
      if (materials.length === 0) {
        for (let i = 0; i < ROWS; i++) {
          materials.push(core.alloc(MATERIAL.id));
          crowds.push(core.alloc(CROWD_ARCHETYPE.id));
          lightmaps.push(core.alloc(LIGHTMAP.id));
        }
      }
      for (let i = 0; i < ROWS; i++) {
        core.meshes.writeMaterial(materials[i]!, MATERIAL_SURFACE_OPAQUE, 0, 0, 0, [1, 1, 0, 0], 1);
        core.memory.views(MATERIAL).values[(materials[i]! & HANDLE_INDEX_MASK) * 4] = PAGE_BUFFER;
        core.memory.views(CROWD_ARCHETYPE).clips[core.meshes.markWritten(CROWD_ARCHETYPE, crowds[i]!)] = PAGE_BUFFER;
        core.memory.views(LIGHTMAP).light[core.meshes.markWritten(LIGHTMAP, lightmaps[i]!)] = 0;
      }
      if (moves) buffers.set(PAGE_BUFFER, (handle = handle === 7 ? 8 : 7));
      assets.mapRows(core, false);
      core.plan();
    };
    for (let i = 0; i < 2000; i++) frame();
    expect(await steadyAllocations(/render\/core\/worker\/worker(Handles|Assets)\.ts/, frame, { tries: 40 })).toEqual([]);
    expect(core.memory.views(CROWD_ARCHETYPE).clips[crowds[ROWS - 1]! & HANDLE_INDEX_MASK]).toBe(handle);
  });
});
