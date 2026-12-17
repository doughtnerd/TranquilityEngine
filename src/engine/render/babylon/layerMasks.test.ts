// W2-A (CPU pass 3's open list, item 3): the renderer's sweep of new meshes onto the Default layer (ADR 0696) looks only
// at the meshes added since the last sweep. Before, each frame asked a set about every mesh of the scene. The scene's own
// mesh list is watched through a proxy (Babylon's public `scene.meshes`), counting the entries a sweep reads.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DefaultLayerSweep } from "./layerMasks";

describe("DefaultLayerSweep (ADR 0696)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let sweep: DefaultLayerSweep;
  let reads = 0;

  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    scene.meshes = new Proxy(scene.meshes, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    sweep = new DefaultLayerSweep(scene);
  });
  afterEach(() => {
    sweep.dispose();
    scene.dispose();
    engine.dispose();
  });

  const counted = (): number => {
    reads = 0;
    sweep.sweep();
    return reads;
  };
  const make = (count: number, prefix: string): Mesh[] => Array.from({ length: count }, (_, i) => new Mesh(`${prefix}${i}`, scene));

  it("puts new meshes on Default once, keeping a mask of their own", () => {
    const loose = new Mesh("loose", scene);
    const kept = new Mesh("kept", scene);
    kept.layerMask = 1 << 5;
    sweep.sweep();
    expect([loose.layerMask, kept.layerMask]).toEqual([1, 1 << 5]);
    loose.layerMask = 0x0fffffff; // looked at once, when new: a later mask is its owner's
    sweep.sweep();
    expect(loose.layerMask).toBe(0x0fffffff);
  });

  it("looks at no mesh in a steady frame, and only at the new ones after some are added", () => {
    make(200, "m");
    expect(counted()).toBe(200);
    expect(counted()).toBe(0);
    expect(counted()).toBe(0);
    const added = make(3, "n");
    expect(counted()).toBe(3);
    expect(added.map((m) => m.layerMask)).toEqual([1, 1, 1]);
    expect(counted()).toBe(0);
  });

  it("after removals, still finds the meshes added since, and looks at few", () => {
    const old = make(50, "m");
    sweep.sweep();
    const fresh = make(4, "f"); // not swept yet when meshes before them leave the list
    scene.removeMesh(old[3]!);
    old[10]!.dispose();
    scene.removeMesh(fresh[1]!);
    expect(counted()).toBe(3);
    expect([fresh[0], fresh[2], fresh[3]].map((m) => m!.layerMask)).toEqual([1, 1, 1]);
    expect(counted()).toBe(0);
    // A mesh put back is at the end: looked at again, its mask kept.
    const back: AbstractMesh = old[3]!;
    back.layerMask = 1 << 7;
    scene.addMesh(back);
    sweep.sweep();
    expect(back.layerMask).toBe(1 << 7);
    expect(counted()).toBe(0);
    const later = make(2, "l");
    expect(counted()).toBeLessThanOrEqual(3);
    expect(later.map((m) => m.layerMask)).toEqual([1, 1]);
  });
});
