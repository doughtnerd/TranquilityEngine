// The host's surface for the stages' tasks (seam T4): every method is built now (B2 was the last); what remains here
// is that the calls a frame already makes into the declared-ahead parts change nothing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { DRAWABLE, EXPORT_CLASS, MATERIAL } from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import type { ViewRequest } from "./ViewRequests";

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

const request: ViewRequest = {
  keyHash: 1, owner: 2, target: 0, post: 0, layerMask: 1, kind: 0, projection: 0, flags: 0, targetWidth: 640, targetHeight: 480,
  depth: 0, aspect: 0, fovY: 1, orthoSize: 0, near: 0.1, far: 100, rect: [0, 0, 1, 1], background: [0, 0, 0], world: new Float32Array(16),
};

describe("the host's surface for the stages' tasks", () => {
  it("runs frames as before: the import slots' release and high-water mark do nothing until built", async () => {
    const host = await CoreHost.create([]);
    made.push(host);
    // declared ahead by revision 6 (`CoreMemory`'s `DeclaredAhead`): wrapped, though the module has no such export yet
    const release = vi.spyOn(host.memory.call as unknown as Record<string, () => unknown>, "seam_texture_release");
    for (let frame = 1; frame <= 3; frame++) {
      expect(host.beginFrame(capacities({ drawables: 4 }), settings(frame))).toBe(true);
      expect(host.plan().refused).toBe(false);
    }
    expect(release).not.toHaveBeenCalled();
    expect(host.diagnostics().errorsLost).toBe(0);
  });
});
