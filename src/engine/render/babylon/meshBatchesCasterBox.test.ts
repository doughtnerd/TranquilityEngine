// The box Babylon's cascaded shadow fit reads of an instanced casters' source (the render core proof's ticket 1): the
// union of every instance the source draws this frame, right on the frame an instance comes, moves or goes, and
// worked out for nothing on a frame where nothing changed. Through `MeshBatches` on Babylon's NullEngine, read where
// the fit reads it: the casters source's bounding info (`passMeshes(CASTERS_PASS)`), and the fit's own result.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachLods } from "../../models/lod/meshLods";
import { meshesIfLoaded, type ModelMesh } from "../../scene/models";
import { allocationsIn } from "../../tests/allocationProfile";
import { CascadeCache } from "./cascadeCache";
import { BOUNDS_TIGHTEN_FRAMES, InstanceBounds } from "./instanceBounds";
import { CASTERS_PASS, MeshBatches, type CoreStreams, type DrawKey, type Drawable } from "./meshBatches";

/** The built-in sphere with its bounds given: an instance at (x, y, z) has the box (x, y, z) ± 0.5. */
function sphere(): ModelMesh {
  const base = meshesIfLoaded("builtin:sphere")![0];
  const half = base.data.indices.slice(0, Math.floor(base.data.indices.length / 6) * 3);
  return attachLods(base, { levels: [{ indices: half, groups: [], error: 0.01, drawError: 0.01, triangles: half.length / 3 }], occluder: null, bounds: [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5], pixelError: 1 });
}

type Point = readonly [number, number, number];

/** The world box the fit should read for instances at `points`: their union. */
const unionOf = (points: readonly Point[]): number[] => [
  Math.min(...points.map((p) => p[0])) - 0.5,
  Math.min(...points.map((p) => p[1])) - 0.5,
  Math.min(...points.map((p) => p[2])) - 0.5,
  Math.max(...points.map((p) => p[0])) + 0.5,
  Math.max(...points.map((p) => p[1])) + 0.5,
  Math.max(...points.map((p) => p[2])) + 0.5,
];

/** A mesh's world box as the fit reads it (`boundingBox.minimumWorld`, `maximumWorld`). */
const boxOf = (mesh: AbstractMesh): number[] => {
  const { minimumWorld: lo, maximumWorld: hi } = mesh.getBoundingInfo().boundingBox;
  return [lo.x, lo.y, lo.z, hi.x, hi.y, hi.z];
};

const near = (a: readonly number[], b: readonly number[]) => expect(a.map((x) => Math.round(x * 1e4) / 1e4)).toEqual(b.map((x) => Math.round(x * 1e4) / 1e4));

