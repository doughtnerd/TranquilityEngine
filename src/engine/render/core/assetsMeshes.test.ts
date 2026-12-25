// Task C8: meshes uploaded through the core with their residency (`assetsMeshes.ts`), against the built module with no
// device, as with `extraction` alone: a mesh kept for picking is in the core's geometry store, so its ray query answers
// on triangles, not on the box; its copy is gone when its flag says `gpuOnly`; the memory it reports is what it handed.
import { afterEach, describe, expect, it } from "vitest";
import { DRAWABLE_FLAGS, MESH, MESH_FLAGS, MESH_INDEX_FORMAT_U16, MESH_INDEX_FORMAT_U32, MESH_VERTEX_LAYOUT_POSITION_NORMAL } from "./abi";
import { KEPT_INDEX_BYTES, KEPT_VERTEX_BYTES, MESH_RESIDENCY, MeshAssets, PickingGeometryFeed, POSITIONS, type AssetResidency, type MeshMemory } from "./assetsMeshes";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { renderCoreSwitches } from "./flags";
import { HANDLE_INDEX_MASK, NO_VIS_SLOT } from "./MeshWriter";

function capacities(): FrameCapacities {
  return { drawables: 8, batches: 0, meshes: 4, submeshes: 2, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0 };
}

let frameNumber = 0;
function settings(): FrameInputs {
  frameNumber++;
  return { frame: frameNumber, dt: 1 / 60, time: frameNumber / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
});

const at = (x: number, y: number, z: number): Float32Array => Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1);
const hits = () => ({ count: 0, drawables: new Uint32Array(4), submeshes: new Uint32Array(4), distances: new Float32Array(4), boxes: new Uint8Array(4) });
const ray = { origin: [0, 0.25, 0.25] as const, direction: [1, 0, 0] as const, length: Infinity };

/** A tetrahedron-like wedge inside the box -1..1: one triangle facing -x at x = 0.5 only, so a ray from the origin hits it at 10.5, the box at 9. */
function wedge(): { positions: Float32Array; indices: Uint32Array } {
  return { positions: Float32Array.of(0.5, -1, -1, 0.5, 1, -1, 0.5, 0, 1), indices: Uint32Array.of(0, 1, 2) };
}

/**
 * A core with one planned visible drawable at x = 10, its mesh row written as the scene's rows write it (`LIVE`,
 * `HAS_CPU_COPY`, the cascades' layout, 32-bit indices, the box -1..1), its bytes not handed over; the next frame open.
 */
async function scene(indexFormat = MESH_INDEX_FORMAT_U32): Promise<{ host: CoreHost; a: number; mesh: number }> {
  const host = await CoreHost.create([]);
  made.push(host);
  expect(host.beginFrame(capacities(), settings())).toBe(true);
  const mesh = host.alloc(MESH.id);
  host.meshes.writeMesh(mesh, MESH_FLAGS.LIVE | MESH_FLAGS.HAS_CPU_COPY, MESH_VERTEX_LAYOUT_POSITION_NORMAL, indexFormat, 3, 3, [-1, -1, -1, 1, 1, 1], 0, 0);
  const d = host.drawables;
  const a = d.create(1);
  d.setFlags(a, DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE, 1, NO_VIS_SLOT, 1, 0, 0);
  d.setLevels(a, new Uint32Array(8), new Uint32Array(8), mesh & HANDLE_INDEX_MASK);
  d.setTransform(a, 1, at(10, 0, 0));
  host.plan();
  expect(host.beginFrame(capacities(), settings())).toBe(true);
  return { host, a, mesh };
}

const memory = (): MeshMemory => ({ meshes: 0, gpuBytes: 0, keptBytes: 0 });

