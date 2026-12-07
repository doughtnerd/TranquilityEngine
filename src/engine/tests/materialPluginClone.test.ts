// A material carrying the engine's per-material plugins can be cloned (a reflection probe's material copy clones the
// asset's material): Babylon re-creates each plugin by its registered class name, and one it can't find throws.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import { pbr } from "../render/babylon/enginePbr";
import { addLodFade } from "../render/babylon/lodFade";
import { addLightmap } from "../render/babylon/lightmapPlugin";
import { MycoRibbonPlugin } from "../render/babylon/ribbonPlugin";

const engines: NullEngine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
});

describe("cloning materials with engine plugins", () => {
  it("keeps the LOD fade, lightmap and ribbon plugins on the copy", () => {
    const engine = new NullEngine();
    engines.push(engine);
    const scene = new Scene(engine);
    const m = pbr("asset", scene);
    addLodFade(m);
    addLightmap(m);
    new MycoRibbonPlugin(m);
    const clone = m.clone("probe copy");
    for (const [name, className] of [["MycoLodFade", "MycoLodFadePlugin"], ["MycoLightmap", "MycoLightmapPlugin"], ["MycoRibbon", "MycoRibbonPlugin"]]) {
      expect(clone.pluginManager?.getPlugin(name)?.getClassName(), name).toBe(className);
    }
  });
});
