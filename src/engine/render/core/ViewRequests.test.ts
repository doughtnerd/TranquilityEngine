// The frame's view requests (task B16): what `add` writes into the argument block, the limit, and the rows the core
// plans from them through the built module (`plan_views`).
import { afterEach, describe, expect, it } from "vitest";
import { DRAWABLE, GEOMETRY_TARGETS, STATUS_OK, VIEW_FLAGS, VIEW_KIND_CAMERA, VIEW_KIND_PREVIEW, VIEW_KIND_TEXTURE, VIEW_REQUEST, VIEW_REQUEST_FLAGS, WIRE_HEADER } from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { MAX_VIEW_REQUESTS, OUTCOME_BYTES, type ViewRequest } from "./ViewRequests";

function capacities(over: Partial<FrameCapacities> = {}): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0, ...over };
}

function settings(frame: number, viewCount = 0): FrameInputs {
  return { frame, dt: 1 / 60, time: frame / 60, viewCount, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
});

async function host(): Promise<CoreHost> {
  const h = await CoreHost.create([]);
  made.push(h);
  return h;
}

/** One kept request, refilled as a writer does. */
function camera(over: Partial<ViewRequest> = {}): ViewRequest {
  const world = new Float32Array(16);
  world[0] = world[5] = world[10] = world[15] = 1;
  world[14] = -10;
  return {
    keyHash: 0x1234_5678, owner: 7, target: 0, post: 0, layerMask: 0xffff_ffff, kind: VIEW_KIND_CAMERA, projection: 0, flags: 0,
    targetWidth: 1920, targetHeight: 1080, depth: 0, aspect: 0, fovY: Math.fround(Math.PI / 3), orthoSize: 5, near: Math.fround(0.1), far: 1000,
    rect: [0, 0, 1, 1], background: [0.25, 0.5, 0.75], world, ...over,
  };
}

describe("view requests (task B16)", () => {
  it("writes each request into the argument block back to back, as the ViewRequest record", async () => {
    const h = await host();
    expect(h.beginFrame(capacities({ views: 4 }), settings(1))).toBe(true);
    const a = camera({ keyHash: 0xfeed_beef, owner: 3, target: 9, post: 4, layerMask: -1, kind: VIEW_KIND_TEXTURE, projection: 1, flags: VIEW_REQUEST_FLAGS.POST | VIEW_REQUEST_FLAGS.BACKGROUND, targetWidth: 512, targetHeight: 256, depth: -2.5, aspect: 1.5, orthoSize: 3, rect: [0.25, 0.5, 0.5, 0.25], presentSurface: 0x8000_0003, geometryTargets: GEOMETRY_TARGETS.VIEW_DEPTH | GEOMETRY_TARGETS.VELOCITY });
    expect(h.requestView(a)).toBe(0);
    expect(h.requestView(camera({ keyHash: 2, depth: 1 }))).toBe(1);
    const memory = h.memory;
    memory.sync();
    const data = memory.data, at = memory.call.args_ptr() >>> 0, f = VIEW_REQUEST.fields;
    expect([data.getUint16(at + WIRE_HEADER.opcode, true), data.getUint16(at + WIRE_HEADER.version, true)]).toEqual([VIEW_REQUEST.opcode, VIEW_REQUEST.version]);
    expect([data.getUint32(at + f.keyHash.offset, true), data.getUint32(at + f.owner.offset, true), data.getUint32(at + f.target.offset, true), data.getUint32(at + f.post.offset, true), data.getUint32(at + f.layerMask.offset, true)]).toEqual([0xfeed_beef, 3, 9, 4, 0xffff_ffff]);
    expect([data.getUint8(at + f.kind.offset), data.getUint8(at + f.projection.offset), data.getUint16(at + f.flags.offset, true)]).toEqual([VIEW_KIND_TEXTURE, 1, VIEW_REQUEST_FLAGS.POST | VIEW_REQUEST_FLAGS.BACKGROUND]);
    expect([data.getUint16(at + f.targetWidth.offset, true), data.getUint16(at + f.targetHeight.offset, true)]).toEqual([512, 256]);
    expect([f.depth, f.aspect, f.fovY, f.orthoSize, f.near, f.far].map((x) => data.getFloat32(at + x.offset, true))).toEqual([-2.5, 1.5, Math.fround(Math.PI / 3), 3, Math.fround(0.1), 1000]);
    expect([0, 1, 2, 3].map((i) => data.getFloat32(at + f.rect.offset + i * 4, true))).toEqual([0.25, 0.5, 0.5, 0.25]);
    expect([0, 1, 2, 3].map((i) => data.getFloat32(at + f.background.offset + i * 4, true))).toEqual([0.25, 0.5, 0.75, 0]);
    expect(Array.from({ length: 16 }, (_, i) => data.getFloat32(at + f.world.offset + i * 4, true))).toEqual(Array.from(a.world));
    // layout revision 8's two fields after `world`
    expect([data.getUint32(at + f.presentSurface.offset, true), data.getUint16(at + f.geometryTargets.offset, true), data.getUint16(at + f.reserved.offset, true)]).toEqual([0x8000_0003, GEOMETRY_TARGETS.VIEW_DEPTH | GEOMETRY_TARGETS.VELOCITY, 0]);
    // the second, a stride on; a request that names neither writes zeros
    const b = at + VIEW_REQUEST.stride;
    expect([data.getUint32(b + f.keyHash.offset, true), data.getFloat32(b + f.depth.offset, true)]).toEqual([2, 1]);
    expect([data.getUint32(b + f.presentSurface.offset, true), data.getUint16(b + f.geometryTargets.offset, true)]).toEqual([0, 0]);
    expect(h.plan().refused).toBe(false);
  });

  it(`holds ${MAX_VIEW_REQUESTS} requests a frame with the outcome after them, and refuses past that; a new frame starts again`, async () => {
    expect(MAX_VIEW_REQUESTS).toBe(25); // 26 before layout revision 8 grew the record from 152 bytes to 160
    expect(MAX_VIEW_REQUESTS * VIEW_REQUEST.stride + OUTCOME_BYTES).toBeLessThanOrEqual(4096);
    const h = await host();
    h.beginFrame(capacities(), settings(1));
    const r = camera();
    for (let i = 0; i < MAX_VIEW_REQUESTS; i++) {
      r.keyHash = i;
      expect(h.requestView(r)).toBe(i);
    }
    expect(h.requestView(r)).toBe(-1);
    h.plan();
    h.beginFrame(capacities(), settings(2));
    expect(h.requestView(r)).toBe(0);
    h.plan();
  });
});

