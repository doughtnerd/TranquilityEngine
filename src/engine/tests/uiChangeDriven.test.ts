import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Engine, Input } from "../index";
import { UIPanel, UIText } from "../ui/components";
import { World } from "../core/World";
import { GameObject } from "../core/GameObject";
import { getFields } from "../core/registry";
import { UICore } from "../ui/UICore";
import { UI_KIND_TYPES } from "../ui/elementKinds";
import { CLASSIFIED_UI_FIELDS } from "../ui/fieldChanges";
import * as coreProperties from "../ui/coreProperties";
import { UILayoutReader } from "../ui/corePlacement";
import { Assets } from "../scene/Assets";
import { buildUI, byId, loadUITestSupport } from "./uiMarkup";

// ADR 0667: UI fields report their changes; the core lays out, places again or only republishes what changed, and a
// frame without changes does no layout work.

const DT = 1 / 60;
const W = 1280, H = 720;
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
  vi.restoreAllMocks();
});

async function laidOut(): Promise<UICore> {
  const c = new UICore({ interactive: false });
  cores.push(c);
  await c.ready;
  c.sync(World.require(), W, H, DT);
  return c;
}

const MARKUP = `<Canvas>
    <div id="bar" flex-direction="row" padding="4" width="400">
      <div id="a" width="50" height="20"/>
      <div id="b" flex-grow="1" height="20"><span id="label">Score</span></div>
    </div>
    <div id="marker" position-type="absolute" left="10" top="300" width="20" height="20">
      <div id="dot" width="4" height="4"/>
    </div>
  </Canvas>`;

/** The work one sync does, counted on the functions the core calls. */
function counting() {
  const apply = vi.spyOn(coreProperties, "applyProperties");
  const read = vi.spyOn(UILayoutReader.prototype, "readLayout");
  const replace = vi.spyOn(UILayoutReader.prototype, "replace");
  return {
    take() {
      const out = { apply: apply.mock.calls.length, read: read.mock.calls.length, replace: replace.mock.calls.length };
      apply.mockClear();
      read.mockClear();
      replace.mockClear();
      return out;
    },
  };
}

describe("change-driven UI sync (ADR 0667)", () => {
  it("names only real UI fields as place or paint changes", () => {
    const fields = new Set(UI_KIND_TYPES.flatMap((t) => getFields(t as never).map((f) => f.name)));
    expect(CLASSIFIED_UI_FIELDS.filter((f) => !fields.has(f))).toEqual([]);
  });

  it("does no layout work in a frame where nothing changed", async () => {
    buildUI(MARKUP);
    const core = await laidOut();
    const work = counting();
    const version = core.layoutVersion;
    core.sync(World.require(), W, H, DT);
    expect(work.take()).toEqual({ apply: 0, read: 0, replace: 0 });
    expect(core.layoutVersion).toBe(version);
  });

  it("lays out again when the size changes", async () => {
    buildUI(MARKUP);
    const core = await laidOut();
    const work = counting();
    core.sync(World.require(), 800, 600, DT);
    expect(work.take().read).toBe(1);
  });

  it("applies only a changed element's (and its subtree's) properties, and reads the new layout", async () => {
    const doc = buildUI(MARKUP);
    const core = await laidOut();
    const work = counting();
    byId(doc, "a", UIPanel).width = "80";
    core.sync(World.require(), W, H, DT);
    const done = work.take();
    expect(done.apply).toBe(1);
    expect(done.read).toBe(1);
    expect(core.rectOf(byId(doc, "a", UIPanel))!.width).toBe(80);
    // Its sibling, which flex-grows, shrank to make room.
    expect(core.rectOf(byId(doc, "b", UIPanel))!.width).toBe(400 - 8 - 80);
  });

  it("places a transformed or faded element's subtree again without layout, as a whole sync would", async () => {
    const doc = buildUI(MARKUP);
    const core = await laidOut();
    const work = counting();
    const marker = byId(doc, "marker", UIPanel);
    marker.translateX = "25px";
    marker.opacity = 0.5;
    core.sync(World.require(), W, H, DT);
    expect(work.take()).toEqual({ apply: 0, read: 0, replace: 1 });
    const placed = core.elements().map((e) => ({ comp: e.comp, transform: e.transform, opacity: e.opacity, bounds: e.bounds }));
    const dot = placed.find((p) => p.comp === byId(doc, "dot", UIPanel))!;
    expect(dot.opacity).toBe(0.5);
    expect(dot.bounds.x).toBeCloseTo(10 + 25);

    // A fresh core laying the same UI out whole agrees.
    const whole = await laidOut();
    const fresh = whole.elements().map((e) => ({ comp: e.comp, transform: e.transform, opacity: e.opacity, bounds: e.bounds }));
    expect(placed).toEqual(fresh);
  });

  it("moves a place-only change's version, and a paint-only change rebuilds text runs without layout", async () => {
    const doc = buildUI(MARKUP);
    const core = await laidOut();
    const work = counting();
    const before = core.layoutVersion;
    byId(doc, "marker", UIPanel).opacity = 0.25;
    core.sync(World.require(), W, H, DT);
    expect(core.layoutVersion).toBeGreaterThan(before);

    const label = byId(doc, "label", UIText);
    const run = core.elements().find((e) => e.comp === label)!.text;
    work.take();
    label.color = label.color.clone(); // an equal colour is no change
    core.sync(World.require(), W, H, DT);
    expect(work.take()).toEqual({ apply: 0, read: 0, replace: 0 });
    expect(core.elements().find((e) => e.comp === label)!.text).toBe(run);
  });

  it("lays out a text whose words changed", async () => {
    const doc = buildUI(MARKUP);
    const core = await laidOut();
    const label = byId(doc, "label", UIText);
    const width = core.rectOf(label)!.width;
    label.text = "Score: a much longer label";
    core.sync(World.require(), W, H, DT);
    expect(core.rectOf(label)!.width).toBeGreaterThan(width);
  });

  it("lays nothing out when a node outside the UI is made or destroyed, and everything when a UI node is hidden", async () => {
    const doc = buildUI(MARKUP);
    const core = await laidOut();
    const work = counting();
    const splash = GameObject.create("Splash");
    core.sync(World.require(), W, H, DT);
    GameObject.destroy(splash);
    engine.step(DT); // destroyed at the end of the frame
    work.take();
    core.sync(World.require(), W, H, DT);
    expect(work.take().read).toBe(0);

    byId(doc, "marker", UIPanel).owner.setActive(false);
    core.sync(World.require(), W, H, DT);
    expect(work.take().read).toBe(1);
    expect(core.elements().find((e) => e.comp === byId(doc, "dot", UIPanel))!.visible).toBe(false);
  });

  it("lays out again when a node moves among its siblings", async () => {
    const doc = buildUI(MARKUP);
    const core = await laidOut();
    const a = byId(doc, "a", UIPanel), b = byId(doc, "b", UIPanel);
    const ax = core.rectOf(a)!.x;
    World.require()._setSiblingIndex(a.owner.entity, 1); // as the UI host reorders nodes
    core.sync(World.require(), W, H, DT);
    expect(core.rectOf(b)!.x).toBe(ax);
  });
});
