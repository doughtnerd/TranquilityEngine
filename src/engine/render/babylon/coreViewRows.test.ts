// The view rows' requests path (task B16): with `ViewSource.planViews` on, the rows of the mesh feature's views come
// from the core's plan (`CoreHost.planViews`) and say what the hand-written rows say; off, nothing changes.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LOD_GROUP, LOD_GROUP_FLAGS, VIEW, VIEW_FLAGS, VIEW_KIND_CAMERA, VIEW_KIND_SCENE, VIEW_PARAMS } from "../core/abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "../core/CoreHost";
import { renderCoreSwitches } from "../core/flags";
import { Occluders } from "../core/Occluders";
import type { VisibilityResult, VisibilityView } from "../visibility/types";
import { makeView } from "../visibility/views";
import type { CoreMeshRows } from "./coreMeshRows";
import { CoreViewRows, type LodSource, type ViewSource } from "./coreViewRows";
import type { FeatureView } from "./feature";
import { viewFor } from "./featureIds.testSupport";

function capacities(): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0 };
}

function inputs(frame: number, viewCount = 0): FrameInputs {
  return { frame, dt: 1 / 60, time: frame / 60, viewCount, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}

/** No drawables: the rows of views alone (and an occluders' writer with nothing to declare, for the occlusion stage). */
const meshes = { drawables: 0, fading: 0, batchCount: 0, submeshesMost: 0, occluders: new Occluders() } as unknown as CoreMeshRows;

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

// Task B23: what the core's LOD stage reads of the views and the service's groups. Table 20 (each row's parameters),
// the view flags it reads, each row's view and projection matrices on the hand-written path, and the service's
// groups as rows of the LOD group table, written when they change, with the stage asked for while extraction is on.
describe("the view rows for the core's LOD stage (task B23)", () => {
  /** A stand-in for the visibility service's readers: two groups at indices 0 and 2 (1 is a lone member's). */
  function lodSource(): LodSource & { groups: (object | null)[]; input: { sphere: Float32Array; size: Float32Array; heights: Float32Array; heightStart: Uint32Array; heightCount: Uint8Array; forceLevel: Int16Array; fadeDuration: Float32Array; count: number }; membershipNow: number; follows: Map<VisibilityResult, VisibilityResult> } {
    const groups = [{}, null, {}];
    const input = {
      count: 3,
      sphere: new Float32Array([1, 2, 3, 0.5, 0, 0, 0, 0, -4, 0, 9, 2]),
      size: new Float32Array([1, 0, 4]),
      heights: new Float32Array([0.5, 0.2, 0.05, 0, 0.6, 0.3]),
      heightStart: new Uint32Array([0, 3, 4]),
      heightCount: new Uint8Array([3, 1, 2]),
      forceLevel: new Int16Array([-1, -1, 1]),
      fadeDuration: new Float32Array([0.3, 0, 0]),
    };
    const follows = new Map<VisibilityResult, VisibilityResult>();
    const me = {
      groups,
      input,
      membershipNow: 1,
      follows,
      get membership() {
        return me.membershipNow;
      },
      get groupIndices() {
        return groups.length;
      },
      get groupInput() {
        return input;
      },
      lodGroupAt: (i: number) => groups[i] ?? null,
      lodGroupEntityAt: (i: number) => (groups[i] ? 40 + i : -1),
      clock: 2.5,
      previewGroup: 2,
      previewLevel: 1,
      followed: (r: VisibilityResult) => follows.get(r) ?? null,
    };
    return me;
  }
  const resultOf = (view: VisibilityView): VisibilityResult => ({ view, levels: new Uint8Array(4), casterLevels: new Uint8Array(4), hidden: new Uint8Array(4), fade: new Float32Array(4) });

  async function run(lod: ReturnType<typeof lodSource> | null, extraction: boolean) {
    const host = await CoreHost.create([]);
    made.push(host);
    renderCoreSwitches.extraction = extraction;
    const rows = new CoreViewRows({ ...source(false), lod: () => lod }, meshes);
    const scene = new BabylonScene(new NullEngine());
    const camera = new TargetCamera("cam", new Vector3(1, 2, -10), scene);
    camera.layerMask = 0x5;
    camera.setTarget(new Vector3(1, 2, 0));
    const [a, b] = views();
    const probe = makeView({ key: "p/probe", kind: "probe", position: [0, 1, 0], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 50, widthPx: 64, heightPx: 64, persistent: false, occlusion: true });
    const mirror = { ...makeView({ key: "m/camera", kind: "camera", position: [1, -2, -10], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: 1, orthoHalfHeight: 0, near: 0.1, far: 50, widthPx: 160, heightPx: 90, persistent: false, occlusion: false }), levelsFrom: "parent" as const, levelOffset: 1 };
    const results = [resultOf(a!), resultOf(b!), resultOf(probe), resultOf(mirror)];
    lod?.follows.set(results[3]!, results[0]!);
    const listed: FeatureView[] = [
      { view: viewFor(camera), camera, visibility: a!, result: results[0]! },
      { view: null, camera: null, visibility: b!, result: results[1]! },
      { view: null, camera: null, visibility: probe, result: results[2]! },
      { view: null, camera: null, visibility: mirror, result: results[3]! },
    ];
    let n = 0;
    const step = () => {
      n++;
      rows.record(listed, results[0]!, [false, false, false, false], null);
      const c = capacities(), f = inputs(n);
      rows.prepare(host, c, f);
      expect(host.beginFrame(c, f)).toBe(true);
      rows.write(host);
      expect(host.plan().refused).toBe(false);
      return { c, f };
    };
    return { host, rows, camera, step, cleanup: () => scene.dispose() };
  }

  afterEach(() => {
    renderCoreSwitches.extraction = false;
  });

  it("writes each row's parameters, the flags the LOD stage reads and each row's matrices on the hand-written path", async () => {
    const lod = lodSource();
    const { host, step, camera, cleanup } = await run(lod, true);
    step();
    const v = host.table(VIEW), p = host.table(VIEW_PARAMS);
    const [a, b] = views();
    // the scene view is orthographic; the probe and the mirror keep nothing from frame to frame; the probe occludes
    expect([0, 1, 2, 3].map((r) => v.flags[r]! & (VIEW_FLAGS.ORTHOGRAPHIC | VIEW_FLAGS.TRANSIENT | VIEW_FLAGS.OCCLUDE))).toEqual([0, VIEW_FLAGS.ORTHOGRAPHIC, VIEW_FLAGS.TRANSIENT | VIEW_FLAGS.OCCLUDE, VIEW_FLAGS.TRANSIENT]);
    expect([...p.eye.subarray(0, 6)]).toEqual([...a!.position, ...b!.position]);
    expect([p.fovY[0], p.orthoHalfHeight[1], p.near[0], p.far[1], p.sx[0], p.sy[1]]).toEqual([a!.fovY, 6, a!.near, b!.far, a!.sx, b!.sy]);
    // a camera draws its culling mask's layers, a view with no camera every node's
    expect(p.layerMask[0]).toBe(0x5);
    expect(p.layerMask[1]).toBe(0x7fffffff); // every node layer
    // the mirror takes row 0's levels one coarser; only the scene view previews (group index 2's row, level 1)
    expect([...p.lodParent.subarray(0, 4)]).toEqual([0, 0, 0, 1]);
    expect([...p.levelOffset.subarray(0, 4)]).toEqual([0, 0, 0, 1]);
    expect(p.previewGroup[0]).toBe(0);
    expect(p.previewGroup[1]).toBeGreaterThan(0);
    expect(p.previewLevel[1]).toBe(1);
    expect([p.targetHeight[0], p.targetHeight[1], p.targetWidth[2]]).toEqual([900, 600, 64]);
    // a row with a camera has its matrices; one without, the identity and its view-projection
    expect([...v.viewMatrix.subarray(0, 16)]).toEqual([...Float32Array.from(camera.getViewMatrix().m)]);
    expect([...v.projection.subarray(0, 16)]).toEqual([...Float32Array.from(camera.getProjectionMatrix().m)]);
    expect([...v.viewMatrix.subarray(16, 32)]).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    expect([...v.projection.subarray(16, 32)]).toEqual([...b!.viewProjection]);
    cleanup();
  });

  it("gives the service's groups rows, writes them when they change, and gives the frame the service's clock", async () => {
    const lod = lodSource();
    const { host, rows, step, cleanup } = await run(lod, true);
    expect(rows.lodGroupRow(0)).toBe(-1); // no frame yet: no row
    const first = step();
    // the table is reserved at the first frame's beginFrame: rows from the next
    expect(first.c.lodGroups).toBe(3);
    expect(first.f.time).toBe(2.5);
    step();
    const g0 = rows.lodGroupRow(0), g2 = rows.lodGroupRow(2);
    expect(g0).toBeGreaterThan(0);
    expect(g2).toBeGreaterThan(0);
    expect(g2).not.toBe(g0);
    expect([rows.lodGroupRow(1), rows.lodGroupRow(-1), rows.lodGroupRow(7)]).toEqual([0, 0, 0]);
    step(); // written in the frame they were made
    const t = host.table(LOD_GROUP);
    expect(t.flags[g0]! & LOD_GROUP_FLAGS.LIVE).toBe(LOD_GROUP_FLAGS.LIVE);
    expect([...t.sphere.subarray(g2 * 4, g2 * 4 + 4)]).toEqual([-4, 0, 9, 2]);
    expect([t.size[g2], t.count[g2], t.forceLevel[g2], t.owner[g2]]).toEqual([4, 2, 1, 42]);
    expect([...t.heights.subarray(g0 * 8, g0 * 8 + 4)].map((x) => Math.fround(x))).toEqual([0.5, 0.2, 0.05, 0].map(Math.fround));
    expect(t.fadeDuration[g0]).toBeCloseTo(0.3, 6);
    // a group whose input changed is written that frame
    lod.input.forceLevel[0] = 2;
    step();
    expect(host.table(LOD_GROUP).forceLevel[g0]).toBe(2);
    // a group index given to another group gives its row back and takes another, written the frame it is made
    lod.groups[0] = {};
    lod.membershipNow++;
    step();
    const again = rows.lodGroupRow(0);
    expect(again).toBeGreaterThan(0);
    expect(again).not.toBe(g0);
    const t2 = host.table(LOD_GROUP); // (a frame's views go stale at the next beginFrame)
    expect(t2.flags[again]! & LOD_GROUP_FLAGS.LIVE).toBe(LOD_GROUP_FLAGS.LIVE);
    expect(t2.forceLevel[again]).toBe(2);
    cleanup();
  });

  it("with extraction off still writes the rows (only the stage is not run)", async () => {
    const lod = lodSource();
    const { host, rows, step, cleanup } = await run(lod, false);
    step();
    step();
    expect(rows.lodGroupRow(0)).toBeGreaterThan(0);
    expect(host.table(LOD_GROUP).flags[rows.lodGroupRow(0)]! & LOD_GROUP_FLAGS.LIVE).toBe(LOD_GROUP_FLAGS.LIVE);
    cleanup();
  });

  it("with no visibility service has no groups", async () => {
    const { rows, step, cleanup } = await run(null, true);
    const { c } = step();
    expect(c.lodGroups ?? 0).toBe(0);
    expect(rows.lodGroupRow(0)).toBe(-1);
    cleanup();
  });
});