// Needs the module rebuilt with B16's `plan_views` (render-plan's `plan_block` behind the export): the coordinator runs
// it after the merge. Before that the export answers NotImplemented and `planViews` returns -1.
describe("views planned by the core (task B16; needs the module rebuilt with B16's plan_views)", () => {
  it("plans the requests into view rows from row 0, in draw order, and reports the count", async () => {
    const h = await host();
    expect(h.beginFrame(capacities({ views: 4 }), settings(1, 3))).toBe(true);
    h.requestView(camera({ keyHash: 30, owner: 3, depth: 2, rect: [0.5, 0.5, 0.5, 0.5] }));
    h.requestView(camera({ keyHash: 10, owner: 1, depth: 0 }));
    h.requestView(camera({ keyHash: 20, owner: 2, target: 5, kind: VIEW_KIND_TEXTURE, targetWidth: 256, targetHeight: 128, depth: -9 }));
    h.requestView(camera({ keyHash: 99, owner: 4, flags: VIEW_REQUEST_FLAGS.EDIT_MODE }));
    expect(h.planViews()).toBe(3);
    const { count, columns: v } = h.plannedViews();
    expect(count).toBe(3);
    // canvas by depth, then the render texture; the edit-mode camera draws nowhere
    expect([v.keyHash[0], v.keyHash[1], v.keyHash[2]]).toEqual([10, 30, 20]);
    expect([v.flags[0], v.flags[1], v.flags[2]]).toEqual([VIEW_FLAGS.MAIN, VIEW_FLAGS.UI_SCREEN, 0]);
    expect([v.width[0], v.height[0], v.width[1], v.height[1], v.width[2], v.height[2]]).toEqual([1920, 1080, 960, 540, 256, 128]);
    expect([...v.rect.subarray(4, 8)]).toEqual([0.5, 0.5, 0.5, 0.5]);
    expect([...v.rect.subarray(8, 12)]).toEqual([0, 0, 1, 1]);
    expect(v.clear[3]).toBe(1); // the first canvas view clears
    expect(v.clear[7]).toBe(0); // a later one without a background draws over it
    expect(v.clear[11]).toBe(1); // a texture view always clears
    expect(v.viewProjection[15]).toBeCloseTo(10); // -forward · position
    expect(new Set([v.viewId[0], v.viewId[1], v.viewId[2]]).size).toBe(3);
    h.plan();
  });

  it("writes layout revision 8's view columns: the request's surface and targets, the frame before's matrix and the origin's move", async () => {
    const h = await host();
    h.beginFrame(capacities({ views: 1 }), settings(1, 1));
    h.requestView(camera({ keyHash: 5, presentSurface: 9, geometryTargets: GEOMETRY_TARGETS.NORMAL }));
    expect(h.planViews()).toBe(1);
    let v = h.plannedViews().columns;
    const first = [...v.viewProjection.subarray(0, 16)];
    expect([v.presentSurface[0], v.geometryTargets[0]]).toEqual([9, GEOMETRY_TARGETS.NORMAL]);
    expect([...v.prevViewProjection.subarray(0, 16)]).toEqual(first); // a view's first frame has no motion
    expect([...v.viewport.subarray(0, 4)]).toEqual([0, 0, 1, 1]);
    expect([...v.originShift.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
    h.plan();
    const moved = settings(2, 1);
    moved.renderOrigin[0] = 64;
    h.beginFrame(capacities({ views: 1 }), moved);
    const world = new Float32Array(16);
    world[0] = world[5] = world[10] = world[15] = 1;
    world[12] = 3;
    h.requestView(camera({ keyHash: 5, presentSurface: 9, world }));
    expect(h.planViews()).toBe(1);
    v = h.plannedViews().columns;
    expect([...v.prevViewProjection.subarray(0, 16)]).toEqual(first);
    expect([...v.viewProjection.subarray(0, 16)]).not.toEqual(first);
    expect([...v.originShift.subarray(0, 4)]).toEqual([64, 0, 0, 0]);
    expect(v.geometryTargets[0]).toBe(0);
    h.plan();
  });

  it("keeps a view's id by its key from frame to frame, through a growth of the memory", async () => {
    const h = await host();
    h.beginFrame(capacities({ views: 2 }), settings(1, 2));
    h.requestView(camera({ keyHash: 1 }));
    h.requestView(camera({ keyHash: 2, depth: 1 }));
    expect(h.planViews()).toBe(2);
    const first = [h.plannedViews().columns.viewId[0], h.plannedViews().columns.viewId[1]];
    h.plan();
    expect(h.memory.call.scene_reserve(DRAWABLE.id, 200_000)).toBe(STATUS_OK); // the memory grows
    h.beginFrame(capacities({ views: 2 }), settings(2, 2));
    h.requestView(camera({ keyHash: 2 }));
    expect(h.planViews()).toBe(1);
    const planned = h.plannedViews();
    expect([planned.count, planned.columns.keyHash[0], planned.columns.viewId[0]]).toEqual([1, 2, first[1]]);
    h.plan();
  });

  it("plans the preview inset last, and nothing for a frame with no drawing camera", async () => {
    const h = await host();
    h.beginFrame(capacities({ views: 2 }), settings(1, 2));
    h.requestView(camera({ keyHash: 1, owner: 1 }));
    h.requestView(camera({ keyHash: 2, owner: 2, flags: VIEW_REQUEST_FLAGS.EDIT_MODE, projection: 1 }));
    h.requestView(camera({ keyHash: 3, owner: 2, kind: VIEW_KIND_PREVIEW, flags: VIEW_REQUEST_FLAGS.PREVIEW_UI, rect: [0.7, 0.05, 0.25, 0.25], aspect: 1.5 }));
    expect(h.planViews()).toBe(2);
    const v = h.plannedViews().columns;
    expect([v.keyHash[1], v.kind[1], v.flags[1]]).toEqual([3, VIEW_KIND_PREVIEW, VIEW_FLAGS.UI_PREVIEW | VIEW_FLAGS.ORTHOGRAPHIC]);
    expect([v.width[1], v.height[1]]).toEqual([Math.round(270 * 1.5), 270]);
    h.plan();
    h.beginFrame(capacities(), settings(2));
    h.requestView(camera({ flags: VIEW_REQUEST_FLAGS.EDIT_MODE }));
    expect(h.planViews()).toBe(0);
    expect(h.plannedViews().count).toBe(0);
    h.plan();
  });
});
