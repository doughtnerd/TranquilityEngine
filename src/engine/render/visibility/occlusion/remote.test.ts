// ADR 0795: occlusion on a worker, both halves over a MessageChannel on this thread (the worker global is all
// `occlusion.worker.ts` adds): a view's request comes back answered with its arrays, one request a view is in flight,
// pooled arrays are reused, and a worker whose core can't load says so.
import { afterEach, describe, expect, it } from "vitest";
import { loadOcclusionCore, type OcclusionCoreLoader } from "./core";
import { edgeNeighbors } from "./neighbors";
import { worldOccluder, type OccluderGeometry } from "./occluders";
import { OcclusionRemote, serveOcclusion, type OcclusionPort, type OcclusionReply, type OcclusionRequest } from "./remote";
import { makeView } from "../views";


const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
/** A 40 × 40 wall at z = 4, facing a camera at z = -1 as a model mesh winds it. */
const WALL: OccluderGeometry = { positions: new Float32Array([-20, -20, 4, 20, -20, 4, 20, 20, 4, -20, 20, 4]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]), neighbors: edgeNeighbors([0, 1, 2, 0, 2, 3]), errors: new Float32Array(2), diagonal: 0 };
const view = makeView({ key: "main", kind: "camera", position: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 256, heightPx: 128, persistent: false, occlusion: true });
const camera = { near: view.near, far: view.far, sx: view.sx, sy: view.sy, eye: view.position };

const channels: MessageChannel[] = [];
afterEach(() => {
  for (const c of channels.splice(0)) {
    c.port1.close();
    c.port2.close();
  }
});

/** A remote whose worker side is served on this thread with `load`. */
function remoteOver(load: OcclusionCoreLoader): OcclusionRemote {
  const c = new MessageChannel();
  channels.push(c);
  serveOcclusion(c.port2 as unknown as OcclusionPort<OcclusionRequest, OcclusionReply>, load);
  return new OcclusionRemote(c.port1 as unknown as OcclusionPort<OcclusionReply, OcclusionRequest>);
}

/** Wait until `key`'s request has come back. */
async function answered(remote: OcclusionRemote, key: string): Promise<void> {
  for (let i = 0; i < 200 && remote.inFlight(key); i++) await new Promise((r) => setTimeout(r, 5));
  expect(remote.inFlight(key)).toBe(false);
}

/** One wall, and two boxes: one behind it (group 7), one beside it out of its shadow (group 9). */
function gathered() {
  const w = worldOccluder([WALL], IDENTITY, 0);
  return { occluders: [w], count: 1, boxes: new Float32Array([-1, -1, 9, 1, 1, 11, 40, -1, 9, 42, 1, 11]), groups: [7, 9], n: w.count };
}

describe("occlusion on a worker (ADR 0795)", () => {
  it("answers a view's request: the box behind the wall hidden, by group, with the eye and gather it was sent in", async () => {
    const remote = remoteOver(loadOcclusionCore);
    const g = gathered();
    remote.send("main", 12, 3, view, camera, 256, 128, g, g.n);
    expect(remote.inFlight("main")).toBe(true);
    expect(remote.answer("main")).toBeUndefined();
    await answered(remote, "main");
    const a = remote.answer("main")!;
    expect([a.m, a.frame, a.version, [...a.eye]]).toEqual([2, 12, 3, [0, 0, -1]]);
    expect([...a.groups.subarray(0, a.m)]).toEqual([7, 9]);
    expect([...a.hidden.subarray(0, a.m)]).toEqual([1, 0]);
    expect(a.tested).toBeGreaterThan(0);
  });

  it("reuses a pooled answer's arrays once a newer answer replaces it, and drops a forgotten view's", async () => {
    const remote = remoteOver(loadOcclusionCore);
    const g = gathered();
    remote.send("main", 1, 0, view, camera, 256, 128, g, g.n);
    await answered(remote, "main");
    const first = remote.answer("main")!;
    remote.send("main", 2, 0, view, camera, 256, 128, g, g.n);
    await answered(remote, "main");
    remote.send("main", 3, 0, view, camera, 256, 128, g, g.n);
    await answered(remote, "main");
    // The first answer went back to the pool when the second came, and carried the third request.
    expect(remote.answer("main")).toBe(first);
    expect(first.frame).toBe(3);
    remote.forget("main");
    expect(remote.answer("main")).toBeUndefined();
  });

  it("sends an occluder's triangles once: later requests name it by id, and it still hides what it did (ADR 0801)", async () => {
    const c = new MessageChannel();
    channels.push(c);
    serveOcclusion(c.port2 as unknown as OcclusionPort<OcclusionRequest, OcclusionReply>, loadOcclusionCore);
    const sent: { k: number; f: number }[] = [];
    const port = c.port1 as unknown as OcclusionPort<OcclusionReply, OcclusionRequest>;
    const tap: OcclusionPort<OcclusionReply, OcclusionRequest> = {
      postMessage: (q, transfer) => {
        sent.push({ k: q.k, f: q.f });
        port.postMessage(q, transfer);
      },
      set onmessage(h) {
        port.onmessage = h;
      },
      get onmessage() {
        return port.onmessage;
      },
    };
    const remote = new OcclusionRemote(tap);
    const g = gathered();
    remote.send("main", 1, 0, view, camera, 256, 128, g, g.n);
    await answered(remote, "main");
    remote.send("main", 2, 0, view, camera, 256, 128, g, g.n);
    await answered(remote, "main");
    expect(sent).toEqual([{ k: 1, f: 1 }, { k: 1, f: 0 }]);
    expect([...remote.answer("main")!.hidden.subarray(0, 2)]).toEqual([1, 0]);
  });

  it("says so when the worker's core can't load", async () => {
    const remote = remoteOver(() => Promise.resolve({ status: "unsupported" }));
    const g = gathered();
    remote.send("main", 1, 0, view, camera, 256, 128, g, g.n);
    await answered(remote, "main");
    expect(remote.unsupported).toBe(true);
    expect(remote.answer("main")).toBeUndefined();
  });
});
