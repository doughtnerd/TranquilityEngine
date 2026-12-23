// ADR 0782 §4 (wave 2, T13): the caster feed on a NullEngine whose buffers stand for GPU buffers. Opaque, cutout,
// skinned and thin-instanced casters; bins per geometry range and pool (cutout: and material); 0741's mover rule
// (moved within its settle frames, skinned); rows set only when they change; casters and bins freed with their mesh.
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { WebGPUDataBuffer } from "@babylonjs/core/Meshes/WebGPU/webgpuDataBuffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import { CASCADE_SETTLE_FRAMES } from "../lights/cachedCascade";
import type { VsmBinDraw, VsmCasterState } from "../vsm/index";
import type { VsmRasterBin } from "../vsm/raster";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { markHeightfieldCaster, type HeightfieldCaster } from "./heightfieldCasters";
import { markThinInstancesChanged } from "./localShadows";
import { markShadowMoves } from "./movingShadows";
import { VsmCasterFeed, type VsmClusteredCasters, type VsmFeedShadows } from "./virtualShadowCasters";
import { World } from "../../core/World";
import { writeHlodProxyEntry } from "../../models/hlod/proxyFile";
import { cellKey, cellKeyText } from "../../scene/partition/grid";
import type { PartitionHlodSetup } from "../../scene/partition/ports";
import { HlodProxyView } from "../hlod/proxies";
import type { RenderOriginFrame } from "../renderOrigin";
import { levelTexel } from "../vsm/pageMath";
import { BabylonHlodProxies } from "./hlodProxies";

/** A NullEngine whose vertex and index buffers carry a stand-in GPU buffer each (a WebGPU engine's have a GPUBuffer). */
class BufferedNullEngine extends NullEngine {
  private made = 0;
  override createVertexBuffer(): WebGPUDataBuffer {
    return this.buffer("vertices");
  }
  override createDynamicVertexBuffer(): WebGPUDataBuffer {
    return this.buffer("vertices");
  }
  override createIndexBuffer(): WebGPUDataBuffer {
    return this.buffer("indices");
  }
  private buffer(kind: string): WebGPUDataBuffer {
    const b = new WebGPUDataBuffer({ label: `${kind} ${this.made++}` });
    b.references = 1;
    return b;
  }
}

/** The core's caster and bin calls, recorded. */
function fakeShadows() {
  const rows = new Map<number, VsmCasterState & { sets: number }>();
  const bins = new Map<number, VsmBinDraw>();
  let nextCaster = 0, nextBin = 0;
  let sets = 0;
  const shadows: VsmFeedShadows = {
    addCaster: () => nextCaster++,
    setCaster: (id, state) => {
      sets++;
      rows.set(id, { ...state, world: Array.from(state.world), boxMin: Array.from(state.boxMin), boxMax: Array.from(state.boxMax), sets: (rows.get(id)?.sets ?? 0) + 1 });
    },
    removeCaster: (id) => void rows.delete(id),
    addBin: (draw) => (bins.set(nextBin, draw), nextBin++),
    removeBin: (id) => void bins.delete(id),
  };
  return { shadows, rows, bins, sets: () => sets };
}

function setup(renderOrigin?: () => RenderOriginFrame) {
  const engine = new BufferedNullEngine();
  const scene = new Scene(engine);
  const core = fakeShadows();
  const raster = new Map<number, VsmRasterBin>();
  const feed0 = new VsmCasterFeed(core.shadows, { setBin: (bin, draw) => void (draw ? raster.set(bin, draw) : raster.delete(bin)) }, { createSampler: () => ({ label: "sampler" }) }, renderOrigin);
  // Each update is a frame: Babylon keeps a world matrix computed in the same render.
  const feed = {
    update: (meshes: readonly AbstractMesh[], eye?: Vector3, movesDistance?: number, clusters: VsmClusteredCasters | null = null) => (scene.incrementRenderId(), feed0.update(meshes, eye, movesDistance, clusters)),
    get bounds() {
      return feed0.bounds;
    },
    get binCount() {
      return feed0.binCount;
    },
    get pageCasters() {
      return feed0.pageCasters;
    },
    get pageBoxes() {
      return feed0.pageBoxes;
    },
    /** Each planned box's caster (index into `pageCasters`), as many as there are boxes. */
    get pageOwners() {
      return Array.from(feed0.pageOwners.subarray(0, feed0.pageBoxCount));
    },
  };
  disposers.push(() => (feed0.dispose(), scene.dispose(), engine.dispose()));
  return { engine, scene, feed, raster, ...core };
}

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const d of disposers.splice(0)) d();
});

