// A thin instance whose matrix mirrors (a negative determinant) is drawn with the other front face, as Babylon draws a
// mirrored mesh of its own and as the render core draws a mirrored instance (ruling R54): through a source of the batch
// that Babylon draws with its winding turned, in every pass the batch code feeds (the views, the casters, the cascades,
// the batch's own source, the passes the render core's lists fill), as Unreal draws the instances of each sign apart
// with the culling reversed for the mirrored ones. Through `MeshBatches` on Babylon's NullEngine, read where Babylon's
// passes read it: the sources `passMeshes` and `expand` give, and the front face each of Babylon's passes works out for
// a mesh.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Frustum } from "@babylonjs/core/Maths/math.frustum.js";
import { Plane } from "@babylonjs/core/Maths/math.plane.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attachLods } from "../../models/lod/meshLods";
import { meshesIfLoaded, type ModelMesh } from "../../scene/models";
import { allocationsIn } from "../../tests/allocationProfile";
import { CASTERS_PASS, MeshBatches, type CoreStreams, type DrawKey, type Drawable } from "./meshBatches";

/** The built-in sphere with its bounds given: an instance at (x, y, z) has the box (x, y, z) ± 0.5, mirrored or not. */
function sphere(): ModelMesh {
  const base = meshesIfLoaded("builtin:sphere")![0];
  const half = base.data.indices.slice(0, Math.floor(base.data.indices.length / 6) * 3);
  return attachLods(base, { levels: [{ indices: half, groups: [], error: 0.01, drawError: 0.01, triangles: half.length / 3 }], occluder: null, bounds: [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5], pixelError: 1 });
}

type Point = readonly [number, number, number];

/**
 * The front face Babylon draws `mesh` with, worked out as each of its passes works it out (Babylon 9.32: `Mesh.render`,
 * `Meshes/mesh.pure.js` 2224 to 2229; `GeometryBufferRenderer`, `Rendering/geometryBufferRenderer.pure.js` 1203 to 1207;
 * `DepthRenderer`, `Rendering/depthRenderer.pure.js` 190 to 198; `ShadowGenerator`, `Lights/Shadows/shadowGenerator.js`
 * 920 to 926): the material's orientation for the mesh, turned when the mesh's world matrix mirrors.
 */
const windingOf = (mesh: AbstractMesh): number => {
  const m = mesh as Mesh;
  const orientation = m.material!._getEffectiveOrientation(m);
  return m._getWorldMatrixDeterminant() < 0 ? 1 - orientation : orientation;
};

/** Whether the first instance a source draws mirrors (its matrix's determinant is negative). */
const drawsMirrored = (mesh: AbstractMesh): boolean => (mesh as Mesh).thinInstanceGetWorldMatrices()[0]!.determinant() < 0;
const instancesOf = (mesh: AbstractMesh): number => (mesh as Mesh).thinInstanceCount;

/** The world box of the instances at `points`. */
const unionOf = (points: readonly Point[]): number[] => [
  Math.min(...points.map((p) => p[0])) - 0.5,
  Math.min(...points.map((p) => p[1])) - 0.5,
  Math.min(...points.map((p) => p[2])) - 0.5,
  Math.max(...points.map((p) => p[0])) + 0.5,
  Math.max(...points.map((p) => p[1])) + 0.5,
  Math.max(...points.map((p) => p[2])) + 0.5,
];
const boxOf = (mesh: AbstractMesh): number[] => {
  const { minimumWorld: lo, maximumWorld: hi } = mesh.getBoundingInfo().boundingBox;
  return [lo.x, lo.y, lo.z, hi.x, hi.y, hi.z];
};
const near = (a: readonly number[], b: readonly number[]) => expect(a.map((x) => Math.round(x * 1e4) / 1e4)).toEqual(b.map((x) => Math.round(x * 1e4) / 1e4));

