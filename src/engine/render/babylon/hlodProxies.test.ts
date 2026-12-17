// ADR 0786 §2.3–§2.4 (T22): decoded HLOD proxies become scene meshes at their origin in render space (moved on a
// rebase), crossfaded by the selection's opacity through the dithered fade, hidden at 0, listed as shadow casters while
// drawn; a merged proxy draws its material asset, an approximate one its baked atlases (the object-space normal atlas
// not bound as a normal map). On Babylon's NullEngine.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodePng } from "../../core/png";
import { World } from "../../core/World";
import { writeHlodProxyEntry } from "../../models/hlod/proxyFile";
import type { HlodProxy } from "../../models/hlod/types";
import { cellKey, cellKeyText } from "../../scene/partition/grid";
import type { PartitionHlodInput, PartitionHlodSetup } from "../../scene/partition/ports";
import { HlodProxyView } from "../hlod/proxies";
import { renderSpace } from "../renderOrigin";
import { BabylonHlodProxies } from "./hlodProxies";
import { fadesIn, LOD_FADE_ATTRIBUTE } from "./lodFade";

const streams = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), uvs: new Float32Array([0, 0, 1, 0, 0, 1]), uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] };
const proxy = (cell: string, layer: string, origin: [number, number, number], material: string): HlodProxy => ({ cell, layer, origin, meshes: [{ material, streams, indices: new Uint32Array([0, 1, 2]) }], sourceTriangles: 1, triangles: 1, bounds: [0, 0, 0, 1, 1, 0] });

describe("HLOD proxies on Babylon (ADR 0786 §2.4, T22)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let world: World;
  let draws: BabylonHlodProxies;
  let asset: PBRMaterial;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    world = new World();
    asset = new PBRMaterial("materials/brick.material.json", scene);
    draws = new BabylonHlodProxies(scene, { material: (p) => (p === "materials/brick.material.json" ? asset : null) });
  });
  afterEach(() => {
    draws.dispose();
    scene.dispose();
    engine.dispose();
  });

  it("draws decoded proxies at their origin in render space, crossfaded, as casters, with their materials", async () => {
    const png = await encodePng({ width: 1, height: 1, channels: 4, depth: 8, data: new Uint8Array([200, 100, 50, 255]) });
    const bytes: (Uint8Array | null)[] = [
      writeHlodProxyEntry(proxy("0,0,0", "near", [0, 0, 0], "materials/brick.material.json"), null),
      writeHlodProxyEntry(proxy("1,0,0", "far", [4096, 10, -8192], "hlod"), { pngs: { albedo: png, normal: png, orm: png, emissive: png }, emissiveScale: 4 }),
    ];
    const cells = [{ key: cellKeyText(cellKey(0, 0, 0, 0), true) }];
    const setup: PartitionHlodSetup = { settings: { cellSize: 128 } as PartitionHlodSetup["settings"], cells, hlodCells: [{ layer: 0, key: "0,0,0", bounds: [0, 0, 0, 0, 0, 0], offset: 0, length: 0 }, { layer: 1, key: "1,5,5", bounds: [0, 0, 0, 0, 0, 0], offset: 0, length: 0 }], layers: [{ cells: 1 }, { cells: 1 }] };
    const view = new HlodProxyView(world, setup);
    let shown = false;
    const input: PartitionHlodInput = { cellShown: () => shown, proxyReady: (h) => !!bytes[h], proxyBytes: (h) => bytes[h] ?? null };
    renderSpace(world).moveTo(4096, 0, -8192);
    view.select(input, 4);
    draws.sync(world);
    const meshes = scene.meshes.filter((m) => m.name.startsWith("hlod:")) as Mesh[];
    expect(meshes.map((m) => m.name)).toEqual(["hlod:0,0,0:0:0", "hlod:1,0,0:1:0"]);
    const [near, far] = meshes as [Mesh, Mesh];
    // Placed at origin − O.
    expect([near.position.x, near.position.y, near.position.z]).toEqual([-4096, 0, 8192]);
    expect([far.position.x, far.position.y, far.position.z]).toEqual([0, 10, 0]);
    // A quarter faded in (4 frames): drawn, dithered to a quarter of its pixels; a caster.
    expect(near.isEnabled()).toBe(true);
    expect(fadesIn(near)).toBe(true);
    const fade = () => (near as unknown as { _thinInstanceDataStorage: unknown; _userThinInstanceBuffersStorage: { data: Record<string, Float32Array> } })._userThinInstanceBuffersStorage.data[LOD_FADE_ATTRIBUTE]![0];
    expect(fade()).toBeCloseTo(-0.25, 5);
    for (let i = 0; i < 4; i++) {
      view.select(input, 4);
      draws.sync(world);
    }
    expect(fade()).toBe(0); // whole
    const casters: AbstractMesh[] = [];
    draws.castersInto(casters);
    expect(casters).toEqual([near, far]);
    // Materials: the merged proxy's asset; the approximate one's baked atlases, no normal map, emissive scaled.
    expect(near.material).toBe(asset);
    const baked = far.material as PBRMaterial;
    expect(baked.name).toBe("hlod/far/0_0");
    expect(baked.albedoTexture).toBeTruthy();
    expect(baked.albedoTexture!.gammaSpace).toBe(true);
    expect(baked.metallicTexture!.gammaSpace).toBe(false);
    expect([baked.useAmbientOcclusionFromMetallicTextureRed, baked.useRoughnessFromMetallicTextureGreen, baked.useMetallnessFromMetallicTextureBlue]).toEqual([true, true, true]);
    expect(baked.bumpTexture).toBeFalsy();
    expect(baked.emissiveTexture).toBeTruthy();
    expect(baked.emissiveColor.r).toBe(4);
    // A rebase moves them.
    renderSpace(world).moveTo(0, 0, 0);
    draws.sync(world);
    expect([far.position.x, far.position.y, far.position.z]).toEqual([4096, 10, -8192]);
    // The cell under the near proxy shows: it fades out and is hidden, no longer a caster.
    shown = true;
    for (let i = 0; i < 5; i++) {
      view.select(input, 4);
      draws.sync(world);
    }
    expect(near.isEnabled()).toBe(false);
    casters.length = 0;
    draws.castersInto(casters);
    expect(casters).toEqual([far]);
    // Unloaded: its meshes and its own material go.
    bytes[1] = null;
    view.select(input, 4);
    draws.sync(world);
    expect(far.isDisposed()).toBe(true);
    expect(scene.materials).not.toContain(baked);
    expect(scene.textures).not.toContain(baked.albedoTexture);
    expect(draws.count).toBe(1);
  });
});
