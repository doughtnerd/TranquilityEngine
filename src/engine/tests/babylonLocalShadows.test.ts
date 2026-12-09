// ADR 0702: a point or spot light's shadow map draws only its casters within reach, and only when one of them or the
// light changed (Unreal's cached shadow maps for movable lights; Unity HDRP's on-demand shadows).
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js";
import { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { localShadowFrame, markThinInstancesChanged } from "../render/babylon/localShadows";

describe("point and spot shadow maps drawn on change", () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });
  afterEach(() => engine.dispose());

  /** One frame's decision (each frame has its own render id, as Babylon's frames do: world matrices refresh per frame). */
  const frame = (...args: Parameters<typeof localShadowFrame>): boolean => {
    scene.incrementRenderId();
    return localShadowFrame(...args);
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
});
