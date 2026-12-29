// Task W12b: what waits and what is refused of the page's cluster bytes and occluders in the worker
// (`workerClusters.ts`, `workerOccluders.ts`), over the core's null-device build, with the blocks the page's writers
// make: each thing kept is tried again until the end its file names, and each thing refused is counted and said once.
// That both draw, and are sent again to a worker in another's place, is `workerWorld.test.ts`'.
import { afterEach, describe, expect, it, vi } from "vitest";
import { OCCLUDER, OCCLUDER_GEOMETRY, STATUS_OK, TABLE_CLUSTER_MODEL, WIRE_HEADER } from "../abi";
import { buildClusterMesh } from "../../../models/clusters/index";
import type { ClusterMesh } from "../../../models/clusters/types";
import { coreBuffers } from "../coreBuffers";
import { CoreHost } from "../CoreHost";
import type { ClusterCalls } from "../CoreMemory";
import type { CoreFeed } from "../feeds";
import { clusterRecords } from "../frame/clusterRecords";
import type { HostBuffers } from "../HostBuffers";
import type { Upload } from "./protocol";
import { clusterPageKey } from "./pageClusters";
import { ClusterAnswer, WorkerClusters } from "./workerClusters";
import { WorkerOccluders } from "./workerOccluders";
import { WorkerRefusals } from "./workerRefusals";

const cores: CoreHost[] = [];
afterEach(() => {
  for (const core of cores.splice(0)) core.dispose();
  vi.restoreAllMocks();
});

const MODELS = 4;

async function worker() {
  const said: string[] = [], refusals = new WorkerRefusals((text) => said.push(text));
  const clusters = new WorkerClusters(refusals), occluders = new WorkerOccluders(refusals);
  const feed: CoreFeed = {
    part: null,
    prepare: (_h, c) => void ((c.clusterModels = MODELS), (c.clusterPages = 1)),
    write: (h) => {
      clusters.apply(h);
      occluders.apply(h);
    },
    apply() {},
    detach() {},
  };
  const host = await CoreHost.create([feed], { device: "null", wholeFrame: true });
  cores.push(host);
  expect(host.attachNullDevice()).toBe(STATUS_OK);
  expect(host.reserve(TABLE_CLUSTER_MODEL, MODELS)).toBe(true);
  let n = 0;
  return {
    host,
    said,
    refusals,
    tokens: clusters.tokens,
    clusterCalls: host.memory.call as unknown as ClusterCalls,
    frame(...uploads: Upload[]): void {
      clusters.take(host, uploads);
      occluders.take(uploads);
      n++;
      expect(host.frame({ frame: n, dt: 1 / 60, time: n / 60, origin: [0, 0, 0] }).refused).toBe(false);
      expect(host.executeFrame(0)).toBe(STATUS_OK);
      clusters.look(host);
    },
    /** What `framed` says of the store. */
    answer: () => clusters.answer(new ClusterAnswer()),
    /** The models and pages in the core's store. */
    store(): [number, number] {
      const words = new Uint8Array(48), at = (coreBuffers(host) as HostBuffers).staged(words);
      (host.memory.call as unknown as ClusterCalls).cluster_state(at, 48);
      host.memory.sync();
      return [host.memory.data.getUint32(at + 8, true), host.memory.data.getUint32(at + 4, true)];
    },
  };
}

let mesh: ClusterMesh | null = null;
/** A mesh the cluster builder made: a waving grid of 48 × 48 quads. */
async function built(): Promise<ClusterMesh> {
  if (mesh) return mesh;
  const n = 48, side = n + 1, count = side * side;
  const positions = Float32Array.from({ length: count * 3 }, (_, i) => {
    const x = Math.floor(i / 3) % side, z = Math.floor(i / 3 / side);
    return i % 3 === 0 ? x / n : i % 3 === 2 ? z / n : 0.05 * Math.sin(x * 0.7) * Math.cos(z * 0.9);
  });
  const normals = Float32Array.from({ length: count * 3 }, (_, i) => (i % 3 === 1 ? 1 : 0));
  const indices: number[] = [];
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const a = z * side + x, c = a + side;
      indices.push(a, c, a + 1, a + 1, c, c + 1);
    }
  }
  const streams = { positions, normals, uvs: new Float32Array(count * 2), uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] };
  return (mesh = (await buildClusterMesh({ streams, indices: Uint32Array.from(indices), groups: [] }, { maxError: 0, attributes: true, minTriangles: 0 }))!);
}

