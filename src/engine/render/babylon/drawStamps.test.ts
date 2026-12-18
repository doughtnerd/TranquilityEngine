// ADR 0735/0737: a draw's stamps (`drawStamps.ts`). Each is a version that grows when what it covers changed: the
// material's as a whole, its shape (all but the values a bind only writes to uniforms), the mesh's (its geometry's
// buffers included) and the scene's. Read through `stampDraw`, and `restamp` with the stamps `stampsOf` looked up.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DrawStamp, restamp, stampDraw, stampsOf } from "./drawStamps";

let engine: NullEngine;
let scene: Scene;
/** What the stamps read of the engine: the frame, and the render pass. */
const gpu = { frameId: 0, currentRenderPassId: 0 };

beforeEach(() => {
  engine = new NullEngine();
  scene = new Scene(engine);
  gpu.frameId = 0;
});
afterEach(() => {
  scene.dispose();
  engine.dispose();
});

function drawn(name: string, material = new PBRMaterial(`${name} material`, scene)): { mesh: Mesh; material: PBRMaterial } {
  const mesh = CreateBox(name, {}, scene);
  mesh.material = material;
  return { mesh, material };
}

/** The stamp of `mesh`'s draw in a new frame. */
function stamped(mesh: Mesh, material: PBRMaterial): DrawStamp {
  gpu.frameId++;
  const out: DrawStamp = { material: 0, shape: 0, mesh: 0, scene: 0, world: 0 };
  expect(stampDraw(out, material, mesh, mesh.subMeshes[0]!, gpu)).toBe(true);
  return out;
}

describe("draw stamps (ADR 0735, 0737)", () => {
  it("stay the same while nothing changes", () => {
    const { mesh, material } = drawn("a");
    expect(stamped(mesh, material)).toEqual(stamped(mesh, material));
  });

  it("tell a change of the material's values alone from a change of its shape", () => {
    const { mesh, material } = drawn("a");
    const was = stamped(mesh, material);
    material.emissiveColor = new Color3(1, 0.5, 0);
    const lit = stamped(mesh, material);
    expect(lit.material).not.toBe(was.material);
    expect(lit.shape).toBe(was.shape);
    expect(lit.mesh).toBe(was.mesh);

    material.emissiveTexture = new Texture(null, scene);
    const textured = stamped(mesh, material);
    expect(textured.shape).not.toBe(lit.shape);
    expect(textured.material).not.toBe(lit.material);

    material.alpha = 0.5; // blending: its commands' pipeline
    const blended = stamped(mesh, material);
    expect(blended.shape).not.toBe(textured.shape);
  });

  it("read once a frame however many draws read them", () => {
    const { mesh, material } = drawn("a");
    stamped(mesh, material);
    const first: DrawStamp = { material: 0, shape: 0, mesh: 0, scene: 0, world: 0 };
    gpu.frameId++;
    stampDraw(first, material, mesh, mesh.subMeshes[0]!, gpu);
    material.emissiveColor = new Color3(0, 1, 0); // within the frame: next frame's
    const again: DrawStamp = { ...first };
    stampDraw(again, material, mesh, mesh.subMeshes[0]!, gpu);
    expect(again).toEqual(first);
    expect(stamped(mesh, material).material).not.toBe(first.material);
  });

  it("change for every mesh of a geometry whose buffers changed", () => {
    const material = new PBRMaterial("shared", scene);
    const a = drawn("a", material);
    const b = a.mesh.clone("b")!;
    expect(b.geometry).toBe(a.mesh.geometry);
    const was = [stamped(a.mesh, material), stamped(b, material)];
    stamped(a.mesh, material);
    const geometry = a.mesh.geometry!;
    geometry.setVerticesBuffer(new VertexBuffer(engine, geometry.getVerticesData(VertexBuffer.NormalKind)!, VertexBuffer.NormalKind, false));
    const now = [stamped(a.mesh, material), stamped(b, material)];
    expect(now[0]!.mesh).not.toBe(was[0]!.mesh);
    expect(now[1]!.mesh).not.toBe(was[1]!.mesh);
  });

  it("read again through the stamps a draw keeps, as looked up", () => {
    const { mesh, material } = drawn("a");
    const kept = stampsOf(material, mesh.subMeshes[0]!, gpu);
    const looked = stamped(mesh, material);
    const again: DrawStamp = { material: 0, shape: 0, mesh: 0, scene: 0, world: 0 };
    expect(restamp(again, kept, mesh, gpu)).toBe(true);
    expect(again).toEqual(looked);
    material.emissiveIntensity = 3;
    gpu.frameId++;
    expect(restamp(again, kept, mesh, gpu)).toBe(true);
    expect(again.material).not.toBe(looked.material);
    expect(again.shape).toBe(looked.shape);
    // Another pass has its own scene stamp.
    gpu.currentRenderPassId = 1;
    expect(restamp(again, kept, mesh, gpu)).toBe(true);
    const other: DrawStamp = { material: 0, shape: 0, mesh: 0, scene: 0, world: 0 };
    stampDraw(other, material, mesh, mesh.subMeshes[0]!, gpu);
    expect(again).toEqual(other);
    gpu.currentRenderPassId = 0;
  });
});
