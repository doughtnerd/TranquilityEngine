// ADR 0075: per-cascade shadow caster culling. Babylon's cascaded shadow maps drew every caster into
// every cascade; each cascade now gets the casters inside its sides and nearer the light than its far
// side, keeping those between the light and the box (depth clamping still draws them).
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cascadeCasterList } from "../render/babylon/shadowCulling";
import { isWarmDraw, markWarmDraw } from "../render/babylon/warmDraws";

describe("Babylon cascade caster culling", () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });
  afterEach(() => engine.dispose());

  /** A light above the origin looking straight down; its cascade box 20 m wide, 10 to 50 m below it. */
  function cascade(): Matrix {
    const view = Matrix.LookAtLH(new Vector3(0, 60, 0), Vector3.Zero(), new Vector3(0, 0, 1));
    const projection = Matrix.OrthoOffCenterLH(-10, 10, -10, 10, 10, 50);
    return view.multiply(projection);
  }

  function box(name: string, x: number, y: number, z: number) {
    const m = CreateBox(name, { size: 1 }, scene);
    m.position.set(x, y, z);
    m.computeWorldMatrix(true);
    return m;
  }

  it("keeps the casters inside a cascade's sides and drops those outside", () => {
    const inside = box("inside", 3, 20, -4);
    const outside = box("outside", 30, 20, 0);
    const edge = box("edge", 10.3, 20, 0); // overlaps the side by 0.2 m
    const list = cascadeCasterList(() => cascade());
    const meshes = [inside, outside, edge];
    expect(list(0, meshes, meshes.length)?.map((m) => m.name)).toEqual(["inside", "edge"]);
  });

  it("keeps casters between the light and the box, drops those past its far side", () => {
    const aboveNear = box("aboveNear", 0, 55, 0); // 5 m below the light: in front of the near plane
    const pastFar = box("pastFar", 0, 2, 0); // 58 m below the light: past the far plane at 50
    const list = cascadeCasterList(() => cascade());
    expect(list(0, [aboveNear, pastFar], 2)?.map((m) => m.name)).toEqual(["aboveNear"]);
  });

  it("lists each cascade separately, and the whole list without a matrix", () => {
    const a = box("a", 0, 20, 0);
    const far = box("far", 40, 20, 0);
    const wide = Matrix.LookAtLH(new Vector3(0, 60, 0), Vector3.Zero(), new Vector3(0, 0, 1)).multiply(Matrix.OrthoOffCenterLH(-50, 50, -50, 50, 10, 50));
    const list = cascadeCasterList((layer) => (layer === 0 ? cascade() : layer === 1 ? wide : null));
    const meshes = [a, far];
    const first = list(0, meshes, 2)!.map((m) => m.name);
    const second = list(1, meshes, 2)!.map((m) => m.name);
    expect(first).toEqual(["a"]);
    expect(second).toEqual(["a", "far"]);
    expect(list(2, meshes, 2)).toBeNull();
  });

  it("only looks at the first `length` entries", () => {
    const a = box("a", 0, 20, 0);
    const b = box("b", 1, 20, 0);
    expect(cascadeCasterList(() => cascade())(0, [a, b], 1)?.map((m) => m.name)).toEqual(["a"]);
  });

  // ADR 0710: a caster too small to see from the camera casts no sun shadow (Unreal's r.Shadow.RadiusThreshold).
  it("drops casters whose radius over distance from the camera is under the threshold", () => {
    const near = box("near", 2, 20, 0); // a 1 m box (radius 0.87) 2 m from the eye
    const far = box("far", 8, 20, 0); // the same box 8 m away
    const eye = { x: 0, y: 20, z: 0, threshold: 0.2 };
    let size: typeof eye | null = eye;
    const list = cascadeCasterList(() => cascade(), () => null, () => size);
    expect(list(0, [near, far], 2)?.map((m) => m.name)).toEqual(["near"]);
    size = null; // no threshold: every caster in the box
    expect(list(0, [near, far], 2)?.map((m) => m.name)).toEqual(["near", "far"]);
  });

  // ADR 0733: a caster whose shadow can't reach what the camera sees is left out.
  it("drops casters whose shadow falls outside the camera's view, and keeps those that shadow into it", () => {
    const camera = new FreeCamera("eye", new Vector3(0, 20, 0), scene);
    camera.setTarget(new Vector3(10, 20, 0));
    camera.getProjectionMatrix(); // as drawing its view leaves it
    const seen = box("seen", 5, 20, 0);
    const overhead = box("overhead", 5, 45, 0); // above the view: its shadow falls through it
    const behind = box("behind", -8, 20, 0);
    const below = box("below", 5, 11, 0); // under the view, and its shadow is lower still
    const all = [seen, overhead, behind, below];
    let view: { camera: FreeCamera; direction: Vector3 } | null = { camera, direction: new Vector3(0, -1, 0) };
    const list = cascadeCasterList(() => cascade(), () => null, () => null, () => view);
    expect(list(0, all, 4)?.map((m) => m.name)).toEqual(["seen", "overhead"]);
    view = { camera, direction: new Vector3(1, 0, 0) }; // light from behind: the view widens ahead, so every shadow enters it
    expect(list(0, all, 4)?.map((m) => m.name)).toEqual(["seen", "overhead", "behind", "below"]);
    view = { camera, direction: new Vector3(-1, 0, 0) }; // light from ahead: what's outside the view only shadows further out
    expect(list(0, all, 4)?.map((m) => m.name)).toEqual(["seen"]);
    const projected = camera.getTransformationMatrix().clone();
    engine.bindFramebuffer(engine.createRenderTargetTexture({ width: 64, height: 64 }, false)); // a square map, not the view's shape
    list(0, all, 4);
    expect(camera.getTransformationMatrix().asArray()).toEqual(projected.asArray()); // the view keeps its own
    view = null; // something else reads the map too: every caster in the box
    expect(list(0, all, 4)?.map((m) => m.name)).toEqual(["seen", "overhead", "behind", "below"]);
  });

  // ADR 0816 §3: a warm-up draw is drawn by every pass that could draw its renderer; no visibility rule applies to it.
  it("lists a warm-up draw whatever the cascade's box, its size or the view, and culls the scene's casters as ever", () => {
    const camera = new FreeCamera("eye", new Vector3(0, 20, 0), scene);
    camera.setTarget(new Vector3(10, 20, 0));
    camera.getProjectionMatrix();
    const view = { camera, direction: new Vector3(-1, 0, 0) }; // light from ahead: what's outside the view is left out
    const eye = { x: 0, y: 20, z: 0, threshold: 0.2 };
    const list = cascadeCasterList(() => cascade(), () => null, () => eye, () => view);
    // Each fails one test: outside the cascade's sides, past its far side, too small from the eye, shadowing outside the view.
    const places = { outside: [30, 20, 0], pastFar: [0, 2, 0], small: [9, 20, 0], unseen: [-8, 20, 0] } as const;
    const real = Object.entries(places).map(([name, [x, y, z]]) => box(name, x, y, z));
    const warm = Object.entries(places).map(([name, [x, y, z]]) => box(`warm:${name}`, x, y, z));
    for (const m of warm) markWarmDraw(m);
    const seen = box("seen", 2, 20, 0);
    const all = [...real, seen, ...warm];
    expect(list(0, all, all.length)?.map((m) => m.name)).toEqual(["seen", "warm:outside", "warm:pastFar", "warm:small", "warm:unseen"]);
    // Disposed, a mesh is no warm-up draw.
    warm[0]!.dispose();
    expect(isWarmDraw(warm[0]!)).toBe(false);
    expect(isWarmDraw(warm[1]!)).toBe(true);
    expect(isWarmDraw(seen)).toBe(false);
  });
});
