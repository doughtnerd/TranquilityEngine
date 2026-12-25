// The host's surface for the stages' tasks (seam T4 and its refresh before wave 4, T4r): every method a later task
// fills says which task, and calls nothing of the module until then (the coordinator removes a task's lines when it is
// built); the calls a frame already makes into those parts change nothing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { CAPACITIES, DRAWABLE, EXPORT_CLASS } from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { HANDLE_INDEX_MASK } from "./MeshWriter";

function capacities(over: Partial<FrameCapacities> = {}): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0, ...over };
}

function settings(frame: number): FrameInputs {
  return { frame, dt: 1 / 60, time: frame / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
  vi.restoreAllMocks();
});

describe("the host's surface for the stages' tasks", () => {
  it("says which task fills each method of wave 4's parts, and calls nothing of the module before", async () => {
    const host = await CoreHost.create([]);
    made.push(host);
    expect(host.beginFrame(capacities({ drawables: 4 }), settings(1))).toBe(true);
    const handle = host.drawables.create(7);
    const spies = Object.keys(EXPORT_CLASS).map((name) => vi.spyOn(host.memory.call as unknown as Record<string, () => unknown>, name));
    const epoch = host.memory.epoch;
    const hits = { count: 0, drawables: new Uint32Array(4), submeshes: new Uint32Array(4), distances: new Float32Array(4) };
    const grid = { originX: 0, originZ: 0, iStep: [1, 0] as const, jStep: [0, 1] as const, columns: 2, rowStart: 0, rowEnd: 2, top: 10, bottom: -10 };
    const unbuilt: [string, () => unknown][] = [
      ["B12", () => host.transforms.setOrigin([0, 0, 0])],
      ["B12", () => host.transforms.writeWorld(handle, new Float64Array(16), 0)],
      ["B8", () => host.palettes.allocate(16)],
      ["B8", () => host.palettes.free(0)],
      ["B8", () => host.palettes.writePalette(0, new Float32Array(12), 0, 1)],
      ["B10", () => host.queries.ray({ origin: [0, 0, 0], direction: [0, 0, 1], length: Infinity }, 1, hits)],
      ["B10", () => host.queries.bounds(handle, new Float32Array(6))],
      ["B10", () => host.queries.rect({ view: 0, x: 0, y: 0, width: 1, height: 1 }, 1, new Uint32Array(4))],
      ["B10", () => host.queries.castRaysDown(grid, 1, { height: new Float32Array(4), inside: new Uint8Array(4) })],
    ];
    for (const [task, call] of unbuilt) expect(call, task).toThrow(new RegExp(`not built until ${task} `));
    for (const spy of spies) expect(spy, spy.getMockName()).not.toHaveBeenCalled();
    expect(host.memory.epoch).toBe(epoch);
    host.plan();
  });

  it("the drawable writer's two parts do what the proof does until B12 and B8: the matrix as given, no palette, no arena", async () => {
    const host = await CoreHost.create([]);
    made.push(host);
    // what the core is handed, read as frame_begin is called (the argument block is reused after it)
    const joints: number[] = [];
    const frameBegin = host.memory.call.frame_begin;
    vi.spyOn(host.memory.call, "frame_begin").mockImplementation((at: number, settingsAt: number) => {
      joints.push(host.memory.data.getUint32(at + CAPACITIES.fields.paletteJoints.offset, true));
      return frameBegin(at, settingsAt);
    });
    expect(host.beginFrame(capacities({ drawables: 4 }), settings(1))).toBe(true);
    expect(joints).toEqual([0]);
    expect(host.sent.paletteJoints).toBe(0);
    const handle = host.drawables.create(7);
    const world = Float32Array.from({ length: 16 }, (_, i) => i + 1);
    host.drawables.setTransform(handle, 7, world);
    host.drawables.setPalette(handle, 7, true);
    expect(host.plan().refused).toBe(false);
    const row = handle & HANDLE_INDEX_MASK;
    const views = host.memory.views(DRAWABLE);
    expect([...views.world.subarray(row * 16, row * 16 + 16)]).toEqual([...world]);
    expect([views.skinPalette[row], views.skinMeshInstance[row]]).toEqual([0, 0]);
  });

  it("runs frames as before: the import slots' release and high-water mark do nothing until built", async () => {
    const host = await CoreHost.create([]);
    made.push(host);
    const release = vi.spyOn(host.memory.call as unknown as Record<string, () => unknown>, "seam_texture_release");
    for (let frame = 1; frame <= 3; frame++) {
      expect(host.beginFrame(capacities({ drawables: 4 }), settings(frame))).toBe(true);
      expect(host.plan().refused).toBe(false);
    }
    expect(release).not.toHaveBeenCalled();
    expect(host.diagnostics().errorsLost).toBe(0);
  });
});
