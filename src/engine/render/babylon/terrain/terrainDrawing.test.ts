// ADR 0689 §2: one terrain's Babylon objects on the NullEngine: a mesh per stitch mask in use, its patches as thin
// instances, shadow casting, and disposal. (Shaders don't compile here: the material's code is checked in a browser.)
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { patchIndices, patchPositions } from "../../../../plugins/terrain/runtime/patchIndices";
import { heightfieldCasterOf } from "../heightfieldCasters";
import { thinInstancesVersion } from "../localShadows";
import { thinVersion } from "../steadyDraws";
import { BabylonTerrainDrawing } from "./terrainDrawing";
import { meshesInto } from "../featureIds.testSupport";

const geometry = { positions: patchPositions(), indices: (mask: number) => patchIndices(mask) };
const patches = (list: [level: number, ix: number, iz: number, stitch: number, low?: number, high?: number][]) => ({
  count: list.length,
  level: list.map((p) => p[0]),
  ix: list.map((p) => p[1]),
  iz: list.map((p) => p[2]),
  stitch: list.map((p) => p[3]),
  low: list.map((p) => p[4] ?? 0),
  high: list.map((p) => p[5] ?? 1),
});

describe("BabylonTerrainDrawing (ADR 0689 §2)", () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  const drawing = () => {
    const d = new BabylonTerrainDrawing(scene, "t", geometry, () => Promise.resolve(null));
    d.setShape(64, 64, 30, 0, 30);
    d.setHeights(65, new Uint16Array(65 * 65));
    d.setSplat(65, [new Uint8Array(65 * 65 * 4)]);
    d.setLayers([{ albedo: "", normal: "", mask: "", tiling: 8, tint: [0.5, 0.5, 0.5] }], 45);
    return d;
  };

  it("draws each stitch mask's patches as thin instances spread over the terrain", () => {
    const d = drawing();
    expect(d.loaded()).toBe(true);
    d.setCastShadows(true);
    // Four quarter patches over a 2-cell grid, two of them stitched on their −x side (mask 1).
    d.setPatches(patches([[1, 0, 0, 0], [1, 1, 0, 1], [1, 0, 1, 0], [1, 1, 1, 1]]), 2, () => 2);
    const casters: AbstractMesh[] = [];
    d.casters(meshesInto(casters));
    expect(casters.length).toBe(2);
    const byMask = new Map(casters.map((m) => [m.name, m as Mesh]));
    const plain = byMask.get("terrain:t:0")!, stitched = byMask.get("terrain:t:1")!;
    expect(plain.thinInstanceCount).toBe(2);
    expect(stitched.thinInstanceCount).toBe(2);
    expect(plain.getTotalIndices()).toBe(patchIndices(0).length);
    expect(stitched.getTotalIndices()).toBe(patchIndices(1).length);
    // The second plain patch: 32 m across, at z = 32, its skirts 2 m deep.
    const m = plain.thinInstanceGetWorldMatrices()[1]!.m;
    expect([m[0], m[5], m[10], m[12], m[14]]).toEqual([32, 2, 32, 0, 32]);
  });

  it("leaves a mesh whose patches are last call's alone, and tells its draws and its shadows when they change (ADR 0821, gap 25)", () => {
    const d = drawing();
    d.setCastShadows(true);
    scene.needsPreviousWorldMatrices = true; // a pass draws motion: a rewrite of a mesh's instances is then a new draw
    const list: [number, number, number, number][] = [[1, 0, 0, 0], [1, 1, 0, 1], [1, 0, 1, 0], [1, 1, 1, 1]];
    d.setPatches(patches(list), 2, () => 2);
    const casters: AbstractMesh[] = [];
    d.casters(meshesInto(casters));
    const byMask = new Map(casters.map((m) => [m.name, m as Mesh]));
    const plain = byMask.get("terrain:t:0")!, stitched = byMask.get("terrain:t:1")!;
    const versions = () => [thinVersion(plain), thinInstancesVersion(plain), thinVersion(stitched), thinInstancesVersion(stitched)];
    const first = versions();
    // The same selection, frame after frame (the eye is still): nothing is uploaded, no draw or shadow map hears of a change.
    for (let i = 0; i < 3; i++) d.setPatches(patches(list), 2, () => 2);
    expect(versions()).toEqual(first);
    // One stitched patch moves: its mesh alone changes.
    d.setPatches(patches([[1, 0, 0, 0], [1, 0, 1, 1], [1, 0, 1, 0], [1, 1, 1, 1]]), 2, () => 2);
    const moved = versions();
    expect([moved[0], moved[1]]).toEqual([first[0], first[1]]);
    expect(moved[2]).toBeGreaterThan(first[2]!);
    expect(moved[3]).toBeGreaterThan(first[3]!);
    expect(stitched.thinInstanceGetWorldMatrices()[0]!.m[12]).toBe(0);
    // Deeper skirts are another matrix; one patch fewer is another count, though the patches left are as they were.
    d.setPatches(patches([[1, 0, 0, 0], [1, 0, 1, 1], [1, 0, 1, 0], [1, 1, 1, 1]]), 2, () => 3);
    const deeper = versions();
    expect(deeper[1]).toBeGreaterThan(moved[1]!);
    expect(deeper[3]).toBeGreaterThan(moved[3]!);
    d.setPatches(patches([[1, 0, 0, 0], [1, 0, 1, 1], [1, 0, 1, 0]]), 2, () => 3);
    const fewer = versions();
    expect(stitched.thinInstanceCount).toBe(1);
    expect(fewer[1]).toBe(deeper[1]);
    expect(fewer[3]).toBeGreaterThan(deeper[3]!);
    expect(fewer[2]).toBeGreaterThan(deeper[2]!);
  });

  it("says how its patches are lifted, with each one's height range, for shadows drawn outside its shader (ADR 0823)", () => {
    const d = drawing();
    d.setCastShadows(true);
    // Two plain quarter patches: one over heights 0.1 to 0.5 of the 30 m range, the other over 0.2 to 1.
    d.setPatches(patches([[1, 0, 0, 0, 0.1, 0.5], [1, 1, 0, 1], [1, 0, 1, 0, 0.2, 1]]), 2, () => 2);
    const casters: AbstractMesh[] = [];
    d.casters(meshesInto(casters));
    const plain = casters.find((m) => m.name === "terrain:t:0")!, stitched = casters.find((m) => m.name === "terrain:t:1")!;
    const field = heightfieldCasterOf(plain)!;
    expect(field.heights).not.toBeNull();
    expect(Array.from(field.size)).toEqual([64, 64, 30, 65]);
    const range = new Float32Array(2);
    field.range(0, range);
    expect(Array.from(range)).toEqual([3, 15]);
    field.range(1, range);
    expect(Array.from(range)).toEqual([6, 30]);
    heightfieldCasterOf(stitched)!.range(0, range);
    expect(Array.from(range)).toEqual([0, 30]);
    // New heights, or another shape, are another surface.
    const before = field.version;
    d.setHeights(65, new Uint16Array(65 * 65).fill(9));
    expect(field.version).toBeGreaterThan(before);
    const shaped = field.version;
    d.setShape(64, 64, 40, 0, 40);
    expect(field.version).toBeGreaterThan(shaped);
    expect(field.size[2]).toBe(40);
  });

  it("hides with the Terrain and stops casting, then lets go of everything", () => {
    // A first drawing makes the renderer's shared textures (the PBR lookup table); the second must leave only those.
    drawing().dispose();
    const shared = scene.textures.length;
    const d = drawing();
    d.setCastShadows(true);
    d.setPatches(patches([[0, 0, 0, 0]]), 1, () => 1);
    d.setVisible(false);
    const out: AbstractMesh[] = [];
    d.casters(meshesInto(out));
    expect(out).toEqual([]);
    d.setVisible(true);
    d.setCastShadows(false);
    d.casters(meshesInto(out));
    expect(out).toEqual([]);
    expect(scene.meshes.length).toBeGreaterThan(0);
    d.dispose();
    expect(scene.meshes.length).toBe(0);
    expect(scene.textures.length).toBe(shared);
    expect(scene.materials.length).toBe(0);
  });
});
