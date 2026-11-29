// ADR 0522: the UI host's per-frame work. A frame in which nothing about a hosted tree changed restyles no element,
// whatever the sheets use (pseudo-classes, `:has()`, structural selectors, `@media`, viewport lengths, variables), and a
// change restyles only what it can affect. The Pirates HUD's frame-time tripwire (tests/e2e/ui-css.spec.ts) rests on it.
// Counted with a spy on the host's styler, the part the tree's late sync restyles through.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine } from "../index";
import { World } from "../core/World";
import { UIHostStyler } from "../ui/host/hostStyler";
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
  :root { --accent: #3366ff; --pad: calc(var(--gap, 2px) * 2) }
  .panel { padding: var(--pad); width: 50vw }
  .panel:has(.row:hover) { background-color: var(--accent) }
  .row + .row { margin-top: 1em }
  .row:first-child { color: #ff0000 }
  .row:hover { color: #00ff00 }
  .row.on { --accent: #ff9900; color: var(--accent) }
  @media (min-width: 400px) { .panel { height: 10vh } }
`;

const MARKUP = `<Canvas><div id="panel" class="panel"><div id="a" class="row"><p>a</p></div><div id="b" class="row"><p>b</p></div><div id="c" class="row"><p>c</p></div></div></Canvas>`;

/** Frames as the player runs them: the World steps, then the renderer's UI core lays it out. */
function frames(n: number): void {
  for (let i = 0; i < n; i++) {
    engine.step(DT);
    pointer!.sync(DT);
  }
}

describe("the UI host's steady frame (ADR 0522)", () => {
  it("restyles no element in a frame where nothing changed, whatever the sheets use", async () => {
    const ui = buildUI(MARKUP, { css: CSS });
    pointer = await UIPointer.create(World.require());
    frames(3);
    const resolve = vi.spyOn(UIHostStyler.prototype, "resolve");
    frames(30);
    expect(resolve).not.toHaveBeenCalled();
    // A change restyles in the frame it happens (with `:has()` and sibling selectors, the panel's subtree), then nothing again.
    classList(ui.query("#b")!).add("on");
    frames(1);
    expect(resolve).toHaveBeenCalled();
    resolve.mockClear();
    frames(5);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("restyles nothing when the renderer writes an element's attributes again unchanged", async () => {
    const ui = buildUI(MARKUP, { css: CSS });
    pointer = await UIPointer.create(World.require());
    frames(3);
    const resolve = vi.spyOn(UIHostStyler.prototype, "resolve");
    // As the Svelte renderer does when a `style:` or `class:` directive writes the value an element already has.
    for (const id of ["panel", "a", "b"]) {
      const el = ui.query(`#${id}`)!;
      el.tree.setAttributes(el, new Map(el.attributes));
    }
    frames(1);
    expect(resolve).not.toHaveBeenCalled();
    // A changed inline style still restyles.
    const b = ui.query("#b")!;
    b.tree.setAttributes(b, new Map([...b.attributes, ["style", "padding: 3px"]]));
    frames(1);
    expect(resolve).toHaveBeenCalled();
  });

  it("restyles only the changed element's subtree when nothing else can match differently", async () => {
    const ui = buildUI(MARKUP, { css: `.row { color: #ff0000 } .row.on { --accent: #ff9900; color: var(--accent) }` });
    pointer = await UIPointer.create(World.require());
    frames(3);
    const resolve = vi.spyOn(UIHostStyler.prototype, "resolve");
    classList(ui.query("#b")!).add("on");
    frames(1);
    // #b, then its text, which inherits what changed.
    expect(resolve.mock.calls.map(([el]) => el.id ?? el.tag)).toEqual(["b", "p"]);
  });
});
