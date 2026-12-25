// ADR 0542 §1, §3: batches on shared vertex buffers, retention of empty batches, per-pass thin sources and their
// per-cascade compaction, through `MeshBatches` and `meshOf` on Babylon's NullEngine.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Frustum } from "@babylonjs/core/Maths/math.frustum.js";
import { Plane } from "@babylonjs/core/Maths/math.plane.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { Scene } from "@babylonjs/core/scene.js";
import type { IShadowLight } from "@babylonjs/core/Lights/shadowLight.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js";
import { LocalCasters, localShadowFrame } from "./localShadows";
import { CASCADE_REFRESH_FRAMES, CASCADE_SETTLE_FRAMES } from "../lights/cachedCascade";
import type { Casters } from "./shadowCulling";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { meshesIfLoaded, type ModelMesh } from "../../scene/models";
import { attachLods } from "../../models/lod/meshLods";
import { meshOf } from "./modelVertices";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import { LOD_FADE_ATTRIBUTE } from "./lodFade";
import { LIGHTMAP_ST_ATTRIBUTE, lightmapAtlasOf } from "./lightmapPlugin";
import type { LightmapAtlas } from "../lightmaps/worldLightmaps";
import { BATCH_RETAIN_SECONDS, CASTERS_PASS, MeshBatches, drawKey, sameDraw, type DrawKey, type Drawable } from "./meshBatches";
import { drawableOf } from "./drawableIds";

/** The built-in sphere with one more level: its first half of triangles (indices of its own, LOD0's vertices). */
function sphereWithLevel(): ModelMesh {
  const base = meshesIfLoaded("builtin:sphere")![0];
  const half = base.data.indices.slice(0, Math.floor(base.data.indices.length / 6) * 3);
  return attachLods(base, { levels: [{ indices: half, groups: [], error: 0.01, drawError: 0.01, triangles: half.length / 3 }], occluder: null, bounds: [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5], pixelError: 1 });
}

