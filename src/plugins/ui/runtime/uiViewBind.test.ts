import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets, ControlledBy, Engine, GameObject, defineComponent, f32, i32, list, ref, str16, str32 } from "../../../engine/index";
import { UICanvas, UIText } from "../../../engine/ui/components";
import { UIView } from "./UIView";
import * as BoundModule from "./testComponents/Bound.svelte";

// ADR 0681: a view shows the data components it lists (`dataProps`) and the rows it binds (`bind`), each a store of plain
// values that `engine.UIViewBind` refreshes in place when a row's change version moves.

const Stats = defineComponent("test.uiViewBind.Stats", { hp: f32, name: str16, pos: { x: f32 }, tags: list(str16, 4) });
const Unit = defineComponent("test.uiViewBind.Unit", { name: str32, hp: i32 });
const Other = defineComponent("test.uiViewBind.Other", { n: i32 });
const Aim = defineComponent("test.uiViewBind.Aim", { target: ref(GameObject), crew: list(ref(GameObject), 2) });

const DT = 1 / 60;
let engine: Engine;

beforeEach(async () => {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "ui/bound.svelte": BoundModule }));
  engine = await Engine.create({ headless: true });
});

afterEach(() => {
  engine.dispose();
  Assets.clearSources();
  vi.restoreAllMocks();
});

const step = (n = 1) => {
  for (let i = 0; i < n; i++) engine.step(DT);
};
const text = (v: UIView, selector: string) => v.query(selector)?.as(UIText).text ?? null;
const units = (v: UIView) => v.queryAll(".unit").map((e) => e.as(UIText).text);

interface Store<T> {
  subscribe(run: (value: T) => void): () => void;
}

/** What a prop's store gives, each time it's set (the first is what it holds when subscribed). */
function watch<T>(view: UIView, prop: string): { values: T[]; stop: () => void } {
  const values: T[] = [];
  const stop = (view.props[prop] as Store<T>).subscribe((v) => values.push(v));
  return { values, stop };
}

function boundView(node: GameObject): UIView {
  return node.addBehavior(UIView, { component: "asset:ui/bound.svelte", dataProps: { stats: "test.uiViewBind.Stats" }, bind: { units: ["test.uiViewBind.Unit"] } });
}

