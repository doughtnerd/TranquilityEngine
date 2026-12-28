// The host's arithmetic for a view's pixels (`viewPixels.ts`) against the planner's (`render-plan`'s `rect.rs`), through
// the built core: each rectangle requested as a canvas camera's, planned, and its row's width and height read back
// (the correctness review's P7).
import { afterEach, describe, expect, it } from "vitest";
import { VIEW_KIND_CAMERA } from "../abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "../CoreHost";
import type { ViewRequest } from "../ViewRequests";
import { viewPixelSize } from "./viewPixels";

function capacities(): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 1, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0 };
}

function settings(frame: number): FrameInputs {
  return { frame, dt: 1 / 60, time: frame / 60, viewCount: 1, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
});

/** A canvas camera's request for `rect` on a target of `width` × `height`. */
function camera(rect: readonly number[], width: number, height: number): ViewRequest {
  const world = new Float32Array(16);
  world[0] = world[5] = world[10] = world[15] = 1;
  return {
    keyHash: 1, owner: 1, target: 0, post: 0, layerMask: 0xffff_ffff, kind: VIEW_KIND_CAMERA, projection: 0, flags: 0,
    targetWidth: width, targetHeight: height, depth: 0, aspect: 0, fovY: 1, orthoSize: 5, near: Math.fround(0.1), far: 1000,
    rect: [...rect], background: [0, 0, 0], world,
  };
}

/** Rectangles as cameras give them: split screen's cuts, whose thirds, sevenths and tenths no `f32` holds, and insets. */
function rectangles(): number[][] {
  const out: number[][] = [];
  for (const parts of [2, 3, 5, 7, 10]) {
    for (let at = 0; at < parts; at++) {
      out.push([at / parts, 0, 1 / parts, 1]); // side by side
      out.push([0, at / parts, 1, 1 / parts]); // one above another
    }
  }
  out.push([0.66, 0.62, 0.32, 0.34], [0.02, 0.04, 0.3, 0.34], [0.7, 0.1, 0.3, 0.7], [0.25, 0.25, 0.5, 0.5], [0, 0, 1, 1], [0.999, 0.999, 0.001, 0.001]);
  return out;
}

describe("a view's pixels as the host counts them", () => {
  it("are the planner's, rectangle by rectangle, on odd and even targets", async () => {
    const host = await CoreHost.create([]);
    made.push(host);
    const size = { width: 0, height: 0 };
    let frame = 0, checked = 0;
    for (const [width, height] of [[1281, 721], [1280, 720], [101, 101], [1919, 1079], [333, 5], [7, 3]] as const) {
      for (const rect of rectangles()) {
        expect(host.beginFrame(capacities(), settings(++frame))).toBe(true);
        expect(host.requestView(camera(rect, width, height))).toBe(0);
        expect(host.planViews()).toBe(1);
        const { columns: v } = host.plannedViews();
        viewPixelSize(size, { x: rect[0]!, y: rect[1]!, width: rect[2]!, height: rect[3]! }, width, height);
        expect([size.width, size.height], `${rect} on ${width} × ${height}`).toEqual([v.width[0], v.height[0]]);
        host.plan();
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(300);
  });

  it("gives split screen's halves of an odd width 641 and 640 pixels, where a width rounded alone gives 641 twice", () => {
    const size = { width: 0, height: 0 };
    expect(viewPixelSize(size, { x: 0, y: 0, width: 0.5, height: 1 }, 1281, 720)).toEqual({ width: 641, height: 720 });
    expect(viewPixelSize(size, { x: 0.5, y: 0, width: 0.5, height: 1 }, 1281, 720)).toEqual({ width: 640, height: 720 });
    // one above another on an odd height: the bottom view has the row the two would both claim
    expect(viewPixelSize(size, { x: 0, y: 0, width: 1, height: 0.5 }, 10, 101).height).toBe(51);
    expect(viewPixelSize(size, { x: 0, y: 0.5, width: 1, height: 0.5 }, 10, 101).height).toBe(50);
    expect([Math.round(0.5 * 1281), Math.round(0.5 * 101)]).toEqual([641, 51]);
  });

  it("answers 0 by 0 for a rectangle that covers no pixel", () => {
    expect(viewPixelSize({ width: 9, height: 9 }, { x: 0.2, y: 0.2, width: 0, height: 0.5 }, 100, 100)).toEqual({ width: 0, height: 0 });
    expect(viewPixelSize({ width: 9, height: 9 }, { x: Number.NaN, y: 0, width: 1, height: 1 }, 100, 100)).toEqual({ width: 0, height: 0 });
  });
});
