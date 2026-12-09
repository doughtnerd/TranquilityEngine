// ADR 0709 §2: a PBR draw samples no more shadow maps than the device's fragment-texture limit leaves room for; the
// shadowed lights farthest from the mesh light it unshadowed.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pbr } from "../render/babylon/enginePbr";

describe("PBR draws within the fragment-texture budget", () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });
  afterEach(() => engine.dispose());

  /** A box at the origin lit by shadowed point lights `distances` metres away along +X, and its draw's defines. */
  function draw(distances: number[]) {
    const box = CreateBox("box", { size: 1 }, scene);
    box.receiveShadows = true;
    box.material = pbr("m", scene);
    box.computeWorldMatrix(true);
    for (const [i, x] of distances.entries()) {
      const light = new PointLight(`lamp${i}`, new Vector3(x, 0, 0), scene);
      new ShadowGenerator(64, light).addShadowCaster(box);
    }
    const subMesh = box.subMeshes[0]!;
    box.material.isReadyForSubMesh(box, subMesh);
    const defines = subMesh.materialDefines as unknown as Record<string, unknown>;
    const shadowed = box.lightSources.map((l, i) => (defines[`SHADOW${i}`] ? l.name : null)).filter((n) => n !== null);
    return { shadowed };
  }

  it("keeps every shadow while they fit", () => {
    engine.getCaps().maxTexturesImageUnits = 64;
    expect(draw([2, 40, 9]).shadowed).toEqual(["lamp0", "lamp1", "lamp2"]);
  });

  it("lights the farthest shadowed lights unshadowed on a device with few texture units", () => {
    engine.getCaps().maxTexturesImageUnits = 3; // the BRDF lookup and two shadow maps
    expect(draw([2, 40, 9, 300]).shadowed).toEqual(["lamp0", "lamp2"]);
  });
});
