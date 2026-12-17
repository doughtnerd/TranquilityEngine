// ADR 0702: a point or spot light's shadow map draws only its casters within reach, and only when one of them or the
// light changed (Unreal's cached shadow maps for movable lights; Unity HDRP's on-demand shadows).
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import type { IShadowLight } from "@babylonjs/core/Lights/shadowLight.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js";
import { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalCasters, localShadowFrame, markThinInstancesChanged } from "../render/babylon/localShadows";
import { allocationsIn } from "./allocationProfile";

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
});
