// ADR 0827 stage (a), task A3: the render interface's services on the Babylon backend, in a renderer on Babylon's
// NullEngine. A feature written against `RenderHost` makes meshes, materials, textures and drawables by handle and sees
// them drawn as Babylon objects; a stale handle is refused, never misread; probe hits, screen layers and the lighting
// contribution carry texture handles the adapter resolves.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { Layer } from "@babylonjs/core/Layers/layer.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../core/World";
import { Assets, Engine, SceneManager } from "../../index";
import { DRAWABLE_FLAGS, MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV } from "../core/abi.generated";
import type { DrawableId, MeshId, PassId, TextureId } from "../feature/ids";
import type { PassSpec } from "../feature/passes";
import type { MeshDesc } from "../feature/services";
import { renderSpace } from "../renderOrigin";
import { BabylonRenderer } from "./BabylonRenderer";
import type { BabylonFeatureHost } from "./feature";
import { BabylonRenderHost } from "./featureHost";
import type { LightingContribution } from "./lighting";
import type { ScreenLayersHook as BabylonScreenLayersHook } from "./screenLayers";

const { VISIBLE, RECEIVE_SHADOW, PICKABLE, CAST_SHADOW } = DRAWABLE_FLAGS;

/** A unit quad in the XY plane (position, normal, UV), two triangles, each its own submesh and material slot. */
const QUAD: MeshDesc = {
  vertexLayout: MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV,
  vertexCount: 4,
  // prettier-ignore
  vertices: new Float32Array([
    -0.5, -0.5, 0, 0, 0, -1, 0, 0,
    0.5, -0.5, 0, 0, 0, -1, 1, 0,
    0.5, 0.5, 0, 0, 0, -1, 1, 1,
    -0.5, 0.5, 0, 0, 0, -1, 0, 1,
  ]),
  indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
  bounds: [-0.5, -0.5, 0, 0.5, 0.5, 0],
  submeshes: [
    { firstIndex: 0, indexCount: 3, materialSlot: 0 },
    { firstIndex: 3, indexCount: 3, materialSlot: 1 },
  ],
};

/** A translation, column-major, in doubles. */
const at = (x: number, y: number, z: number): Float64Array => new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);

const PASS: PassSpec = { name: "bloomLite", kind: "fullscreen", phase: "post", reads: [{ name: "color" }], writes: [], module: "post", entry: "bloom", size: "view", dispatch: { kind: "fixed", x: 1, y: 1, z: 1 } };