describe("meshes uploaded through the core (task C8)", () => {
  it("a mesh kept for picking is answered on its triangles; marked gpuOnly, its copy is gone and the box answers", async () => {
    const { host, a, mesh } = await scene();
    const data = wedge();
    const assets = new MeshAssets(POSITIONS);
    const out = hits();
    expect(host.queries.ray(ray, 1, out)).toBe(1);
    expect(out.boxes[0]).toBe(1); // nothing handed over yet: the box

    expect(assets.sync(host, [{ data, handle: mesh, residency: "keptForPicking" }], 0)).toBe(1);
    expect(host.queries.ray(ray, 1, out)).toBe(1);
    expect(out.drawables[0]).toBe(a);
    expect(out.boxes[0]).toBe(0);
    expect(out.distances[0]).toBeCloseTo(10.5, 4);
    expect(host.table(MESH).residency[mesh & HANDLE_INDEX_MASK]).toBe(MESH_RESIDENCY.keptForPicking);

    expect(assets.sync(host, [{ data, handle: mesh, residency: "keptForPicking" }], 0)).toBe(0); // nothing changed
    expect(assets.sync(host, [{ data, handle: mesh, residency: "gpuOnly" }], 0)).toBe(0); // no GPU: only the copy goes
    expect(host.queries.ray(ray, 1, out)).toBe(1);
    expect(out.boxes[0]).toBe(1);
    expect(out.distances[0]).toBeCloseTo(9, 4);
    const t = host.table(MESH);
    expect(t.flags[mesh & HANDLE_INDEX_MASK]! & MESH_FLAGS.HAS_CPU_COPY).toBe(0);
    expect(t.flags[mesh & HANDLE_INDEX_MASK]! & MESH_FLAGS.LIVE).toBe(MESH_FLAGS.LIVE); // the rest of the row as it was
    expect(t.vertexLayout[mesh & HANDLE_INDEX_MASK]).toBe(MESH_VERTEX_LAYOUT_POSITION_NORMAL);
    expect(t.residency[mesh & HANDLE_INDEX_MASK]).toBe(MESH_RESIDENCY.gpuOnly);
    const m = memory();
    assets.measure(m);
    expect(m).toEqual({ meshes: 0, gpuBytes: 0, keptBytes: 0 });
    host.plan();
  });

  it("a mesh with 16-bit indices is kept and answered on its triangles too", async () => {
    const { host, mesh } = await scene(MESH_INDEX_FORMAT_U16);
    const assets = new MeshAssets(POSITIONS);
    const w = wedge();
    assets.sync(host, [{ data: { positions: w.positions, indices: Uint16Array.from(w.indices) }, handle: mesh, residency: "keptGenerated" }], 0);
    const out = hits();
    expect(host.queries.ray(ray, 1, out)).toBe(1);
    expect(out.boxes[0]).toBe(0);
    expect(out.distances[0]).toBeCloseTo(10.5, 4);
    host.plan();
  });

  it("reports what it handed over: GPU bytes on a device and the kept copies, nothing staged without one (task C8b); a lost device takes the GPU bytes", async () => {
    const { host, mesh } = await scene();
    const second = host.alloc(MESH.id);
    host.meshes.writeMesh(second, MESH_FLAGS.LIVE, MESH_VERTEX_LAYOUT_POSITION_NORMAL, MESH_INDEX_FORMAT_U16, 3, 3, [-1, -1, -1, 1, 1, 1], 0, 0);
    const kept = wedge();
    const plain = { positions: new Float32Array(12 * 3), indices: new Uint32Array(30) };
    const assets = new MeshAssets(POSITIONS);
    const list = (residency: AssetResidency) => [
      { data: kept, handle: mesh, residency: "keptForPicking" as const },
      { data: plain, handle: second, residency },
    ];
    // Device 1: every mesh's bytes go to the GPU, the kept one's copy to the store.
    expect(assets.sync(host, list("gpuOnly"), 1)).toBe(2);
    let m = memory();
    assets.measure(m);
    const keptBytes = 3 * KEPT_VERTEX_BYTES + 3 * KEPT_INDEX_BYTES;
    expect(m).toEqual({ meshes: 2, gpuBytes: 3 * 12 + 3 * 4 + 12 * 12 + 30 * 2, keptBytes });

    assets.deviceLost();
    m = memory();
    assets.measure(m);
    expect(m).toEqual({ meshes: 1, gpuBytes: 0, keptBytes }); // the copy outlives the device

    // No device now: the kept mesh is kept, and its commit gives its room back; the gpuOnly one is handed nothing.
    expect(assets.sync(host, list("gpuOnly"), 0)).toBe(1);
    m = memory();
    assets.measure(m);
    expect(m).toEqual({ meshes: 1, gpuBytes: 0, keptBytes });

    // A mesh no longer listed is forgotten.
    expect(assets.sync(host, [], 0)).toBe(0);
    m = memory();
    assets.measure(m);
    expect(m).toEqual({ meshes: 0, gpuBytes: 0, keptBytes: 0 });
    host.plan();
  });

  it("a freed row's handle is handed nothing and tried again", async () => {
    const { host, mesh } = await scene();
    const assets = new MeshAssets(POSITIONS);
    host.free(MESH.id, mesh);
    host.plan();
    expect(host.beginFrame(capacities(), settings())).toBe(true);
    host.plan();
    expect(host.beginFrame(capacities(), settings())).toBe(true);
    expect(assets.sync(host, [{ data: wedge(), handle: mesh, residency: "keptForPicking" }], 0)).toBe(0);
    expect(assets.complete).toBe(false);
    host.plan();
  });
});

