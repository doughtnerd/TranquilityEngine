// ADR 0395, 0396: the Babylon halves of the decal volumes, dynamic meshes and quad masks, on NullEngine. What their
// material plugins put in Babylon's PBR shaders is read in the shader text Babylon itself produces (ADR 0225).
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asDecalMaterial, BabylonDecals } from "../render/babylon/decals";
import { BabylonDynamicMeshes } from "../render/babylon/dynamicMeshes";
import { placeInLayer } from "../render/babylon/layeredQuads";
import { BabylonMaterialLibrary } from "../render/babylon/materialLibrary";
import { pbr } from "../render/babylon/enginePbr";
import { BabylonQuadBatches } from "../render/babylon/quadBatches";
import { BabylonMaterials2D } from "../render/babylon/materials2D";
import { MycoRibbonPlugin } from "../render/babylon/ribbonPlugin";
import { nullEngine, shaderText } from "./pbrShaderSource";

const engines: NullEngine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
});
function sceneOf(language: "wgsl" | "glsl" = "glsl"): Scene {
  const engine = nullEngine(language);
  engines.push(engine);
  return new Scene(engine);
}

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

describe("decal volumes on Babylon (ADR 0395)", () => {
  it("finishes loading the look of a batch that has no decal to draw yet: every projector of its look is out of range (ADR 0815)", () => {
    const scene = sceneOf();
    const materials = new BabylonMaterialLibrary(scene);
    const texture = vi.spyOn(materials, "loadedTexture").mockReturnValue(null); // still loading
    const decals = new BabylonDecals({ scene, materials, warnOnce: () => {} });
    const batch = decals.createBatch("b", { material: "", texture: "splat.png", blend: "alpha" });
    const none = new Float32Array(0);
    batch.setVisible(true);
    batch.setInstances(0, none, none, none, none);
    expect(batch.loaded()).toBe(false);
    texture.mockReturnValue(RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene));
    batch.setInstances(0, none, none, none, none); // the next sync, still with nothing in range
    expect(batch.loaded()).toBe(true);
    decals.dispose();
  });

  it("draws a batch as thin instances of a box: back faces, no depth test or write, below every 2D layer", () => {
    const scene = sceneOf();
    const decals = new BabylonDecals({ scene, materials: new BabylonMaterialLibrary(scene), warnOnce: () => {} });
    const batch = decals.createBatch("b", { material: "", texture: "", blend: "alpha" });
    const m = new Float32Array(32);
    m.set(IDENTITY, 0);
    m.set(IDENTITY, 16);
    m[28] = 5;
    batch.setOrder(2);
    batch.setVisible(true);
    batch.setInstances(2, m, new Float32Array([1, 1, 1, 1, 1, 0, 0, 0.5]), new Float32Array([1, 1, 0, 0, 1, 1, 0, 0]), new Float32Array([0.5, 0, 0.5, 0]));
    const mesh = scene.meshes.find((x) => x.name.startsWith("decals:")) as Mesh;
    expect(mesh.thinInstanceCount).toBe(2);
    expect(mesh.isEnabled()).toBe(true);
    const mat = mesh.material!;
    expect(mat.disableDepthWrite).toBe(true); // Babylon's geometry pass skips such materials: decals never write scene depth
    expect(mat.depthFunction).toBe(Constants.ALWAYS);
    expect(mat.cullBackFaces).toBe(false);
    expect(batch.loaded()).toBe(true);
    // Decal orders sit below any 2D layer's order (and keep their own order).
    const sprite = scene.meshes[0]!.clone("sprite", null) as AbstractMesh;
    placeInLayer(sprite, -10000);
    expect(mesh.alphaIndex).toBeLessThan(sprite.alphaIndex);
    const other = decals.createBatch("c", { material: "", texture: "", blend: "alpha" });
    other.setOrder(3);
    other.setInstances(1, IDENTITY, new Float32Array([1, 1, 1, 1]), new Float32Array([1, 1, 0, 0]), new Float32Array([0.5, 0]));
    const top = scene.meshes.filter((x) => x.name.startsWith("decals:"))[1]!;
    expect(top.alphaIndex).toBeGreaterThan(mesh.alphaIndex);
    batch.setInstances(0, new Float32Array(), new Float32Array(), new Float32Array(), new Float32Array());
    expect(mesh.isEnabled()).toBe(false);
    decals.dispose();
  });

  for (const language of ["wgsl", "glsl"] as const) {
    it(`reads the surface the scene depth shows in place of the box's position, normal and UVs (${language})`, async () => {
      const scene = sceneOf(language);
      const m = pbr("d", scene);
      asDecalMaterial(m, "alpha");
      const text = await shaderText(m);
      expect(text.defines).toContain("MYCO_DECAL");
      expect(text.fragment).toContain("mycoDecalDepth");
      expect(text.fragment).toContain("mycoDecalPos");
      if (language === "wgsl") {
        // No read of the box's own varyings is left; the decal's code reads the box through its own.
        expect(text.fragment).not.toMatch(/fragmentInputs\.vPositionW\b/);
        expect(text.fragment).not.toMatch(/fragmentInputs\.vNormalW\b/);
        expect(text.fragment).not.toMatch(/fragmentInputs\.vMainUV1\b/);
        expect(text.fragment).toMatch(/fragmentInputs\.vMycoBox\b/);
      } else {
        // Only declarations keep the names: the varyings, and function parameters (callers now pass the surface's).
        for (const name of ["vPositionW", "vNormalW"]) {
          const uses = text.fragment.split("\n").filter((l) => new RegExp(`\\b${name}\\b`).test(l));
          expect(uses.filter((l) => !/^\s*,?\s*(varying|in)\s+(?:(?:highp|mediump|lowp)\s+)?vec3\s+\w+\s*[;,)]?\s*$/.test(l))).toEqual([]);
        }
      }
      // The begin code runs before the PBR blocks that read the surface.
      expect(text.fragment.indexOf("mycoDecalDepth, ")).toBeGreaterThan(-1);
      expect(text.vertex).toContain("vMycoR0");
    });
  }

  it("packs its five per-instance attributes into one buffer, in the plugin's order (WebGPU allows 8 vertex buffers a pipeline)", () => {
    const scene = sceneOf();
    const decals = new BabylonDecals({ scene, materials: new BabylonMaterialLibrary(scene), warnOnce: () => {} });
    const batch = decals.createBatch("b", { material: "", texture: "", blend: "alpha" });
    const m = new Float32Array(32);
    m.set(IDENTITY, 0);
    m.set(IDENTITY, 16);
    m[28] = 5; // the second box 5 m along x: its inverse moves points back by 5
    batch.setVisible(true);
    // What reaches the GPU: Babylon writes the instances' slice of the buffer each frame (`updateDynamicVertexBuffer`).
    const engine = scene.getEngine();
    const writes: { buffer: unknown; data: Float32Array }[] = [];
    const write = engine.updateDynamicVertexBuffer.bind(engine);
    engine.updateDynamicVertexBuffer = (buffer, data, ...rest) => {
      writes.push({ buffer, data: data as Float32Array });
      write(buffer, data, ...rest);
    };
    batch.setInstances(2, m, new Float32Array(8).fill(1), new Float32Array([1, 1, 0, 0, 2, 3, 0.25, 0.5]), new Float32Array([0.5, 0.2, 0.9, 0.1]), new Float32Array([0, 0, 0, 0.1, 0.6, 0.05]));
    const mesh = scene.meshes.find((x) => x.name.startsWith("decals:")) as Mesh;
    const kinds = ["mycoDecalR0", "mycoDecalR1", "mycoDecalR2", "mycoDecalUv", "mycoDecalAng"];
    const views = kinds.map((k) => mesh.getVertexBuffer(k)!);
    const gpu = views[0]!.getBuffer();
    expect(views.every((v) => v.getBuffer() === gpu)).toBe(true);
    expect(views.map((v) => v.byteOffset / 4)).toEqual([0, 4, 8, 12, 16]);
    expect(views.every((v) => v.getIsInstanced() && v.byteStride === 80)).toBe(true);
    // The second instance's 20 floats: its inverse's rows (moved back 5 m along x), its UV rect, its angle fade.
    const data = writes.filter((w) => w.buffer === gpu).at(-1)!.data;
    const second = Array.from(data.slice(20, 40));
    expect(second.slice(0, 12).map((x) => x + 0)).toEqual([1, 0, 0, -5, 0, 1, 0, 0, 0, 0, 1, 0]); // + 0: -0 reads as 0
    expect(second.slice(12, 16)).toEqual([2, 3, 0.25, 0.5]);
    expect(second[16]).toBeCloseTo(0.9, 6);
    expect(second[17]).toBeCloseTo(0.1, 6);
    // ADR 0775: the edge fade rides in the angle fade's spare two floats: the sides' band, then bottom and top packed
    // as whole numbers (10 bits each, in 1023ths), which a 32-bit float holds exactly.
    expect(second[18]).toBeCloseTo(0.1, 6);
    expect(second[19]).toBe(Math.round(0.6 * 1023) * 1024 + Math.round(0.05 * 1023));
    expect(Array.from(data.slice(18, 20))).toEqual([0, 0]); // the first: no edge fade
  });

  for (const language of ["wgsl", "glsl"] as const) {
    it(`fades by the box's edges, raggedly, inside the decal's fade (ADR 0775, ${language})`, async () => {
      const scene = sceneOf(language);
      const m = pbr("d", scene);
      asDecalMaterial(m, "multiply");
      const text = await shaderText(m);
      // The four edges each multiply the fade, with the bands unpacked from the angle attribute's z and w.
      expect(text.fragment.match(/mycoDecalEdge\(/g)!.length).toBeGreaterThanOrEqual(5); // its definition and four calls
      expect(text.fragment).toMatch(/mycoEw\s*\/\s*1024\.0/);
      expect(text.fragment).toMatch(/mycoDecalNoise\(/);
    });
  }

  it("writes decals to the GPU only when they changed", () => {
    const scene = sceneOf();
    const decals = new BabylonDecals({ scene, materials: new BabylonMaterialLibrary(scene), warnOnce: () => {} });
    const batch = decals.createBatch("b", { material: "", texture: "", blend: "alpha" });
    const write = vi.spyOn(scene.getEngine(), "updateDynamicVertexBuffer");
    const give = (x: number, count = 2) => {
      const m = new Float32Array(count * 16);
      for (let i = 0; i < count; i++) m.set(IDENTITY, i * 16);
      m[12] = x;
      write.mockClear();
      batch.setInstances(count, m, new Float32Array(count * 4).fill(1), new Float32Array(count * 4).fill(1), new Float32Array(count * 2).fill(0.5));
      return write.mock.calls.length > 0;
    };
    expect([give(1), give(1), give(2), give(2), give(2, 1), give(2, 1), give(2, 0), give(2)]).toEqual([true, false, true, false, true, false, false, true]);
    decals.dispose();
  });

  it("shares one material per look between batches and frees it with the last one (ADR 0492)", () => {
    const scene = sceneOf();
    const decals = new BabylonDecals({ scene, materials: new BabylonMaterialLibrary(scene), warnOnce: () => {} });
    const look = { material: "", texture: "", blend: "multiply" } as const;
    const a = decals.createBatch("a", look);
    const b = decals.createBatch("b", look);
    const other = decals.createBatch("c", { ...look, blend: "alpha" });
    for (const batch of [a, b, other]) batch.setInstances(1, IDENTITY, new Float32Array([1, 1, 1, 1]), new Float32Array([1, 1, 0, 0]), new Float32Array([0.5, 0]));
    const [ma, mb, mc] = ["decals:a", "decals:b", "decals:c"].map((n) => scene.meshes.find((x) => x.name === n)!.material!);
    expect(ma).toBe(mb);
    expect(ma).not.toBe(mc);
    expect(ma!.name).toBe("decal:plain:multiply");
    // ADR 0785 §6.8: no decal box is fogged: alpha and multiply decals are part of the surface (the DBuffer), whose own
    // fog covers them; the `applyFog = blend === "alpha"` rule is gone.
    expect(scene.meshes.find((x) => x.name === "decals:a")!.applyFog).toBe(false);
    expect(scene.meshes.find((x) => x.name === "decals:c")!.applyFog).toBe(false);
    a.dispose();
    expect(scene.materials).toContain(mb);
    b.dispose();
    expect(scene.materials).not.toContain(mb);
    expect(scene.materials).toContain(mc);
    decals.dispose();
  });

  it("is ready with a camera and no scene depth yet, so it never holds a World's first frames (found in e2e)", () => {
    const scene = sceneOf();
    new FreeCamera("view", Vector3.Zero(), scene);
    const decals = new BabylonDecals({ scene, materials: new BabylonMaterialLibrary(scene), warnOnce: () => {} });
    const batch = decals.createBatch("b", { material: "", texture: "", blend: "alpha" });
    batch.setVisible(true);
    batch.setInstances(1, IDENTITY, new Float32Array([1, 1, 1, 1]), new Float32Array([1, 1, 0, 0]), new Float32Array([0.5, 0]));
    const mesh = scene.meshes.find((x) => x.name.startsWith("decals:")) as Mesh;
    const plugin = (mesh.material as PBRMaterial).pluginManager!.getPlugin("MycoDecal")!;
    expect(plugin.isReadyForSubMesh(new MaterialDefines(), scene, scene.getEngine(), mesh.subMeshes[0]!)).toBe(true);
    decals.dispose();
  });

  it("makes multiply decals unlit and blends them multiplying; additive adding", () => {
    const scene = sceneOf();
    const mul = pbr("m", scene);
    asDecalMaterial(mul, "multiply");
    expect(mul.unlit).toBe(true);
    expect(mul.alphaMode).toBe(Constants.ALPHA_MULTIPLY);
    const add = pbr("a", scene);
    asDecalMaterial(add, "additive");
    expect(add.alphaMode).toBe(Constants.ALPHA_ADD);
    const alpha = pbr("l", scene);
    asDecalMaterial(alpha, "alpha");
    expect(alpha.unlit).toBe(false);
    // ADR 0759: alpha fades the reflections too, or Fresnel draws the transparent texels opaque at grazing angles.
    expect(alpha.useSpecularOverAlpha).toBe(false);
    expect(alpha.useRadianceOverAlpha).toBe(false);
  });
});