describe("UIView data props (ADR 0681)", () => {
  it("give references as plain { $node } values (ADR 0683)", async () => {
    const node = GameObject.create("Hud");
    const target = GameObject.create("Target");
    const aim = node.addData(Aim, { target, crew: [target] });
    const view = node.addBehavior(UIView, { component: "asset:ui/bound.svelte", dataProps: { aim: "test.uiViewBind.Aim" } });
    await view.ready;
    const seen = watch<{ target: unknown; crew: unknown[] }>(view, "aim");
    const plain = `#${target.entity}:${target.generation}`;
    const first = seen.values[0]!;
    expect(first).toEqual({ target: { $node: plain }, crew: [{ $node: plain }] });
    const held = first.target;
    aim.crew.push(node);
    step();
    expect(first.target).toBe(held); // the same reference keeps its object
    expect(first.crew[1]).toEqual({ $node: `#${node.entity}:${node.generation}` });
    aim.target = null;
    step();
    expect(first.target).toBeNull();
  });

  it("gives a listed component's fields as plain values, and sets its store only when the row's change version moves", async () => {
    const node = GameObject.create("Hud");
    const stats = node.addData(Stats, { hp: 10, name: "Anne", pos: { x: 2 }, tags: ["a", "b"] });
    const view = boundView(node);
    await view.ready;
    expect(text(view, "#hp")).toBe("10");
    expect(text(view, "#name")).toBe("Anne");
    expect(text(view, "#x")).toBe("2");
    expect(text(view, "#tags")).toBe("a,b");

    const seen = watch<{ hp: number } | null>(view, "stats");
    const first = seen.values[0]!;
    expect(first).toEqual({ hp: 10, name: "Anne", pos: { x: 2 }, tags: ["a", "b"] });
    step(5);
    expect(seen.values).toHaveLength(1); // unchanged: nothing set

    stats.hp = 7;
    stats.tags.push("c");
    step();
    expect(seen.values).toHaveLength(2);
    expect(seen.values[1]).toBe(first); // the same object, refreshed in place
    expect(first.hp).toBe(7);
    expect(text(view, "#hp")).toBe("7");
    expect(text(view, "#tags")).toBe("a,b,c");

    stats.name = "Mary";
    step();
    expect(seen.values).toHaveLength(3);
    expect(text(view, "#name")).toBe("Mary");
    step(3);
    expect(seen.values).toHaveLength(3);
    seen.stop();
  });

  it("keeps its prop object and nested objects across frames: refreshed in place, never made again", async () => {
    const node = GameObject.create("Hud");
    const stats = node.addData(Stats, { hp: 1, pos: { x: 1 }, tags: ["a"] });
    const view = boundView(node);
    await view.ready;
    const seen = watch<{ pos: object; tags: unknown[] }>(view, "stats");
    const first = seen.values[0]!;
    const pos = first.pos;
    const tags = first.tags;
    for (let i = 0; i < 10; i++) {
      stats.hp = i;
      stats.pos.x = i;
      step();
    }
    expect(seen.values).toHaveLength(11);
    expect(new Set(seen.values).size).toBe(1);
    expect(first.pos).toBe(pos);
    expect(first.tags).toBe(tags);
    expect(text(view, "#x")).toBe("9");
    seen.stop();
  });

  it("binds only what it lists: other components of its node never become props", async () => {
    const node = GameObject.create("Hud");
    node.addData(Stats, { hp: 3 });
    node.addData(Other, { n: 1 });
    const view = boundView(node);
    await view.ready;
    expect(Object.keys(view.props).sort()).toEqual(["commands", "stats", "units"]);
  });

  it("gives null while its node doesn't have the component, and its values once it does", async () => {
    const node = GameObject.create("Hud");
    const view = boundView(node);
    await view.ready;
    expect(text(view, "#hp")).toBe("none");
    node.addData(Stats, { hp: 4 });
    step();
    expect(text(view, "#hp")).toBe("4");
    node.removeData(Stats);
    step();
    expect(text(view, "#hp")).toBe("none");
  });

  it("mounts again with its new bindings when its dataProps are replaced", async () => {
    const node = GameObject.create("Hud");
    node.addData(Stats, { hp: 4 });
    const view = node.addBehavior(UIView, { component: "asset:ui/bound.svelte" });
    await view.ready;
    expect(text(view, "#hp")).toBe("none");
    view.dataProps = { stats: "test.uiViewBind.Stats" };
    step();
    await view.ready;
    expect(text(view, "#hp")).toBe("4");
  });
});

