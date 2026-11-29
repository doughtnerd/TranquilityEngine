// ADR 0505: what a laid-out element looks like, as the UI core's `paintOf` hands it to a drawing backend.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../core/World";
import { Assets, Color, Engine } from "../index";
import { UICanvas, UIImage, UIInputField, UIPanel, UISelect, UISvg, UIText, UITextArea, type UIComponentType } from "../ui/components";
import type { UIBoxPaint, UIElementPaint, UITextPaint } from "../ui/draw/contract";
import { UICore } from "../ui/UICore";
import { loadUITestSupport, uiElement } from "./uiMarkup";

let engine: Engine;
let core: UICore;

beforeEach(async () => {
  engine = await Engine.create({ headless: true });
  await loadUITestSupport();
  core = new UICore({ interactive: false });
  await core.ready;
});

afterEach(() => {
  core.dispose();
  engine.dispose();
  Assets.clearSources();
});

function paintOf(c: UIComponentType): UIElementPaint {
  core.sync(World.require(), 800, 600);
  const el = core.elements().find((e) => e.comp === c);
  if (!el) throw new Error("not laid out");
  return core.paintOf(el);
}

describe("UI paint (ADR 0505)", () => {
  it("resolves a panel's corners, border, shadow and clip radius", () => {
    const canvas = uiElement("C", null, UICanvas);
    const panel = uiElement("P", canvas.node, UIPanel, {
      backgroundColor: new Color(1, 0, 0, 1),
      borderRadius: 10,
      borderTopLeftRadius: 4,
      borderWidth: 2,
      borderLeftWidth: 6,
      boxShadowColor: new Color(0, 0, 0, 0.5),
      boxShadowOffsetY: 3,
      scrollbarThumbColor: new Color(0, 1, 0, 1),
    });
    const p = paintOf(panel) as UIBoxPaint;
    expect(p.kind).toBe("box");
    expect(p.background).toEqual(new Color(1, 0, 0, 1));
    expect(p.radii).toEqual([4, 10, 10, 10]);
    expect(p.borderEdges).toEqual([2, 2, 2, 6]);
    expect(p.clipRadius).toBe(4); // borderRadius less the widest side
    expect(p.shadow).toMatchObject({ x: 0, y: 3, blur: 0 });
    expect(p.scrollbarThumb).toEqual(new Color(0, 1, 0, 1));
    expect(p.scrollbarTrack).toBeNull();
    expect(p.field).toBeNull();
  });

  it("parses a background image once per value, and says what's wrong with one that doesn't parse", () => {
    const canvas = uiElement("C", null, UICanvas);
    const panel = uiElement("P", canvas.node, UIPanel, { backgroundImage: "linear-gradient(90deg, #ff0000, #0000ff)" });
    const first = (paintOf(panel) as UIBoxPaint).backgroundImage;
    expect(first.image).toMatchObject({ kind: "linear-gradient", angle: 90 });
    expect((paintOf(panel) as UIBoxPaint).backgroundImage).toBe(first);
    panel.backgroundImage = "conic-gradient(red, blue)";
    const bad = (paintOf(panel) as UIBoxPaint).backgroundImage;
    expect(bad.image).toBeNull();
    expect(bad.problem).toMatch(/isn't supported/);
  });

  it("gives fields their padding and input state, and a select none", () => {
    const canvas = uiElement("C", null, UICanvas);
    const field = uiElement("F", canvas.node, UIInputField, { padding: 4, paddingLeft: 9, placeholderFontStyle: "italic" });
    const area = uiElement("A", canvas.node, UITextArea, { value: "hi" });
    const select = uiElement("S", canvas.node, UISelect);
    const f = (paintOf(field) as UIBoxPaint).field!;
    expect(f.padding).toEqual([4, 4, 4, 9]);
    expect(f.area).toBe(false);
    expect(f.input).toMatchObject({ hasValue: false, placeholderItalic: true, typing: false });
    expect((paintOf(area) as UIBoxPaint).field).toMatchObject({ area: true, input: { hasValue: true } });
    expect((paintOf(select) as UIBoxPaint).field!.input).toBeNull();
  });

  it("draws texts, images and inline SVG as themselves, without a box's corners", () => {
    const canvas = uiElement("C", null, UICanvas);
    const text = uiElement("T", canvas.node, UIText, { text: "Hi", textOutlineColor: new Color(0, 0, 0, 1), textOutlineWidth: 2, borderRadius: 5 });
    const image = uiElement("I", canvas.node, UIImage, { image: "asset:images/logo.png", fit: "cover" });
    const svg = uiElement("V", canvas.node, UISvg, { markup: "<svg></svg>" });
    const t = paintOf(text) as UITextPaint;
    expect(t).toMatchObject({ kind: "text", outlineWidth: 2, borderRadius: 5, radii: [0, 0, 0, 0], clipRadius: 0 });
    expect(paintOf(image)).toMatchObject({ kind: "image", image: "asset:images/logo.png", fit: "cover" });
    expect(paintOf(svg)).toMatchObject({ kind: "svg", markup: "<svg></svg>" });
  });
});
