// ADR 0667 §3: an element whose attributes change only in `style` (Svelte's `style:left={…}`) restyles alone with the
// rules it matched last time (WebKit's matched-properties reuse): no selector matching, no sibling restyles, and the
// same fields a full restyle gives. Sheets with a selector that reads `style` or uses `:has()` match again as before.
// Selector matches are counted with a spy on the module the cascade matches through, element restyles with one on the
// host's styler.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine } from "../index";
import { World } from "../core/World";
import { UIPanel, UIText } from "../ui/components";
import type { UIHostElement } from "../ui/host/UIHost";
import { UIHostStyler } from "../ui/host/hostStyler";
import * as selectorMatch from "../ui/document/selectorMatch";
import { buildUI, classList, loadUITestSupport } from "./uiMarkup";
import { UIPointer } from "./uiPointer";

const DT = 1 / 60;
let engine: Engine;
let pointer: UIPointer | null = null;

beforeEach(async () => {
  engine = await Engine.create({ headless: true });
  await loadUITestSupport();
});

afterEach(() => {
  pointer?.dispose();
  pointer = null;
  engine.dispose();
  Assets.clearSources();
  vi.restoreAllMocks();
});

const CSS = `
  :root { --gap: 3px }
  .row { color: #ff0000; padding: var(--gap); width: 40px }
  .row + .row { margin-top: 1em }
  .row p { margin-left: var(--gap) }
  .row.on { color: #00ff00 }
  .panel.dark .row { background-color: #222222 }
  @media (min-width: 10px) { #b { height: 12px } }
`;

const MARKUP = `<Canvas><div id="panel" class="panel"><div id="a" class="row"><p>a</p></div><div id="b" class="row"><p>b</p></div><div id="c" class="row"><p>c</p></div></div></Canvas>`;

function frames(n: number): void {
  for (let i = 0; i < n; i++) {
    engine.step(DT);
    pointer!.sync(DT);
  }
}

/** Write `el`'s inline style as the Svelte renderer does: its whole attribute set, `style` changed. */
function setStyle(el: UIHostElement, style: string): void {
  el.tree.setAttributes(el, new Map([...el.attributes, ["style", style]]));
}

/** The styled fields of a panel the tests read, as text. */
function fieldsOf(el: UIHostElement): string {
  const c = el.as(UIPanel);
  return JSON.stringify([c.left, c.top, c.width, c.height, c.padding, c.marginTop, c.backgroundColor, c.opacity]);
}

async function build(css: string) {
  const ui = buildUI(MARKUP, { css });
  pointer = await UIPointer.create(World.require());
  frames(3);
  return ui;
}

/** Spies on the styler's restyles and the cascade's selector matches, started now. */
function count() {
  return { resolve: vi.spyOn(UIHostStyler.prototype, "resolve"), match: vi.spyOn(selectorMatch, "matchSelector") };
}

describe("inline style changes restyle without matching selectors (ADR 0667)", () => {
  it("restyles the element alone, matches no selector, and gives what a full restyle gives", async () => {
    const ui = await build(CSS);
    const b = ui.query("#b")!;
    const spies = count();
    setStyle(b, "left: 10px; top: 4px; background-color: #123456; opacity: 0.5");
    frames(1);
    expect(spies.resolve.mock.calls.map(([el]) => el.id ?? el.tag)).toEqual(["b"]);
    expect(spies.match).not.toHaveBeenCalled();
    const c = b.as(UIPanel);
    expect([c.left, c.top, c.opacity, c.padding, c.marginTop, c.height]).toEqual(["10", "4", 0.5, 3, 16, "12"]);
    const reused = fieldsOf(b);
    // A full restyle (matching again) changes nothing.
    b.tree.restyle(b);
    expect(spies.match).toHaveBeenCalled();
    expect(fieldsOf(b)).toBe(reused);
    // Changed again, and removed: still the rules' values beneath.
    spies.match.mockClear();
    setStyle(b, "left: 20px");
    frames(1);
    expect(b.as(UIPanel).left).toBe("20");
    expect(b.as(UIPanel).backgroundColor).toBeNull();
    b.tree.setAttributes(b, new Map([...b.attributes].filter(([k]) => k !== "style")));
    frames(1);
    expect(spies.match).not.toHaveBeenCalled();
    expect(b.as(UIPanel).left).toBe("auto");
    expect(b.as(UIPanel).padding).toBe(3);
  });

  it("restyles the children when what the element passes on changed", async () => {
    const ui = await build(CSS);
    const b = ui.query("#b")!;
    const p = b.children[0];
    const spies = count();
    setStyle(b, "--gap: 7px");
    frames(1);
    expect(spies.resolve.mock.calls.map(([el]) => el.id ?? el.tag)).toEqual(["b", "p"]);
    expect(p.as(UIText).marginLeft).toBe(7);
    expect(b.as(UIPanel).padding).toBe(7);
    expect(ui.query("#a")!.children[0].as(UIText).marginLeft).toBe(3);
  });

  it("matches again when the classes change too, or an ancestor's do", async () => {
    const ui = await build(CSS);
    const b = ui.query("#b")!;
    const panel = ui.query("#panel")!;
    const spies = count();
    b.tree.setAttributes(b, new Map([...b.attributes, ["class", "row on"], ["style", "left: 5px"]]));
    frames(1);
    expect(spies.match).toHaveBeenCalled();
    expect(b.children[0].as(UIText).color?.toCss()).toBe("rgba(0, 255, 0, 1)");
    expect(b.as(UIPanel).left).toBe("5");
    // In one frame: the panel's class (its subtree matches again) and the row's inline style.
    classList(panel).add("dark");
    setStyle(b, "left: 6px");
    frames(1);
    expect(b.as(UIPanel).backgroundColor?.toCss()).toBe("rgba(34, 34, 34, 1)");
    expect(b.as(UIPanel).left).toBe("6");
    // A class change alone matches again.
    spies.match.mockClear();
    classList(b).remove("on");
    frames(1);
    expect(spies.match).toHaveBeenCalled();
    expect(b.children[0].as(UIText).color?.toCss()).toBe("rgba(255, 0, 0, 1)");
  });

  it.each([
    [`div[style*="left"] { padding: 9px }`, 9],
    [`.row:is(:not([style])) { padding: 9px }`, 3],
  ])("matches again, with the siblings, when a selector reads `style`: %s", async (rule, padding) => {
    const ui = await build(`${CSS} ${rule}`);
    const b = ui.query("#b")!;
    const spies = count();
    setStyle(b, "left: 10px");
    frames(1);
    expect(spies.match).toHaveBeenCalled();
    expect(b.as(UIPanel).padding).toBe(padding);
    expect(spies.resolve.mock.calls.map(([el]) => el.id)).toContain("panel"); // `.row + .row`: the parent's subtree
  });

  it("matches again when the sheets use `:has()`", async () => {
    const ui = await build(`${CSS} .panel:has(.on) { opacity: 0.25 }`);
    const b = ui.query("#b")!;
    const spies = count();
    setStyle(b, "left: 10px");
    frames(1);
    expect(spies.match).toHaveBeenCalled();
    expect(b.as(UIPanel).left).toBe("10");
  });
});
