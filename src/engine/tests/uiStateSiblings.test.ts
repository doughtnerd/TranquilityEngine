// Wave 32: a pseudo-class state change (hover, focus, pressed) restyles what a sibling combinator reaches from the
// element (`.a:hover + .b`), as a class change does: the DOM restyles `.b` when `.a` is hovered.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets, Color, Engine } from "../index";
import { World } from "../core/World";
import { UIButton, UIPanel } from "../ui/components";
import { buildUI, byId, loadUITestSupport } from "./uiMarkup";
import { UIPointer } from "./uiPointer";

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

describe("pseudo-class state changes and sibling combinators", () => {
  it("restyles the next sibling when an element's :hover changes (.a:hover + .b)", async () => {
    const ui = buildUI(`<Canvas><button id="a" position="absolute" left="0" top="0" width="40" height="20"/><div id="b" width="10" height="10"/></Canvas>`, {
      css: `#b { background-color: #0000ff } #a:hover + #b { background-color: #ff0000 }`,
    });
    const b = byId(ui, "b", UIPanel);
    const pointer = await UIPointer.create(World.require());
    try {
      step();
      expect(b.backgroundColor).toEqual(Color.from("#0000ff"));
      const at = pointer.pointIn(byId(ui, "a", UIButton));
      pointer.dom.moveTo(at.x, at.y);
      step();
      pointer.sync();
      step();
      expect(byId(ui, "a", UIButton).hovered).toBe(true);
      expect(b.backgroundColor).toEqual(Color.from("#ff0000"));
    } finally {
      pointer.dispose();
    }
  });
});
