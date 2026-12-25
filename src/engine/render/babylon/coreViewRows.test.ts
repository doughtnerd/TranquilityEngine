// The view rows' requests path (task B16): with `ViewSource.planViews` on, the rows of the mesh feature's views come
// from the core's plan (`CoreHost.planViews`) and say what the hand-written rows say; off, nothing changes.
import { afterEach, describe, expect, it, vi } from "vitest";
import { VIEW, VIEW_FLAGS, VIEW_KIND_CAMERA, VIEW_KIND_SCENE } from "../core/abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "../core/CoreHost";
import type { VisibilityView } from "../visibility/types";
import { makeView } from "../visibility/views";
import type { CoreMeshRows } from "./coreMeshRows";
import { CoreViewRows, type ViewSource } from "./coreViewRows";
import type { FeatureView } from "./feature";

function capacities(): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0 };
}

function inputs(frame: number, viewCount = 0): FrameInputs {
  return { frame, dt: 1 / 60, time: frame / 60, viewCount, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}

/** No drawables: the rows of views alone. */
const meshes = { drawables: 0, fading: 0, batchCount: 0, submeshesMost: 0 } as unknown as CoreMeshRows;

function source(plan: boolean): ViewSource {
  return { culledOnGpu: () => false, slots: () => 4, fadeLevels: () => null, main: () => null, planViews: () => plan };
}

const s = Math.SQRT1_2;
function views(): VisibilityView[] {
  return [
    makeView({ key: "7/camera", kind: "camera", position: [1, 2, -10], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.fround(Math.PI / 3), orthoHalfHeight: 0, near: Math.fround(0.3), far: 500, widthPx: 1600, heightPx: 900, persistent: true, occlusion: false }),
    makeView({ key: "editor/sceneView", kind: "sceneView", position: [-4, 8, 3], right: [s, 0, -s], up: [0, 1, 0], forward: [s, 0, s], projection: "orthographic", fovY: 0, orthoHalfHeight: 6, near: Math.fround(0.1), far: 100, widthPx: 800, heightPx: 600, persistent: true, occlusion: false }),
  ];
}

const made: CoreHost[] = [];
afterEach(() => {
  for (const h of made.splice(0)) h.dispose();
  vi.restoreAllMocks();
});

/** One frame of the core with `rows` as its only feed, by the host's order: prepare, frame_begin, write, plan. */
async function frame(plan: boolean, viewCount = 0) {
  const host = await CoreHost.create([]);
  made.push(host);
  const rows = new CoreViewRows(source(plan), meshes);
  const listed: FeatureView[] = views().map((visibility) => ({ view: null, camera: null, visibility, result: null }));
  rows.record(listed, null, [false, false], null);
  const c = capacities(), f = inputs(1, viewCount);
  c.views = f.viewCount;
  rows.prepare(host, c, f);
  expect(host.beginFrame(c, f)).toBe(true);
  rows.write(host);
  const v = host.table(VIEW);
  const first = viewCount;
  const row = (i: number) => {
    const r = first + i;
    return {
      viewId: v.viewId[r]!, keyHash: v.keyHash[r]!, kind: v.kind[r]!, flags: v.flags[r]!, width: v.width[r]!, height: v.height[r]!,
      near: v.near[r]!, far: v.far[r]!, fovY: v.fovY[r]!, drScale: v.drScale[r]!, jitter: [...v.jitter.subarray(r * 2, r * 2 + 2)],
      vp: [...v.viewProjection.subarray(r * 16, r * 16 + 16)], planes: [...v.planes.subarray(r * 24, r * 24 + 24)],
      viewMatrix: [...v.viewMatrix.subarray(r * 16, r * 16 + 16)], projection: [...v.projection.subarray(r * 16, r * 16 + 16)], rect: [...v.rect.subarray(r * 4, r * 4 + 4)],
    };
  };
  const out = { rows: [row(0), row(1), row(2)], count: rows.viewCount };
  host.plan();
  host.dispose(); // the module holds one core: the next frame's host is another
  made.splice(made.indexOf(host), 1);
  return out;
}

/** The drawn width of each view: its height over its projection's aspect. */
const hand = (vs: VisibilityView[]) => vs.map((x) => ({ width: Math.round((x.heightPx * x.sy) / x.sx) }));

describe("the view rows' requests path (task B16)", () => {
  it("with the switch off, writes the rows by hand: a view's id is its row", async () => {
    const { rows, count } = await frame(false);
    expect(count).toBe(3); // the two views and the casters' own row
    expect(rows.map((r) => r.viewId)).toEqual([0, 1, 2]);
    const want = hand(views());
    expect([rows[0]!.width, rows[0]!.height, rows[1]!.width, rows[1]!.height]).toEqual([want[0]!.width, 900, want[1]!.width, 600]);
    expect(rows[1]!.kind).toBe(VIEW_KIND_SCENE);
  });

  it("with the switch on but the views after another feed's, writes them by hand", async () => {
    const { rows } = await frame(true, 1);
    expect(rows.map((r) => r.viewId)).toEqual([1, 2, 3]);
  });
});

// Needs the module rebuilt with B16's `plan_views`: the coordinator runs it after the merge. Before that the core
// refuses and the rows are written by hand (with a warning), so the ids below are the rows.
describe("the view rows' requests path, planned by the core (task B16; needs the module rebuilt with B16's plan_views)", () => {
  it("has the core plan the rows, which say what the hand-written rows say", async () => {
    const warn = vi.spyOn(console, "warn");
    const byHand = (await frame(false)).rows;
    const { rows, count } = await frame(true);
    expect(warn).not.toHaveBeenCalled();
    expect(count).toBe(3);
    // the core's handles of the keys, not the rows
    for (const r of rows) expect(r.viewId & 0x3fffff).toBeGreaterThan(0);
    expect(new Set(rows.map((r) => r.viewId)).size).toBe(3);
    expect(rows.map((r) => r.viewId)).not.toEqual([0, 1, 2]);
    for (let i = 0; i < 3; i++) {
      const a = rows[i]!, b = byHand[i]!;
      expect([a.keyHash, a.kind, a.flags, a.width, a.height, a.near, a.far, a.fovY, a.drScale]).toEqual([b.keyHash, b.kind, b.flags, b.width, b.height, b.near, b.far, b.fovY, b.drScale]);
      expect(a.jitter).toEqual([0, 0]);
      expect(a.vp).toEqual(b.vp); // the visibility view's own, to the bit
      expect(a.planes).toEqual(b.planes);
      expect(a.rect).toEqual([0, 0, 1, 1]);
    }
    expect(rows[0]!.kind).toBe(VIEW_KIND_CAMERA);
    expect(rows[2]!.flags & VIEW_FLAGS.CASTERS).toBe(VIEW_FLAGS.CASTERS);
    // the plan's own matrices: projection × view is the view's view-projection, within f32 rounding
    for (const r of rows) {
      for (let c = 0; c < 4; c++) {
        for (let k = 0; k < 4; k++) {
          let product = 0;
          for (let j = 0; j < 4; j++) product += r.projection[j * 4 + k]! * r.viewMatrix[c * 4 + j]!;
          expect(Math.abs(product - r.vp[c * 4 + k]!)).toBeLessThan(1e-4 * Math.max(1, Math.abs(r.vp[c * 4 + k]!)));
        }
      }
    }
  });
});
