// ADR 0747: what a mesh's first thin-instance matrices make of its bounds, through Babylon's NullEngine.
import { Ray } from "@babylonjs/core/Culling/ray.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { meshesIfLoaded } from "../../scene/models";
import { meshOf } from "./modelVertices";
import { setThinInstanceMatrices } from "./thinInstanceMatrices";

/** Two instances' matrices, at these x. */
const at = (...xs: number[]) => {
  const out = new Float32Array(xs.length * 16);
  xs.forEach((x, i) => Matrix.Translation(x, 0, 0).copyToArray(out, i * 16));
  return out;
};

describe("setThinInstanceMatrices", () => {
  let engine: NullEngine;
  let scene: Scene;
  let mesh: Mesh;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    mesh = meshOf(scene, "cube", meshesIfLoaded("builtin:cube")![0]);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
    vi.restoreAllMocks();
  });

  it("bounds every instance, and again when the matrices change", () => {
    setThinInstanceMatrices(mesh, at(0, 10));
    expect(mesh.getBoundingInfo().boundingBox.minimum.asArray()).toEqual([-0.5, -0.5, -0.5]);
    expect(mesh.getBoundingInfo().boundingBox.maximum.asArray()).toEqual([10.5, 0.5, 0.5]);
    setThinInstanceMatrices(mesh, at(-4, 0, 2));
    expect(mesh.getBoundingInfo().boundingBox.minimum.x).toBe(-4.5);
    expect(mesh.getBoundingInfo().boundingBox.maximum.x).toBe(2.5);
  });

  it("works the bounds out without keeping each vertex's position, and a ray still hits", () => {
    const refresh = vi.spyOn(mesh, "refreshBoundingInfo");
    setThinInstanceMatrices(mesh, at(0, 10));
    expect(refresh.mock.calls).toEqual([[{ updatePositionsArray: false }]]);
    expect(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 10).intersectsMesh(mesh).hit).toBe(true);
  });
});