const records = (model: number, m: ClusterMesh): Upload => ({ kind: "clusterRecords", model, bytes: clusterRecords(m).slice().buffer as ArrayBuffer });
const page = (model: number, m: ClusterMesh, index: number): Upload => {
  const at = m.pages.byteOffset[index]!;
  return { kind: "clusterPage", model, page: index, bytes: m.pageBytes!.slice(at, at + m.pages.byteLength[index]!).buffer as ArrayBuffer };
};
const whole = (model: number, m: ClusterMesh): Upload[] => [records(model, m), ...Array.from({ length: m.pages.count }, (_, i) => page(model, m, i))];

describe("cluster bytes in the worker (W12b)", { timeout: 60_000 }, () => {
  it("go to the core under the page's row, whose token is kept until the page forgets the model", async () => {
    const m = await built(), w = await worker();
    w.frame(...whole(1, m), ...whole(2, m));
    expect(w.store()).toEqual([2, 2 * m.pages.count]);
    expect(w.tokens.get(1)).not.toBe(0);
    expect(w.tokens.get(2)).not.toBe(w.tokens.get(1));
    w.frame({ kind: "clusterPageFree", model: 1, page: 0 }, { kind: "clusterRecordsFree", model: 2 });
    expect([w.store(), w.tokens.get(2)]).toEqual([[1, m.pages.count - 1], 0]);
    // records sent anew take the place of those before, with the pages
    w.frame(records(1, m));
    expect([w.store(), w.refusals.count]).toEqual([[1, 0], 0]);
  });

  it("wait where the module has no memory for them, in order, and go in the frame that has; what is freed meanwhile does not", async () => {
    const m = await built(), w = await worker();
    const stage = vi.spyOn(w.host.memory.call as unknown as { buffer_stage(n: number): number }, "buffer_stage").mockReturnValue(0);
    w.frame(...whole(1, m), ...whole(2, m));
    w.frame({ kind: "clusterRecordsFree", model: 2 }, { kind: "clusterPageFree", model: 1, page: 1 });
    stage.mockRestore();
    const taken = vi.spyOn(w.clusterCalls, "cluster_records").mockClear();
    w.frame();
    expect(taken.mock.calls.map((c) => c[0])).toEqual([1]);
    expect(w.store()).toEqual([1, m.pages.count - 1]);
  });

  it("a page the pool has no room for is named until the page frees it or sends it again, counted once, and not offered again", async () => {
    const m = await built(), w = await worker();
    expect(w.answer(), "nothing held").toBeNull();
    const call = vi.spyOn(w.clusterCalls, "cluster_page").mockClear().mockReturnValueOnce(0);
    w.frame(records(1, m), page(1, m, 0));
    expect(w.store()).toEqual([1, 0]);
    w.frame();
    expect(call).toHaveBeenCalledTimes(1);
    expect(w.answer()).toEqual({ lost: 0, marks: 0, wanted: 0, limit: 128 * 1024 * 1024, waiting: 0, refusedRecords: null, refusedPages: [clusterPageKey(1, 0)], unwrittenPages: null });
    w.frame(page(1, m, 0));
    expect([w.answer()!.refusedPages, w.store(), w.refusals.count]).toEqual([null, [1, 1], 1]);
    call.mockReturnValueOnce(0);
    w.frame(page(1, m, 1));
    w.frame({ kind: "clusterPageFree", model: 1, page: 1 });
    expect([w.answer()!.refusedPages, w.store(), w.refusals.count]).toEqual([null, [1, 1], 2]);
  });

  it("a page whose write the device refused is taken out and named by its model's handle until the page answers", async () => {
    const m = await built(), w = await worker();
    const handle = 1 + (3 << 22); // (a row used before: the core names it by its row alone)
    w.frame(...whole(handle, m));
    const state = w.clusterCalls.cluster_state.bind(w.clusterCalls);
    let refused = 1;
    const evicted = vi.spyOn(w.clusterCalls, "cluster_page").mockClear();
    vi.spyOn(w.clusterCalls, "cluster_state").mockImplementation((at, length) => {
      const lost = state(at, length), words = new Uint32Array(w.host.memory.memory.buffer, at, length >>> 2);
      words[11] = refused;
      if (refused !== 0 && words.length > 12) words.set([1, 2], 12);
      return lost;
    });
    evicted.mockImplementationOnce(() => (refused = 0));
    w.frame();
    expect(evicted.mock.calls).toEqual([[handle, 2, 0, 0]]);
    expect([w.answer()!.unwrittenPages, w.refusals.count]).toEqual([[clusterPageKey(handle, 2)], 1]);
    w.frame({ kind: "clusterPageFree", model: handle, page: 2 });
    expect(w.answer()!.unwrittenPages).toBeNull();
  });

  it("more pages than a core takes in one frame follow with the next", async () => {
    const m = await built(), w = await worker();
    // the first page grown past half of what is staged: two of them do not go together
    const big = 20 * 1024 * 1024;
    const wide = { ...m, pages: { ...m.pages, byteLength: m.pages.byteLength.map((bytes, i) => (i === 0 ? big : bytes)) } } as ClusterMesh;
    const first = (model: number): Upload => ({ kind: "clusterPage", model, page: 0, bytes: new ArrayBuffer(big) });
    w.frame(records(1, wide), records(2, wide), first(1), first(2), page(2, m, 1));
    expect(w.store()).toEqual([2, 1]);
    expect(w.answer()!.waiting).toBe(2);
    w.frame();
    expect(w.answer()!.waiting).toBe(0);
    expect(w.store()).toEqual([2, 3]);
    expect(w.refusals.count).toBe(0);
  });

  it("records the core refuses are counted, said and named, and their pages kept from it, until the page frees or sends them again", async () => {
    const m = await built(), w = await worker();
    const call = vi.spyOn(w.clusterCalls, "cluster_records").mockClear();
    const broken: Upload = { kind: "clusterRecords", model: 1, bytes: new ArrayBuffer(64) };
    w.frame(records(2, m), broken, page(1, m, 0));
    w.frame(page(1, m, 1));
    expect([w.answer()!.refusedRecords, w.answer()!.refusedPages, w.answer()!.waiting]).toEqual([[1], null, 0]);
    expect([call.mock.calls.length, w.store(), w.refusals.count, w.tokens.get(1)]).toEqual([2, [1, 0], 1, 0]);
    expect(w.said).toHaveLength(1);
    expect(w.said[0]).toMatch(/a cluster mesh's records did not reach the worker's render core \(.+\): it draws as a plain mesh/);
    w.frame(...whole(1, m));
    expect([w.store(), w.answer()!.refusedRecords, w.refusals.count]).toEqual([[2, m.pages.count], null, 1]);
    w.frame(broken);
    expect(w.answer()!.refusedRecords).toEqual([1]);
    w.frame({ kind: "clusterRecordsFree", model: 1 });
    expect(w.answer()!.refusedRecords).toBeNull();
  });
});