describe("mesh batches (ADR 0108, 0542)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let batches: MeshBatches;
  let material: StandardMaterial;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    batches = new MeshBatches(scene);
    material = new StandardMaterial("m", scene);
  });
  afterEach(() => {
    batches.dispose();
    scene.dispose();
    engine.dispose();
  });

  const key = (src: ModelMesh, mode: DrawKey["mode"] = "auto"): DrawKey => ({ src, material, receiveShadows: true, castShadows: true, mode, applyFog: true });
  const at = (d: Drawable, x: number, y = 0, z = 0) => d.setMatrix(Matrix.Translation(x, y, z));

  it("shares one set of vertex buffers between a model mesh's levels and every batch source, each with its own geometry and indices", () => {
    const lod0 = sphereWithLevel();
    const lod1 = lod0.lods!.levels[1].mesh;
    const a = batches.acquire(key(lod0), "a");
    const b = batches.acquire(key(lod1), "b");
    const thin = batches.acquire(key(lod1, "thin"), "c");
    const sources = [a.source, b.source, thin.source];
    for (const kind of [VertexBuffer.PositionKind, VertexBuffer.NormalKind, VertexBuffer.UVKind]) {
      const first = sources[0].getVertexBuffer(kind);
      expect(first).toBeTruthy();
      for (const s of sources) expect(s.getVertexBuffer(kind)).toBe(first);
    }
    expect(new Set(sources.map((s) => s.geometry)).size).toBe(3);
    expect(a.source.getTotalIndices()).toBe(lod0.data.indices.length);
    expect(b.source.getTotalIndices()).toBe(lod1.data.indices.length);
    expect(thin.source.getTotalIndices()).toBe(lod1.data.indices.length);
    // A pass source of the thin batch is one more mesh on the same buffers.
    batches.setPassMode(true);
    batches.beginPasses();
    batches.add(thin, "view", []);
    batches.endPasses();
    const out: AbstractMesh[] = [];
    batches.passMeshes("view", out);
    expect(out).toHaveLength(1);
    expect((out[0] as Mesh).getVertexBuffer(VertexBuffer.PositionKind)).toBe(sources[0].getVertexBuffer(VertexBuffer.PositionKind));
    expect((out[0] as Mesh).geometry).not.toBe(thin.source.geometry);
  });

  it("frees the shared buffers with the last mesh drawing them", () => {
    const lod0 = sphereWithLevel();
    const m0 = meshOf(scene, "l0", lod0);
    const m1 = meshOf(scene, "l1", lod0.lods!.levels[1].mesh);
    const position = m0.getVertexBuffer(VertexBuffer.PositionKind)!;
    m0.dispose();
    expect(position.getBuffer()).not.toBeNull(); // the level still draws with it
    expect(m1.getVertexBuffer(VertexBuffer.PositionKind)).toBe(position);
    m1.dispose();
    expect(position.getBuffer()).toBeNull();
    // A new mesh makes a new set.
    const again = meshOf(scene, "again", lod0);
    expect(again.getVertexBuffer(VertexBuffer.PositionKind)).not.toBe(position);
    expect(again.getVertexBuffer(VertexBuffer.PositionKind)!.getBuffer()).not.toBeNull();
  });

  it("keeps a batch emptied with `retain` for a few seconds, reusing it if a drawable comes back", () => {
    const src = sphereWithLevel();
    batches.setTime(10);
    const d = batches.acquire(key(src), "a");
    const source = d.source;
    batches.release(d, true);
    batches.setTime(10 + BATCH_RETAIN_SECONDS - 0.5);
    batches.flush();
    expect(source.isDisposed()).toBe(false);
    const back = batches.acquire(key(src), "a");
    expect(back.source).toBe(source); // the same batch, no new Babylon source
    batches.release(back, true); // empty again since 12.5
    batches.setTime(12.5 + BATCH_RETAIN_SECONDS - 0.5);
    batches.flush();
    expect(source.isDisposed()).toBe(false);
    batches.setTime(12.5 + BATCH_RETAIN_SECONDS + 0.01);
    batches.flush();
    expect(source.isDisposed()).toBe(true);
  });

  it("disposes a batch at once when its last drawable goes without `retain`", () => {
    const d = batches.acquire(key(sphereWithLevel()), "a");
    batches.release(d);
    expect(d.source.isDisposed()).toBe(true);
  });

  it("gives each pass of a thin batch its own source holding only what the pass draws", () => {
    const src = sphereWithLevel();
    const ds = [0, 1, 2, 3].map((i) => {
      const d = batches.acquire(key(src, "thin"), `d${i}`);
      at(d, i * 10);
      return d;
    });
    batches.flush();
    expect(ds[0].source.thinInstanceCount).toBe(4); // without passes, the batch's own source draws all
    batches.setPassMode(true);
    batches.flush();
    expect(ds[0].source.isEnabled()).toBe(false); // with passes it draws nothing
    batches.beginPasses();
    for (const d of [ds[0], ds[1]]) batches.add(d, "A", []);
    for (const d of [ds[1], ds[2], ds[3]]) batches.add(d, "B", []);
    for (const d of ds) batches.add(d, CASTERS_PASS, []);
    batches.endPasses();
    const sourceOf = (pass: string): Mesh => {
      const out: AbstractMesh[] = [];
      batches.passMeshes(pass, out);
      expect(out).toHaveLength(1);
      return out[0] as Mesh;
    };
    const xs = (m: Mesh) => m.thinInstanceGetWorldMatrices().slice(0, m.thinInstanceCount).map((w) => w.m[12]);
    const a = sourceOf("A"), b = sourceOf("B"), casters = sourceOf(CASTERS_PASS);
    expect(new Set([a, b, casters, ds[0].source]).size).toBe(4);
    expect(xs(a)).toEqual([0, 10]);
    expect(xs(b)).toEqual([10, 20, 30]);
    expect(xs(casters)).toEqual([0, 10, 20, 30]);
    expect(batches.owns(drawableOf(a)) && batches.owns(drawableOf(b)) && batches.owns(drawableOf(casters))).toBe(true);
    // The next frame: A draws nothing, B one instance (the same source, refilled), a new pass C a moved one.
    at(ds[2], 99);
    batches.beginPasses();
    batches.add(ds[2], "B", []);
    batches.add(ds[2], "C", []);
    batches.endPasses();
    const none: AbstractMesh[] = [];
    batches.passMeshes("A", none);
    expect(none).toHaveLength(0);
    expect(sourceOf("B")).toBe(b);
    expect(b.thinInstanceCount).toBe(1);
    expect(xs(sourceOf("C"))).toEqual([99]);
    // Mesh drawables go into the caller's list instead.
    const inst = batches.acquire(key(src), "inst");
    const listed: AbstractMesh[] = [];
    batches.add(inst, "A", listed);
    expect(listed).toEqual([inst.mesh]);
    // Passes off: every pass source goes, and the batch's own source draws again.
    batches.setPassMode(false);
    batches.flush();
    expect(b.isDisposed() && casters.isDisposed()).toBe(true);
    expect(ds[0].source.isEnabled()).toBe(true);
  });

  it("writes a pass's buffers only when what it draws changed, and gives the matrices before a move (ADR 0737)", () => {
    const d = batches.acquire(key(sphereWithLevel(), "thin"), "d");
    at(d, 1);
    scene.needsPreviousWorldMatrices = true;
    batches.setPassMode(true);
    const given = vi.spyOn(Mesh.prototype, "thinInstanceSetBuffer");
    const written = vi.spyOn(Mesh.prototype, "thinInstanceBufferUpdated");
    let time = 0;
    const frame = (move?: number) => {
      batches.setTime(++time);
      if (move !== undefined) at(d, move);
      written.mockClear();
      batches.beginPasses();
      batches.add(d, "view", []);
      batches.endPasses();
      return written.mock.calls.map(([kind]) => kind);
    };
    frame();
    frame();
    expect(frame()).toEqual([]);
    const held = (kind: string) => (given.mock.calls.filter(([k]) => k === kind).at(-1)![1] as Float32Array)[12];
    expect(frame(7)).toEqual(["matrix", "previousMatrix"]);
    expect([held("matrix"), held("previousMatrix")]).toEqual([7, 1]);
    // The frame after: where it stands is where it was.
    frame();
    expect([held("matrix"), held("previousMatrix")]).toEqual([7, 7]);
    expect(frame()).toEqual([]);
    given.mockRestore();
    written.mockRestore();
  });

  it("disposes a pass's source once it has drawn nothing for a few seconds", () => {
    const d = batches.acquire(key(sphereWithLevel(), "thin"), "d");
    batches.setPassMode(true);
    batches.setTime(0);
    batches.beginPasses();
    batches.add(d, "A", []);
    batches.endPasses();
    const out: AbstractMesh[] = [];
    batches.passMeshes("A", out);
    const a = out[0];
    batches.setTime(2);
    batches.beginPasses();
    batches.endPasses();
    expect(a.isDisposed()).toBe(false);
    batches.setTime(5.5); // it stopped drawing at 2
    batches.beginPasses();
    batches.endPasses();
    expect(a.isDisposed()).toBe(true);
  });

  it("keeps a cascade's source between the redraws of its still casters, and makes none a caster doesn't reach (ADR 0746)", () => {
    const d = batches.acquire(key(sphereWithLevel(), "thin"), "d");
    at(d, 0, 0, 0);
    batches.setPassMode(true);
    const frame = (time: number) => {
      batches.setTime(time);
      batches.beginPasses();
      batches.add(d, CASTERS_PASS, []);
      batches.endPasses();
    };
    frame(0);
    const casters: AbstractMesh[] = [];
    batches.passMeshes(CASTERS_PASS, casters);
    const draw = (layer: number, x: number) => {
      const planes = [new Plane(1, 0, 0, 10 - x), new Plane(-1, 0, 0, 10 + x)];
      const out: AbstractMesh[] = [];
      batches.begin(1, layer, "all", planes, null, null);
      batches.expand(casters[0], out);
      return out;
    };
    const meshes = scene.meshes.length;
    expect(draw(1, 500)).toHaveLength(0);
    expect(scene.meshes).toHaveLength(meshes);
    const [source] = draw(0, 0);
    // Ten frames a second: the still casters are drawn again after that many frames whatever happens.
    const later = CASCADE_REFRESH_FRAMES / 10;
    for (let t = 1; t <= later; t++) frame(t);
    expect(source.isDisposed()).toBe(false);
    expect(draw(0, 0)[0]).toBe(source);
    for (let t = 1; t <= later * 2; t++) frame(later + t);
    expect(source.isDisposed()).toBe(true);
  });

  // ADR 0821 gap 23: a batch's casters source is one mesh for every instance in the scene, so a point or spot light's
  // map (`localShadows.ts`) asks for the instances within each face's reach and hears of them by where they are.
  it("gives a point or spot light's map the instances within its reach, and its changes and movers by their boxes", () => {
    const src = sphereWithLevel();
    const xs = [-40, -6, 6, 40].map((x) => {
      const d = batches.acquire(key(src, "thin"), `at ${x}`);
      at(d, x, 0, 0);
      return d;
    });
    batches.setPassMode(true);
    const pass = () => {
      batches.beginPasses();
      for (const d of xs) batches.add(d, CASTERS_PASS, []);
      batches.endPasses();
    };
    pass();
    const casters: AbstractMesh[] = [];
    batches.passMeshes(CASTERS_PASS, casters);
    expect(casters).toHaveLength(1);
    const news = { expander: batches, changes: [] as number[], movers: [] as number[], serial: -1 };
    const step = (generator: ShadowGenerator, light: IShadowLight): boolean => {
      scene.incrementRenderId();
      return localShadowFrame(generator, light, new LocalCasters().read(casters), false, null, news);
    };
    /** One frame of the batches and of every map. */
    const frame = (): boolean[] => {
      pass();
      news.serial++;
      news.changes.length = news.movers.length = 0;
      batches.changes(news.changes);
      batches.movingBoxes(news.movers);
      return [step(spotMap, spot), step(pointMap, point)];
    };
    const sources = (generator: ShadowGenerator, face: number) => generator.getShadowMap()!.getCustomRenderList!(face, [], 0) as Mesh[];
    /** How many instances each mesh a face lists draws. */
    const counts = (generator: ShadowGenerator, face: number): number[] => sources(generator, face).map((m) => m.thinInstanceCount);
    /** Where they stand (x). Asked once a mesh: Babylon keeps `thinInstanceGetWorldMatrices`' answer past an update. */
    const listed = (generator: ShadowGenerator, face: number): number[][] => sources(generator, face).map((m) => m.thinInstanceGetWorldMatrices().slice(0, m.thinInstanceCount).map((w) => w.m[12]!));
    // A spot at x = -20 looking along +x, 30 m: the instances at -6 and 6 are in its cone and range.
    const spot = new SpotLight("spot", new Vector3(-20, 0, 0), new Vector3(1, 0, 0), 0.6, 2, scene);
    spot.range = 30;
    const spotMap = new ShadowGenerator(64, spot);
    // A point light at the origin, 10 m: -6 in the face looking along -x, 6 in the one along +x.
    const point = new PointLight("point", Vector3.Zero(), scene);
    point.range = 10;
    const pointMap = new ShadowGenerator(64, point);
    const faceOf = (x: number) => [0, 1, 2, 3, 4, 5].find((f) => point.getShadowDirection(f).equals(new Vector3(x, 0, 0)))!;
    expect(frame()).toEqual([true, true]);
    expect(counts(spotMap, 0)).toEqual([2]);
    expect([0, 1, 2, 3, 4, 5].map((f) => counts(pointMap, f))).toEqual([0, 1, 2, 3, 4, 5].map((f) => (f === faceOf(1) || f === faceOf(-1) ? [1] : [])));
    expect(listed(pointMap, faceOf(-1))).toEqual([[-6]]);
    // Until they have stood still a while they are movers, drawn each frame; then both maps keep what they drew.
    let last = [true, true];
    for (let i = 0; i < 4 * CASCADE_SETTLE_FRAMES && (last[0] || last[1]); i++) last = frame();
    expect(last).toEqual([false, false]);
    // One moving far from both lights: neither map is drawn, though the batch's one mesh changed.
    at(xs[3]!, 41, 0, 0);
    expect(frame()).toEqual([false, false]);
    // One moving within the point light's reach and the spot's: both draw, the point light only that face.
    at(xs[2]!, 7, 0, 0);
    expect(frame()).toEqual([true, true]);
    expect(listed(spotMap, 0)).toEqual([[-6, 7]]);
    expect([0, 1, 2, 3, 4, 5].map((f) => listed(pointMap, f))).toEqual([0, 1, 2, 3, 4, 5].map((f) => (f === faceOf(1) ? [[7]] : [])));
  });

  it("gives Babylon's cascades nothing of a batch the render core holds, and all of it again once let go (task P7b)", () => {
    const src = sphereWithLevel();
    const held = [batches.acquire(key(src, "thin"), "h0"), batches.acquire(key(src, "thin"), "h1")];
    const kept = batches.acquire({ ...key(src, "thin"), material: new StandardMaterial("other", scene) }, "k0");
    at(held[0]!, 0, 0, 0);
    at(held[1]!, 2, 0, 0);
    at(kept, 4, 0, 0);
    batches.setPassMode(true);
    batches.beginPasses();
    for (const d of [...held, kept]) batches.add(d, CASTERS_PASS, []);
    batches.endPasses();
    const casters: AbstractMesh[] = [];
    batches.passMeshes(CASTERS_PASS, casters);
    const planes = [0, 1, 2, 3, 4, 5].map(() => new Plane(0, 0, 0, 0));
    Frustum.GetPlanesToRef(Matrix.LookAtLH(new Vector3(0, 60, 0), Vector3.Zero(), new Vector3(0, 0, 1)).multiply(Matrix.OrthoOffCenterLH(-50, 50, -50, 50, 10, 80)), planes);
    /** The instances each casters source puts in the cascade (how many casters Babylon draws there). */
    const cascade = (): number[] => {
      batches.begin(1, 0, "all", planes, null, null);
      return casters.map((c) => {
        const out: AbstractMesh[] = [];
        expect(batches.expand(c, out)).toBe(true);
        return out.reduce((n, m) => n + (m as Mesh).thinInstanceCount, 0);
      });
    };
    const all = cascade();
    expect(all.reduce((a, b) => a + b, 0)).toBe(3);
    // The core claims the batch of two (it lists both); the claim is asked of each batch with how many casters it lists.
    const asked: [string, number][] = [];
    expect(batches.claimCascades((k, listed) => (asked.push([k, listed]), listed === 2))).toBe(1);
    expect(asked.map(([, n]) => n).sort()).toEqual([1, 2]);
    expect(cascade().sort()).toEqual([0, 1]); // Babylon draws the one the core left
    // Let go: Babylon draws every caster again.
    expect(batches.claimCascades(null)).toBe(0);
    expect(cascade()).toEqual(all);
    // A claim that asks for every batch leaves Babylon nothing; one that asks for none leaves it everything.
    batches.claimCascades(() => true);
    expect(cascade()).toEqual([0, 0]);
    batches.claimCascades(() => false);
    expect(cascade()).toEqual(all);
    // Ruling R59: a cascade the core leaves to Babylon (bit 1: cascade 1) gets a held batch's casters, the others none.
    const inCascade = (layer: number): number[] => {
      batches.begin(1, layer, "all", planes, null, null);
      return casters.map((c) => {
        const out: AbstractMesh[] = [];
        expect(batches.expand(c, out)).toBe(true);
        return out.reduce((n, m) => n + (m as Mesh).thinInstanceCount, 0);
      });
    };
    batches.claimCascades(() => true, 1 << 1);
    expect(inCascade(0)).toEqual([0, 0]);
    expect(inCascade(1)).toEqual(all);
    expect(inCascade(2)).toEqual([0, 0]);
    // Let go and claimed again with no layer left: none in any cascade.
    batches.claimCascades(null);
    batches.claimCascades(() => true);
    expect(inCascade(1)).toEqual([0, 0]);
    // A point or spot light's face is not one of the sun's cascades: the core draws none of it, so a held batch's
    // casters are still Babylon's to draw there, whatever the face's layer.
    for (const layer of [0, 1, 5]) {
      batches.beginReach(2, layer, "all", planes, false);
      const drawn = casters.reduce((n, c) => {
        const out: AbstractMesh[] = [];
        batches.expand(c, out);
        return n + out.reduce((k, m) => k + (m as Mesh).thinInstanceCount, 0);
      }, 0);
      expect(drawn, `face ${layer}`).toBe(3);
    }
    // A batch that stops casting is not asked about.
    batches.leave(kept);
    batches.endPasses();
    asked.length = 0;
    batches.claimCascades((k, listed) => (asked.push([k, listed]), false));
    expect(asked.map(([, n]) => n)).toEqual([2]);
  });

  it("compacts a thin batch's casters per cascade: each cascade's source holds the casters reaching its box", () => {
    const src = sphereWithLevel();
    const near = batches.acquire(key(src, "thin"), "near");
    const far = batches.acquire(key(src, "thin"), "far");
    at(near, 0, 0, 0);
    at(far, 40, 0, 0);
    batches.setPassMode(true);
    batches.beginPasses();
    batches.add(near, CASTERS_PASS, []);
    batches.add(far, CASTERS_PASS, []);
    batches.endPasses();
    const casters: AbstractMesh[] = [];
    batches.passMeshes(CASTERS_PASS, casters);
    // A light above looking down; cascade 0 covers x in -10..10, cascade 1 x in -50..50.
    const view = Matrix.LookAtLH(new Vector3(0, 60, 0), Vector3.Zero(), new Vector3(0, 0, 1));
    const planesOf = (half: number) => {
      const planes = [0, 1, 2, 3, 4, 5].map(() => new Plane(0, 0, 0, 0));
      Frustum.GetPlanesToRef(view.multiply(Matrix.OrthoOffCenterLH(-half, half, -half, half, 10, 80)), planes);
      return planes;
    };
    const cascade = (layer: number, half: number, which: Casters = "all", boxes: number[] | null = null) => {
      const out: AbstractMesh[] = [];
      batches.begin(1, layer, which, planesOf(half), null, boxes);
      expect(batches.expand(casters[0], out)).toBe(true);
      return out as Mesh[];
    };
    const xs = (m: Mesh) => m.thinInstanceGetWorldMatrices().slice(0, m.thinInstanceCount).map((w) => w.m[12]);
    const [c0] = cascade(0, 10);
    const [c1] = cascade(1, 50);
    expect(xs(c0)).toEqual([0]);
    expect(xs(c1)).toEqual([0, 40]);
    expect(c0).not.toBe(c1);
    expect(c0).not.toBe(casters[0]);
    // A cascade no caster reaches draws nothing; a mesh that isn't a casters source is left to the box test.
    const empty: AbstractMesh[] = [];
    const away = [0, 1, 2, 3, 4, 5].map(() => new Plane(0, 0, 0, 0));
    Frustum.GetPlanesToRef(view.multiply(Matrix.OrthoOffCenterLH(200, 210, 200, 210, 10, 80)), away);
    batches.begin(1, 2, "all", away, null, null);
    expect(batches.expand(casters[0], empty)).toBe(true);
    expect(empty).toHaveLength(0);
    expect(batches.expand(near.source, [])).toBe(false);
    // ADR 0821 gap 23: a point or spot light's face asks the same way, by the planes of its reach, and has its own source.
    const reach: AbstractMesh[] = [];
    batches.beginReach(2, 0, "all", [new Plane(1, 0, 0, -30), new Plane(-1, 0, 0, 50)], false); // 30 ≤ x ≤ 50
    expect(batches.expand(casters[0], reach)).toBe(true);
    expect(xs(reach[0] as Mesh)).toEqual([40]);
    expect(reach[0]).not.toBe(c1);
    // ADR 0739: a cascade keeps what it holds until a caster moves, comes or goes.
    const given = vi.spyOn(Mesh.prototype, "thinInstanceBufferUpdated");
    expect(cascade(0, 10)[0]).toBe(c0);
    expect(given).not.toHaveBeenCalled();
    at(far, 5, 0, 0);
    batches.endPasses();
    expect(cascade(0, 10)[0].thinInstanceCount).toBe(2);
    batches.leave(near);
    batches.endPasses();
    expect(cascade(0, 10)[0].thinInstanceCount).toBe(1);
    given.mockRestore();
    // ADR 0741: a caster that moved is listed apart until it has stood still a while, and says where it went from and to.
    const changes = () => {
      const out: number[] = [];
      batches.changes(out);
      return out.filter((_, i) => i % 6 === 0).map(Math.floor);
    };
    changes();
    at(far, 7, 0, 0);
    batches.setTime(0);
    batches.endPasses();
    expect(changes()).toEqual([]); // it already moved above
    const boxes: number[] = [];
    expect(cascade(0, 10, "moving", boxes)[0].thinInstanceCount).toBe(1);
    expect(boxes).toHaveLength(6);
    expect(cascade(0, 10, "still")).toHaveLength(0);
    // ADR 0821 gap 23: where the moving ones stand, whatever any cascade reaches (a point or spot light's map asks).
    const moving: number[] = [];
    batches.movingBoxes(moving);
    expect(moving).toEqual(boxes);
    // It had settled once, so it is given twice as long.
    for (let i = 0; i < 2 * CASCADE_SETTLE_FRAMES; i++) {
      batches.setTime(0);
      batches.endPasses();
    }
    expect(changes()).toEqual([6]);
    expect(cascade(0, 10, "moving")).toHaveLength(0);
    moving.length = 0;
    batches.movingBoxes(moving);
    expect(moving).toEqual([]);
    expect(xs(cascade(0, 10, "still")[0])).toEqual([7]);
    // Listed again in the same place (its levels were looked at), it didn't change; moving on, it leaves where it stood.
    batches.leave(far);
    batches.add(far, CASTERS_PASS, []);
    batches.endPasses();
    expect(changes()).toEqual([]);
    at(far, 9, 0, 0);
    batches.endPasses();
    expect(changes()).toEqual([6]);
    expect(cascade(0, 10, "still")).toHaveLength(0);
  });

  it("leaves casters drawn through clusters out of cascades that draw cluster casters, and only those (ADR 0781 §7)", () => {
    const src = sphereWithLevel();
    const near = batches.acquire(key(src, "thin"), "near");
    const clustered = batches.acquire(key(src, "thin"), "clustered");
    const own = batches.acquire(key(src, "auto"), "own"); // a mesh drawable: its own Babylon instance
    const mover = batches.acquire(key(src, "thin"), "mover");
    at(near, 0, 0, 0);
    at(clustered, 2, 0, 0);
    at(own, 4, 0, 0);
    at(mover, 0, 0, 0);
    batches.setPassMode(true);
    const list = (clusters: boolean) => {
      batches.setTime(0);
      batches.beginPasses();
      batches.add(near, CASTERS_PASS, []);
      batches.add(clustered, CASTERS_PASS, [], true, clusters);
      batches.add(own, CASTERS_PASS, [], true, clusters);
      batches.add(mover, CASTERS_PASS, [], true, clusters);
      batches.endPasses();
    };
    list(true);
    at(mover, 1, 0, 0); // it moves: a mover in kept cascades
    batches.endPasses();
    const casters: AbstractMesh[] = [];
    batches.passMeshes(CASTERS_PASS, casters);
    const planes = [new Plane(1, 0, 0, 10), new Plane(-1, 0, 0, 10)];
    const cascade = (drawsClusters: boolean, which: Casters = "all", boxes: number[] | null = null) => {
      const out: AbstractMesh[] = [];
      batches.begin(1, 0, which, planes, null, boxes, drawsClusters);
      for (const c of [...casters, own.mesh!]) if (!batches.expand(c, out)) out.push(c);
      return out;
    };
    const xs = (out: AbstractMesh[]) => out.flatMap((m) => (m === own.mesh ? [4] : (m as Mesh).thinInstanceGetWorldMatrices().slice(0, (m as Mesh).thinInstanceCount).map((w) => w.m[12]))).sort();
    // A cascade the cluster casters are drawn into: only the classic caster that doesn't cast through them.
    expect(xs(cascade(true))).toEqual([0]);
    const boxes: number[] = [];
    expect(cascade(true, "moving", boxes)).toEqual([]);
    expect(boxes).toEqual([]); // the cluster side takes its place away
    // One they aren't (a plain directional map's list, or cluster casters not drawn this frame): all of them.
    expect(xs(cascade(false))).toEqual([0, 1, 2, 4]);
    expect(xs(cascade(false, "moving", boxes))).toEqual([1, 4]); // the mesh drawable's left to the box test, which splits it

    expect(boxes).toHaveLength(6);
    // Listed again without clusters: every cascade has them all again.
    list(false);
    expect(cascade(true).map((m) => (m === own.mesh ? "own" : (m as Mesh).thinInstanceCount))).toEqual([3, "own"]);
  });

  it("tells a caster-by-caster feed which casters source instances cast through clusters, and when that changes (0782 T25)", () => {
    const src = sphereWithLevel();
    const a = batches.acquire(key(src, "thin"), "a");
    const b = batches.acquire(key(src, "thin"), "b");
    const own = batches.acquire(key(src, "auto"), "own");
    at(a, 0, 0, 0);
    at(b, 2, 0, 0);
    at(own, 4, 0, 0);
    batches.setPassMode(true);
    // A steady frame lists into the passes it kept (no `beginPasses`), as `meshes.ts` does.
    const list = (clusters: boolean, fresh = false) => {
      if (fresh) batches.beginPasses();
      batches.add(a, CASTERS_PASS, []);
      batches.add(b, CASTERS_PASS, [], true, clusters);
      batches.add(own, CASTERS_PASS, [], true, clusters);
      batches.endPasses();
      const casters: AbstractMesh[] = [];
      batches.passMeshes(CASTERS_PASS, casters);
      return casters[0] as Mesh;
    };
    const source = list(true, true);
    // Instance i of the casters source is the i-th drawable it lists (by id): a at x 0, b at x 2.
    expect(source.thinInstanceGetWorldMatrices().slice(0, source.thinInstanceCount).map((w) => w.m[12])).toEqual([0, 2]);
    expect([batches.castsThroughClusters(source, 0), batches.castsThroughClusters(source, 1), batches.castsThroughClusters(own.mesh!, 0)]).toEqual([false, true, true]);
    const version = batches.clusterVersion(source);
    expect(batches.clusterVersion(own.mesh!)).toBe(1);
    expect(list(true)).toBe(source);
    expect(batches.clusterVersion(source)).toBe(version); // nothing changed
    list(false);
    expect(batches.clusterVersion(source)).not.toBe(version);
    expect([batches.castsThroughClusters(source, 1), batches.castsThroughClusters(own.mesh!, 0), batches.clusterVersion(own.mesh!)]).toEqual([false, false, 0]);
  });

  describe("fade batches (ADR 0542 §4)", () => {
    const fadeKey = (src: ModelMesh, mode: DrawKey["mode"] = "auto"): DrawKey => ({ ...key(src, mode), fade: true });

    it("routes a fade key to a batch of its own, whose material gets the crossfade plugin", () => {
      const src = sphereWithLevel();
      expect(sameDraw(key(src), fadeKey(src))).toBe(false);
      expect(sameDraw(fadeKey(src), fadeKey(src))).toBe(true);
      expect(sameDraw(key(src), { ...key(src), fade: false })).toBe(true);
      expect(drawKey(key(src))).not.toBe(drawKey(fadeKey(src)));
      expect(material.pluginManager?.getPlugin("MycoLodFade") ?? null).toBeNull();
      const steady = batches.acquire(key(src), "s");
      const fading = batches.acquire(fadeKey(src), "f");
      expect(fading.source).not.toBe(steady.source);
      expect(batches.acquire(fadeKey(src), "g").source).toBe(fading.source);
      expect(material.pluginManager?.getPlugin("MycoLodFade")).toBeTruthy();
      // Each instance carries its own value; steady instances have none.
      fading.setFade(-0.25);
      expect((fading.mesh as InstancedMesh).instancedBuffers[LOD_FADE_ATTRIBUTE]).toBe(-0.25);
      steady.setFade(0.5);
      expect((steady.mesh as InstancedMesh).instancedBuffers?.[LOD_FADE_ATTRIBUTE]).toBeUndefined();
    });

    it("gives a thin fade batch's pass sources each instance's value beside its matrix, and never draws its own source", () => {
      const src = sphereWithLevel();
      const [a, b] = [0, 1].map((i) => batches.acquire(fadeKey(src, "thin"), `t${i}`));
      at(a, 0);
      at(b, 10);
      a.setFade(-0.25);
      b.setFade(0.25);
      batches.flush();
      expect(a.source.isEnabled()).toBe(false); // outside pass mode too
      batches.setPassMode(true);
      batches.beginPasses();
      batches.add(a, "A", []);
      batches.add(b, "A", []);
      batches.endPasses();
      const out: AbstractMesh[] = [];
      batches.passMeshes("A", out);
      const pass = out[0] as Mesh;
      expect(pass.thinInstanceCount).toBe(2);
      expect([...(pass.getVertexBuffer(LOD_FADE_ATTRIBUTE)!.getData() as Float32Array).slice(0, 2)]).toEqual([-0.25, 0.25]);
      // Values change per frame, and grow with the instances.
      const more = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18].map((i) => {
        const d = batches.acquire(fadeKey(src, "thin"), `m${i}`);
        d.setFade(i / 100);
        return d;
      });
      a.setFade(-0.5);
      batches.beginPasses();
      for (const d of [a, b, ...more]) batches.add(d, "A", []);
      batches.endPasses();
      const values = pass.getVertexBuffer(LOD_FADE_ATTRIBUTE)!.getData() as Float32Array;
      expect(pass.thinInstanceCount).toBe(19);
      expect(values[0]).toBe(-0.5);
      expect(values[18]).toBeCloseTo(0.18, 6);
    });

    it("lists a fade batch's casters as movers for kept cascades: their dither changes every frame (ADR 0741)", () => {
      const d = batches.acquire(fadeKey(sphereWithLevel(), "thin"), "f");
      at(d, 0, 0, 0);
      d.setFade(-0.25);
      batches.setPassMode(true);
      const frame = () => {
        batches.setTime(0);
        batches.beginPasses();
        batches.add(d, CASTERS_PASS, []);
        batches.endPasses();
      };
      frame();
      const casters: AbstractMesh[] = [];
      batches.passMeshes(CASTERS_PASS, casters);
      const planes = [new Plane(1, 0, 0, 10), new Plane(-1, 0, 0, 10)];
      const cascade = (which: Casters) => {
        const out: AbstractMesh[] = [];
        batches.begin(1, 0, which, planes, null, null);
        batches.expand(casters[0], out);
        return out as Mesh[];
      };
      // It never moved, and still isn't a still caster however long it stands.
      for (let i = 0; i < 2 * CASCADE_SETTLE_FRAMES; i++) frame();
      expect(cascade("still")).toHaveLength(0);
      expect(cascade("moving")[0]!.thinInstanceCount).toBe(1);
    });

    it("gives a lightmapped key a batch of its own per atlas, whose instances and pass sources carry each scale-offset (ADR 0690 §7)", () => {
      const src = sphereWithLevel();
      const atlas = (index: number): LightmapAtlas => ({ scene: "s.scene.json", index, width: 64, height: 64, lightUrl: `light-${index}.png`, directionUrl: null, filtering: "bilinear", scale: 1, generation: 0 });
      const [a0, a1] = [atlas(0), atlas(1)];
      const lit = (lightmap: LightmapAtlas, mode: DrawKey["mode"] = "auto"): DrawKey => ({ ...key(src, mode), lightmap });
      expect(sameDraw(key(src), lit(a0))).toBe(false);
      expect(sameDraw(lit(a0), lit(a1))).toBe(false);
      expect(sameDraw(lit(a0), lit(a0))).toBe(true);
      expect(sameDraw(key(src), { ...key(src), lightmap: null })).toBe(true);
      expect(new Set([drawKey(key(src)), drawKey(lit(a0)), drawKey(lit(a1))]).size).toBe(3);
      // auto: an instanced buffer per instance; the plain batch's source isn't lightmapped.
      const plain = batches.acquire(key(src), "p");
      const auto = batches.acquire(lit(a0), "a");
      expect(auto.source).not.toBe(plain.source);
      expect(lightmapAtlasOf(auto.source)).toBe(a0);
      expect(lightmapAtlasOf(plain.source)).toBeNull();
      expect([...((auto.mesh as InstancedMesh).instancedBuffers[LIGHTMAP_ST_ATTRIBUTE] as { asArray(): number[] }).asArray()]).toEqual([1, 1, 0, 0]);
      auto.setLightmapST([0.25, 0.5, 0.125, 0.75]);
      expect([...((auto.mesh as InstancedMesh).instancedBuffers[LIGHTMAP_ST_ATTRIBUTE] as { asArray(): number[] }).asArray()]).toEqual([0.25, 0.5, 0.125, 0.75]);
      const other = batches.acquire(lit(a0), "b");
      other.setLightmapST([0.5, 0.5, 0, 0]); // its own, not the batch's
      expect([...((auto.mesh as InstancedMesh).instancedBuffers[LIGHTMAP_ST_ATTRIBUTE] as { asArray(): number[] }).asArray()]).toEqual([0.25, 0.5, 0.125, 0.75]);
      // off: the mesh of its own.
      const off = batches.acquire(lit(a1, "off"), "o");
      off.setLightmapST([0.5, 0.5, 0.5, 0]);
      expect(lightmapAtlasOf(off.mesh!)).toBe(a1);
      expect([...((off.mesh as Mesh).instancedBuffers[LIGHTMAP_ST_ATTRIBUTE] as { asArray(): number[] }).asArray()]).toEqual([0.5, 0.5, 0.5, 0]);
      // thin: beside each matrix, in the batch's own buffer and its pass sources'.
      const [t0, t1] = [0, 1].map((i) => batches.acquire(lit(a0, "thin"), `t${i}`));
      at(t0, 0);
      at(t1, 10);
      t0.setLightmapST([0.5, 0.5, 0, 0]);
      t1.setLightmapST([0.5, 0.5, 0.5, 0.5]);
      batches.flush();
      expect([...(t0.source.getVertexBuffer(LIGHTMAP_ST_ATTRIBUTE)!.getData() as Float32Array).slice(0, 8)]).toEqual([0.5, 0.5, 0, 0, 0.5, 0.5, 0.5, 0.5]);
      batches.setPassMode(true);
      batches.beginPasses();
      batches.add(t1, "A", []);
      batches.add(t0, "A", []);
      batches.endPasses();
      const out: AbstractMesh[] = [];
      batches.passMeshes("A", out);
      const pass = out.find((m) => lightmapAtlasOf(m) === a0 && (m as Mesh).thinInstanceCount === 2) as Mesh;
      expect(pass).toBeTruthy();
      expect([...(pass.getVertexBuffer(LIGHTMAP_ST_ATTRIBUTE)!.getData() as Float32Array).slice(0, 8)]).toEqual([0.5, 0.5, 0, 0, 0.5, 0.5, 0.5, 0.5]);
    });

    it("keeps a reserved batch, empty, until it's unreserved and its retention runs out", () => {
      const src = sphereWithLevel();
      const before = scene.meshes.length;
      batches.reserve(fadeKey(src));
      batches.reserve(fadeKey(src));
      expect(scene.meshes.length).toBe(before + 1); // made now, once
      const made = new Set(scene.meshes);
      batches.setTime(0);
      const d = batches.acquire(fadeKey(src), "f");
      expect(made.has(d.source)).toBe(true); // the first fade finds it there
      batches.release(d);
      batches.setTime(BATCH_RETAIN_SECONDS * 3);
      batches.flush();
      expect(d.source.isDisposed()).toBe(false);
      batches.unreserve(fadeKey(src));
      batches.unreserve(fadeKey(src));
      batches.setTime(BATCH_RETAIN_SECONDS * 3 + 0.5);
      batches.flush();
      expect(d.source.isDisposed()).toBe(false); // retained a few seconds more
      batches.setTime(BATCH_RETAIN_SECONDS * 4 + 1);
      batches.flush();
      expect(d.source.isDisposed()).toBe(true);
    });
  });
});
