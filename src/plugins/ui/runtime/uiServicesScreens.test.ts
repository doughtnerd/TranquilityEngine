import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine, GameObject, Input, InputPlayers, button, defineActions } from "../../../engine/index";
import { UIButton, UICanvas, UIText } from "../../../engine/ui/components";
import { UIPointer } from "../../../engine/tests/uiPointer";
import { writable } from "svelte/store";
import { UIView } from "./UIView";
import { defineUIService } from "./uiServices";
import { UIScreens } from "./uiScreens";
import * as ServiceViewModule from "./testComponents/ServiceView.svelte";
import * as ScreenViewModule from "./testComponents/ScreenView.svelte";

// ADR 0668: UI services feed views their model; `commands.perform` presses input actions; routed views are a stack.

defineActions("test.uiServicesScreens.Game", { honk: button("<Keyboard>/h") });

const DT = 1 / 60;
let engine: Engine;
let pointer: UIPointer | null = null;
const label = writable("from the service");
const made: number[] = [];
const disposed: number[] = [];
let updates = 0;

defineUIService("ui/service.svelte", {
  create({ world }) {
    made.push(made.length);
    return {
      model: { label },
      update: () => {
        updates++;
        expect(world).toBeTruthy();
      },
      dispose: () => disposed.push(disposed.length),
    };
  },
});

beforeEach(async () => {
  Input.reset();
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "ui/service.svelte": ServiceViewModule, "ui/plain.svelte": ServiceViewModule, "ui/screen.svelte": ScreenViewModule }));
  engine = await Engine.create({ headless: true });
  made.length = 0;
  disposed.length = 0;
  updates = 0;
  label.set("from the service");
});

afterEach(() => {
  pointer?.dispose();
  pointer = null;
  engine.step(DT);
  Input.inject.releaseAll();
  engine.dispose();
  Assets.clearSources();
  Input.reset();
  vi.restoreAllMocks();
});

const text = (v: UIView, selector: string) => v.query(selector)?.as(UIText).text ?? null;
const step = (n = 1) => {
  for (let i = 0; i < n; i++) engine.step(DT);
};

describe("UI services (ADR 0668)", () => {
  it("mounts a view with its file's service model, made once per World, updated every frame", async () => {
    const a = GameObject.create("A").addBehavior(UIView, { component: "asset:ui/service.svelte" });
    const b = GameObject.create("B").addBehavior(UIView, { component: "asset:ui/service.svelte" });
    await a.ready;
    await b.ready;
    expect(text(a, "#label")).toBe("from the service");
    expect(text(b, "#label")).toBe("from the service");
    expect(made).toEqual([0]);
    step(3);
    expect(updates).toBe(3);
    label.set("changed");
    step();
    expect(text(a, "#label")).toBe("changed");
  });

  it("gives a view without a service no model, and refuses a second service for a file", async () => {
    const v = GameObject.create("Plain").addBehavior(UIView, { component: "asset:ui/plain.svelte" });
    await v.ready;
    expect(text(v, "#label")).toBe("none");
    expect(() => defineUIService("UI/service.svelte", { create: () => ({}) })).toThrow(/already has a service/);
  });

  it("presses an input action for the view's player from commands.perform, leaving its device family", async () => {
    const v = GameObject.create("A").addBehavior(UIView, { component: "asset:ui/plain.svelte" });
    await v.ready;
    pointer = await UIPointer.create(engine.world);
    step(); // player 0 exists from the first frame
    const family = InputPlayers.get(0)!.lastFamily;
    pointer.click(v.query("#honk")!.as(UIButton));
    step(); // the click
    step(); // the press it made
    expect(InputPlayers.get(0)!.performed("honk")).toBe(true);
    expect(InputPlayers.get(0)!.lastFamily).toBe(family);
    step();
    expect(InputPlayers.get(0)!.performed("honk")).toBe(false);
  });
});

describe("screens (ADR 0668)", () => {
  async function screens() {
    const hud = GameObject.create("HUD").addBehavior(UIView, { component: "asset:ui/plain.svelte" });
    const menu = GameObject.create("Menu").addBehavior(UIView, { component: "asset:ui/screen.svelte", route: "menu", sortOrder: 5 });
    const results = GameObject.create("Results").addBehavior(UIView, { component: "asset:ui/screen.svelte", route: "results", path: "/results/:matchId" });
    await hud.ready;
    step();
    return { hud, menu, results };
  }
  const canvasOf = (v: UIView) => v.root!.as(UICanvas);

  it("shows a routed view only while it's in the stack, on top with focus, and takes it off again", async () => {
    const { hud, menu, results } = await screens();
    expect(text(hud, "#label")).toBe("none"); // not a screen: shown
    expect(menu.root).toBeNull();
    expect(results.root).toBeNull();

    expect(UIScreens.push("menu")).toBe(true);
    await menu.ready;
    expect(text(menu, "#where")).toBe("/menu");
    expect(UIScreens.push("results", { matchId: "7" })).toBe(true);
    await results.ready;
    expect(text(results, "#where")).toBe("/results/7");
    expect(UIScreens.stack.map((e) => e.path)).toEqual(["/menu", "/results/7"]);
    expect(UIScreens.current?.params).toEqual({ matchId: "7" });
    step();
    expect(canvasOf(results).sortOrder).toBeGreaterThan(canvasOf(menu).sortOrder); // drawn above the screen below
    expect(canvasOf(results).modal).toBe(true);
    expect(canvasOf(menu).modal).toBe(false);

    expect(UIScreens.pop()).toBe(true);
    expect(results.root).toBeNull();
    expect(UIScreens.back()).toBe(false); // the root stays
    expect(UIScreens.current?.name).toBe("menu");
  });

  it("resolves paths and names, and replaces and clears the stack", async () => {
    const { menu, results } = await screens();
    expect(UIScreens.pathOf("results", { matchId: "42" })).toBe("/results/42");
    expect(UIScreens.go("/results/9")).toBe(true);
    await results.ready;
    expect(text(results, "#where")).toBe("/results/9");
    expect(UIScreens.go("/nowhere")).toBe(false);
    UIScreens.replace("menu");
    await menu.ready;
    expect(UIScreens.stack.map((e) => e.name)).toEqual(["menu"]);
    expect(results.root).toBeNull();
    UIScreens.clear();
    expect(menu.root).toBeNull();
    expect(UIScreens.push("missing")).toBe(false);
  });

  it("keeps a screen's snapshot when it's taken off, and gives it back when that path shows again", async () => {
    const { menu } = await screens();
    UIScreens.push("menu");
    await menu.ready;
    pointer = await UIPointer.create(engine.world);
    pointer.click(menu.query("#more")!.as(UIButton));
    step(2);
    expect(text(menu, "#count")).toBe("1");
    UIScreens.pop();
    UIScreens.push("menu");
    await menu.ready;
    step();
    expect(text(menu, "#count")).toBe("1");
  });

  it("goes back on the UI cancel action on the top screen", async () => {
    const { menu, results } = await screens();
    UIScreens.push("menu");
    UIScreens.push("results", { matchId: "1" });
    await menu.ready;
    await results.ready;
    pointer = await UIPointer.create(engine.world); // the routing core, which focus and cancel go through
    for (let i = 0; i < 3; i++) {
      step();
      pointer.sync(DT);
    } // the top screen's canvas takes focus
    Input.inject.keyDown("Escape");
    step();
    pointer.sync(DT);
    Input.inject.keyUp("Escape");
    step();
    pointer.sync(DT);
    step();
    expect(UIScreens.current?.name).toBe("menu");
    expect(results.root).toBeNull();
  });
});