describe("UIView bound queries (ADR 0681)", () => {
  it("gives a row per matching node, as nodes join, change and leave, in a reused array of reused row objects", async () => {
    const view = boundView(GameObject.create("Hud"));
    const a = GameObject.create("A");
    a.addData(Unit, { name: "Anne", hp: 3 });
    await view.ready;
    step(); // the view mounted before A had its row: A joins in the frame
    expect(units(view)).toEqual(["Anne:3"]);

    const seen = watch<readonly { entity: number; id: string; unit: { name: string; hp: number } }[]>(view, "units");
    const rows = seen.values[0]!;
    const anne = rows[0]!;
    expect(anne).toEqual({ entity: a.entity, id: a.id, unit: { name: "Anne", hp: 3 } });
    step(3);
    expect(seen.values).toHaveLength(1); // nothing changed

    const b = GameObject.create("B");
    b.addData(Unit, { name: "Mary", hp: 5 });
    step();
    expect(seen.values).toHaveLength(2);
    expect(seen.values[1]).toBe(rows); // the same array
    expect(rows.map((r) => r.unit.name)).toEqual(["Anne", "Mary"]);
    expect(rows[0]).toBe(anne); // a row already there is kept
    expect(units(view)).toEqual(["Anne:3", "Mary:5"]);

    (a.getData(Unit) as { hp: number }).hp = 9;
    step();
    expect(seen.values).toHaveLength(3);
    expect(rows[0]).toBe(anne);
    expect(anne.unit.hp).toBe(9);
    expect(units(view)).toEqual(["Anne:9", "Mary:5"]);

    a.setActive(false); // inactive nodes leave
    step();
    expect(rows.map((r) => r.unit.name)).toEqual(["Mary"]);
    a.setActive(true);
    step();
    expect(rows.map((r) => r.unit.name)).toEqual(["Mary", "Anne"]);
    GameObject.destroy(b);
    step(2);
    expect(rows.map((r) => r.unit.name)).toEqual(["Anne"]);
    expect(units(view)).toEqual(["Anne:9"]);
    seen.stop();
  });

  it("matches nodes having every listed component", async () => {
    const node = GameObject.create("Hud");
    const view = node.addBehavior(UIView, { component: "asset:ui/bound.svelte", bind: { units: ["test.uiViewBind.Unit", "test.uiViewBind.Other"] } });
    const a = GameObject.create("A");
    a.addData(Unit, { name: "Anne" });
    const b = GameObject.create("B");
    b.addData(Unit, { name: "Mary" });
    b.addData(Other, { n: 1 });
    await view.ready;
    step();
    expect(units(view)).toEqual(["Mary:0"]);
    a.addData(Other);
    step();
    expect(units(view)).toEqual(["Mary:0", "Anne:0"]);
  });
});

describe("UIView's player (ADR 0681)", () => {
  it("is the nearest ControlledBy up its hierarchy, else any local player (-1); the view never adds one", async () => {
    const rig = GameObject.create("Rig");
    rig.addData(ControlledBy, { player: 1 });
    const hudNode = GameObject.create("Hud", { parent: rig });
    const view = boundView(hudNode);
    const loose = boundView(GameObject.create("Loose"));
    await view.ready;
    await loose.ready;
    step();
    expect(view.player).toBe(1);
    expect(view.root!.as(UICanvas).player).toBe(1);
    expect(loose.player).toBe(-1);
    expect(loose.root!.as(UICanvas).player).toBe(-1);
    expect(hudNode.hasData(ControlledBy)).toBe(false);
    expect(loose.node.hasData(ControlledBy)).toBe(false);

    hudNode.addData(ControlledBy, { player: 2 }); // the nearest wins
    step();
    expect(view.player).toBe(2);
    expect(view.root!.as(UICanvas).player).toBe(2);
  });
});

describe("UIView data in edit mode (ADR 0681)", () => {
  it("previews its node's authored values, and binds the rows of the scene being edited only", async () => {
    const scene = GameObject.create("Scene");
    const hudNode = GameObject.create("Hud", { parent: scene });
    hudNode.addData(Stats, { hp: 42, name: "Preview" });
    const inScene = GameObject.create("A", { parent: scene });
    inScene.addData(Unit, { name: "Edited", hp: 1 });
    const outside = GameObject.create("B");
    outside.addData(Unit, { name: "Playing", hp: 2 });
    engine.world.setEditMode(scene.entity, true);
    const view = boundView(hudNode);
    await view.ready;
    step();
    expect(text(view, "#hp")).toBe("42");
    expect(text(view, "#name")).toBe("Preview");
    expect(units(view)).toEqual(["Edited:1"]);
    (hudNode.getData(Stats) as { hp: number }).hp = 43; // the Inspector edits the authored value
    step();
    expect(text(view, "#hp")).toBe("43");
  });
});
