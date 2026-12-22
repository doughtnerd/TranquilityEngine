// ADR 0103, 0136: tilemap chunks drawn through the Babylon quad batches, on NullEngine with a fake texture loader.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import { World } from "../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../index";
import { Tilemap } from "../../plugins/tilemaps/runtime/Tilemap";
import { BabylonQuadBatches } from "../render/babylon/quadBatches";
import { BabylonMaterials2D } from "../render/babylon/materials2D";
import { TilemapRenderer } from "../../plugins/tilemaps/runtime/tilemapRenderer";
import { newLayer } from "../../plugins/tilemaps/runtime/format";

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  Assets.clearSources();
});

describe("Babylon quad batches drawing tilemaps (ADR 0103, 0136)", () => {
  it("builds one mesh per chunk and texture, rebuilds only changed chunks, and follows layer settings", async () => {
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "t.png": "data:image/png;base64,",
        "t.png.meta.json": { format: "myco.import@1", sprites: [{ name: "a", rect: [0, 0, 16, 16], pivot: [0, 0] }] },
        "ts.tileset.json": { format: "myco.tileset@1", tileSize: [16, 16], tiles: [{ id: 1, sprite: "asset:t.png#a" }] },
      }),
    );
    const engine = await Engine.create({ headless: true, project: { render: { sortingLayers: ["Back", "Default"] } } });
    engines.push(engine);
    await SceneManager.load("s.json");
    const scene = new Scene(new NullEngine());
    let loaded = false;
    const pending: (() => void)[] = [];
    const tex = { getBaseSize: () => ({ width: 64, height: 32 }), hasAlpha: false } as unknown as Texture;
    const quads = new BabylonQuadBatches({
      scene,
      materials2D: new BabylonMaterials2D({ scene, library: { texture: () => (loaded ? tex : null) } }),
      texture: (_path, onLoad) => (loaded ? tex : (pending.push(onLoad), null)),
      sortSettings: () => ({ sortingLayers: ["Back", "Default"] }),
      unknownLayer: () => {},
    });
    const tilemaps = new TilemapRenderer(quads);
    const node = GameObject.create("map");
    const map = node.addBehavior(Tilemap, { tileset: "ts.tileset.json", layers: [{ ...newLayer("G", "Back"), orderInLayer: 3 }] });
    map.fillRect(0, 0, 20, 2, 1); // two chunks
    const world = World.require();
    tilemaps.sync(world);
    expect([...scene.meshes]).toHaveLength(0); // texture still loading
    loaded = true;
    pending.forEach((f) => f());
    tilemaps.sync(world);
    const meshes = [...scene.meshes];
    expect(meshes).toHaveLength(2);
    expect(meshes.map((m) => m.getTotalVertices()).sort((a, b) => a - b)).toEqual([4 * 4 * 2, 16 * 4 * 2]);
    expect(meshes[0].alphaIndex).toBe(3);
    // Editing one chunk rebuilds only that chunk.
    map.setTile(18, 0, 0);
    tilemaps.sync(world);
    const after = [...scene.meshes];
    expect(after.filter((m) => meshes.includes(m))).toHaveLength(1);
    // Hiding the layer hides its meshes; removing the tilemap disposes them.
    map.layers = map.toLayerData().map((l) => ({ ...l, visible: false }));
    tilemaps.sync(world);
    expect([...scene.meshes].every((m) => !m.isEnabled())).toBe(true);
    const material = after[0].material!;
    expect(after.every((m) => m.material === material)).toBe(true); // one shared material per texture and tint
    tilemaps.release(map);
    expect(after.every((m) => m.isDisposed())).toBe(true);
    expect(scene.materials.includes(material)).toBe(false); // released with its last batch
    quads.dispose();
  });
});