describe("the render interface's services on the Babylon backend (ADR 0827 A3)", () => {
  let nullEngine: NullEngine;
  let renderer: BabylonRenderer | null = null;
  let world: World;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "m.material.json": { format: "myco.material@1", color: "#d9332b", roughness: 0.4, metalness: 0.2 },
        "u.material.json": { format: "myco.material@1", color: "#00ff00", roughness: 0.7 },
      }),
    );
    await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    world = World.require();
    nullEngine = new NullEngine();
  });
  afterEach(() => {
    renderer?.dispose();
    renderer = null;
    nullEngine.dispose();
    Assets.clearSources();
  });

  /** The core host a plugin's factory gets, from a renderer on NullEngine. */
  const coreHost = (): BabylonFeatureHost => {
    let host: BabylonFeatureHost | null = null;
    renderer = BabylonRenderer.forThumbnail(
      nullEngine,
      world.settings,
      [{ registration: { spec: { name: "probe", phase: "content", types: [], lazy: false }, load: async () => (h: BabylonFeatureHost) => ((host = h), { sync: () => {}, dispose: () => {} }) }, factory: (h: BabylonFeatureHost) => ((host = h), { sync: () => {}, dispose: () => {} }) }],
      { studio: null },
    );
    return host!;
  };

  /** Sync until `done`, at most 200 times 5 ms (the library reads material assets asynchronously). */
  async function until(done: () => boolean): Promise<void> {
    for (let i = 0; i < 200 && !done(); i++) {
      renderer!.sync(world);
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(done()).toBe(true);
  }

  it("draws a drawable of a mesh with its slots' materials, flags and world matrix, relative to the render origin", async () => {
    const host = new BabylonRenderHost(coreHost());
    renderer!.sync(world); // the World being drawn: its render origin
    const quad = host.meshes.create(QUAD);
    const red = host.materials.resolve({ path: "m.material.json" });
    const green = host.materials.resolve({ path: "u.material.json" });
    expect(host.materials.resolve({ path: "m.material.json" })).toBe(red); // one id per reference
    const d = host.drawables.create({ mesh: quad, materials: [red, green], flags: VISIBLE | RECEIVE_SHADOW | PICKABLE | CAST_SHADOW, owner: 7, world: at(1000.5, 2, -3) })!;
    expect(d).not.toBeNull();
    const mesh = host.drawables.mesh(d)!;
    await until(() => mesh.isEnabled());
    expect(mesh.subMeshes.map((s) => [s.materialIndex, s.indexStart, s.indexCount])).toEqual([
      [0, 0, 3],
      [1, 3, 3],
    ]);
    expect(mesh.material).toBeInstanceOf(MultiMaterial);
    const subs = (mesh.material as MultiMaterial).subMaterials;
    expect(subs.length).toBe(2);
    expect(subs[0]).toBe(host.materials.get(red));
    expect(subs[1]).toBe(host.materials.get(green));
    expect([mesh.receiveShadows, mesh.isPickable]).toEqual([true, true]);
    expect(mesh.getWorldMatrix().m[12]).toBeCloseTo(1000.5, 4);

    renderSpace(world).moveTo(1024, 0, 0); // a rebase: the drawable's matrix follows from its doubles
    expect(mesh.getWorldMatrix().m[12]).toBeCloseTo(-23.5, 4);
    host.drawables.setMatrix(d, at(2048.25, 0, 0));
    expect(mesh.getWorldMatrix().m[12]).toBeCloseTo(1024.25, 4);

    host.drawables.setFlags(d, 0, VISIBLE | PICKABLE);
    expect([mesh.isEnabled(), mesh.isPickable, mesh.receiveShadows]).toEqual([false, false, true]);
    host.drawables.setMaterials(d, [green]);
    expect(mesh.material).toBe(host.materials.get(green));

    host.drawables.free(d);
    expect(mesh.isDisposed()).toBe(true);
    expect(host.drawables.mesh(d)).toBeNull();
    // A stale handle is refused: its row's next drawable isn't touched through it.
    const next = host.drawables.create({ mesh: quad, materials: [green], flags: VISIBLE, owner: 8 })!;
    expect(next & 0x3fffff).toBe(d & 0x3fffff);
    host.drawables.setMatrix(d, at(5, 5, 5));
    host.drawables.setFlags(d, 0, VISIBLE);
    const nextMesh = host.drawables.mesh(next)!;
    expect(nextMesh).not.toBe(mesh);
    expect(nextMesh.getWorldMatrix().m[12]).toBeCloseTo(-1024, 4); // the identity, relative to the origin
    await until(() => nextMesh.isEnabled()); // still visible: the stale write to its row was refused
    expect(host.drawables.create({ mesh: 12345 as MeshId, materials: [], flags: 0, owner: 0 })).toBeNull(); // a stale mesh
  });

  it("rewrites a mesh's vertex and index bytes in place, and frees it", () => {
    const host = new BabylonRenderHost(coreHost());
    const quad = host.meshes.create(QUAD);
    const geometry = host.meshes.get(quad)!.geometry;
    host.meshes.update(quad, { buffer: "vertex", offset: 32, length: 12 }, new Float32Array([7, 8, 9])); // vertex 1's position
    expect(Array.from(geometry.getVerticesData(VertexBuffer.PositionKind)!.slice(0, 6))).toEqual([-0.5, -0.5, 0, 7, 8, 9]);
    expect(Array.from(geometry.getVerticesData(VertexBuffer.UVKind)!.slice(0, 4))).toEqual([0, 0, 1, 0]);
    host.meshes.update(quad, { buffer: "index", offset: 6, length: 6 }, new Uint16Array([3, 2, 1]));
    expect(Array.from(geometry.getIndices()!)).toEqual([0, 1, 2, 3, 2, 1]);
    host.meshes.free(quad);
    expect(host.meshes.get(quad)).toBeUndefined();
    expect(() => host.meshes.update(quad, { buffer: "vertex", offset: 0, length: 4 }, new Float32Array(1))).not.toThrow();
  });

  it("sets values and textures on a material, its own copy apart from the shared build", async () => {
    const babylon = coreHost();
    const warnOnce = vi.fn();
    const host = new BabylonRenderHost({ ...babylon, warnOnce });
    const shared = host.materials.resolve({ path: "m.material.json" });
    const mine = host.materials.resolve({ path: "m.material.json", copy: "mine" });
    expect(mine).not.toBe(shared);
    await until(() => !!host.materials.get(shared) && !!host.materials.get(mine));
    const sharedPbr = host.materials.get(shared) as PBRMaterial, minePbr = host.materials.get(mine) as PBRMaterial;
    expect(minePbr).not.toBe(sharedPbr);
    expect(sharedPbr).toBe(babylon.materials.material("m.material.json")); // the library's build, as every MeshRenderer draws it
    host.materials.setValue(mine, "roughness", 0.9);
    expect([minePbr.roughness, sharedPbr.roughness]).toEqual([0.9, 0.4]);
    const tex = host.textures.create({ kind: "2d", width: 2, height: 2, format: "rgba8unorm", usage: "color" });
    host.materials.setTexture(mine, "texture", tex);
    expect(minePbr.albedoTexture).toBe(host.textures.get(tex));
    host.materials.setTexture(mine, "texture", null);
    expect(minePbr.albedoTexture).toBeNull();
    host.materials.setTexture(mine, "sparkle", tex);
    expect(warnOnce).toHaveBeenCalledWith("materials.setTexture.sparkle", expect.stringContaining("isn't a texture slot"));
  });

  it("makes textures of each shape and format, fills them, adopts a backend's, and refuses a stale id", () => {
    const host = new BabylonRenderHost(coreHost());
    const flat = host.textures.create({ kind: "2d", width: 2, height: 2, format: "rgba8unorm", usage: "data", label: "mask" });
    // NullEngine makes no 3D, array or cube textures (it has no GL context): those shapes are left to the browser run.
    const volume = host.textures.create({ kind: "2d", width: 2, height: 2, format: "r8unorm", usage: "data" });
    expect(host.textures.get(flat)).toBeInstanceOf(RawTexture);
    expect(host.textures.get(flat)!.name).toBe("mask");
    const update = vi.spyOn(host.textures.get(flat) as RawTexture, "update");
    // Rows padded to 12 bytes are packed to the texture's 8.
    host.textures.upload(flat, { kind: "pixels", data: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 0, 0, 0, 0, 9, 10, 11, 12, 13, 14, 15, 16, 0, 0, 0, 0]), width: 2, height: 2, bytesPerRow: 12 });
    expect(Array.from(update.mock.calls[0]![0] as Uint8Array)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(() => host.textures.create({ kind: "2d", width: 1, height: 1, format: "astc-4x4-unorm", usage: "color" })).toThrow(/isn't one this backend makes/);

    const own = host.textures.get(volume)!;
    const adopted = host.textures.adopt(own);
    expect(host.textures.adopt(own)).toBe(adopted); // one texture, one id
    expect(host.textures.get(adopted)).toBe(own);
    host.textures.free(adopted);
    expect(host.textures.get(adopted)).toBeNull();
    expect(own.getInternalTexture()).not.toBeNull(); // forgetting an adopted texture leaves it to its owner

    const raw = host.textures.get(flat)!;
    host.textures.free(flat);
    expect(host.textures.get(flat)).toBeNull();
    expect(raw.getInternalTexture()).toBeNull(); // its own textures are disposed
    expect(() => host.textures.upload(flat, { kind: "pixels", data: new Uint8Array(16), width: 2, height: 2, bytesPerRow: 8 })).not.toThrow();
    expect(host.textures.create({ kind: "asset", path: "missing.png", usage: "color" })).toBeGreaterThan(0); // an asset's id at once, its texture once loaded
  });

  it("records declared passes, one per name, and says Babylon runs none", () => {
    const warnOnce = vi.fn();
    const host = new BabylonRenderHost({ ...coreHost(), warnOnce });
    const p = host.passes.declare(PASS);
    expect(p).toBeGreaterThan(0);
    expect(warnOnce).toHaveBeenCalledWith("passes.declare.bloomLite", expect.stringContaining("runs no shader-pack passes"));
    expect(() => host.passes.declare(PASS)).toThrow(/declared already/);
    expect(host.passes.declare({ ...PASS, name: "other" })).not.toBe(p);
    expect(() => host.passes.setEnabled(p, false)).not.toThrow();
    expect(() => host.passes.setEnabled(99 as PassId, true)).not.toThrow(); // stale: ignored
  });

  it("answers probe lookups with texture handles, the same probe always the same id, in one reused record", () => {
    const babylon = coreHost();
    const host0 = new BabylonRenderHost(babylon);
    const cubeA = host0.textures.get(host0.textures.create({ kind: "2d", width: 4, height: 4, format: "rgba8unorm", usage: "color" }))!;
    const cubeB = host0.textures.get(host0.textures.create({ kind: "2d", width: 4, height: 4, format: "rgba8unorm", usage: "color" }))!;
    const reflected = vi.fn();
    const host = new BabylonRenderHost({
      ...babylon,
      probes: { any: true, version: 3, lookup: (x) => (x > 0 ? { texture: cubeA, intensity: 0.5, blend: { texture: cubeB, intensity: 1, weight: 0.25, box: null } } : null), reflected },
    });
    expect([host.probes.any, host.probes.version]).toEqual([true, 3]);
    expect(host.probes.lookup(-1, 0, 0)).toBeNull();
    const hit = host.probes.lookup(1, 0, 0)!;
    expect(host.textures.get(hit.texture)).toBe(cubeA);
    expect(host.textures.get(hit.blend!.texture)).toBe(cubeB);
    expect([hit.intensity, hit.blend!.weight]).toEqual([0.5, 0.25]);
    const id = hit.texture;
    expect(host.probes.lookup(2, 0, 0)).toBe(hit); // reused
    expect(hit.texture).toBe(id);
    host.probes.reflected(4);
    expect(reflected).toHaveBeenCalledWith(4);
  });

  it("contributes a sky environment and a sun's cloud shadow by texture handle", () => {
    const seen: LightingContribution[] = [];
    const host = new BabylonRenderHost({ ...coreHost(), lighting: { contribute: (c) => void seen.push({ ...c, sun: c.sun ? { ...c.sun } : c.sun }) } });
    const env = host.textures.create({ kind: "2d", width: 4, height: 4, format: "rgba16float", usage: "color" });
    const clouds = host.textures.create({ kind: "2d", width: 4, height: 4, format: "r8unorm", usage: "data" });
    host.lighting.contribute({ skyEnvironment: env, sun: { direction: [0, 1, 0], color: [1, 1, 1], intensity: 2, cloudShadow: clouds } });
    expect(seen[0]!.skyEnvironment).toBe(host.textures.get(env));
    expect(seen[0]!.sun!.cloudShadow!.texture).toBe(host.textures.get(clouds));
    host.textures.free(env);
    host.lighting.contribute({ skyEnvironment: env, sun: { direction: [0, 1, 0], color: [1, 1, 1], intensity: 2, cloudShadow: null } });
    expect(seen[1]!.skyEnvironment).toBeNull(); // a stale handle names no texture
    expect(seen[1]!.sun!.cloudShadow).toBeNull();
    host.lighting.contribute({ sun: { direction: [0, 1, 0], color: [1, 1, 1], intensity: 2 } });
    expect(seen[2]!.sun!.cloudShadow).toBeUndefined(); // left out: another contribution's stands
  });

  it("draws screen and preview layers of texture handles as the frame graph's Babylon layers", () => {
    const babylon = coreHost();
    let screen: BabylonScreenLayersHook | null = null, preview: BabylonScreenLayersHook | null = null;
    const host = new BabylonRenderHost({ ...babylon, setScreenLayer: (draw) => void (screen = draw), setPreviewLayer: (draw) => void (preview = draw) });
    const a = host.textures.create({ kind: "2d", width: 4, height: 4, format: "rgba8unorm", usage: "color" });
    const b = host.textures.create({ kind: "2d", width: 4, height: 4, format: "rgba8unorm", usage: "color" });
    const gone = host.textures.create({ kind: "2d", width: 4, height: 4, format: "rgba8unorm", usage: "color" });
    host.textures.free(gone);
    host.setScreenLayer(() => [
      { texture: a, viewport: { x: 0.25, y: 0.1, width: 0.5, height: 0.2 } },
      { texture: gone as TextureId, viewport: null },
      { texture: b, viewport: null },
    ]);
    const first = screen!();
    expect(first).toHaveLength(2); // the stale texture is skipped
    expect(first[0]!.layer.texture).toBe(host.textures.get(a));
    expect(first[1]!.layer.texture).toBe(host.textures.get(b));
    expect(first[0]!.layer.layerMask).toBe(0); // drawn by the UI pass only
    const v = first[0]!.viewport!;
    expect([v.x, v.y, v.width, v.height]).toEqual([0.25, expect.closeTo(0.7), 0.5, 0.2]); // from the bottom
    expect(first[1]!.viewport).toBeNull();
    const layerA: Layer = first[0]!.layer;
    expect(screen!()[0]!.layer).toBe(layerA); // one layer per texture, frame after frame
    host.setPreviewLayer(() => [{ texture: b, viewport: null }]);
    expect(preview!()[0]!.layer.texture).toBe(host.textures.get(b));
    host.setScreenLayer(null);
    expect(screen).toBeNull();
  });

  it("frees what its services made when disposed, leaving adopted textures to their owners", async () => {
    const host = new BabylonRenderHost(coreHost());
    renderer!.sync(world);
    const quad = host.meshes.create(QUAD);
    const d = host.drawables.create({ mesh: quad, materials: [host.materials.resolve({ path: "m.material.json" })], flags: VISIBLE, owner: 1 }) as DrawableId;
    const mesh = host.drawables.mesh(d)!;
    const raw = host.textures.get(host.textures.create({ kind: "2d", width: 2, height: 2, format: "rgba8unorm", usage: "color" }))!;
    const theirs = new RawTexture(null, 2, 2, 5, renderer!.scene);
    host.textures.adopt(theirs as BaseTexture);
    host.dispose();
    expect(mesh.isDisposed()).toBe(true);
    expect(raw.getInternalTexture()).toBeNull();
    expect(theirs.getInternalTexture()).not.toBeNull();
    theirs.dispose();
  });
});
