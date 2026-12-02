// ADR 0568: the Pirates HUD's steady-frame work, the headless tripwire for the e2e frame-time check (ADR 0422, 0522).
// King of Pirates (samples/pirates) played from its own bootstrap into a practice match with seeded randomness, then
// frames as the player runs them (the Engine steps, then the renderer's UI core syncs and lays the World out). Wall-clock
// time swings several-fold with machine load; the work a frame does doesn't, so this pins the work: element restyles
// (the host's styler), style resolutions and selector matches (the cascade), attribute writes (the Svelte renderer into
// the host) and UI syncs, counted with spies on the functions the engine itself calls. The bounds are about twice
// today's counts, so a real regression (a lost cache, a subtree restyled every frame) trips them and machine load never
// does: without ADR 0522's skipped unchanged attribute writes the HUD restyles 19.9 elements a frame and matches 3546
// selectors, and this fails.
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { Assets, Engine, Lobby, SceneInstance } from "../index";
import { UIButton } from "../ui/components";
import { UICore } from "../ui/UICore";
import { UIHostStyler } from "../ui/host/hostStyler";
import { UIHostTree } from "../ui/host/hostTree";
import * as cascade from "../ui/document/cascade";
import * as selectorMatch from "../ui/document/selectorMatch";
import * as coreProperties from "../ui/coreProperties";
import { UIView } from "../../plugins/ui/runtime/UIView";
import type { World } from "../core/World";
import { readProject } from "../../node/projectFolder";
import { serveSampleUI } from "./sampleUI";
import { UIPointer } from "./uiPointer";
import "../../server/websocketServer"; // the Node "websocket" transport, which can listen
// The sample's scripts, registered as loading the project's scripts would (ADR 0031).
import "../../../samples/pirates/scripts/data";
import "../../../samples/pirates/scripts/systems";
import "../../../samples/pirates/scripts/client";
import "../../../samples/pirates/scripts/bots";
import "../../../samples/pirates/scripts/navigation";
import "../../../samples/pirates/scripts/rules";
import "../../../samples/pirates/scripts/weather";
import "../../../samples/pirates/scripts/seaMarks";
import "../../../samples/pirates/scripts/behaviors/Bolt";
import "../../../samples/pirates/scripts/behaviors/Actors";
import "../../../samples/pirates/scripts/behaviors/Splash";
import "../../../samples/pirates/scripts/behaviors/Surf";
import "../../../samples/pirates/scripts/behaviors/FollowCamera";
import { Hud } from "../../../samples/pirates/scripts/behaviors/Hud";
import { Menu } from "../../../samples/pirates/scripts/behaviors/Menu";
import "../../../samples/pirates/scripts/behaviors/MenuBackdrop";
import "../../../samples/pirates/scripts/lobby";
import "../../../samples/pirates/scripts/hudService";

const SAMPLE = fileURLToPath(new URL("../../../samples/pirates", import.meta.url));
const STEP = 1 / 60;
const WARM_UP = 300;
const MEASURED = 600;

const engines: Engine[] = [];
const pointers: UIPointer[] = [];
afterEach(() => {
  for (const p of pointers.splice(0)) p.dispose();
  Lobby.disconnect();
  for (const e of engines.splice(0)) e.dispose();
  Assets.clearSources();
  vi.restoreAllMocks();
});

const settle = () => new Promise<void>((r) => setTimeout(r, 0));
const sceneOf = (w: World) => w.sceneNodes[0]?.getBehavior(SceneInstance)?.source ?? null;

