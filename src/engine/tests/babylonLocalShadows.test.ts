// ADR 0702: a point or spot light's shadow map draws only its casters within reach, and only when one of them or the
// light changed (Unreal's cached shadow maps for movable lights; Unity HDRP's on-demand shadows).
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import type { IShadowLight } from "@babylonjs/core/Lights/shadowLight.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js";
import { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalCasters, localShadowFrame, markThinInstancesChanged, type LocalShadowClusters } from "../render/babylon/localShadows";
import type { CascadeExpander } from "../render/babylon/shadowCulling";
import { markWarmDraw } from "../render/babylon/warmDraws";
import { allocationsIn } from "./allocationProfile";
import { framesUntil, halfFloatCubeMaps, inEveryFace, mapDraws } from "./splitShadowMaps";

describe("point and spot shadow maps drawn on change", () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });
  afterEach(() => engine.dispose());

  /** One frame's decision (each frame has its own render id, as Babylon's frames do: world matrices refresh per frame). */
  const frame = (generator: ShadowGenerator, light: IShadowLight, casters: readonly AbstractMesh[], drawAll?: boolean): boolean => {
    scene.incrementRenderId();
    return localShadowFrame(generator, light, new LocalCasters().read(casters), drawAll);
  };

  function box(name: string, x: number, y = 0, z = 0) {
    const m = CreateBox(name, { size: 1 }, scene);
    m.position.set(x, y, z);
    m.computeWorldMatrix(true);
    return m;
  }

  /** A point light at the origin reaching 10 m, its generator, and its map's render list as Babylon reads it. */
  function point() {
    const light = new PointLight("lamp", Vector3.Zero(), scene);
    light.range = 10;
    const generator = new ShadowGenerator(64, light);
    const listed = () => generator.getShadowMap()!.getCustomRenderList!(0, [], 0)!.map((m) => m.name);
    return { light, generator, listed };
  }

  it("hands the map only the casters within the light's reach", () => {
    const { light, generator, listed } = point();
    const casters = [box("near", 3), box("edge", 10.6), box("far", 30)];
    frame(generator, light, casters);
    expect(listed()).toEqual(["near", "edge"]); // the edge box's bounds reach into the 10 m
  });

  it("hands a spot light's map only the casters its cone reaches", () => {
    const light = new SpotLight("beam", Vector3.Zero(), new Vector3(0, 0, 1), (7 * Math.PI) / 180, 2, scene);
    light.range = 900;
    const generator = new ShadowGenerator(64, light);
    // 7° cone along +Z: 200 m out it is 12.2 m wide.
    const casters = [box("ahead", 0, 0, 200), box("grazing", 6.5, 0, 200), box("aside", 20, 0, 200), box("behind", 0, 0, -50), box("at-apex", 0.3, 0, 0)];
    frame(generator, light, casters);
    expect(generator.getShadowMap()!.getCustomRenderList!(0, [], 0)!.map((m) => m.name)).toEqual(["ahead", "grazing", "at-apex"]);
  });

  it("leaves a directional light's map to Babylon, drawn every frame", () => {
    const light = new DirectionalLight("sun", new Vector3(0, -1, 0), scene);
    const generator = new ShadowGenerator(64, light);
    const casters = [box("crate", 0)];
    expect(frame(generator, light, casters)).toBe(true);
    expect(frame(generator, light, casters)).toBe(true);
    expect(generator.getShadowMap()!.getCustomRenderList).toBeFalsy();
  });

  it("draws the first time, then only when the light or a caster within reach changes", () => {
    const { light, generator } = point();
    const near = box("near", 3), far = box("far", 30);
    const casters = [near, far];
    expect(frame(generator, light, casters)).toBe(true);
    expect(frame(generator, light, casters)).toBe(false);
    // A caster out of reach moving changes nothing.
    far.position.x = 31;
    expect(frame(generator, light, casters)).toBe(false);
    // One within reach moving does.
    near.position.x = 4;
    expect(frame(generator, light, casters)).toBe(true);
    expect(frame(generator, light, casters)).toBe(false);
    // Hidden, then shown.
    near.isVisible = false;
    expect(frame(generator, light, casters)).toBe(true);
    near.isVisible = true;
    expect(frame(generator, light, casters)).toBe(true);
    // The light moving, or reaching further.
    light.position.x = 1;
    expect(frame(generator, light, casters)).toBe(true);
    light.range = 40;
    expect(frame(generator, light, casters)).toBe(true);
    expect(frame(generator, light, casters)).toBe(false);
  });

  it("draws again when a caster's thin instances are rewritten", () => {
    const { light, generator } = point();
    const batch = box("batch", 2);
    frame(generator, light, [batch]);
    expect(frame(generator, light, [batch])).toBe(false);
    markThinInstancesChanged(batch);
    expect(frame(generator, light, [batch])).toBe(true);
  });

  it("draws every frame while a caster within reach has a skeleton or morph targets", () => {
    const { light, generator } = point();
    const figure = box("figure", 2);
    (figure as unknown as { morphTargetManager: object }).morphTargetManager = {};
    frame(generator, light, [figure]);
    expect(frame(generator, light, [figure])).toBe(true);
  });

  it("draws again when a spot light turns or narrows, and for a new generator", () => {
    const light = new SpotLight("spot", Vector3.Zero(), new Vector3(0, -1, 0), Math.PI / 4, 2, scene);
    light.range = 10;
    const generator = new ShadowGenerator(64, light);
    const casters = [box("crate", 0, -3)];
    frame(generator, light, casters);
    expect(frame(generator, light, casters)).toBe(false);
    light.direction = new Vector3(1, -1, 0);
    expect(frame(generator, light, casters)).toBe(true);
    light.angle = Math.PI / 8;
    expect(frame(generator, light, casters)).toBe(true);
    expect(frame(new ShadowGenerator(64, light), light, casters)).toBe(true);
  });

  // ADR 0711: a point light's cube faces, one by one.
  describe("cube faces", () => {
    /** Each face's list as Babylon asks for it before drawing the face, and whether the face was then cleared. */
    function faces(generator: ShadowGenerator) {
      const map = generator.getShadowMap()!;
      const cleared: boolean[] = [];
      const lists: string[][] = [];
      for (let f = 0; f < 6; f++) {
        lists.push(map.getCustomRenderList!(f, [], 0)!.map((m) => m.name));
        let did = false;
        const clear = vi.spyOn(engine, "clear").mockImplementation(() => void (did = true));
        map.onClearObservable.notifyObservers(engine);
        clear.mockRestore();
        cleared.push(did);
      }
      return { lists, cleared };
    }
    /** Babylon's face for a direction (its ±Y faces are swapped against the usual cube order). */
    const faceOf = (light: PointLight, x: number, y: number, z: number) => [0, 1, 2, 3, 4, 5].find((f) => light.getShadowDirection(f).equals(new Vector3(x, y, z)))!;

    it("hands each face only the casters its frustum reaches", () => {
      const { light, generator } = point();
      // "around" holds the light inside its bounds: every face sees it.
      const casters = [box("east", 4), box("up", 0, 4), box("corner", 3, 0, 3), box("around", 0.2)];
      frame(generator, light, casters);
      const { lists } = faces(generator);
      expect(lists[faceOf(light, 1, 0, 0)]).toEqual(["east", "corner", "around"]);
      expect(lists[faceOf(light, 0, 1, 0)]).toEqual(["up", "around"]);
      expect(lists[faceOf(light, 0, -1, 0)]).toEqual(["around"]);
      expect(lists[faceOf(light, 0, 0, 1)]).toEqual(["corner", "around"]);
      expect(lists[faceOf(light, -1, 0, 0)]).toEqual(["around"]);
    });

    it("redraws and clears only the faces whose casters changed; the others keep what they drew", () => {
      const { light, generator } = point();
      const east = box("east", 4), west = box("west", -4);
      const casters = [east, west];
      frame(generator, light, casters);
      expect(faces(generator).cleared).toEqual([true, true, true, true, true, true]);
      expect(frame(generator, light, casters)).toBe(false);
      east.position.x = 5;
      expect(frame(generator, light, casters)).toBe(true);
      const { lists, cleared } = faces(generator);
      const e = faceOf(light, 1, 0, 0);
      expect(cleared.map((c, f) => (c ? f : -1)).filter((f) => f >= 0)).toEqual([e]);
      expect(lists[e]).toEqual(["east"]);
      expect(lists[faceOf(light, -1, 0, 0)]).toEqual([]);
    });

    it("redraws every frame only the faces an animated caster is in", () => {
      const { light, generator } = point();
      const figure = box("figure", 0, 0, 4);
      (figure as unknown as { morphTargetManager: object }).morphTargetManager = {};
      const casters = [figure, box("crate", -4)];
      frame(generator, light, casters);
      expect(frame(generator, light, casters)).toBe(true);
      const { cleared } = faces(generator);
      expect(cleared.map((c, f) => (c ? f : -1)).filter((f) => f >= 0)).toEqual([faceOf(light, 0, 0, 1)]);
    });

    it("draws every face when asked to (the warm-up)", () => {
      const { light, generator } = point();
      const casters = [box("east", 4)];
      frame(generator, light, casters);
      expect(frame(generator, light, casters, true)).toBe(true);
      expect(faces(generator).cleared).toEqual([true, true, true, true, true, true]);
    });

    it("draws every face of a new map the generator made", () => {
      const { light, generator } = point();
      const casters = [box("east", 4)];
      frame(generator, light, casters);
      expect(frame(generator, light, casters)).toBe(false);
      generator.recreateShadowMap();
      expect(frame(generator, light, casters)).toBe(true);
      expect(faces(generator).cleared).toEqual([true, true, true, true, true, true]);
    });
  });

  it("draws again when the distances the map stores change (a cut to a camera with another far plane)", () => {
    const { light, generator } = point();
    const casters = [box("east", 4)];
    const camera = new FreeCamera("view", Vector3.Zero(), scene);
    camera.maxZ = 100;
    frame(generator, light, casters);
    expect(frame(generator, light, casters)).toBe(false);
    camera.maxZ = 500; // the light sets no shadowMaxZ: its map stores distances over the camera's range
    expect(frame(generator, light, casters)).toBe(true);
    light.shadowMaxZ = 10;
    expect(frame(generator, light, casters)).toBe(true);
    camera.maxZ = 100;
    expect(frame(generator, light, casters)).toBe(false);
  });

  // ADR 0816 §3: a warm-up draw is drawn by every pass that could draw its renderer; no visibility rule applies to it.
  describe("warm-up draws", () => {
    /** Each face's list as Babylon asks for it before drawing the face, and whether the face was then cleared. */
    function drawn(generator: ShadowGenerator, count: number) {
      const map = generator.getShadowMap()!;
      const cleared: boolean[] = [];
      const lists: string[][] = [];
      for (let f = 0; f < count; f++) {
        lists.push(map.getCustomRenderList!(f, [], 0)!.map((m) => m.name));
        let did = false;
        const clear = vi.spyOn(engine, "clear").mockImplementation(() => void (did = true));
        map.onClearObservable.notifyObservers(engine);
        clear.mockRestore();
        cleared.push(did);
      }
      return { lists, cleared };
    }
    function warmBox(name: string, x: number, y = 0, z = 0) {
      const m = box(name, x, y, z);
      markWarmDraw(m);
      return m;
    }

    it("are listed in every face of a point light's map whatever the light reaches, while the scene's casters keep its tests", () => {
      const { light, generator } = point();
      const casters = [box("east", 4), box("far", 30), warmBox("warm", 500)];
      expect(frame(generator, light, casters, true)).toBe(true);
      const { lists } = drawn(generator, 6);
      for (const list of lists) expect(list).toContain("warm");
      expect(lists.flat()).not.toContain("far");
      expect(lists.filter((list) => list.includes("east"))).toHaveLength(1);
    });

    it("are listed in a spot light's map outside its cone and past its range", () => {
      const light = new SpotLight("beam", Vector3.Zero(), new Vector3(0, 0, 1), (7 * Math.PI) / 180, 2, scene);
      light.range = 50;
      const generator = new ShadowGenerator(64, light);
      const casters = [box("ahead", 0, 0, 20), box("aside", 20, 0, 20), box("behind", 0, 0, -20), warmBox("warm:aside", 20, 0, 20), warmBox("warm:behind", 0, 0, -20), warmBox("warm:far", 0, 0, 400)];
      expect(frame(generator, light, casters, true)).toBe(true);
      expect(drawn(generator, 1).lists[0]).toEqual(["ahead", "warm:aside", "warm:behind", "warm:far"]);
    });

    it("are drawn over a map that keeps what it drew: its faces list only them and aren't cleared, and nothing is drawn again once they've gone", () => {
      const { light, generator } = point();
      const east = box("east", 4);
      frame(generator, light, [east]);
      expect(frame(generator, light, [east])).toBe(false);
      // A background batch's draw (ADR 0698 §4), out of the light's reach: the map is drawn for it, every face kept.
      const warm = warmBox("warm", 500);
      for (let i = 0; i < 2; i++) {
        expect(frame(generator, light, [east, warm])).toBe(true);
        const { lists, cleared } = drawn(generator, 6);
        expect(lists).toEqual([["warm"], ["warm"], ["warm"], ["warm"], ["warm"], ["warm"]]);
        expect(cleared).toEqual([false, false, false, false, false, false]);
      }
      // It was no part of what the faces keep.
      expect(frame(generator, light, [east])).toBe(false);
      expect(drawn(generator, 6).lists).toEqual([[], [], [], [], [], []]);
    });

    it("within a light's reach count as any caster there: the faces they reach are drawn with them, and again without them", () => {
      const { light, generator } = point();
      const east = box("east", 4);
      frame(generator, light, [east]);
      const warm = warmBox("warm", 3); // in the east face: it may cover a texel there
      expect(frame(generator, light, [east, warm])).toBe(true);
      const first = drawn(generator, 6);
      expect(first.cleared.filter((c) => c)).toHaveLength(1);
      expect(first.lists[first.cleared.indexOf(true)]).toEqual(["east", "warm"]);
      expect(first.lists.filter((list) => list.length === 1 && list[0] === "warm")).toHaveLength(5);
      // Gone: its face is drawn again without it.
      expect(frame(generator, light, [east])).toBe(true);
      const after = drawn(generator, 6);
      expect(after.cleared).toEqual(first.cleared);
      expect(after.lists.flat()).toEqual(["east"]);
    });

    it("out of a light's reach redraw no face, animated or not", () => {
      const { light, generator } = point();
      const east = box("east", 4);
      const warm = warmBox("warm", 500);
      (warm as unknown as { skeleton: object }).skeleton = {};
      frame(generator, light, [east, warm]);
      // Out of reach it redraws no face, animated or not.
      frame(generator, light, [east, warm]);
      expect(drawn(generator, 6).cleared).toEqual([false, false, false, false, false, false]);
    });
  });

  // ADR 0711 §2: a point light's map that can keep its static casters draws its movers over them blended by the minimum,
  // which on WebGPU is another pipeline for each caster (the blend is part of its key). ADR 0816 §3: the warm-up's draws
  // go through that state too. Drawn by Babylon here, to see what the map draws and with which blend.
  describe("a point light's map that can keep its static casters", () => {
    beforeEach(() => halfFloatCubeMaps(engine));

    /** A point light whose map Babylon draws (`mapDraws`). */
    function drawnPoint() {
      const p = point();
      const material = new StandardMaterial("solid", scene);
      const map = p.generator.getShadowMap()!;
      const render = mapDraws(engine, p.generator);
      /** A caster Babylon can draw (a draw needs a material). */
      const solid = <T extends AbstractMesh>(mesh: T): T => {
        mesh.material = material;
        return mesh;
      };
      /** Whether the map keeps a cache of its static casters. */
      const cached = () => scene.textures.some((t) => t.name === `${map.name}_static`);
      /** One frame, drawn when the map says so. */
      const drawFrame = (casters: readonly AbstractMesh[], drawAll?: boolean): string[] => (frame(p.generator, p.light, casters, drawAll) ? render() : []);
      const faceOf = (x: number, y: number, z: number) => [0, 1, 2, 3, 4, 5].find((f) => p.light.getShadowDirection(f).equals(new Vector3(x, y, z)))!;
      return { solid, cached, drawFrame, faceOf };
    }

    it("draws a caster that moves over its face's kept static casters, blended by the minimum", async () => {
      const { solid, cached, drawFrame, faceOf } = drawnPoint();
      const east = solid(box("east", 4)), walker = solid(box("walker", -4));
      const casters = [east, walker];
      let last: string[] = [];
      const walk = () => {
        walker.position.z += 0.001;
        last = drawFrame(casters);
      };
      await framesUntil(walk, () => cached() && last.length === 1);
      expect(last).toEqual([`walker ${faceOf(-1, 0, 0)} min`]);
    });

    it("draws a warm-up draw in every face once more as a mover is drawn, without keeping a cache or clearing a face", async () => {
      const { solid, cached, drawFrame } = drawnPoint();
      const east = solid(box("east", 4));
      let first: string[] = [];
      await framesUntil(() => void (first = drawFrame([east], true)), () => first.length > 0);
      expect(drawFrame([east])).toEqual([]); // kept
      // A background batch's draw (ADR 0698 §4), out of the light's reach, while nothing here moves.
      const warm = solid(box("warm", 500));
      markWarmDraw(warm);
      const clear = vi.spyOn(engine, "clear");
      for (let i = 0; i < 3; i++) {
        expect(drawFrame([east, warm])).toEqual([...inEveryFace("warm"), ...inEveryFace("warm", " min")]);
        expect(engine.getAlphaMode()).toBe(Constants.ALPHA_DISABLE);
      }
      expect(clear).not.toHaveBeenCalled();
      clear.mockRestore();
      expect(cached()).toBe(false);
      warm.dispose();
      expect(drawFrame([east])).toEqual([]);
    });

    it("doesn't start keeping its static casters for a warm-up draw that moves within reach", async () => {
      const { solid, cached, drawFrame, faceOf } = drawnPoint();
      const east = solid(box("east", 4));
      let first: string[] = [];
      await framesUntil(() => void (first = drawFrame([east], true)), () => first.length > 0);
      const warm = solid(box("warm", 3));
      markWarmDraw(warm);
      const e = faceOf(1, 0, 0);
      // Long enough for the cache copy's shader to arrive, were one wanted.
      let frames = 0;
      await framesUntil(() => {
        warm.position.z += 0.001;
        const draws = drawFrame([east, warm]);
        // Its face drawn again with it (it may cover a texel there), then every face once more in a mover's state.
        expect(draws).toEqual([...inEveryFace("warm").flatMap((d) => (d === `warm ${e}` ? [`east ${e}`, d] : [d])), ...inEveryFace("warm", " min")]);
        frames++;
      }, () => frames === 12);
      expect(cached()).toBe(false);
      warm.dispose();
      expect(drawFrame([east])).toEqual([`east ${e}`]); // its face without it
      expect(drawFrame([east])).toEqual([]);
      expect(cached()).toBe(false);
    });

    it("draws warm-up draws in every face in both states over a map that keeps its static casters, its movers once", async () => {
      const { solid, cached, drawFrame, faceOf } = drawnPoint();
      const east = solid(box("east", 4)), walker = solid(box("walker", -4));
      let last: string[] = [];
      const walk = (casters: AbstractMesh[]) => {
        walker.position.z += 0.001;
        last = drawFrame(casters);
      };
      await framesUntil(() => walk([east, walker]), () => cached() && last.length === 1);
      const warm = solid(box("warm", 500));
      markWarmDraw(warm);
      const clear = vi.spyOn(engine, "clear");
      walk([east, walker, warm]);
      // With the static casters' render (no face of theirs drawn again), the movers over their face, then as movers.
      expect(last).toEqual([...inEveryFace("warm"), `walker ${faceOf(-1, 0, 0)} min`, ...inEveryFace("warm", " min")]);
      expect(clear).toHaveBeenCalledTimes(1); // the mover's face, restored from the cache
      clear.mockRestore();
      warm.dispose();
      walk([east, walker]);
      expect(last).toEqual([`walker ${faceOf(-1, 0, 0)} min`]);
      expect(cached()).toBe(true);
    });

    it("allocates nothing in a steady frame of a map that keeps its static casters, a caster moving within reach", async () => {
      // The null engine's own cube maps never split, so this path went unmeasured: asking for the engine's cache copier
      // allocated a context (40 bytes) a map a frame, after the tests above had run.
      const { solid, cached, drawFrame } = drawnPoint();
      const { light, generator } = point();
      light.position.set(0.3, 0.7, 0.1);
      const meshes = Array.from({ length: 30 }, (_, i) => solid(box(`b${i}`, (i % 6) * 1.5 - 4, 0.25 * (i % 3), Math.floor(i / 6) * 1.5 - 3)));
      // The first light's map drawn until it keeps its static casters: the cache copy's shader has arrived for both.
      let t = 0;
      await framesUntil(() => {
        meshes[0]!.position.x = Math.sin(++t * 0.01) * 2;
        drawFrame(meshes);
      }, cached);
      const casters = new LocalCasters();
      const map = generator.getShadowMap()!;
      const run = (frames: number): void => {
        for (let i = 0; i < frames; i++) {
          meshes[0]!.position.x = Math.sin(++t * 0.01) * 2; // one keeps moving across faces
          scene.incrementRenderId();
          casters.read(meshes);
          localShadowFrame(generator, light, casters);
        }
      };
      run(40); // the second map splits, and is drawn once so its cache holds every face's static casters
      map.render();
      expect(scene.textures.some((x) => x.name === `${map.name}_static`)).toBe(true);
      run(20000);
      const measure = () => allocationsIn(/render\/babylon\/localShadows\.ts/, () => run(400));
      let found = await measure();
      for (let i = 0; i < 4 && found.length; i++) {
        await new Promise((r) => setTimeout(r, 50));
        run(2000);
        found = await measure();
      }
      expect(found).toEqual([]);
    });
  });

  it("allocates nothing in a steady frame, a caster moving within reach of a point and a spot light (W1-A)", async () => {
    // Before, about 1.9 KB a frame here: each face's numbers and lists were emptied with `length = 0` and pushed again
    // (V8 gives the storage back), and the spot axis's length was a three-argument `Math.hypot`.
    const { light, generator } = point();
    light.position.set(0.3, 0.7, 0.1); // fractional numbers in each face's key
    const spot = new SpotLight("beam", new Vector3(0.5, 4, 0.25), new Vector3(0.1, -1, 0.2), 1.2, 2, scene);
    spot.range = 20;
    const spotGenerator = new ShadowGenerator(64, spot);
    const meshes = Array.from({ length: 30 }, (_, i) => box(`b${i}`, (i % 6) * 1.5 - 4, 0.25 * (i % 3), Math.floor(i / 6) * 1.5 - 3));
    const casters = new LocalCasters();
    let t = 0;
    const run = (frames: number): void => {
      for (let i = 0; i < frames; i++) {
        meshes[0]!.position.x = Math.sin(++t * 0.01) * 2; // one keeps moving across faces
        scene.incrementRenderId();
        casters.read(meshes);
        localShadowFrame(generator, light, casters);
        localShadowFrame(spotGenerator, spot, casters);
      }
    };
    run(20000); // to the optimised state (CPU pass 4)
    expect(generator.getShadowMap()!.getCustomRenderList!(0, [], 0)!.length + generator.getShadowMap()!.getCustomRenderList!(1, [], 0)!.length).toBeGreaterThan(0);
    // Measured again while a run shows something: V8 optimising mid-run allocates once, a per-frame allocation every time.
    const measure = () => allocationsIn(/render\/babylon\/localShadows\.ts/, () => run(400));
    let found = await measure();
    for (let i = 0; i < 4 && found.length; i++) {
      // A busy machine (other test files in parallel) optimises later: give V8's concurrent compiler time, and more frames.
      await new Promise((r) => setTimeout(r, 50));
      run(2000);
      found = await measure();
    }
    expect(found).toEqual([]);
  });

  // ADR 0781 wave 5: the scene's cluster casters in point and spot lights' maps (`clusterShadows.ts` is the real port).
  describe("cluster casters", () => {
    /** The port: what it hands and what's asked of it. */
    function fakeClusters() {
      const boxes = {
        changes: [] as number[],
        movers: [] as number[],
        get changeCount() {
          return boxes.changes.length;
        },
      };
      const calls: unknown[][] = [];
      const port = {
        can: true,
        room: 8,
        missed: 0,
        /** Records nothing (the allocation test: what the fakes record would count). */
        quiet: false,
        frameBoxes: () => boxes,
        canDraw: () => port.can,
        missedFaces: () => {
          const m = port.missed;
          port.missed = 0;
          return m;
        },
        claim: (_g: unknown, _frame: number, drawing: readonly boolean[]) => {
          let n = 0;
          for (let f = 0; f < drawing.length; f++) if (drawing[f]) n++;
          if (!port.quiet) calls.push(["claim", n]);
          return n <= port.room;
        },
        beforeFace: (_g: unknown, face: number) => void (port.quiet || calls.push(["before", face])),
        afterFace: (_g: unknown, face: number, which: string) => void (port.quiet || calls.push(["after", face, which])),
      };
      return { port, boxes, calls, clusters: port as unknown as LocalShadowClusters };
    }

    /**
     * The expander: "batch" stands for many and comes back as its source without the instances that cast through
     * clusters; "statue" is a mesh drawn through clusters, left out; others are left to the map.
     */
    function fakeExpander() {
      const without = CreateBox("batch without clusters", { size: 1 }, scene);
      const begun: unknown[][] = [];
      const versions = new Map<string, number>();
      const expander = {
        quiet: false,
        begin: (list: number, layer: number, which: string, planes: readonly unknown[], size: unknown, boxes: unknown, clustered: boolean) => void (expander.quiet || begun.push([list, layer, which, planes.length, size, boxes, clustered])),
        expand: (mesh: AbstractMesh, out: AbstractMesh[]) => {
          if (mesh.name === "batch") return out.push(without), true;
          return mesh.name === "statue";
        },
        claims: (mesh: AbstractMesh) => mesh.name === "batch",
        changes: () => {},
        clusterVersion: (mesh: AbstractMesh) => versions.get(mesh.name) ?? 0,
        castsThroughClusters: () => false,
      };
      return { expander: expander as unknown as CascadeExpander, begun, versions };
    }

    const clusteredFrame = (generator: ShadowGenerator, light: IShadowLight, casters: readonly AbstractMesh[], c: ReturnType<typeof fakeClusters>, e: ReturnType<typeof fakeExpander>): boolean => {
      scene.incrementRenderId();
      return localShadowFrame(generator, light, new LocalCasters().read(casters), false, c.clusters, e.expander);
    };
    const faceOf = (light: PointLight, x: number, y: number, z: number) => [0, 1, 2, 3, 4, 5].find((f) => light.getShadowDirection(f).equals(new Vector3(x, y, z)))!;
    /** Which faces Babylon would clear (draw) now. */
    const drawnFaces = (generator: ShadowGenerator): number[] => {
      const map = generator.getShadowMap()!;
      const out: number[] = [];
      for (let f = 0; f < 6; f++) {
        map.getCustomRenderList!(f, [], 0);
        let did = false;
        const clear = vi.spyOn(engine, "clear").mockImplementation(() => void (did = true));
        map.onClearObservable.notifyObservers(engine);
        clear.mockRestore();
        if (did) out.push(f);
      }
      return out;
    };

    it("leaves out of the map's lists the instances that cast through clusters: a batch's source without them, a clustered mesh not at all", () => {
      const { light, generator, listed } = point();
      const casters = [box("batch", 2), box("statue", 3), box("crate", 4)];
      const c = fakeClusters(), e = fakeExpander();
      clusteredFrame(generator, light, casters, c, e);
      expect(listed()).toEqual(["batch without clusters", "crate"]);
      // One list for every point and spot light, every caster in it (the light's own tests choose).
      expect(e.begun[0]!.slice(1)).toEqual([0, "all", 0, null, null, true]);
      // A map the cluster casters can't be drawn into keeps every caster's classic levels.
      c.port.can = false;
      clusteredFrame(generator, light, casters, c, e);
      expect(listed()).toEqual(["batch", "statue", "crate"]);
    });

    it("draws a face again when which of a caster's instances cast through clusters changes", () => {
      const { light, generator } = point();
      const casters = [box("batch", 2)];
      const c = fakeClusters(), e = fakeExpander();
      clusteredFrame(generator, light, casters, c, e);
      expect(clusteredFrame(generator, light, casters, c, e)).toBe(false);
      e.versions.set("batch", 1);
      expect(clusteredFrame(generator, light, casters, c, e)).toBe(true);
      expect(drawnFaces(generator)).toEqual([faceOf(light, 1, 0, 0)]);
    });

    it("draws again the faces a still cluster caster came or went in, and only those", () => {
      const { light, generator } = point();
      const c = fakeClusters(), e = fakeExpander();
      const casters = [box("crate", -4)];
      clusteredFrame(generator, light, casters, c, e);
      expect(clusteredFrame(generator, light, casters, c, e)).toBe(false);
      c.boxes.changes.push(3.5, -0.5, -0.5, 4.5, 0.5, 0.5); // east of the light
      expect(clusteredFrame(generator, light, casters, c, e)).toBe(true);
      expect(drawnFaces(generator)).toEqual([faceOf(light, 1, 0, 0)]);
      c.boxes.changes.length = 0;
      c.boxes.changes.push(40, 0, 0, 41, 1, 1); // out of reach
      expect(clusteredFrame(generator, light, casters, c, e)).toBe(false);
    });

    it("draws again a spot light's map only for cluster casters within its cone", () => {
      const light = new SpotLight("beam", Vector3.Zero(), new Vector3(0, 0, 1), 0.5, 2, scene);
      light.range = 50;
      const generator = new ShadowGenerator(64, light);
      const c = fakeClusters(), e = fakeExpander();
      const casters = [box("crate", 0, 0, 5)];
      clusteredFrame(generator, light, casters, c, e);
      expect(clusteredFrame(generator, light, casters, c, e)).toBe(false);
      c.boxes.changes.push(20, 0, 10, 21, 1, 11); // beside the cone
      expect(clusteredFrame(generator, light, casters, c, e)).toBe(false);
      c.boxes.changes.length = 0;
      c.boxes.changes.push(0, 0, 10, 1, 1, 11);
      expect(clusteredFrame(generator, light, casters, c, e)).toBe(true);
    });

    it("draws a face again while a moving cluster caster is in it, and once after it left", () => {
      const { light, generator } = point();
      const c = fakeClusters(), e = fakeExpander();
      const casters = [box("crate", -4)];
      clusteredFrame(generator, light, casters, c, e);
      expect(clusteredFrame(generator, light, casters, c, e)).toBe(false);
      c.boxes.movers.push(0, 3.5, -0.5, 1, 4.5, 0.5); // above the light
      expect(clusteredFrame(generator, light, casters, c, e)).toBe(true);
      expect(clusteredFrame(generator, light, casters, c, e)).toBe(true);
      expect(drawnFaces(generator)).toEqual([faceOf(light, 0, 1, 0)]);
      c.boxes.movers.length = 0;
      expect(clusteredFrame(generator, light, casters, c, e)).toBe(true); // its shadow taken away
      expect(clusteredFrame(generator, light, casters, c, e)).toBe(false);
    });

    it("draws again faces whose cluster casters were missed", () => {
      const { light, generator } = point();
      const c = fakeClusters(), e = fakeExpander();
      const casters = [box("crate", -4)];
      clusteredFrame(generator, light, casters, c, e);
      expect(clusteredFrame(generator, light, casters, c, e)).toBe(false);
      c.port.missed = 1 << 2;
      expect(clusteredFrame(generator, light, casters, c, e)).toBe(true);
      expect(drawnFaces(generator)).toEqual([2]);
    });

    it("claims a culling view for each face it draws, and draws the map classic, every face, when it can't have them", () => {
      const { light, generator, listed } = point();
      const c = fakeClusters(), e = fakeExpander();
      const casters = [box("statue", 3), box("crate", 4)];
      clusteredFrame(generator, light, casters, c, e);
      expect(c.calls.filter((x) => x[0] === "claim")).toEqual([["claim", 6]]);
      expect(listed()).toEqual(["crate"]);
      clusteredFrame(generator, light, casters, c, e);
      expect(c.calls.filter((x) => x[0] === "claim")).toEqual([["claim", 6], ["claim", 0]]);
      c.port.room = 0;
      c.boxes.changes.push(3.5, -0.5, -0.5, 4.5, 0.5, 0.5);
      expect(clusteredFrame(generator, light, casters, c, e)).toBe(true);
      expect(listed()).toEqual(["statue", "crate"]);
      expect(drawnFaces(generator)).toEqual([0, 1, 2, 3, 4, 5]); // classic now: every face again
    });

    it("allocates nothing in a steady frame with cluster casters, one moving, in a point and a spot light's maps (W1-A)", async () => {
      const { light, generator } = point();
      light.position.set(0.3, 0.7, 0.1);
      const spot = new SpotLight("beam", new Vector3(0.5, 4, 0.25), new Vector3(0.1, -1, 0.2), 1.2, 2, scene);
      spot.range = 20;
      const spotGenerator = new ShadowGenerator(64, spot);
      const c = fakeClusters(), e = fakeExpander();
      c.port.quiet = true;
      (e.expander as unknown as { quiet: boolean }).quiet = true;
      const meshes = [box("batch", 2), box("statue", -2), ...Array.from({ length: 20 }, (_, i) => box(`b${i}`, (i % 5) * 1.5 - 4, 0.25 * (i % 3), Math.floor(i / 5) * 1.5 - 3))];
      const casters = new LocalCasters();
      c.boxes.movers.push(0, 0, 0, 1, 1, 1);
      let t = 0;
      const run = (frames: number): void => {
        for (let i = 0; i < frames; i++) {
          const x = Math.sin(++t * 0.01) * 3; // a cluster caster moving across faces
          c.boxes.movers[0] = x;
          c.boxes.movers[3] = x + 1;
          scene.incrementRenderId();
          casters.read(meshes);
          localShadowFrame(generator, light, casters, false, c.clusters, e.expander);
          localShadowFrame(spotGenerator, spot, casters, false, c.clusters, e.expander);
        }
      };
      run(20000);
      const measure = () => allocationsIn(/render\/babylon\/localShadows\.ts/, () => run(400));
      let found = await measure();
      for (let i = 0; i < 4 && found.length; i++) {
        await new Promise((r) => setTimeout(r, 50));
        run(2000);
        found = await measure();
      }
      expect(found).toEqual([]);
    });

    it("culls and draws the cluster casters of the face the map draws, only while it renders, and not when it keeps it", () => {
      const light = new SpotLight("beam", Vector3.Zero(), new Vector3(0, 0, 1), 0.8, 2, scene);
      light.range = 20;
      const generator = new ShadowGenerator(64, light);
      const c = fakeClusters(), e = fakeExpander();
      const casters = [box("crate", 0, 0, 4)];
      clusteredFrame(generator, light, casters, c, e);
      const map = generator.getShadowMap()!;
      const faceCalls = () => c.calls.filter((x) => x[0] !== "claim");
      // Babylon's readiness check notifies the face too: nothing then.
      map.onBeforeRenderObservable.notifyObservers(0);
      map.onAfterRenderObservable.notifyObservers(0);
      expect(faceCalls()).toEqual([]);
      map.render();
      expect(faceCalls()).toEqual([["before", 0], ["after", 0, "all"]]);
      // A frame that keeps the face draws none of it.
      expect(clusteredFrame(generator, light, casters, c, e)).toBe(false);
      map.render();
      expect(faceCalls()).toHaveLength(2);
      // Nor while the map is drawn classic.
      c.port.can = false;
      clusteredFrame(generator, light, casters, c, e);
      map.render();
      expect(faceCalls()).toHaveLength(2);
    });
  });
});