/** Declares geometry `id` as `triangles` separate triangles, laid out as `Occluders.ts` does: the record, then its arrays. */
function geometry(id: number, triangles: number, index = 0): Upload {
  const f = OCCLUDER_GEOMETRY.fields, bytes = new ArrayBuffer(OCCLUDER_GEOMETRY.stride + triangles * (36 + 12 + 4 + 12)), v = new DataView(bytes);
  v.setUint16(WIRE_HEADER.opcode, OCCLUDER_GEOMETRY.opcode, true);
  v.setUint16(WIRE_HEADER.version, OCCLUDER_GEOMETRY.version, true);
  let at = OCCLUDER_GEOMETRY.stride;
  for (const [field, stride] of [[f.positions, 36], [f.indices, 12], [f.errors, 4], [f.neighbors, 12]] as const) {
    v.setUint32(field.offset, at, true);
    at += triangles * stride;
  }
  v.setUint32(f.vertexCount.offset, 3 * triangles, true);
  v.setUint32(f.triangleCount.offset, triangles, true);
  v.setFloat64(f.diagonal.offset, 1, true);
  new Uint32Array(bytes, v.getUint32(f.indices.offset, true), 3 * triangles).fill(index);
  new Uint32Array(bytes, v.getUint32(f.neighbors.offset, true), 3 * triangles).fill(0xffff_ffff);
  return { kind: "occluder", what: "geometry", id, bytes };
}