describe("the picking geometry feed (tasks C8 and C8b)", () => {
  afterEach(() => {
    renderCoreSwitches.extraction = false;
  });

  it("hands the meshes marked keptForPicking to the core once, again when their residency changes, and no bytes while the core may have a device", async () => {
    renderCoreSwitches.extraction = true;
    const { host, mesh } = await scene();
    const data = wedge();
    const source = { geometryVersion: 1, geometryRows: () => [{ data, handle: mesh }] };
    let residency: AssetResidency = "keptForPicking";
    let device = 0;
    const feed = new PickingGeometryFeed(source, () => residency, () => device);
    const out = hits();

    device = 1; // the cascades' geometry goes to the core on a device: the feed hands nothing
    feed.write(host);
    expect(host.queries.ray(ray, 1, out)).toBe(1);
    expect(out.boxes[0]).toBe(1);

    device = 0;
    feed.write(host);
    expect(host.queries.ray(ray, 1, out)).toBe(1);
    expect(out.boxes[0]).toBe(0);
    const m = memory();
    feed.measure(m);
    expect(m).toEqual({ meshes: 1, gpuBytes: 0, keptBytes: 3 * KEPT_VERTEX_BYTES + 3 * KEPT_INDEX_BYTES });

    residency = "gpuOnly";
    feed.write(host); // same version: not looked at again
    expect(host.queries.ray(ray, 1, out)).toBe(1);
    expect(out.boxes[0]).toBe(0);
    feed.residencyChanged();
    feed.write(host);
    expect(host.queries.ray(ray, 1, out)).toBe(1);
    expect(out.boxes[0]).toBe(1);
    host.plan();
  });

  it("with extraction off it hands nothing", async () => {
    const { host, mesh } = await scene();
    const data = wedge();
    const feed = new PickingGeometryFeed({ geometryVersion: 1, geometryRows: () => [{ data, handle: mesh }] }, () => "keptForPicking");
    feed.write(host);
    const out = hits();
    expect(host.queries.ray(ray, 1, out)).toBe(1);
    expect(out.boxes[0]).toBe(1);
    const m = memory();
    feed.measure(m);
    expect(m).toEqual({ meshes: 0, gpuBytes: 0, keptBytes: 0 });
    host.plan();
  });

  it("where another commits the bytes (the cascades, on the core's device), a mesh row's HAS_CPU_COPY follows its residency: kept, the commit keeps the copy; gpuOnly, it keeps none", async () => {
    for (const extraction of [true, false]) {
      renderCoreSwitches.extraction = extraction;
      const { host, mesh } = await scene();
      const row = mesh & HANDLE_INDEX_MASK;
      // as the scene's rows write a mesh row from task C8b on: no copy until its residency says one
      host.meshes.writeMesh(mesh, MESH_FLAGS.LIVE, MESH_VERTEX_LAYOUT_POSITION_NORMAL, MESH_INDEX_FORMAT_U32, 3, 3, [-1, -1, -1, 1, 1, 1], 0, 0);
      const data = wedge();
      let version = 1;
      const source = { get geometryVersion() { return version; }, geometryRows: () => [{ data, handle: mesh }] };
      let residency: AssetResidency = "keptForPicking";
      const feed = new PickingGeometryFeed(source, () => residency, () => 1);
      /** The cascades' hand-over of the wedge (position and normal), as `casterGeometry.ts` makes it. */
      const commit = () => {
        const where = host.meshAlloc(mesh, 3 * 24, 3 * 4, MESH_VERTEX_LAYOUT_POSITION_NORMAL);
        expect(where).not.toBe(0);
        const v = new Float32Array(host.buffer(), where, 18);
        for (let i = 0; i < 3; i++) v.set([data.positions[i * 3]!, data.positions[i * 3 + 1]!, data.positions[i * 3 + 2]!, -1, 0, 0], i * 6);
        new Uint32Array(host.buffer(), where + 72, 3).set(data.indices);
        host.meshCommit(mesh);
      };
      const out = hits();

      feed.write(host);
      let t = host.table(MESH);
      expect(t.flags[row]! & MESH_FLAGS.HAS_CPU_COPY, `extraction ${extraction}`).toBe(MESH_FLAGS.HAS_CPU_COPY);
      expect(t.residency[row]).toBe(MESH_RESIDENCY.keptForPicking);
      expect(t.vertexLayout[row]).toBe(MESH_VERTEX_LAYOUT_POSITION_NORMAL); // the rest of the row as it was
      expect(host.queries.ray(ray, 1, out)).toBe(1);
      expect(out.boxes[0], "the feed handed no bytes").toBe(1);
      commit();
      expect(host.queries.ray(ray, 1, out)).toBe(1);
      expect(out.boxes[0]).toBe(0);
      expect(out.distances[0]).toBeCloseTo(10.5, 4);

      residency = "gpuOnly";
      feed.residencyChanged();
      feed.write(host);
      t = host.table(MESH);
      expect(t.flags[row]! & MESH_FLAGS.HAS_CPU_COPY).toBe(0);
      expect(t.residency[row]).toBe(MESH_RESIDENCY.gpuOnly);
      commit();
      expect(host.queries.ray(ray, 1, out)).toBe(1);
      expect(out.boxes[0]).toBe(1);

      // a steady frame writes nothing again
      version++;
      const before = host.memory.log(MESH.id)[0];
      feed.write(host);
      expect(host.memory.log(MESH.id)[0]).toBe(before);
      host.plan();
      made.splice(made.indexOf(host), 1);
      host.dispose(); // one core a module
    }
  });
});