describe("dynamic meshes on Babylon (ADR 0396)", () => {
  const geometry = (n: number, ribbon: boolean) => ({
    positions: new Float32Array(n * 3).map((_, i) => i),
    uvs: new Float32Array(n * 2),
    colors: new Float32Array(n * 4).fill(1),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    ribbon: ribbon ? { tangents: new Float32Array(n * 4).fill(1), extents: new Float32Array(n * 2).fill(0.5) } : null,
  });

  it("updates its buffers in place while the geometry fits them, and rebuilds when it outgrows them", () => {
    const scene = sceneOf();
    const host = new BabylonDynamicMeshes({ scene, materials: new BabylonMaterialLibrary(scene), warnOnce: () => {} });
    const mesh = host.createMesh("line");
    const g = geometry(4, true);
    mesh.setGeometry(g);
    mesh.setLook("", "");
    mesh.setVisible(true);
    const first = host.meshOf(mesh)!;
    expect(first.getVerticesData("mycoRibbonT")!.length).toBe(16 * 4); // room for 16 vertices (`capacity`)
    expect(first.isEnabled()).toBe(true);
    mesh.setGeometry({ ...g, positions: new Float32Array(12).fill(7) });
    expect(host.meshOf(mesh)).toBe(first);
    expect(first.getVerticesData(VertexBuffer.PositionKind)![0]).toBe(7);
    // A line renderer builds new arrays each frame: the same indices in a new array are the same shape.
    mesh.setGeometry({ ...geometry(4, true), positions: new Float32Array(12).fill(8) });
    expect(host.meshOf(mesh)).toBe(first);
    expect(first.getVerticesData(VertexBuffer.PositionKind)![0]).toBe(8);
    // A trail's point count changes as it grows and fades: fewer vertices and indices fit, the rest degenerate triangles.
    mesh.setGeometry({ ...geometry(3, true), indices: new Uint32Array([0, 1, 2]) });
    expect(host.meshOf(mesh)).toBe(first);
    expect([...first.getIndices()!.slice(0, 6)]).toEqual([0, 1, 2, 0, 0, 0]);
    expect(first.getBoundingInfo().boundingBox.minimumWorld.y).toBeCloseTo(1 - 0.75); // padding repeats the first vertex (y 1), never the origin; 0.75 the ribbon half width grown
    // More than the buffers hold: made again, bigger.
    mesh.setGeometry({ ...geometry(40, true), indices: new Uint32Array(60).map((_, i) => i % 40) });
    expect(host.meshOf(mesh)).not.toBe(first);
    host.dispose();
  });

  it("copies the geometry into buffers of its own, written in place: the caller's arrays can be written again (ADR 0821 gap 22)", () => {
    const scene = sceneOf();
    const host = new BabylonDynamicMeshes({ scene, materials: new BabylonMaterialLibrary(scene), warnOnce: () => {} });
    const mesh = host.createMesh("rope");
    const g = geometry(4, true);
    mesh.setGeometry(g);
    const drawn = host.meshOf(mesh)!;
    const kinds = [VertexBuffer.PositionKind, VertexBuffer.UVKind, VertexBuffer.NormalKind, VertexBuffer.ColorKind, "mycoRibbonT", "mycoRibbonE"];
    const held = kinds.map((kind) => drawn.getVerticesData(kind)!);
    expect(held.map((a) => a.length)).toEqual([16 * 3, 16 * 2, 16 * 3, 16 * 4, 16 * 4, 16 * 2]);
    // A line renderer writes its ribbon's arrays again each frame and hands the same ones over.
    for (let frame = 1; frame <= 3; frame++) {
      g.positions.fill(frame);
      g.colors.fill(1 / frame);
      g.ribbon!.extents.fill(frame);
      expect(drawn.getVerticesData(VertexBuffer.PositionKind)![0]).toBe(frame - 1 || 0); // not the caller's array: unchanged until handed over
      mesh.setGeometry(g);
      expect(host.meshOf(mesh)).toBe(drawn);
      expect(kinds.map((kind) => drawn.getVerticesData(kind)).every((a, i) => a === held[i])).toBe(true);
      const positions = drawn.getVerticesData(VertexBuffer.PositionKind)!;
      expect(Array.from(positions).slice(0, 12)).toEqual(new Array(12).fill(frame));
      expect(Array.from(positions).slice(12, 18)).toEqual(new Array(6).fill(frame)); // the room past them repeats the first vertex
      expect(drawn.getVerticesData(VertexBuffer.ColorKind)![0]).toBeCloseTo(Math.pow(1 / frame, 2.2)); // linear
      expect(drawn.getVerticesData(VertexBuffer.ColorKind)![3]).toBeCloseTo(1 / frame); // alpha as it is
      expect(drawn.getVerticesData(VertexBuffer.NormalKind)![2]).toBe(1); // +Z for geometry without normals
      // Bounds around the vertices, grown by the ribbon's half width times one and its along-offset.
      const box = drawn.getBoundingInfo().boundingBox;
      expect([box.minimumWorld.x, box.maximumWorld.x]).toEqual([frame - frame * (1 + frame), frame + frame * (1 + frame)]);
    }
    // Normals given, then not: the buffer follows.
    const flat = { ...geometry(4, false), normals: new Float32Array(12).map((_, i) => (i % 3 === 0 ? 1 : 0)) };
    mesh.setGeometry(flat);
    const flatMesh = host.meshOf(mesh)!;
    expect(Array.from(flatMesh.getVerticesData(VertexBuffer.NormalKind)!).slice(0, 3)).toEqual([1, 0, 0]);
    mesh.setGeometry(geometry(4, false));
    expect(host.meshOf(mesh)).toBe(flatMesh);
    expect(Array.from(flatMesh.getVerticesData(VertexBuffer.NormalKind)!).slice(0, 3)).toEqual([0, 0, 1]);
    host.dispose();
  });

  it("keeps one index array of its own while the geometry fits it: a trail whose point count changes makes none (ADR 0821 gap 22)", () => {
    const scene = sceneOf();
    const host = new BabylonDynamicMeshes({ scene, materials: new BabylonMaterialLibrary(scene), warnOnce: () => {} });
    const mesh = host.createMesh("trail");
    const strip = (rings: number) => new Uint32Array((rings - 1) * 6).map((_, i) => [0, 1, 2, 1, 3, 2][i % 6]! + Math.floor(i / 6) * 2);
    const of = (rings: number) => ({ ...geometry(rings * 2, true), indices: strip(rings) });
    const five = of(5);
    mesh.setGeometry(five);
    const drawn = host.meshOf(mesh)!;
    const held = drawn.getIndices()!;
    expect(held).not.toBe(five.indices); // a feature shares its index arrays between meshes, or writes them again
    expect(held.length).toBe(32);
    expect(Array.from(held).slice(0, 24)).toEqual(Array.from(five.indices));
    expect(Array.from(held).slice(24)).toEqual(new Array(8).fill(0));
    // Fewer points, more, and back: the same mesh and array, holding the new indices and zeros past them.
    for (const rings of [3, 6, 4, 5, 2]) {
      const g = of(rings);
      mesh.setGeometry(g);
      expect(host.meshOf(mesh)).toBe(drawn);
      expect(drawn.getIndices()).toBe(held);
      expect(Array.from(held).slice(0, g.indices.length)).toEqual(Array.from(g.indices));
      expect(Array.from(held).slice(g.indices.length).every((i) => i === 0)).toBe(true);
      expect(drawn.getTotalIndices()).toBe(32);
    }
    // The caller's array written again and handed over: its new contents are drawn.
    const g = of(4);
    mesh.setGeometry(g);
    g.indices.set([2, 1, 0]);
    mesh.setGeometry(g);
    expect(Array.from(held).slice(0, 6)).toEqual([2, 1, 0, 1, 3, 2]);
    host.dispose();
  });

  it("gives every mesh on a shared look its material once the material asset arrives (the market's bunting lines)", async () => {
    const scene = sceneOf();
    let asset: unknown = undefined; // still loading
    const materials = new BabylonMaterialLibrary(scene, { read: () => asset });
    const host = new BabylonDynamicMeshes({ scene, materials, warnOnce: () => {} });
    const lines = [host.createMesh("a"), host.createMesh("b"), host.createMesh("c")];
    const frame = (): void => {
      for (const line of lines) {
        line.setGeometry(geometry(4, false));
        line.setLook("asset:materials/bunting.material.json", "");
        line.setVisible(true);
      }
    };
    frame();
    asset = { format: "myco.material@1", shader: "lit", color: "#ff0000" };
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 0));
      frame();
    }
    const drawn = lines.map((l) => host.meshOf(l)!.material);
    expect(drawn[0]).toBeTruthy();
    expect(drawn).toEqual([drawn[0], drawn[0], drawn[0]]);
    host.dispose();
  });

  it("casts shadows only when asked, visible and drawn; the built-in look is unlit and two-sided with the ribbon plugin", () => {
    const scene = sceneOf();
    const host = new BabylonDynamicMeshes({ scene, materials: new BabylonMaterialLibrary(scene), warnOnce: () => {} });
    const mesh = host.createMesh("trail");
    mesh.setGeometry(geometry(4, true));
    mesh.setLook("", "");
    const out: AbstractMesh[] = [];
    host.casters(out);
    expect(out).toHaveLength(0);
    mesh.setShadows(true, true);
    mesh.setVisible(true);
    host.casters(out);
    expect(out).toEqual([host.meshOf(mesh)]);
    const mat = host.meshOf(mesh)!.material as PBRMaterial;
    expect(mat.unlit).toBe(true);
    expect(mat.backFaceCulling).toBe(false);
    expect(mat.pluginManager?.getPlugin("MycoRibbon")).toBeTruthy();
    host.dispose();
  });

  for (const language of ["wgsl", "glsl"] as const) {
    it(`turns ribbon vertices to the camera after the world position (${language})`, async () => {
      const scene = sceneOf(language);
      const m = pbr("r", scene);
      new MycoRibbonPlugin(m);
      const text = await shaderText(m);
      expect(text.vertex).toContain("mycoRibbonT");
      expect(text.vertex).toContain("mycoToEye");
      // After Babylon works out the world position, before the clip position is.
      const at = text.vertex.indexOf("mycoAcross = normalize");
      expect(at).toBeGreaterThan(text.vertex.search(/worldPos\s*[:=]/));
      expect(at).toBeLessThan(text.vertex.lastIndexOf("viewProjection"));
      // ADR 0757: side +1 turned towards world up after normalising, so the texture doesn't turn over with the view.
      const flip = text.vertex.search(/if \(dot\(mycoAcross, mycoUp\) < 0\.0\) \{ mycoAcross = -mycoAcross; \}/);
      expect(flip).toBeGreaterThan(at);
      expect(flip).toBeLessThan(text.vertex.indexOf("mycoAcross *"));
      // ADR 0773: within 30 degrees of upright, side +1 is towards the camera's right (view row 0), not world up.
      const right = text.vertex.search(/if \(abs\(mycoRibbonDir\.y\) > 0\.866\) \{ mycoUp = vec3f?\((scene\.)?view\[0\]\[0\], (scene\.)?view\[1\]\[0\], (scene\.)?view\[2\]\[0\]\); \}/);
      expect(right).toBeGreaterThan(at);
      expect(right).toBeLessThan(flip);
    });

    it(`never lights a ribbon's back face with the normal turned away from the camera (${language}, ADR 0773)`, async () => {
      const scene = sceneOf(language);
      const doubleSided = (name: string): PBRMaterial => {
        const m = pbr(name, scene);
        m.backFaceCulling = false;
        m.twoSidedLighting = true; // a double-sided material asset (the techdemo's rope line)
        return m;
      };
      // Babylon turns the normal round on a back face under TWOSIDEDLIGHTING (the plain material's control)...
      expect((await shaderText(doubleSided("plain"))).defines).toMatch(/#define TWOSIDEDLIGHTING\b/);
      // ...which a ribbon must not: its normal points at the camera from either face.
      const m = doubleSided("rope");
      new MycoRibbonPlugin(m);
      expect(m.twoSidedLighting).toBe(false);
      expect((await shaderText(m)).defines).not.toMatch(/#define TWOSIDEDLIGHTING\b/);
    });
  }
});