describe("Babylon quad batches drawing triangles (ADR 0370, 0371: skinned sprites)", () => {
  it("builds a mesh of any triangles, then only moves its vertices while the indices stay the same", () => {
    const scene = new Scene(new NullEngine());
    const tex = { getBaseSize: () => ({ width: 8, height: 8 }), hasAlpha: false } as unknown as Texture;
    const quads = new BabylonQuadBatches({ scene, materials2D: new BabylonMaterials2D({ scene, library: { texture: () => tex } }), texture: () => tex, sortSettings: () => ({ sortingLayers: ["Default"] }), unknownLayer: () => {} });
    const batch = quads.createBatch("skinned");
    batch.setVisible(true);
    const indices = new Uint32Array([0, 1, 2]);
    const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
    batch.setTriangles("t.png", new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), uvs, indices);
    const mesh = quads.meshOf(batch)!;
    expect(mesh.getTotalVertices()).toBe(3);
    expect(mesh.getTotalIndices()).toBe(3);
    // Same indices: the same mesh, its positions moved.
    batch.setTriangles("t.png", new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]), uvs, indices);
    expect(quads.meshOf(batch)).toBe(mesh);
    expect(Array.from(mesh.getVerticesData("position")!)).toEqual([0, 0, 0, 2, 0, 0, 0, 2, 0]);
    // New indices (another mesh): rebuilt.
    batch.setTriangles("t.png", new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), new Float32Array(8), new Uint32Array([0, 1, 2, 0, 2, 3]));
    expect(quads.meshOf(batch)).not.toBe(mesh);
    expect(mesh.isDisposed()).toBe(true);
    expect(quads.meshOf(batch)!.getTotalIndices()).toBe(6);
    quads.dispose();
  });
});

describe("Babylon quad batches' vertex colours (ADR 0821 gap 22)", () => {
  it("keeps one colour array while the vertex count holds, linear with its alpha as given, and drops the colours when none are given", () => {
    const scene = new Scene(new NullEngine());
    const tex = { getBaseSize: () => ({ width: 8, height: 8 }), hasAlpha: false } as unknown as Texture;
    const quads = new BabylonQuadBatches({ scene, materials2D: new BabylonMaterials2D({ scene, library: { texture: () => tex } }), texture: () => tex, sortSettings: () => ({ sortingLayers: ["Default"] }), unknownLayer: () => {} });
    const batch = quads.createBatch("ribbon");
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const uvs = new Float32Array(6);
    const indices = new Uint32Array([0, 1, 2]);
    const colors = new Float32Array(12).fill(0.5);
    batch.setTriangles("t.png", positions, uvs, indices, colors);
    const mesh = quads.meshOf(batch)!;
    const held = mesh.getVerticesData("color")!;
    expect(held).not.toBe(colors); // its own array: the caller's is sRGB, and the caller's to write again
    expect(held[0]).toBeCloseTo(Math.pow(0.5, 2.2));
    expect(held[3]).toBe(0.5);
    for (const value of [0.25, 1]) {
      colors.fill(value);
      batch.setTriangles("t.png", positions, uvs, indices, colors);
      expect(quads.meshOf(batch)).toBe(mesh);
      expect(mesh.getVerticesData("color")).toBe(held);
      expect(held[0]).toBeCloseTo(Math.pow(value, 2.2));
      expect(held[11]).toBe(value);
    }
    batch.setTriangles("t.png", positions, uvs, indices);
    expect(mesh.isVerticesDataPresent("color")).toBe(false);
    batch.setTriangles("t.png", positions, uvs, indices, colors);
    expect(mesh.getVerticesData("color")![3]).toBe(1);
    quads.dispose();
  });
});

describe("Babylon quad batches updated in place (ADR 0437: animated tiles)", () => {
  it("takes setQuads with the same texture, vertex count and indices array as a vertex update, not a new mesh", () => {
    const scene = new Scene(new NullEngine());
    const tex = { getBaseSize: () => ({ width: 8, height: 8 }), hasAlpha: false } as unknown as Texture;
    const quads = new BabylonQuadBatches({ scene, materials2D: new BabylonMaterials2D({ scene, library: { texture: () => tex } }), texture: () => tex, sortSettings: () => ({ sortingLayers: ["Default"] }), unknownLayer: () => {} });
    const batch = quads.createBatch("tiles");
    batch.setVisible(true);
    batch.setOrder("Default", 4);
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
    const uvs = new Float32Array([0, 0, 0.5, 0, 0.5, 1, 0, 1]);
    const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
    batch.setQuads("t.png", positions, uvs, indices);
    // The first repeat may make the buffers updatable; from then on the same mesh is updated.
    uvs.set([0.5, 0, 1, 0, 1, 1, 0.5, 1]);
    batch.setQuads("t.png", positions, uvs, indices);
    const mesh = quads.meshOf(batch)!;
    expect(Array.from(mesh.getVerticesData("uv")!)).toEqual([0.5, 0, 1, 0, 1, 1, 0.5, 1]);
    uvs.set([0, 0, 0.5, 0, 0.5, 1, 0, 1]);
    batch.setQuads("t.png", positions, uvs, indices);
    expect(quads.meshOf(batch)).toBe(mesh);
    expect(mesh.isDisposed()).toBe(false);
    expect(Array.from(mesh.getVerticesData("uv")!)).toEqual([0, 0, 0.5, 0, 0.5, 1, 0, 1]);
    expect(mesh.alphaIndex).toBe(4);
    expect(mesh.isEnabled()).toBe(true);
    // Another indices array (new geometry): a new mesh.
    batch.setQuads("t.png", positions, uvs, new Uint32Array([0, 1, 2, 0, 2, 3]));
    expect(quads.meshOf(batch)).not.toBe(mesh);
    expect(mesh.isDisposed()).toBe(true);
    quads.dispose();
  });
});