describe("a mirrored thin instance is drawn with the other front face (ruling R54)", () => {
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
    batches.dispose();
    scene.dispose();
    engine.dispose();
  });

  const key = (): DrawKey => ({ src, material, receiveShadows: true, castShadows: true, mode: "thin", applyFog: true });
  const plain = ([x, y, z]: Point) => Matrix.Translation(x, y, z);
  /** Mirrored in x (one axis negative), then placed at the point: the same box as the plain one there. */
  const mirrored = ([x, y, z]: Point) => Matrix.Scaling(-1, 1, 1).multiply(Matrix.Translation(x, y, z));
  const PASSES = ["view", CASTERS_PASS] as const;

  /** A frame as the mesh feature runs it, with every drawable listed again in the view and the casters' pass. */
  const frame = (ds: readonly Drawable[]) => {
    batches.setTime((time += 1 / 60));
    batches.flush();
    batches.beginPasses();
    for (const d of ds) for (const pass of PASSES) batches.add(d, pass, []);
    batches.endPasses();
  };
  /** A frame whose lists the feature kept (`meshes.ts`: no `beginPasses`). */
  const keptFrame = () => {
    batches.setTime((time += 1 / 60));
    batches.flush();
    batches.endPasses();
  };
  const sourcesOf = (pass: string): AbstractMesh[] => {
    const out: AbstractMesh[] = [];
    batches.passMeshes(pass, out);
    return out;
  };
  /** The sources a cascade that sees everything draws of the casters sources. */
  const cascade = (): AbstractMesh[] => {
    const planes = [0, 1, 2, 3, 4, 5].map(() => new Plane(0, 0, 0, 0));
    Frustum.GetPlanesToRef(Matrix.LookAtLH(new Vector3(0, 60, 0), Vector3.Zero(), new Vector3(0, 0, 1)).multiply(Matrix.OrthoOffCenterLH(-50, 50, -50, 50, 10, 80)), planes);
    batches.begin(1, 0, "all", planes, null, null);
    const out: AbstractMesh[] = [];
    for (const c of sourcesOf(CASTERS_PASS)) expect(batches.expand(c, out)).toBe(true);
    return out;
  };
  /** Of a pass's sources: the one drawing the plain instances and the one drawing the mirrored ones, each checked. */
  const split = (sources: readonly AbstractMesh[], plains: number, mirrors: number): void => {
    expect(sources).toHaveLength(2);
    const m = sources.find(drawsMirrored)!, p = sources.find((s) => !drawsMirrored(s))!;
    expect(m).toBeDefined();
    expect(p).toBeDefined();
    expect([instancesOf(p), instancesOf(m)]).toEqual([plains, mirrors]);
    // The plain one keeps the material's front face; the mirrored one has the other.
    expect(windingOf(p)).toBe(material._getEffectiveOrientation(p as Mesh));
    expect(windingOf(m)).not.toBe(windingOf(p));
  };

  it("draws a mirrored instance through a source of the other front face, in the views, the casters, the cascades and the batch's own source", () => {
    batches.setPassMode(true);
    scene.needsPreviousWorldMatrices = true; // motion vectors drawn: the sources carry last frame's matrices too
    const ds = [batches.acquire(key(), "plain"), batches.acquire(key(), "mirrored"), batches.acquire(key(), "plain2")];
    ds[0]!.setMatrix(plain([0, 0, 0]));
    ds[1]!.setMatrix(mirrored([5, 0, 0]));
    ds[2]!.setMatrix(plain([9, 0, 0]));
    frame(ds);
    for (const pass of PASSES) split(sourcesOf(pass), 2, 1);
    for (const s of sourcesOf("view")) expect((s as Mesh).getVertexBuffer("previousWorld0")).toBeTruthy();
    split(cascade(), 2, 1);
    // Without per-pass sources the batch's own source draws for every pass: the mirrored instance has its own.
    batches.setPassMode(false);
    batches.flush();
    const [a, b, c] = ds.map((d) => d.source);
    expect(a).toBe(c);
    split([a!, b!], 2, 1);
  });

  it("moves an instance whose matrix changes sign between frames to the source of its front face, and back", () => {
    batches.setPassMode(true);
    const ds = [batches.acquire(key(), "a"), batches.acquire(key(), "b")];
    ds[0]!.setMatrix(plain([0, 0, 0]));
    ds[1]!.setMatrix(plain([4, 0, 0]));
    frame(ds);
    for (const pass of PASSES) expect(sourcesOf(pass).map(instancesOf)).toEqual([2]);
    // It mirrors: on that frame its pass lists are kept (the feature lists nothing again), and it is drawn mirrored.
    ds[1]!.setMatrix(mirrored([4, 0, 0]));
    keptFrame();
    for (const pass of PASSES) split(sourcesOf(pass), 1, 1);
    split(cascade(), 1, 1);
    // Both mirror: the plain sources draw nothing and are not listed.
    ds[0]!.setMatrix(mirrored([0, 0, 0]));
    keptFrame();
    for (const pass of PASSES) {
      const [only, ...rest] = sourcesOf(pass);
      expect(rest).toHaveLength(0);
      expect([instancesOf(only!), drawsMirrored(only!), windingOf(only!) !== material._getEffectiveOrientation(only as Mesh)]).toEqual([2, true, true]);
    }
    // And back, listed again this time.
    ds[0]!.setMatrix(plain([0, 0, 0]));
    ds[1]!.setMatrix(plain([4, 0, 0]));
    frame(ds);
    for (const pass of PASSES) expect(sourcesOf(pass).map(instancesOf)).toEqual([2]);
    expect(cascade().map(instancesOf)).toEqual([2]);
  });

  it("gives the cascade fit both parts' casters: each casters source's box is the union of the instances it draws", () => {
    batches.setPassMode(true);
    const plains: Point[] = [[0, 0, 0], [10, 0, 0]], mirrors: Point[] = [[-30, 4, 2], [3, 50, -8]];
    const ds = [...plains.map((p, i) => batches.acquire(key(), `p${i}`, plain(p))), ...mirrors.map((p, i) => batches.acquire(key(), `m${i}`, mirrored(p)))];
    frame(ds);
    const casters = sourcesOf(CASTERS_PASS);
    split(casters, 2, 2);
    near(boxOf(casters.find((s) => !drawsMirrored(s))!), unionOf(plains));
    near(boxOf(casters.find(drawsMirrored)!), unionOf(mirrors));
    // One moves from one part to the other, far away: both boxes are right on that frame.
    const moved: Point = [0, -200, 0];
    ds[0]!.setMatrix(mirrored(moved));
    keptFrame();
    near(boxOf(sourcesOf(CASTERS_PASS).find((s) => !drawsMirrored(s))!), unionOf([plains[1]!]));
    near(boxOf(sourcesOf(CASTERS_PASS).find(drawsMirrored)!), unionOf([...mirrors, moved]));
  });

  it("splits a range the render core lists by the sign of its instances, and asks the core's claim once for the batch", () => {
    batches.setPassMode(true);
    const n = 3, world = new Float32Array(n * 16);
    const fresh = 0xffffffff, written = 0x80000000;
    const streams: CoreStreams = {
      world,
      previous: world,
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
    plain([0, 0, 0]).copyToArray(world, 0);
    mirrored([5, 0, 0]).copyToArray(world, 16);
    plain([9, 0, 0]).copyToArray(world, 32);
    const fill = (kept: boolean) => {
      batches.setTime((time += 1 / 60));
      for (const pass of PASSES) batches.fillCore(batches.corePass(key(), pass), streams, 0, n, kept);
    };
    fill(false);
    for (const pass of PASSES) split(sourcesOf(pass), 2, 1);
    split(cascade(), 2, 1);
    const asked: [string, number][] = [];
    batches.claimCascades((k, listed) => (asked.push([k, listed]), false));
    expect(asked.map(([, listed]) => listed)).toEqual([3]);
    // Entry 1 turns plain, the others kept where they stood: one source again, drawing all three.
    plain([5, 0, 0]).copyToArray(world, 16);
    streams.from.set([0, 1 | written, 2]);
    streams.run.set([1, 0, 3]);
    fill(true);
    for (const pass of PASSES) expect(sourcesOf(pass).map(instancesOf)).toEqual([3]);
    // Entry 2 mirrors, the others kept: the range splits again.
    mirrored([9, 0, 0]).copyToArray(world, 32);
    streams.from.set([0, 1, 2 | written]);
    streams.run.set([2, 2, 0]);
    fill(true);
    for (const pass of PASSES) split(sourcesOf(pass), 2, 1);
  });

  describe("a batch with no mirrored instance", () => {
    it("makes no second source, and allocates nothing on a steady frame", async () => {
      batches.setPassMode(true);
      const points: Point[] = Array.from({ length: 24 }, (_, i) => [i * 3, 0, i % 5] as const);
      const ds = points.map((p, i) => batches.acquire(key(), `d${i}`, plain(p)));
      frame(ds);
      for (const pass of PASSES) expect(sourcesOf(pass)).toHaveLength(1);
      expect(cascade()).toHaveLength(1);
      const meshes = scene.meshes.length;
      // One moves (still plain), then everything stands still.
      for (let f = 0; f < 5; f++) keptFrame();
      ds[3]!.setMatrix(plain([9, 40, 3]));
      for (let f = 0; f < 40; f++) keptFrame();
      expect(scene.meshes).toHaveLength(meshes);
      const allocated = await allocationsIn(/meshBatches\.ts|mirroredSources\.ts/, () => {
        for (let f = 0; f < 40; f++) keptFrame();
      }, { tries: 40 });
      expect(allocated).toEqual([]);
    });
  });
});