const label = (b: unknown) => (b as { label: string }).label;

describe("VsmCasterFeed (ADR 0782 §4)", () => {
  it("feeds an opaque mesh as one caster of a static bin over its geometry's own buffers", () => {
    const { scene, feed, rows, bins, raster } = setup();
    const box = CreateBox("box", { size: 2 }, scene);
    box.material = new PBRMaterial("m", scene);
    box.position.set(10, 0, 0);
    feed.update([box]);
    expect(rows.size).toBe(1);
    const row = [...rows.values()][0]!;
    expect([row.casts, row.cutout, row.mover, row.hidden, row.mirrored]).toEqual([true, false, false, false, false]);
    expect(Array.from(row.boxMin)).toEqual([9, -1, -1]);
    expect(Array.from(row.boxMax)).toEqual([11, 1, 1]);
    expect(Array.from(row.world).slice(12, 15)).toEqual([10, 0, 0]);
    expect(bins.get(row.bin)).toEqual({ indexCount: 36, firstIndex: 0, baseVertex: 0 });
    const draw = raster.get(row.bin)!;
    expect([draw.pool, draw.kind, draw.position.stride, draw.position.offset, draw.position.format, draw.index.format]).toEqual(["static", "opaque", 12, 0, "float32x3", "uint16"]);
    expect(label(draw.position.buffer)).toBe(label(box.getVertexBuffer(VertexBuffer.PositionKind)!.getBuffer()!.underlyingResource));
    expect(label(draw.index.buffer)).toBe(label(box.geometry!.getIndexBuffer()!.underlyingResource));
    expect([...feed.bounds]).toEqual([9, -1, -1, 11, 1, 1]);
  });

  it("casts an HLOD proxy into the sun levels whose texel is at least its layer's error, other casters into every level (ADR 0786 §2.4)", () => {
    const { scene, feed, rows } = setup();
    const world = new World();
    const proxies = new BabylonHlodProxies(scene, { material: () => null });
    disposers.push(() => proxies.dispose());
    const streams = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: null, uvs: null, uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] };
    const bytes = writeHlodProxyEntry({ cell: "0,0,0", layer: "near", origin: [0, 0, 0], meshes: [{ material: "m", streams, indices: new Uint32Array([0, 1, 2]) }], sourceTriangles: 1, triangles: 1, bounds: [0, 0, 0, 1, 1, 0] }, null, { casterTexel: 0.5 });
    const view = new HlodProxyView(world, { settings: { cellSize: 128 } as PartitionHlodSetup["settings"], cells: [{ key: cellKeyText(cellKey(0, 0, 0, 0), true) }], hlodCells: [{ layer: 0, key: "0,0,0", bounds: [0, 0, 0, 0, 0, 0], offset: 0, length: 0 }], layers: [{ cells: 1 }] });
    view.select({ cellShown: () => false, proxyReady: () => true, proxyBytes: () => bytes }, 0);
    proxies.sync(world);
    const casters: AbstractMesh[] = [];
    proxies.castersInto(casters);
    expect(casters).toHaveLength(1);
    const box = CreateBox("box", { size: 1 }, scene);
    feed.update([...casters, box]);
    const levels = [...rows.values()].map((r) => r.minLevel ?? 0).sort((a, b) => a - b);
    expect(levels[0]).toBe(0);
    // Half a metre: level 12 (0.5 m texels), not level 11 (0.25 m).
    expect(levels[1]).toBe(12);
    expect(levelTexel(12)).toBe(0.5);
  });

  it("bounds the casters fed now: the union grows with a caster and shrinks when it goes (ADR 0786 §2.4)", () => {
    const { scene, feed } = setup();
    const near = CreateBox("near", { size: 2 }, scene);
    const far = CreateBox("far", { size: 2 }, scene);
    far.position.set(500, 0, 0);
    feed.update([near, far]);
    expect([...feed.bounds]).toEqual([-1, -1, -1, 501, 1, 1]);
    feed.update([near]);
    expect([...feed.bounds]).toEqual([-1, -1, -1, 1, 1, 1]);
    near.position.set(0, 4, 0);
    feed.update([near]);
    expect([...feed.bounds]).toEqual([-1, 3, -1, 1, 5, 1]);
    feed.update([]);
    expect(feed.bounds[0]! <= feed.bounds[3]!).toBe(false);
  });

  it("sets nothing in a still frame; a mesh that moves becomes a mover in the composite pool, and still again after it settles", () => {
    const { scene, feed, rows, raster, sets } = setup();
    const box = CreateBox("box", { size: 1 }, scene);
    feed.update([box]);
    const before = sets();
    for (let f = 0; f < 5; f++) feed.update([box]);
    expect(sets()).toBe(before);
    box.position.x = 3;
    feed.update([box]);
    let row = [...rows.values()][0]!;
    expect(row.mover).toBe(true);
    expect(raster.get(row.bin)!.pool).toBe("composite");
    expect(Array.from(row.world).slice(12, 15)).toEqual([3, 0, 0]);
    // A first sight counts as settled, so moving from it is moving again: twice the settle frames (0741's rule).
    for (let f = 1; f < 2 * CASCADE_SETTLE_FRAMES; f++) feed.update([box]);
    expect([...rows.values()][0]!.mover).toBe(true);
    feed.update([box]);
    row = [...rows.values()][0]!;
    expect(row.mover).toBe(false);
    expect(raster.get(row.bin)!.pool).toBe("static");
  });

  it("keeps a caster that fidgets a mover twice as long each time it moves again after settling (0741's rule)", () => {
    const { scene, feed, rows } = setup();
    const box = CreateBox("box", { size: 1 }, scene);
    feed.update([box]);
    const moverFor = (): number => {
      box.position.x += 1;
      let frames = 0;
      do {
        feed.update([box]);
        frames++;
      } while ([...rows.values()][0]!.mover && frames < 10000);
      return frames - 1; // frames it was a mover
    };
    expect([moverFor(), moverFor(), moverFor()]).toEqual([2, 4, 8].map((k) => k * CASCADE_SETTLE_FRAMES));
  });

  it("feeds a skinned mesh (the skin kernel's 48-byte vertices) as a mover drawn by the opaque program at that stride", () => {
    const { engine, scene, feed, rows, raster } = setup();
    const body = CreateBox("body", { size: 1 }, scene);
    // 48 bytes a vertex, interleaved, as `skinnedMeshes.ts` hands the skinned positions to Babylon.
    const skin = new VertexBuffer(engine, engine.createVertexBuffer(), VertexBuffer.PositionKind, { updatable: true, stride: 48, offset: 0, size: 3, type: VertexBuffer.FLOAT, useBytes: true });
    body.setVerticesBuffer(skin);
    feed.update([body]);
    const row = [...rows.values()][0]!;
    expect(row.mover).toBe(true);
    const draw = raster.get(row.bin)!;
    expect([draw.pool, draw.kind, draw.position.stride]).toEqual(["composite", "skinned", 48]);
  });

  it("feeds a cutout mesh hidden until its alpha texture is on the GPU, then in a bin of its own material with its alpha source", () => {
    const { scene, feed, rows, raster } = setup();
    const leaves = CreateBox("leaves", { size: 1 }, scene);
    const material = new PBRMaterial("leaves", scene);
    const albedo = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
    albedo.hasAlpha = true;
    albedo.uScale = 2;
    material.albedoTexture = albedo;
    material.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
    material.alphaCutOff = 0.3;
    leaves.material = material;
    feed.update([leaves]);
    let row = [...rows.values()][0]!;
    expect([row.cutout, row.hidden]).toEqual([true, true]);
    expect(raster.size).toBe(0);
    // The texture reaches the GPU (a WebGPU engine's texture has a hardware view).
    const internal = albedo.getInternalTexture()!;
    internal.isReady = true;
    (internal as unknown as { _hardwareTexture: unknown })._hardwareTexture = { view: { label: "albedo view" } };
    feed.update([leaves]);
    row = [...rows.values()][0]!;
    expect(row.hidden).toBe(false);
    const draw = raster.get(row.bin)!;
    expect([draw.kind, label(draw.alpha!.view), label(draw.alpha!.sampler), draw.alpha!.channel, draw.alpha!.cutoff, Array.from(draw.alpha!.transform)]).toEqual(["cutout", "albedo view", "sampler", 3, 0.3, [2, 1, 0, 0]]);
    expect(draw.uv!.format).toBe("float32x2");
    // Another opaque mesh of the same geometry shape shares no bin with it.
    const plain = CreateBox("plain", { size: 1 }, scene);
    feed.update([leaves, plain]);
    expect(new Set([...rows.values()].map((r) => r.bin)).size).toBe(2);
  });

  it("feeds each thin instance as a caster of the same bin, at the mesh world times its instance matrix", () => {
    const { scene, feed, rows, bins } = setup();
    const crate = CreateBox("crate", { size: 1 }, scene);
    crate.position.y = 1;
    const matrices = new Float32Array(32);
    Matrix.Translation(5, 0, 0).copyToArray(matrices, 0);
    Matrix.Scaling(-1, 1, 1).copyToArray(matrices, 16);
    crate.thinInstanceSetBuffer("matrix", matrices, 16);
    feed.update([crate]);
    const all = [...rows.values()];
    expect(all).toHaveLength(2);
    expect(new Set(all.map((r) => r.bin)).size).toBe(1);
    expect(bins.size).toBe(1);
    expect(Array.from(all[0]!.world).slice(12, 15)).toEqual([5, 1, 0]);
    expect(Array.from(all[0]!.boxMin)).toEqual([4.5, 0.5, -0.5]);
    expect([all[0]!.mirrored, all[1]!.mirrored]).toEqual([false, true]);
  });

  it("boxes each thin instance by its geometry, not by the mesh's bounds over every instance (ADR 0812)", () => {
    const { scene, feed, rows } = setup();
    const shell = CreateBox("shell", { size: 1 }, scene);
    const matrices = new Float32Array(32);
    Matrix.Translation(10, 0, 0).copyToArray(matrices, 0);
    Matrix.Translation(-10, 0, 0).copyToArray(matrices, 16);
    shell.thinInstanceSetBuffer("matrix", matrices, 16);
    // Babylon's bounds of a thin-instanced mesh cover all its instances (x −10.5 … 10.5).
    shell.thinInstanceRefreshBoundingInfo();
    expect(shell.getBoundingInfo().boundingBox.maximum.x).toBe(10.5);
    feed.update([shell]);
    const boxes = [...rows.values()].map((r) => [...Array.from(r.boxMin), ...Array.from(r.boxMax)]).sort((a, b) => a[0]! - b[0]!);
    expect(boxes).toEqual([
      [-10.5, -0.5, -0.5, -9.5, 0.5, 0.5],
      [9.5, -0.5, -0.5, 10.5, 0.5, 0.5],
    ]);
  });

  it("makes a mover of the thin instance that moves, not of its still neighbours in the same buffer (ADR 0812, Unreal's per-instance invalidation)", () => {
    const { scene, feed, rows, raster } = setup();
    const shell = CreateBox("shell", { size: 1 }, scene);
    const matrices = new Float32Array(48);
    for (let i = 0; i < 3; i++) Matrix.Translation(i * 3, 0, 0).copyToArray(matrices, i * 16);
    shell.thinInstanceSetBuffer("matrix", matrices, 16);
    feed.update([shell]);
    const pools = () => [...rows.values()].map((r) => `${r.world[12]}:${r.mover}:${raster.get(r.bin)!.pool}`).sort();
    expect(pools()).toEqual(["0:false:static", "3:false:static", "6:false:static"]);
    // Instance 1 sways every frame: the buffer is written again each time (as a caster batch with a moving member is).
    for (let f = 1; f <= 5; f++) {
      Matrix.Translation(3, f * 0.01, 0).copyToArray(matrices, 16);
      shell.thinInstanceBufferUpdated("matrix");
      markThinInstancesChanged(shell);
      feed.update([shell]);
    }
    expect(pools()).toEqual(["0:false:static", "3:true:composite", "6:false:static"]);
    // The buffer written again with nothing in it moved (a batch refilled in the same order) moves nothing.
    markThinInstancesChanged(shell);
    for (let f = 0; f <= 2 * CASCADE_SETTLE_FRAMES; f++) feed.update([shell]);
    expect(pools()).toEqual(["0:false:static", "3:false:static", "6:false:static"]);
  });

  it("sets nothing while a caster whose vertices move stands still: it is a mover whatever its rows hold", () => {
    const { engine, scene, feed, rows, sets } = setup();
    const body = CreateBox("body", { size: 1 }, scene);
    body.setVerticesBuffer(new VertexBuffer(engine, engine.createVertexBuffer(), VertexBuffer.PositionKind, { updatable: true, stride: 48, offset: 0, size: 3, type: VertexBuffer.FLOAT, useBytes: true }));
    feed.update([body]);
    const before = sets();
    for (let f = 0; f < 3 * CASCADE_SETTLE_FRAMES; f++) feed.update([body]);
    expect(sets()).toBe(before);
    expect([...rows.values()][0]!.mover).toBe(true);
    // It walks: its row follows it, still a mover.
    body.position.x = 2;
    feed.update([body]);
    expect(sets()).toBe(before + 1);
    expect([...rows.values()][0]!).toMatchObject({ mover: true });
    expect([...rows.values()][0]!.world[12]).toBe(2);
  });

  it("sets only the instance that settles while it settles: once, when it is still again", () => {
    const { scene, feed, rows, sets } = setup();
    const shell = CreateBox("shell", { size: 1 }, scene);
    const matrices = new Float32Array(16 * 64);
    for (let i = 0; i < 64; i++) Matrix.Translation(i * 3, 0, 0).copyToArray(matrices, i * 16);
    shell.thinInstanceSetBuffer("matrix", matrices, 16);
    feed.update([shell]);
    Matrix.Translation(3, 0.5, 0).copyToArray(matrices, 16);
    shell.thinInstanceBufferUpdated("matrix");
    markThinInstancesChanged(shell);
    feed.update([shell]);
    const moved = [...rows.values()].filter((r) => r.mover);
    expect(moved.map((r) => r.world[12])).toEqual([3]);
    const before = sets();
    let frames = 0;
    while ([...rows.values()].some((r) => r.mover) && frames < 10000) {
      expect(sets()).toBe(before);
      feed.update([shell]);
      frames++;
    }
    expect(frames).toBe(2 * CASCADE_SETTLE_FRAMES);
    expect(sets()).toBe(before + 1);
    for (let f = 0; f < 5; f++) feed.update([shell]);
    expect(sets()).toBe(before + 1);
  });

  it("moves its rows with the render origin: a caster the rebase moved with the space is no mover, one it left behind is (ADR 0786 §3.2)", () => {
    const origin = { x: 0, y: 0, z: 0, rebased: false, dx: 0, dy: 0, dz: 0, epoch: 0 };
    const { scene, feed, rows } = setup(() => origin);
    const house = CreateBox("house", { size: 1 }, scene);
    house.position.set(1000.3, 0, 7.7);
    const fence = CreateBox("fence", { size: 1 }, scene);
    const matrices = new Float32Array(32);
    Matrix.Translation(1000.1, 0, 0).copyToArray(matrices, 0);
    Matrix.Translation(1003.3, 0, 0).copyToArray(matrices, 16);
    fence.thinInstanceSetBuffer("matrix", matrices, 16);
    const stray = CreateBox("stray", { size: 1 }, scene);
    stray.position.x = 5;
    const meshes = [house, fence, stray];
    feed.update(meshes);
    // The origin moves 1,024 m along x: what the space carries is placed again 1,024 m back (rounded anew).
    Object.assign(origin, { x: 1024, rebased: true, dx: 1024, epoch: 1 });
    house.position.x = 1000.3 - 1024;
    Matrix.Translation(1000.1 - 1024, 0, 0).copyToArray(matrices, 0);
    Matrix.Translation(1003.3 - 1024, 0, 0).copyToArray(matrices, 16);
    fence.thinInstanceBufferUpdated("matrix");
    markThinInstancesChanged(fence);
    feed.update(meshes);
    const at = (x: number) => [...rows.values()].find((r) => Math.abs(r.world[12]! - x) < 0.01)!;
    expect([at(1000.3 - 1024).mover, at(1000.1 - 1024).mover, at(1003.3 - 1024).mover]).toEqual([false, false, false]);
    expect(at(1000.3 - 1024).world[12]).toBe(Math.fround(1000.3 - 1024));
    expect(at(1000.3 - 1024).boxMin[0]).toBe(Math.fround(Math.fround(1000.3 - 1024) - 0.5));
    // The stray kept its render-space place, so it moved 1,024 m in the world.
    expect(at(5).mover).toBe(true);
    expect(feed.bounds.slice(0, 1)[0]).toBeCloseTo(1000.1 - 1024 - 0.5, 3);
    // And nothing moves after: the rows hold the new space's values.
    Object.assign(origin, { rebased: false, dx: 0 });
    feed.update(meshes);
    expect([at(1000.3 - 1024).mover, at(1000.1 - 1024).mover]).toEqual([false, false]);
  });

  it("keeps the casters of the instances still there when a batch's count changes, wherever they now sit in the buffer", () => {
    const { scene, feed, rows } = setup();
    const shell = CreateBox("shell", { size: 1 }, scene);
    const fill = (xs: readonly number[]): void => {
      const matrices = new Float32Array(xs.length * 16);
      for (let i = 0; i < xs.length; i++) Matrix.Translation(xs[i]!, 0, 0).copyToArray(matrices, i * 16);
      shell.thinInstanceSetBuffer("matrix", matrices, 16);
      markThinInstancesChanged(shell);
    };
    const ids = () => new Map([...rows].map(([id, r]) => [r.world[12], id]));
    fill([0, 3, 6, 9]);
    feed.update([shell]);
    const first = ids();
    expect([...first.keys()].sort((a, b) => a! - b!)).toEqual([0, 3, 6, 9]);
    // The member at 3 leaves: the ones after it move up the buffer, and stay the casters they were.
    fill([0, 6, 9]);
    feed.update([shell]);
    expect(ids()).toEqual(new Map([[0, first.get(0)], [6, first.get(6)], [9, first.get(9)]]));
    expect([...rows.values()].map((r) => r.mover)).toEqual([false, false, false]);
    // One joins in the middle and one at the end: new casters, a first sight each (no mover), the rest as they were.
    fill([0, 4, 6, 9, 12]);
    feed.update([shell]);
    const last = ids();
    expect([last.get(0), last.get(6), last.get(9)]).toEqual([first.get(0), first.get(6), first.get(9)]);
    expect(new Set(last.values()).size).toBe(5);
    expect([...rows.values()].map((r) => r.mover)).toEqual([false, false, false, false, false]);
    expect(feed.binCount).toBe(1);
    // Its casters and its bin go with it, however many times its count changed.
    shell.dispose();
    feed.update([]);
    expect(rows.size).toBe(0);
    expect(feed.binCount).toBe(0);
  });

  it("hides the rows of instances that cast through clusters while the cluster casters draw, and shows them again after (0781 §7, T25)", () => {
    const { scene, feed, rows, sets } = setup();
    const crate = CreateBox("crate", { size: 1 }, scene);
    const matrices = new Float32Array(48);
    for (let i = 0; i < 3; i++) Matrix.Translation(i * 3, 0, 0).copyToArray(matrices, i * 16);
    crate.thinInstanceSetBuffer("matrix", matrices, 16);
    const rock = CreateBox("rock", { size: 1 }, scene); // a mesh drawable's own mesh
    rock.position.x = 20;
    // Instance 1 of the crate's casters and the rock cast through clusters; `version` bumps when that changes.
    const through = new Set(["crate:1", "rock:0"]);
    let version = 7;
    const port: VsmClusteredCasters = { clusterVersion: () => version, castsThroughClusters: (m, i) => through.has(`${m.name}:${i}`) };
    const hidden = () => [...rows.values()].map((r) => `${r.world[12]}:${r.hidden}`).sort();
    feed.update([crate, rock]);
    expect(hidden()).toEqual(["0:false", "20:false", "3:false", "6:false"]); // no port: the cluster casters aren't drawn
    feed.update([crate, rock], undefined, undefined, port);
    expect(hidden()).toEqual(["0:false", "20:true", "3:true", "6:false"]);
    // A steady frame writes nothing; a changed version rewrites the mesh's rows.
    const before = sets();
    feed.update([crate, rock], undefined, undefined, port);
    expect(sets()).toBe(before);
    through.delete("crate:1");
    version++;
    feed.update([crate, rock], undefined, undefined, port);
    expect(hidden()).toEqual(["0:false", "20:true", "3:false", "6:false"]);
    // The cluster casters stop being drawn: every row shows, where it stood.
    feed.update([crate, rock]);
    expect(hidden()).toEqual(["0:false", "20:false", "3:false", "6:false"]);
  });

  it("frees a mesh's casters and its bins when it leaves the caster list", () => {
    const { scene, feed, rows, bins, raster } = setup();
    const a = CreateBox("a", { size: 1 }, scene);
    const b = CreateBox("b", { size: 1 }, scene);
    feed.update([a, b]);
    expect([rows.size, bins.size, raster.size]).toEqual([2, 2, 2]);
    feed.update([b]);
    expect([rows.size, bins.size, raster.size]).toEqual([1, 1, 1]);
    feed.update([]);
    expect([rows.size, bins.size, raster.size, feed.binCount]).toEqual([0, 0, 0, 0]);
  });

  it("leaves out disabled and hidden meshes, and submeshes that cast no shadow", () => {
    const { scene, feed, rows } = setup();
    const off = CreateBox("off", { size: 1 }, scene);
    off.setEnabled(false);
    const hidden = CreateBox("hidden", { size: 1 }, scene);
    hidden.isVisible = false;
    const glass = CreateBox("glass", { size: 1 }, scene);
    const m = new PBRMaterial("glass", scene);
    m.alpha = 0.5;
    m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    glass.material = m;
    feed.update([off, hidden, glass]);
    expect(rows.size).toBe(0);
    void Vector3;
  });

  describe("Babylon-path casters (T26)", () => {
    /** A material with a shadow-depth shader of its own (a graph's: `graphMaterial.ts` gives it a `ShadowDepthWrapper`). */
    const wrapped = (name: string, moves: boolean, scene: Scene) => {
      const m = new PBRMaterial(name, scene);
      (m as unknown as { shadowDepthWrapper: object }).shadowDepthWrapper = {};
      if (moves) markShadowMoves(m);
      return m;
    };

    it("hides a wrapped material's rows from the raw raster, keeps them moving, and lists it with its box for placed pages", () => {
      const { scene, feed, rows } = setup();
      const box = CreateBox("tree", { size: 2 }, scene);
      box.material = wrapped("bark", false, scene);
      box.position.set(10, 0, 0);
      const plain = CreateBox("rock", { size: 1 }, scene);
      feed.update([box, plain], new Vector3(0, 0, 0), 30);
      const [tree, rock] = [...rows.values()];
      expect([tree!.hidden, tree!.mover, rock!.hidden]).toEqual([true, true, false]);
      expect(feed.pageCasters.map((c) => [c.mesh.name, c.subMeshes.length])).toEqual([["tree", 1]]);
      expect(Array.from(feed.pageBoxes.slice(0, 6))).toEqual([9, -1, -1, 11, 1, 1]);
      expect(feed.pageOwners).toEqual([0]);
    });

    it("gives a caster of many instances a box an instance: one box around them all is the scene's (ADR 0821 gap 23)", () => {
      const { scene, feed } = setup();
      const lone = CreateBox("flag", { size: 2 }, scene);
      lone.material = wrapped("cloth", false, scene);
      const batch = CreateBox("reeds", { size: 2 }, scene);
      batch.material = wrapped("reed", false, scene);
      const matrices = new Float32Array(32);
      Matrix.Translation(-300, 0, 0).copyToArray(matrices, 0);
      Matrix.Translation(400, 0, 50).copyToArray(matrices, 16);
      batch.thinInstanceSetBuffer("matrix", matrices, 16, false);
      feed.update([lone, batch], new Vector3(0, 0, 0), 30);
      expect(feed.pageCasters.map((c) => c.mesh.name)).toEqual(["flag", "reeds"]);
      expect(feed.pageOwners).toEqual([0, 1, 1]);
      expect(Array.from(feed.pageBoxes.slice(6, 18))).toEqual([-301, -1, -1, -299, 1, 1, 399, -1, 49, 401, 1, 51]);
    });

    it("draws a moving graph raw and rigid past shadowMovesDistance, and through placed pages within it", () => {
      const { scene, feed, rows } = setup();
      const box = CreateBox("grass", { size: 2 }, scene);
      box.material = wrapped("wind", true, scene);
      box.position.set(50, 0, 0);
      feed.update([box], new Vector3(0, 0, 0), 30);
      let row = [...rows.values()][0]!;
      expect([row.hidden, row.mover, feed.pageCasters.length]).toEqual([false, false, 0]);
      feed.update([box], new Vector3(40, 0, 0), 30);
      row = [...rows.values()][0]!;
      expect([row.hidden, row.mover, feed.pageCasters.length]).toEqual([true, true, 1]);
    });

    it("never takes it for a heightfield: its patches are lifted by the raster and kept like any still caster (ADR 0823)", () => {
      const { scene, feed, rows, raster, sets } = setup();
      // A patch as a terrain draws it: a unit grid at y = 0 with skirt vertices at y = −1, a thin instance a patch
      // (span in its x and z scale, skirt depth in its y scale, corner in its translation), lifted by its material.
      const terrain = new Mesh("terrain", scene);
      terrain.setVerticesData(VertexBuffer.PositionKind, [0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 1, 0, -1, 0, 1, -1, 0], false, 3);
      terrain.setIndices([0, 1, 2, 2, 1, 3, 0, 4, 1, 1, 4, 5]);
      terrain.material = wrapped("ground", false, scene);
      terrain.position.set(100, 5, 0);
      const matrices = new Float32Array(32);
      Matrix.Scaling(32, 2, 32).copyToArray(matrices, 0);
      Matrix.Scaling(32, 2, 32).multiply(Matrix.Translation(32, 0, 0)).copyToArray(matrices, 16);
      terrain.thinInstanceSetBuffer("matrix", matrices, 16, false);
      const ranges = [[3, 10], [0, 30]];
      const heights = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
      const field = { heights, size: [64, 64, 30, 65], version: 1, range: (i: number, out: Float32Array) => out.set(ranges[i]!) } satisfies HeightfieldCaster as { heights: RawTexture; size: number[]; version: number; range(i: number, out: Float32Array): void };
      markHeightfieldCaster(terrain, field);
      const eye = new Vector3(0, 0, 0);
      // Until its heights are on the GPU there is nothing to lift it by: hidden, and no page draw either.
      feed.update([terrain], eye, 30);
      expect([...rows.values()].map((r) => r.hidden)).toEqual([true, true]);
      expect([raster.size, feed.pageCasters.length]).toEqual([0, 0]);
      const onGpu = (t: RawTexture, name: string) => {
        const internal = t.getInternalTexture()!;
        internal.isReady = true;
        (internal as unknown as { _hardwareTexture: unknown })._hardwareTexture = { view: { label: name } };
      };
      onGpu(heights, "heights view");
      feed.update([terrain], eye, 30);
      let all = [...rows.values()];
      expect(all.map((r) => [r.hidden, r.mover, r.version])).toEqual([[false, false, 1], [false, false, 1]]);
      expect(feed.pageCasters.length).toBe(0);
      // One bin for both patches: the heightfield program over the patch's own buffers, with the heights and the
      // inverse of the field's world.
      expect(raster.size).toBe(1);
      let draw = raster.get(all[0]!.bin)!;
      expect([draw.pool, draw.kind, label(draw.field!.view), Array.from(draw.field!.size)]).toEqual(["static", "heightfield", "heights view", [64, 64, 30, 65]]);
      expect(Array.from(draw.field!.toField).slice(12, 15)).toEqual([-100, -5, -0]);
      // A patch's box: its footprint, from its skirt below its lowest height to its highest (not the flat grid's).
      expect([Array.from(all[0]!.boxMin), Array.from(all[0]!.boxMax)]).toEqual([[100, 6, 0], [132, 15, 32]]);
      expect([Array.from(all[1]!.boxMin), Array.from(all[1]!.boxMax)]).toEqual([[132, 3, 0], [164, 35, 32]]);
      // Still frames set nothing: it stays in the static pool.
      const before = sets();
      feed.update([terrain], eye, 30);
      feed.update([terrain], eye, 30);
      expect(sets()).toBe(before);
      // Another selection of patches (the eye moved): the terrain says its instances changed, and the patch that is
      // somewhere else now is boxed there. The one that stayed isn't written again.
      Matrix.Scaling(32, 2, 32).multiply(Matrix.Translation(64, 0, 0)).copyToArray(matrices, 16);
      terrain.thinInstanceBufferUpdated("matrix");
      markThinInstancesChanged(terrain);
      feed.update([terrain], eye, 30);
      all = [...rows.values()];
      expect([Array.from(all[0]!.boxMin), Array.from(all[0]!.boxMax)]).toEqual([[100, 6, 0], [132, 15, 32]]);
      expect([Array.from(all[1]!.boxMin), Array.from(all[1]!.boxMax)]).toEqual([[164, 3, 0], [196, 35, 32]]);
      expect([all[0]!.mover, all[1]!.mover]).toEqual([false, true]);
      // Sculpted: the same patches are another surface, so they have moved, with their new ranges.
      ranges[0] = [3, 20];
      field.version = 2;
      feed.update([terrain], eye, 30);
      all = [...rows.values()];
      expect(all.map((r) => [r.mover, r.version])).toEqual([[true, 2], [true, 2]]);
      expect(Array.from(all[0]!.boxMax)).toEqual([132, 25, 32]);
      // The terrain moves: its bins take the inverse of where it is now.
      terrain.position.x = 200;
      feed.update([terrain], eye, 30);
      all = [...rows.values()];
      expect([...new Set(all.map((r) => raster.get(r.bin)!.kind))]).toEqual(["heightfield"]);
      expect(Array.from(raster.get(all[0]!.bin)!.field!.toField).slice(12, 15)).toEqual([-200, -5, -0]);
      // Another heights texture (a new resolution): its casters are made again with it.
      const larger = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
      onGpu(larger, "larger view");
      field.heights = larger;
      feed.update([terrain], eye, 30);
      all = [...rows.values()];
      expect(all).toHaveLength(2);
      draw = raster.get(all[0]!.bin)!;
      expect([raster.size, label(draw.field!.view)]).toEqual([1, "larger view"]);
    });

    it("always takes the Babylon path for a wrapped cutout (its alpha is its graph's), however far", () => {
      const { scene, feed, rows } = setup();
      const box = CreateBox("leaves", { size: 2 }, scene);
      const m = wrapped("leaf", true, scene);
      m.transparencyMode = PBRMaterial.MATERIAL_ALPHATEST;
      box.material = m;
      box.position.set(500, 0, 0);
      feed.update([box], new Vector3(0, 0, 0), 30);
      expect([[...rows.values()][0]!.hidden, feed.pageCasters.length]).toEqual([true, 1]);
    });
  });
});