describe("the box an instanced casters' source gives the cascade fit (render core proof ticket 1)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let batches: MeshBatches;
  let material: StandardMaterial;
  let src: ModelMesh;
  let time = 0;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    batches = new MeshBatches(scene);
    material = new StandardMaterial("m", scene);
    src = sphere();
    time = 0;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    batches.dispose();
    scene.dispose();
    engine.dispose();
  });

  const key = (): DrawKey => ({ src, material, receiveShadows: true, castShadows: true, mode: "thin", applyFog: true });
  const place = (d: Drawable, [x, y, z]: Point) => d.setMatrix(Matrix.Translation(x, y, z));

  /** Instances at `points`, in the batch, with per-pass sources (a visibility service's views) on. */
  const casters = (points: Point[]): Drawable[] => {
    batches.setPassMode(true);
    return points.map((p, i) => {
      const d = batches.acquire(key(), `d${i}`);
      place(d, p);
      return d;
    });
  };

  /** A frame as the mesh feature runs it: the frame's clock, then every drawable listed again in the casters' pass. */
  const frame = (ds: readonly Drawable[]) => {
    batches.setTime((time += 1 / 60));
    batches.flush();
    batches.beginPasses();
    for (const d of ds) batches.add(d, CASTERS_PASS, []);
    batches.endPasses();
  };

  const castersSource = (): AbstractMesh => {
    const out: AbstractMesh[] = [];
    batches.passMeshes(CASTERS_PASS, out);
    expect(out).toHaveLength(1);
    return out[0]!;
  };

  it("takes in every instance on the frame it comes or moves: few, moved far, grown past the buffer, moved again", () => {
    const points: Point[] = [[0, 0, 0], [10, 0, 0], [20, 0, 0]];
    const ds = casters(points);
    frame(ds);
    near(boxOf(castersSource()), unionOf(points)); // three: not empty
    points[1] = [10, 0, 500];
    place(ds[1]!, points[1]);
    frame(ds);
    near(boxOf(castersSource()), unionOf(points)); // moved far: taken in
    for (let i = 3; i < 40; i++) {
      const d = batches.acquire(key(), `d${i}`);
      points.push([i, 1, -i]);
      place(d, points[i]!);
      ds.push(d);
    }
    frame(ds);
    near(boxOf(castersSource()), unionOf(points)); // grown to 40
    points[7] = [7, -900, 0];
    place(ds[7]!, points[7]);
    frame(ds);
    near(boxOf(castersSource()), unionOf(points)); // moved past the box of the last grow
  });

  it("shrinks when instances go at once, and after a move within a bounded number of frames", () => {
    const points: Point[] = [[0, 0, 0], [10, 0, 0], [20, 0, 0], [30, 0, 0]];
    const ds = casters(points);
    frame(ds);
    // One goes: the box is the others' on that frame.
    batches.release(ds.pop()!);
    points.pop();
    frame(ds);
    near(boxOf(castersSource()), unionOf(points));
    // One moves far and back: the box reaches its old place for a while, never past the frames allowed.
    place(ds[0]!, [0, 300, 0]);
    frame(ds);
    near(boxOf(castersSource()), unionOf([...points, [0, 300, 0]]));
    place(ds[0]!, [0, 0, 0]);
    frame(ds);
    const box = boxOf(castersSource());
    for (let a = 0; a < 3; a++) expect(box[a]).toBeLessThanOrEqual(unionOf(points)[a]!);
    for (let a = 3; a < 6; a++) expect(box[a]).toBeGreaterThanOrEqual(unionOf(points)[a]!);
    for (let f = 0; f < BOUNDS_TIGHTEN_FRAMES; f++) frame(ds);
    near(boxOf(castersSource()), unionOf(points));
  });

  it("gives the render core's casters the same: a range filled whole, then one entry moved in a kept range", () => {
    batches.setPassMode(true);
    const n = 3, world = new Float32Array(n * 16);
    const points: Point[] = [[0, 0, 0], [5, 0, 0], [9, 2, 0]];
    const write = () => points.forEach(([x, y, z], e) => Matrix.Translation(x, y, z).copyToArray(world, e * 16));
    write();
    const fresh = 0xffffffff, written = 0x80000000;
    const streams: CoreStreams = {
      world,
      previous: world.slice(),
      fade: new Float32Array(n),
      st: new Float32Array(n * 4),
      rows: Uint32Array.from({ length: n }, (_, i) => i),
      flags: new Uint16Array(n),
      occludable: 0,
      from: new Uint32Array(n).fill(fresh),
      run: new Uint32Array(n),
      fresh,
      written,
    };
    const fed = batches.corePass(key(), CASTERS_PASS);
    batches.setTime((time += 1 / 60));
    batches.fillCore(fed, streams, 0, n, false);
    near(boxOf(castersSource()), unionOf(points));
    // Entry 1 moves far; entries 0 and 2 hold their values where they stood.
    points[1] = [5, 0, -700];
    streams.previous.set(world);
    write();
    streams.from.set([0, 1 | written, 2]);
    streams.run.set([1, 0, 3]);
    batches.setTime((time += 1 / 60));
    batches.fillCore(fed, streams, 0, n, true);
    near(boxOf(castersSource()), unionOf(points));
  });

  it("puts a caster moved outside its batch's last box inside the cascade fit's depth range on that frame", () => {
    // A WebGPU device's parts, as `cascadeCache.test.ts` gives the null engine, and the cascades it lacks.
    const texture = { format: "depth32float", usage: 0x01, sampleCount: 1, createView: () => ({}), destroy: () => {} };
    Object.assign(engine, {
      _device: { createTexture: () => ({ ...texture }), createBuffer: () => ({ destroy: () => {} }), queue: { writeBuffer: () => {} } },
      createDepthStencilTexture: () => ({ _hardwareTexture: { underlyingResource: texture }, dispose: () => {}, incrementReferences: () => {} }),
    });
    (engine as unknown as { _features: { supportCSM: boolean } })._features.supportCSM = true;
    const camera = new FreeCamera("eye", new Vector3(0, 5, -20), scene);
    camera.maxZ = 200;
    scene.activeCamera = camera;
    const light = new DirectionalLight("sun", new Vector3(0, -1, 0.1), scene);
    const generator = new CascadedShadowGenerator(512, light);
    generator.numCascades = 2;
    generator.depthClamp = false; // the fit must then hold every caster in front of the near plane
    const map = generator.getShadowMap()!;
    map.getInternalTexture()!._hardwareTexture = { underlyingResource: { ...texture, format: "rgba16float" } } as never;
    const cache = new CascadeCache(generator);
    const ground = new Mesh("ground", scene); // a still caster of its own, so the fit has a box without the batch
    const points: Point[] = [[0, 0, 0], [2, 0, 4], [-3, 0, 8]];
    const ds = casters(points);
    const fit = () => {
      frame(ds);
      const list: AbstractMesh[] = [ground];
      batches.passMeshes(CASTERS_PASS, list);
      map.renderList = list;
      camera.computeWorldMatrix();
      camera.getProjectionMatrix(true);
      cache.update([], "settings");
      cache.fit();
      engine.endFrame();
    };
    /** The cascade-view depth of a point, and the range cascade `i` was fitted to. */
    const depthIn = (i: number, p: Point) => Vector3.TransformCoordinates(new Vector3(...p), generator.getCascadeViewMatrix(i)!).z;
    fit();
    // The middle instance rises towards the sun, far above the others: its top is nearer the light than any caster was.
    points[1] = [2, 120, 4];
    place(ds[1]!, points[1]);
    fit();
    const fitted = generator.shadowCastersBoundingInfo.boundingBox;
    expect(fitted.maximum.y).toBeGreaterThanOrEqual(120.5);
    for (let i = 0; i < 2; i++) {
      const top = depthIn(i, [2, 120.5, 4]);
      expect(generator.getCascadeMinExtents(i)!.z).toBeLessThanOrEqual(top + 1e-3);
    }
  });

  describe("a frame where nothing changed", () => {
    const steady = async (passes: boolean) => {
      const points: Point[] = Array.from({ length: 24 }, (_, i) => [i * 3, 0, i % 5] as const);
      const ds = points.map((p, i) => {
        const d = batches.acquire(key(), `d${i}`);
        place(d, p);
        return d;
      });
      batches.setPassMode(passes);
      if (passes) {
        batches.beginPasses();
        for (const d of ds) batches.add(d, CASTERS_PASS, []);
      }
      // A frame as the mesh feature runs one whose lists it kept (`meshes.ts`: no `beginPasses`).
      const run = () => {
        batches.setTime((time += 1 / 60));
        batches.flush();
        if (passes) batches.endPasses();
      };
      // One moves, then everything stands still past the frames a loose box is kept.
      for (let f = 0; f < 5; f++) run();
      place(ds[3]!, [9, 40, 3]);
      for (let f = 0; f < BOUNDS_TIGHTEN_FRAMES + 5; f++) run();
      const take = vi.spyOn(InstanceBounds.prototype, "take");
      const rebuild = vi.spyOn(InstanceBounds.prototype, "rebuild");
      const refresh = vi.spyOn(Mesh.prototype, "thinInstanceRefreshBoundingInfo");
      for (let f = 0; f < 20; f++) run();
      expect([take.mock.calls.length, rebuild.mock.calls.length, refresh.mock.calls.length]).toEqual([0, 0, 0]);
      vi.restoreAllMocks();
      const allocated = await allocationsIn(/meshBatches\.ts|instanceBounds\.ts/, () => {
        for (let f = 0; f < 40; f++) run();
      }, { tries: 40 });
      expect(allocated).toEqual([]);
    };

    it("transforms no box and allocates nothing, with per-view pass sources (a visibility service's views)", async () => {
      await steady(true);
    });

    it("transforms no box and allocates nothing, with the batch's own source", async () => {
      await steady(false);
    });
  });
});