function occluder(id: number, ...geometries: number[]): Upload {
  const f = OCCLUDER.fields, bytes = new ArrayBuffer(OCCLUDER.stride + 4 * geometries.length), v = new DataView(bytes);
  v.setUint16(WIRE_HEADER.opcode, OCCLUDER.opcode, true);
  v.setUint16(WIRE_HEADER.version, OCCLUDER.version, true);
  v.setUint32(f.geometries.offset, OCCLUDER.stride, true);
  v.setUint32(f.geometryCount.offset, geometries.length, true);
  geometries.forEach((g, i) => v.setUint32(OCCLUDER.stride + 4 * i, g, true));
  return { kind: "occluder", what: "occluder", id, bytes };
}

describe("occluders in the worker (W12b)", { timeout: 60_000 }, () => {
  it("are declared in the page's order, and freed by a declaration of nothing the core takes", async () => {
    const w = await worker(), call = w.host.memory.call;
    const g = vi.spyOn(call, "occlusion_geometry").mockClear(), o = vi.spyOn(call, "occlusion_occluder").mockClear();
    w.frame(geometry(1, 4), occluder(1, 1));
    w.frame();
    expect([g.mock.results.map((r) => r.value), o.mock.results.map((r) => r.value)]).toEqual([[STATUS_OK], [STATUS_OK]]);
    w.frame({ kind: "occluderFree", what: "occluder", id: 1 }, { kind: "occluderFree", what: "geometry", id: 1 });
    expect([g.mock.results.map((r) => r.value), o.mock.results.map((r) => r.value)]).toEqual([[STATUS_OK, STATUS_OK], [STATUS_OK, STATUS_OK]]);
    expect(w.refusals.count).toBe(0);
  });

  it("wait where the module has no memory to stage them, in order, the last word on an id alone", async () => {
    const w = await worker(), call = w.host.memory.call;
    const ids: string[] = [];
    vi.spyOn(call, "occlusion_geometry").mockImplementation((id) => (ids.push(`g${id}`), STATUS_OK));
    vi.spyOn(call, "occlusion_occluder").mockImplementation((id) => (ids.push(`o${id}`), STATUS_OK));
    const stage = vi.spyOn(call as unknown as { buffer_stage(n: number): number }, "buffer_stage").mockReturnValue(0);
    w.frame(geometry(1, 4), geometry(2, 4), occluder(1, 1, 2));
    w.frame({ kind: "occluderFree", what: "geometry", id: 1 });
    expect(ids).toEqual([]);
    stage.mockRestore();
    w.frame();
    w.frame();
    expect([ids, w.refusals.count]).toEqual([["g2", "o1", "g1"], 0]);
  });

  it("one the core refuses is counted, said once, and not tried again", async () => {
    const w = await worker(), call = vi.spyOn(w.host.memory.call, "occlusion_geometry").mockClear();
    w.frame(geometry(1, 4, 99), geometry(2, 4, 99));
    w.frame();
    expect([call.mock.calls.length, w.refusals.count, w.said.length]).toEqual([2, 2, 1]);
    expect(w.said[0]).toContain("refused an occluder's geometry");
  });
});
