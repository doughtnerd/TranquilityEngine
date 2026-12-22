// ADR 0816 §1: a camera's projection is view data, never a shader variant. Babylon 9.32 set CAMERA_ORTHOGRAPHIC or
// CAMERA_PERSPECTIVE on every material from the scene's active camera, though none of its shaders reads either, so an
// orthographic camera (a 2D game drawn to a render texture, the editor's orthographic views) compiled every material
// it drew again. The engine's Babylon patch takes the two switches out; this checks them on Babylon's own materials.
import { afterEach, describe, expect, it } from "vitest";
import { Camera } from "@babylonjs/core/Cameras/camera.js";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { nullEngine } from "./pbrShaderSource";

const engines: NullEngine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
});

describe("a camera's projection and Babylon's material variants (ADR 0816 §1)", () => {
  for (const language of ["wgsl", "glsl"] as const) {
    for (const kind of ["pbr", "standard"] as const) {
      it(`draws a ${kind} material with one shader under a perspective and an orthographic camera (${language})`, () => {
        const engine = nullEngine(language);
        engines.push(engine);
        const scene = new Scene(engine);
        const camera = new TargetCamera("c", Vector3.Zero(), scene);
        scene.activeCamera = camera;
        const mesh = CreateBox("box", {}, scene);
        const material: Material = kind === "pbr" ? new PBRMaterial("m", scene) : new StandardMaterial("m", scene);
        mesh.material = material;
        const effectUnder = (mode: number) => {
          camera.mode = mode;
          material.isReadyForSubMesh(mesh, mesh.subMeshes[0]!, false);
          return mesh.subMeshes[0]!.effect!;
        };
        const perspective = effectUnder(Camera.PERSPECTIVE_CAMERA);
        const orthographic = effectUnder(Camera.ORTHOGRAPHIC_CAMERA);
        expect(orthographic).toBe(perspective);
        expect(orthographic.defines).not.toMatch(/CAMERA_ORTHOGRAPHIC|CAMERA_PERSPECTIVE/);
      });
    }
  }
});
