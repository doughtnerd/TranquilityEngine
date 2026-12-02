import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine, Input } from "../index";
import { UIPanel, UIText } from "../ui/components";
import { World } from "../core/World";
import { UICore } from "../ui/UICore";
import { Assets } from "../scene/Assets";
import { buildUI, byId, loadUITestSupport } from "./uiMarkup";

// ADR 0666: `will-change` gives an element its own layer; the UI core reports, per element, the layer it draws in.

const DT = 1 / 60;
let engine: Engine;
const cores: UICore[] = [];

beforeEach(async () => {
  Input.reset();
  engine = await Engine.create({ headless: true });
  await loadUITestSupport();
});

afterEach(() => {
  for (const c of cores.splice(0)) c.dispose();
  engine.step(DT);
  engine.dispose();
  Assets.clearSources();
  Input.reset();
});

async function laidOut(): Promise<UICore> {
  const c = new UICore({ interactive: false });
  cores.push(c);
  await c.ready;
  c.sync(World.require(), 1280, 720, DT);
  return c;
}

describe("UI layers (ADR 0666)", () => {
  it("puts an element with will-change and its descendants in its layer, and the rest in the base", async () => {
    const doc = buildUI(`<Canvas>
        <div id="base" width="100" height="40"/>
        <div id="marker" will-change="transform" width="60" height="30">
          <span id="label">Flag</span>
          <div id="inner" will-change="contents" width="10" height="10"/>
        </div>
      </Canvas>`);
    const core = await laidOut();
    const layerOf = (id: string, type: typeof UIPanel | typeof UIText = UIPanel) => core.elements().find((e) => e.comp === byId(doc, id, type as typeof UIPanel))!.layer ?? null;
    const marker = byId(doc, "marker", UIPanel), inner = byId(doc, "inner", UIPanel);
    expect(layerOf("base")).toBeNull();
    expect(layerOf("marker")).toBe(marker);
    expect(layerOf("label", UIText)).toBe(marker); // not inherited as a value: drawn in its ancestor's layer
    expect(layerOf("inner")).toBe(inner); // a layer inside a layer is its own
  });

  it("takes auto (and a changed value) as the base, and publishes a new version when an element's layer changes", async () => {
    const doc = buildUI(`<Canvas><div id="a" will-change="auto" width="10" height="10"/></Canvas>`);
    const core = await laidOut();
    const a = byId(doc, "a", UIPanel);
    expect(core.elements().find((e) => e.comp === a)!.layer ?? null).toBeNull();
    const before = core.layoutVersion;
    a.willChange = "transform, opacity";
    core.sync(World.require(), 1280, 720, DT);
    expect(core.elements().find((e) => e.comp === a)!.layer).toBe(a);
    expect(core.layoutVersion).toBeGreaterThan(before);
  });
});
