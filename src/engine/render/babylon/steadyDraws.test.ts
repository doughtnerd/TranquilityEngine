// ADR 0732: draws that are the same as last frame's skip Babylon's repeated readiness and instance uploads, and passes
// that write surface data only draw without lighting; through Babylon's own rendering on its NullEngine.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight.js";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Plane } from "@babylonjs/core/Maths/math.plane.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { ObjectRenderer } from "@babylonjs/core/Rendering/objectRenderer.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pbr } from "./enginePbr";
import { drawGeometryOnly, drawsGeometryOnly } from "./geometryOnly";

/** Counts how often Babylon works a material's defines out, and can hold its draws back as a loading texture would. */
class Counter extends MaterialPluginBase {
  prepared = 0;
  holding = false;
  constructor(material: PBRMaterial) {
    super(material, "Counter", 300);
    this._enable(true);
  }
  override isCompatible(): boolean {
    return true;
  }
  override prepareDefines(): void {
    this.prepared++;
  }
  override isReadyForSubMesh(): boolean {
    return !this.holding;
  }
}

describe("steady draws (ADR 0732)", () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    engine.getCaps().instancedArrays = true; // as WebGL 2 and WebGPU
    scene = new Scene(engine);
    new FreeCamera("eye", new Vector3(0, 0, -10), scene);
    new HemisphericLight("sky", new Vector3(0, 1, 0), scene);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  describe("readiness", () => {
    async function drawn() {
      const material = pbr("m", scene);
      const counter = new Counter(material);
      const mesh = CreateBox("box", {}, scene);
      mesh.material = material;
      scene.render();
      await vi.waitFor(() => expect(mesh.subMeshes[0]!.effect!.isReady()).toBe(true)); // its shader loads on demand
      scene.render();
      counter.prepared = 0;
      return { material, counter, mesh };
    }

    it("works a draw's defines out once, not every frame", async () => {
      const { counter } = await drawn();
      for (let i = 0; i < 3; i++) scene.render();
      expect(counter.prepared).toBe(0);
    });

    it("works them out again once something marks them dirty", async () => {
      const { material, counter, mesh } = await drawn();
      material.unlit = true;
      scene.render();
      expect(counter.prepared).toBeGreaterThan(0);
      expect(mesh.subMeshes[0]!.effect!.defines).toContain("#define UNLIT");
    });

    it("compiles a clip plane in, which nothing marks", async () => {
      const { mesh } = await drawn();
      expect(mesh.subMeshes[0]!.effect!.defines).not.toContain("#define CLIPPLANE\n");
      scene.clipPlane = new Plane(0, 1, 0, 0);
      scene.render();
      expect(mesh.subMeshes[0]!.effect!.defines).toContain("#define CLIPPLANE\n");
    });

    it("still asks plugins, which may wait for a texture", async () => {
      const { material, counter, mesh } = await drawn();
      const ready = () => {
        scene.incrementRenderId();
        return material.isReadyForSubMesh(mesh, mesh.subMeshes[0]!, false);
      };
      expect(ready()).toBe(true);
      counter.holding = true;
      expect(ready()).toBe(false);
      counter.holding = false;
      expect(ready()).toBe(true);
    });
  });

  describe("instance matrices", () => {
    /** A box and two instances drawn until steady, and the bytes a frame uploads to buffers that exist already. */
    function drawn() {
      const box = CreateBox("box", {}, scene);
      box.material = pbr("m", scene);
      const a = box.createInstance("a");
      const b = box.createInstance("b");
      a.position.x = 2;
      const upload = vi.spyOn(engine, "updateDynamicVertexBuffer");
      const frame = (): number[][] => {
        upload.mockClear();
        scene.render();
        return upload.mock.calls.map(([, data]) => Array.from(data as Float32Array));
      };
      for (let i = 0; i < 3; i++) frame();
      return { box, a, b, frame };
    }
    const x = (matrices: number[], i: number): number => matrices[i * 16 + 12]!;

    it("uploads nothing while nothing moves", () => {
      const { frame } = drawn();
      expect(frame()).toEqual([]);
    });

    it("uploads a moved instance, and once more so its previous matrix catches up", () => {
      scene.needsPreviousWorldMatrices = true;
      const { a, frame } = drawn();
      expect(frame()).toEqual([]);
      a.position.x = 5;
      const [now, before] = frame();
      expect([x(now!, 1), x(before!, 1)]).toEqual([5, 2]);
      const [still, caughtUp] = frame();
      expect([x(still!, 1), x(caughtUp!, 1)]).toEqual([5, 5]);
      expect(frame()).toEqual([]);
    });

    it("uploads when an instance goes, or another takes its place", () => {
      const { a, box, frame } = drawn();
      a.setEnabled(false);
      expect(frame().length).toBeGreaterThan(0);
      frame();
      expect(frame()).toEqual([]);
      const c = box.createInstance("c");
      c.position.x = -3;
      const [matrices] = frame();
      expect(x(matrices!, 2)).toBe(-3);
    });
  });
});

describe("geometry-only passes (ADR 0732)", () => {
  it("draw without lights or environment, and leave the lit passes theirs", () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const camera = new FreeCamera("eye", new Vector3(0, 0, -10), scene);
    new HemisphericLight("sky", new Vector3(0, 1, 0), scene);
    const mesh = CreateBox("box", {}, scene);
    mesh.material = pbr("m", scene);
    const draw = (geometryOnly: boolean): string => {
      const renderer = new ObjectRenderer(geometryOnly ? "geometry" : "lit", scene);
      renderer.activeCamera = camera;
      renderer.renderList = [mesh];
      if (geometryOnly) drawGeometryOnly(renderer, scene);
      let defines = "";
      let during = false;
      renderer.onAfterRenderObservable.add(() => {
        defines = mesh.subMeshes[0]!.effect!.defines;
        during = drawsGeometryOnly(scene);
      });
      for (let i = 0; i < 2; i++) {
        scene.incrementRenderId();
        renderer.prepareRenderList();
        renderer.initRender(16, 16);
        renderer.render();
        renderer.finishRender();
      }
      expect(during).toBe(geometryOnly);
      expect(drawsGeometryOnly(scene)).toBe(false);
      expect(scene.lightsEnabled).toBe(true);
      renderer.dispose();
      return defines;
    };
    expect(draw(false)).toContain("#define LIGHT0");
    expect(draw(true)).not.toContain("#define LIGHT0");
    expect(draw(false)).toContain("#define LIGHT0");
    scene.dispose();
    engine.dispose();
  });
});