describe("Babylon quad batches per camera (ADR 0444: tile parallax follows each camera)", () => {
  it("calls camera listeners before each camera draws, with its world position, and holds their matrices for that camera only", () => {
    const scene = new Scene(new NullEngine());
    // Never ready: the mesh is skipped at draw time (NullEngine draws nothing anyway); its matrix is what's checked.
    const tex = { getBaseSize: () => ({ width: 8, height: 8 }), hasAlpha: false, isReady: () => false, isReadyOrNotBlocking: () => false } as unknown as Texture;
    const quads = new BabylonQuadBatches({ scene, materials2D: new BabylonMaterials2D({ scene, library: { texture: () => tex } }), texture: () => tex, sortSettings: () => ({ sortingLayers: ["Default"] }), unknownLayer: () => {} });
    const batch = quads.createBatch("parallax");
    batch.setVisible(true);
    batch.setQuads("t.png", new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), new Float32Array(8), new Uint32Array([0, 1, 2, 0, 2, 3]));
    batch.setMatrix(Matrix.Translation(2, 0, 0).m);
    const mesh = quads.meshOf(batch)!;
    const left = new TargetCamera("left", new Vector3(-6, 3, -10), scene);
    const right = new TargetCamera("right", new Vector3(8, -1, -10), scene);
    scene.activeCameras = [left, right];
    const seen: (readonly [number, number, number])[] = [];
    const stop = quads.onCameraRender((camera) => {
      seen.push(camera);
      batch.setMatrix(Matrix.Translation(2 + camera[0] / 2, 0, 0).m); // half-speed parallax
    });
    const drawnAt: number[] = [];
    scene.onAfterRenderCameraObservable.add(() => drawnAt.push(mesh.getWorldMatrix().m[12]));
    scene.render();
    expect(seen).toEqual([[-6, 3, -10], [8, -1, -10]]);
    expect(drawnAt).toEqual([2 - 3, 2 + 4]);
    expect(mesh.getWorldMatrix().m[12]).toBe(2); // after the frame: its own matrix again
    // A matrix set outside a listener is the batch's own, and holds through the frame.
    stop();
    batch.setMatrix(Matrix.Translation(5, 0, 0).m);
    drawnAt.length = 0;
    scene.render();
    expect(seen).toHaveLength(2);
    expect(drawnAt).toEqual([5, 5]);
    expect(mesh.getWorldMatrix().m[12]).toBe(5);
    quads.dispose();
  });
});

describe("Babylon quad batch tints read as hex colours (ADR 0461)", () => {
  it("reads #rrggbbaa as the colour with its alpha times the opacity, not white", () => {
    const scene = new Scene(new NullEngine());
    const tex = { getBaseSize: () => ({ width: 8, height: 8 }), hasAlpha: false } as unknown as Texture;
    const quads = new BabylonQuadBatches({ scene, materials2D: new BabylonMaterials2D({ scene, library: { texture: () => tex } }), texture: () => tex, sortSettings: () => ({ sortingLayers: ["Default"] }), unknownLayer: () => {} });
    const batch = quads.createBatch("tiles");
    batch.setVisible(true);
    batch.setQuads("t.png", new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), new Float32Array(8), new Uint32Array([0, 1, 2, 0, 2, 3]));
    batch.setTint("#ff000080", 0.5);
    const m = quads.meshOf(batch)!.material as PBRMaterial;
    expect([m.albedoColor.r, m.albedoColor.g, m.albedoColor.b]).toEqual([1, 0, 0]);
    expect(m.alpha).toBeCloseTo(0.5 * (128 / 255), 6);
    batch.setTint("#0f0", 1); // the short form too
    const short = quads.meshOf(batch)!.material as PBRMaterial;
    expect([short.albedoColor.r, short.albedoColor.g, short.albedoColor.b]).toEqual([0, 1, 0]);
    quads.dispose();
  });
});
