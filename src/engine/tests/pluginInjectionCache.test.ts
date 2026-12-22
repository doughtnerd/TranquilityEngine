// ADR 0821 (gap 6): our patch to Babylon's material plugin manager (patches/@babylonjs+core+9.32.0.patch) asks each
// plugin for its code once a stage instead of once an injection point, and remembers a stage with its plugins' code
// injected by its inputs: with the engine's plugins this was most of the time of making a lit material's shader, redone
// for every variant. Driven through Babylon's own plugin interface and the shader text a material compiles.
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Scene } from "@babylonjs/core/scene.js";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nullEngine, shaderText } from "./pbrShaderSource";

/** A plugin that fills two fragment points and one vertex point with `text`, and counts how often it is asked. */
class MarkPlugin extends MaterialPluginBase {
  asked = 0;
  constructor(material: PBRMaterial, private readonly text: string, private readonly variant: string) {
    super(material, "MycoTestMark", 300, { [`MYCO_TEST_MARK_${variant}`]: false });
    this._enable(true);
  }
  override getClassName(): string {
    return "MycoTestMarkPlugin";
  }
  override isCompatible(): boolean {
    return true;
  }
  override prepareDefines(defines: MaterialDefines): void {
    (defines as unknown as Record<string, boolean>)[`MYCO_TEST_MARK_${this.variant}`] = true;
  }
  override getCustomCode(shaderType: string): { [point: string]: string } {
    this.asked++;
    return shaderType === "vertex"
      ? { CUSTOM_VERTEX_MAIN_END: `// ${this.text} vertex end` }
      : { CUSTOM_FRAGMENT_MAIN_BEGIN: `// ${this.text} fragment begin`, CUSTOM_FRAGMENT_MAIN_END: `// ${this.text} fragment end` };
  }
}

describe("a material's plugin code in its shader (ADR 0821)", () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = nullEngine("wgsl");
    scene = new Scene(engine);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  it("asks a plugin for its code once a stage, however many points it fills", async () => {
    const material = new PBRMaterial("one", scene);
    const plugin = new MarkPlugin(material, "one", "A");
    plugin.asked = 0;
    const text = await shaderText(material);
    expect(text.fragment).toContain("// one fragment begin");
    expect(text.fragment).toContain("// one fragment end");
    expect(text.vertex).toContain("// one vertex end");
    expect(plugin.asked).toBe(2); // the vertex stage and the fragment stage
  });

  it("gives each material its own plugin's code, and a material's next variant the same code", async () => {
    const first = new PBRMaterial("first", scene);
    new MarkPlugin(first, "first", "A");
    const second = new PBRMaterial("second", scene);
    new MarkPlugin(second, "second", "B");
    const a = await shaderText(first);
    const b = await shaderText(second);
    expect(a.fragment).toContain("// first fragment end");
    expect(a.fragment).not.toContain("// second");
    expect(b.fragment).toContain("// second fragment begin");
    expect(b.vertex).toContain("// second vertex end");
    expect(b.fragment).not.toContain("// first");

    // Another variant of the first material (other defines, the same code): its plugin's code again, from what was remembered.
    first.unlit = true;
    const unlit = await shaderText(first);
    expect(unlit.defines).not.toBe(a.defines);
    expect(unlit.fragment).toContain("// first fragment begin");
    expect(unlit.fragment).toContain("// first fragment end");
    expect(unlit.fragment).not.toContain("// second");
    expect(unlit.vertex).toBe(a.vertex);
  });
});
