// Material copies keep the engine's plugins (`cloneMaterial`): those Babylon re-creates by class name (parallax), those
// that put their own twin on a copy (`copyOnto`), and a copy of a material with a plugin that does neither is still made.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cloneMaterial } from "./materialClone";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { parallaxPlugin, setParallax } from "./parallax";

/** A plugin whose constructor takes more than its material and whose class Babylon doesn't know. */
class Tinted extends MycoMaterialPlugin {
  constructor(
    material: Material,
    readonly tint: number[],
    private readonly twin: boolean,
  ) {
    super(material, "Tinted", 300, { TINTED: true });
    this.register();
  }
  override getClassName(): string {
    return "TintedPlugin";
  }
  override copyOnto(material: Material): void {
    if (this.twin) new Tinted(material, this.tint, true);
  }
}

const tinted = (m: Material): Tinted | null => m.pluginManager?.getPlugin<Tinted>("Tinted") ?? null;

describe("cloneMaterial keeps the engine's plugins", () => {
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

  it("carries a registered plugin with its settings and a plugin's own twin, sharing its values", () => {
    const base = new PBRMaterial("base", scene);
    setParallax(base, "offset", 0.02);
    const tint = [1, 0.5, 0.25];
    new Tinted(base, tint, true);
    const copy = cloneMaterial(base, "copy")!;
    expect(parallaxPlugin(copy.material)?.mode).toBe("offset");
    expect(tinted(copy.material)?.tint).toBe(tint);
    // The base's plugins are as they were: Babylon still serializes them.
    expect(base.pluginManager!._plugins.every((p) => !p.doNotSerialize)).toBe(true);
    copy.dispose();
  });

  it("still copies a material with a plugin Babylon can't re-create and that makes no twin, without it", () => {
    const base = new PBRMaterial("base", scene);
    new Tinted(base, [1, 1, 1], false);
    expect(() => base.clone("babylon")).toThrow(); // what a copy did before: Babylon looks the class up on `BABYLON`
    const copy = cloneMaterial(base, "copy")!;
    expect(copy.material).toBeInstanceOf(PBRMaterial);
    expect(tinted(copy.material)).toBeNull();
    expect(tinted(base)!.doNotSerialize).toBe(false);
    copy.dispose();
  });
});