it("the Pirates HUD's steady frame in a running match does no more UI work than its tripwire", { timeout: 300_000 }, async () => {
  // A seeded Math.random, so every run plays the same match (bots, weather, spawns).
  let seed = 12345;
  vi.spyOn(Math, "random").mockImplementation(() => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const project = await readProject(SAMPLE);
  Assets.addSource(project.assets);
  serveSampleUI(import.meta.glob("../../../samples/pirates/ui/*.svelte", { eager: true }));
  const engine = await Engine.create({ headless: true, project: project.settings });
  engines.push(engine);
  const stepUntil = async (done: () => boolean) => {
    for (let i = 0; i < 5000 && !done(); i++) {
      engine.step(STEP);
      if (i % 5 === 0) await settle();
    }
    expect(done()).toBe(true);
  };

  // Practice, from the menu's button: a private room against bots, then the match client World with its HUD.
  await stepUntil(() => Lobby.state === "lobby");
  const menu = engine._world("Menu")!;
  const menuUI = menu._componentsOfType(Menu)[0].node.getBehavior(UIView)!;
  await menuUI.ready;
  const menuPointer = await UIPointer.create(menu);
  menuPointer.click(menuUI.query("#practice")!.as(UIButton));
  await stepUntil(() => Lobby.state === "match");
  menuPointer.dispose();
  const client = engine._world("Match 1 Client")!;
  await stepUntil(() => sceneOf(client) !== null);
  const hud = client._componentsOfType(Hud)[0].node.getBehavior(UIView)!;
  await hud.ready;
  const pointer = await UIPointer.create(client);
  pointers.push(pointer);

  const frames = async (n: number) => {
    for (let i = 0; i < n; i++) {
      engine.step(STEP);
      pointer.sync(STEP);
      if (i % 10 === 0) await settle();
    }
  };
  await frames(WARM_UP);
  expect(hud.query("#clock")?.rect(), "the HUD is laid out").toBeTruthy();

  const spies = {
    syncs: vi.spyOn(UICore.prototype, "sync"),
    restyles: vi.spyOn(UIHostStyler.prototype, "resolve"),
    attributeWrites: vi.spyOn(UIHostTree.prototype, "setAttributes"),
    resolveStyle: vi.spyOn(cascade, "resolveStyle"),
    matchSelector: vi.spyOn(selectorMatch, "matchSelector"),
    // ADR 0667: elements whose layout properties were applied (only changed ones and their subtrees).
    propertyApplies: vi.spyOn(coreProperties, "applyProperties"),
  };
  await frames(MEASURED);
  const perFrame = Object.fromEntries(Object.entries(spies).map(([k, s]) => [k, s.mock.calls.length / MEASURED])) as Record<keyof typeof spies, number>;
  console.log(`[pirates HUD steady frame] ${JSON.stringify(perFrame)}`);

  // Measured 2026-11-30 (two runs; the match's timers make them differ by a few per cent): restyles 6.8–7.0,
  // resolveStyle 6.8–7.0, attribute writes 7.5–7.6, selector matches 1076–1105 a frame. ADR 0667 (2026-12-02): selector
  // rules indexed by id and class, inline-style-only restyles reusing their matched rules, the minimap drawn on a canvas
  // and the core applying only changed elements' properties: restyles 1.4–1.7, resolveStyle 1.4–1.7, attribute writes
  // 5.1–5.8, selector matches 4.7–5.3, property applies 0.6 a frame (every laid-out element before). The HUD then fed
  // Svelte through fact stores and `$derived` (ADR 0667's pattern): attribute writes 8.2, most of them unchanged sets the
  // host skips (a derived value re-run to the same result), selector matches 6.1. Raise a bound with a
  // reason in the ADR when a feature needs the work (CLAUDE.md: a tripwire against accidental growth, not a design limit).
  expect(perFrame.syncs, "one UI sync a frame").toBe(1);
  expect(perFrame.restyles, "element restyles a frame").toBeLessThan(4);
  expect(perFrame.resolveStyle, "style resolutions a frame").toBeLessThan(4);
  expect(perFrame.attributeWrites, "attribute writes a frame").toBeLessThan(12);
  expect(perFrame.matchSelector, "selector matches a frame").toBeLessThan(12);
  expect(perFrame.propertyApplies, "elements whose layout properties are applied a frame").toBeLessThan(3);
});
