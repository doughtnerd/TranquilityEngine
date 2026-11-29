// ADR 0519: the UI host composed from focused parts. The bugs the split found, each through the host's interface (a
// `UIView` mounting markup, its elements and the editor's `uiHostElementOf`).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets, Color, Engine, GameObject } from "../index";
import { World } from "../core/World";
import { UIPanel, UIText, type UIComponentType } from "../ui/components";
import { uiHostElementOf } from "../ui/host/UIHost";
import { uiAnimationReady } from "../ui/animation/UIAnimator";
import { buildUI, byId, classList, loadUITestSupport } from "./uiMarkup";

const DT = 1 / 64;
let engine: Engine;

beforeEach(async () => {
  engine = await Engine.create({ headless: true });
  await loadUITestSupport();
});

afterEach(() => {
  engine.dispose();
  Assets.clearSources();
  vi.restoreAllMocks();
});

const step = (frames = 1) => {
  for (let i = 0; i < frames; i++) engine.step(DT);
};

function compOf<T extends UIComponentType>(node: GameObject, type: abstract new () => T): T {
  const c = node.getComponent(type as never) as T | null;
  if (!c) throw new Error(`"${node.name}" has no ${type.name}.`);
  return c;
}

describe("the UI host's parts (ADR 0519)", () => {
  it("passes a parent's transitioning inherited value to its ::before and ::after frame by frame, as to its children", async () => {
    await uiAnimationReady(World.require());
    const ui = buildUI(`<Canvas><p id="p" class="p">text</p></Canvas>`, {
      css: `.p { color: #000000; transition: color 1s linear } .p.on { color: #ffffff }
            .p::before { content: "» " } .p::after { content: "!" }`,
    });
    const p = byId(ui, "p", UIText);
    const kids = ui.query("#p")!.node.children;
    const before = compOf(kids.find((n) => n.name === "::before")!, UIText);
    const after = compOf(kids.find((n) => n.name === "::after")!, UIText);
    step();
    classList(ui.query("#p")!).add("on");
    step();
    step(32);
    // Half way: the runs inherit the text's colour as it is this frame, not where it's going.
    expect(p.color!.r).toBeGreaterThan(0.1);
    expect(p.color!.r).toBeLessThan(0.9);
    expect(before.color).toEqual(p.color);
    expect(after.color).toEqual(p.color);
    step(32);
    expect([p.color, before.color, after.color]).toEqual([new Color(1, 1, 1, 1), new Color(1, 1, 1, 1), new Color(1, 1, 1, 1)]);
  });

  it("forgets a disposed tree's generated ::before and ::after, as its other elements", () => {
    const ui = buildUI(`<Canvas><div id="d"><span id="s">x</span></div></Canvas>`, { css: `#d::before { content: "a" } #d::after { content: "b" }` });
    const d = ui.query("#d")!;
    const kids = d.node.children;
    const generated = [kids[0], kids[kids.length - 1]].map((n) => compOf(n, UIPanel));
    expect(generated.map((c) => uiHostElementOf(c)?.tag)).toEqual(["::before", "::after"]);
    const span = d.children[0].component;
    GameObject.destroy(ui.node);
    World.require().applyDestroys();
    expect(uiHostElementOf(span)).toBeNull();
    expect(generated.map((c) => uiHostElementOf(c))).toEqual([null, null]);
  });
});