describe("quad colours and masks (ADR 0395, 0396)", () => {
  it("gives a batch per-vertex colours (sRGB to linear) and a mask with its own material", () => {
    const scene = sceneOf();
    const tex = { getBaseSize: () => ({ width: 8, height: 8 }), hasAlpha: false, isReady: () => true } as unknown as Texture;
    const quads = new BabylonQuadBatches({ scene, materials2D: new BabylonMaterials2D({ scene, library: { texture: () => tex } }), texture: () => tex, sortSettings: () => ({ sortingLayers: [] }), unknownLayer: () => {} });
    const b = quads.createBatch("q");
    b.setTriangles("t.png", new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), new Float32Array(8), new Uint32Array([0, 1, 2, 0, 2, 3]), new Float32Array([0.5, 1, 1, 0.25, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]));
    b.setVisible(true);
    const mesh = quads.meshOf(b)!;
    const c = mesh.getVerticesData(VertexBuffer.ColorKind)!;
    expect(c[0]).toBeCloseTo(Math.pow(0.5, 2.2));
    expect(c[3]).toBe(0.25);
    expect(mesh.hasVertexAlpha).toBe(true);
    const shared = mesh.material;
    b.setMask({ texture: "m.png", uv: [1, 0, 0.5, 0, 1, 0.5] });
    expect(mesh.material).not.toBe(shared);
    expect((mesh.material as PBRMaterial).pluginManager?.getPlugin("MycoQuadMask")).toBeTruthy();
    b.setMask(null);
    expect((mesh.material as PBRMaterial).pluginManager?.getPlugin("MycoQuadMask") ?? null).toBeNull();
    quads.dispose();
  });

  it("puts the mask in the 2D material's alpha, through Babylon's named points (both languages)", () => {
    // The mask plugin uses only Babylon's named CUSTOM_* points, its public plugin contract (ADR 0225), so its code
    // is read from the plugin; a NullEngine never readies a texture, so the masked material builds no effect here.
    const scene = sceneOf("glsl");
    const tex = RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 255]), 1, 1, scene) as unknown as Texture;
    const quads = new BabylonQuadBatches({ scene, materials2D: new BabylonMaterials2D({ scene, library: { texture: () => tex } }), texture: () => tex, sortSettings: () => ({ sortingLayers: [] }), unknownLayer: () => {} });
    const b = quads.createBatch("q");
    b.setTriangles("t.png", new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0]), new Float32Array(6), new Uint32Array([0, 1, 2]));
    b.setMask({ texture: "m.png", uv: [1, 0, 0, 0, 1, 0] });
    const plugin = (quads.meshOf(b)!.material as PBRMaterial).pluginManager!.getPlugin("MycoQuadMask")!;
    for (const language of [ShaderLanguage.GLSL, ShaderLanguage.WGSL]) {
      const fragment = plugin.getCustomCode("fragment", language)!;
      expect(fragment.CUSTOM_FRAGMENT_UPDATE_ALPHA).toMatch(/alpha\s*(\*=|=\s*alpha\s*\*)/);
      expect(fragment.CUSTOM_FRAGMENT_DEFINITIONS).toContain("mycoQuadMask");
      expect(plugin.getCustomCode("vertex", language)!.CUSTOM_VERTEX_MAIN_END).toContain("vMycoMaskLocal");
    }
    quads.dispose();
  });

});
