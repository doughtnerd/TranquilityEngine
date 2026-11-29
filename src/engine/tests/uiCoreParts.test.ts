// ADR 0515: behaviour fixed when the UI core was split into its parts, through the core's own interface.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Assets, Engine } from "../../myco";
import { World } from "../core/World";
import { UICore } from "../ui/UICore";
import type { UIComponentType } from "../ui/components";
import { buildUI, loadUITestSupport, type TestUI } from "./uiMarkup";

let engine: Engine;

beforeEach(async () => {
  engine = await Engine.create({ headless: true });
  await loadUITestSupport();
});

afterEach(() => {
  engine?.dispose();
  Assets.clearSources();
});

/** A UI core laid out over the active World (estimates: 0.55 em a character). */
async function laidOut(ui: TestUI) {
  engine.step(1 / 60);
  const core = new UICore({ interactive: false });
  await core.ready;
  core.sync(World.require(), 800, 600);
  const comp = (id: string) => ui.query(`#${id}`)!.component as UIComponentType;
  const el = (id: string) => core.elements().find((e) => e.comp === comp(id))!;
  return { core, comp, el };
}

describe("the UI core's parts (ADR 0515)", () => {
  it("lays an atomic inline box on an rtl text out right to left: it inherits the text's direction", async () => {
    const ui = buildUI(`<Canvas><p dir="rtl" width="300">go <div id="ib" width="100" height="10"><div id="a" width="10" height="10"></div><div id="b" width="10" height="10"></div></div></p></Canvas>`);
    const { core, el } = await laidOut(ui);
    // The row starts at the box's right edge, as CSS's inherited `direction` lays it out.
    expect(el("a").x).toBeCloseTo(el("ib").x + 90, 3);
    expect(el("b").x).toBeCloseTo(el("ib").x + 80, 3);
    core.dispose();
  });

  it("gives an inline run's layout corners in its text's frame (the text's transform), as it's drawn", async () => {
    const ui = buildUI(`<Canvas><p id="t" width="200">plain <b id="r">bold</b> text</p></Canvas>`);
    (ui.query("#t")!.component as unknown as { rotate: number }).rotate = 90;
    const { core, comp } = await laidOut(ui);
    const corners = core.cornersOf(comp("r"))!;
    // A run has no transform of its own: where layout put it in its parent's frame is where it's drawn.
    corners.layoutPoints.forEach(([x, y], i) => {
      expect(x).toBeCloseTo(corners.points[i][0], 3);
      expect(y).toBeCloseTo(corners.points[i][1], 3);
    });
    core.dispose();
  });

  it("publishes an element whose filter alone changed (ADR 0430), so the drawing layer draws the new filter", async () => {
    const ui = buildUI(`<Canvas><div id="p" width="50" height="50"></div></Canvas>`);
    const { core, comp, el } = await laidOut(ui);
    expect(el("p").filter).toBeNull();
    const version = core.layoutVersion;
    (comp("p") as unknown as { filterBlur: number }).filterBlur = 3;
    core.sync(World.require(), 800, 600);
    expect(el("p").filter).toEqual([{ kind: "blur", radius: 3 }]);
    expect(core.layoutVersion).toBe(version + 1);
    core.dispose();
  });
});
