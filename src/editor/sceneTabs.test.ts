import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { signal } from "@preact/signals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Engine, GameObject, Input } from "../engine";
import { MemoryStorage, type StorageNamespace, type StorageValue } from "../engine/platform/Storage";
import { SetField } from "./document";
import type { HistoryLocation } from "./historyPersistence";
import { OrbitCamera } from "./OrbitCamera";
import { sceneOpenMigrations } from "./contributions";
import { createSceneTabs, tabsToClose, type SceneTabs } from "./sceneTabs";
import { sceneDebugView } from "./sceneTools";
import { openScene, openScenes, sceneCamera, selectedKeys, status, type OpenScene } from "./state";
import { select } from "./inspectorTarget";
import { HierarchyView } from "./hierarchyView";
import { setMember } from "./signalSets";
import { DEMO_SCENE, demoAssets, demoSettings, sampleProject } from "./testing";
import type { ConfirmOptions } from "./confirm";

const tabs = ["a", "b", "c", "d"];
const dirty = (t: string) => t === "b" || t === "d";

describe("tabsToClose", () => {
  it("closes by mode", () => {
    expect(tabsToClose(tabs, "c", "this", dirty)).toEqual(["c"]);
    expect(tabsToClose(tabs, "c", "others", dirty)).toEqual(["a", "b", "d"]);
    expect(tabsToClose(tabs, "c", "all", dirty)).toEqual(tabs);
    expect(tabsToClose(tabs, "b", "right", dirty)).toEqual(["c", "d"]);
    expect(tabsToClose(tabs, "c", "left", dirty)).toEqual(["a", "b"]);
    expect(tabsToClose(tabs, "a", "saved", dirty)).toEqual(["a", "c"]);
  });
  it("closes nothing to the right of the last tab", () => {
    expect(tabsToClose(tabs, "d", "right", dirty)).toEqual([]);
    expect(tabsToClose(tabs, "a", "left", dirty)).toEqual([]);
  });
});

function deferred<T>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** Per-user history storage in memory whose reads can be held back, counting writes. */
class GatedStorage extends MemoryStorage {
  gate: Promise<void> | null = null;
  saves = 0;
  override async load(ns: StorageNamespace, key: string): Promise<StorageValue | undefined> {
    if (this.gate) await this.gate;
    return super.load(ns, key);
  }
  override async save(ns: StorageNamespace, key: string, value: StorageValue): Promise<void> {
    this.saves++;
    return super.save(ns, key, value);
  }
}

const PREFAB = "prefabs/pipe-pair.prefab.json";
const tick = () => new Promise((r) => setTimeout(r, 0));
const setBirdY = (scene: OpenScene, y: number) => scene.stack.execute(new SetField("bird", "engine.Transform", "position", [-4, y, 0]));
const birdY = (scene: OpenScene) => (scene.doc.fieldValue("bird", "engine.Transform", "position") as number[])[1];

describe("scene tabs (ADR 0026, 0027)", () => {
  let engine: Engine;
  let storage: GatedStorage;
  let sceneTabs: SceneTabs;
  /** Titles of the dialogs asked, in order. */
  let asked: string[];
  /** How the scripted confirm answers. */
  let answer: (options: ConfirmOptions) => Promise<{ ok: boolean }>;
  let switches: number;
  /** What stopping play does besides counting (a test writes "Keep values" into the open tab). */
  let onSwitch: () => void;
  const project = sampleProject(); // read-only: its histories go to per-user storage

  beforeEach(async () => {
    Input.reset();
    engine = await Engine.create({ headless: true, kind: "editor", project: demoSettings(), assets: demoAssets() });
    sceneCamera.value = OrbitCamera.create(GameObject.create("SceneCamera", { parent: engine.world.root }));
    storage = new GatedStorage();
    asked = [];
    answer = async () => ({ ok: true });
    switches = 0;
    onSwitch = () => {};
    status.value = null;
    sceneTabs = createSceneTabs({
      world: () => engine.world,
      history: { project: () => project, location: signal<HistoryLocation>("user"), platform: async () => ({ fs: null, userStorage: storage }) },
      confirm: (options) => {
        asked.push(options.title);
        return answer(options);
      },
      beforeSwitch: () => {
        switches++;
        onSwitch();
      },
    });
  });

  afterEach(async () => {
    await sceneTabs.settled();
    await sceneTabs.closeAll();
    engine.dispose();
    sceneCamera.value = null;
  });

  it("opens a scene focused on the origin and a prefab focused on its nodes", async () => {
    const orbit = sceneCamera.value!;
    orbit.focus([5, 5, 5]);
    await sceneTabs.open(DEMO_SCENE);
    expect(orbit.focusPoint.toArray()).toEqual([0, 0, 0]);

    await sceneTabs.open("prefabs/ground.prefab.json"); // its node sits at y = -13
    expect(orbit.focusPoint.y).toBeCloseTo(-13);
    expect(orbit.focusPoint.x).toBeCloseTo(0);
  });

  it("keeps each tab's draw mode (ADR 0674): a new tab opens shaded, a tab switched back to shows what it showed", async () => {
    await sceneTabs.open(DEMO_SCENE);
    const main = openScene.value!;
    expect(sceneDebugView.value).toBe("none");
    sceneDebugView.value = "overdraw";
    await sceneTabs.open(PREFAB);
    const prefab = openScene.value!;
    expect(sceneDebugView.value).toBe("none"); // not carried into the new tab
    sceneTabs.activate(main);
    expect(sceneDebugView.value).toBe("overdraw");
    sceneTabs.activate(prefab);
    expect(sceneDebugView.value).toBe("none");
    // Not saved in the scene: the document holds no trace of it.
    expect(JSON.stringify(main.doc.toJSON())).not.toContain("overdraw");
    expect(main.stack.canUndo).toBe(false); // nor an edit
  });

  it("keeps each tab's Hierarchy rows open or closed on their own", async () => {
    const view = new HierarchyView();
    await sceneTabs.open(DEMO_SCENE);
    setMember(view.collapsed, "pair", true);
    setMember(view.expanded, "pipe", true);
    await sceneTabs.open(PREFAB);
    // Another scene's nodes of the same ids aren't closed or opened by the first tab's rows.
    expect(view.collapsed.value.has("pair")).toBe(false);
    expect(view.expanded.value.has("pipe")).toBe(false);
    setMember(view.collapsed, "top", true);
    await sceneTabs.open(DEMO_SCENE);
    expect([...view.collapsed.value]).toEqual(["pair"]);
    expect([...view.expanded.value]).toEqual(["pipe"]);
  });

  it("opens, switches between, closes and closes all tabs, each keeping its view", async () => {
    await sceneTabs.open(DEMO_SCENE);
    const main = openScene.value!;
    expect(openScenes.value).toEqual([main]);
    expect(main.sync.nodeFor("bird")).toBeTruthy();
    select(["bird"]);

    await sceneTabs.open(PREFAB);
    const prefab = openScene.value!;
    expect(openScenes.value).toEqual([main, prefab]);
    expect(main.sync.nodeFor("bird")).toBeFalsy(); // put aside: no nodes in the World
    expect(selectedKeys.value).toEqual([]);

    await sceneTabs.open(DEMO_SCENE); // open already: switches to its tab
    expect(openScene.value).toBe(main);
    expect(openScenes.value).toEqual([main, prefab]);
    expect(main.sync.nodeFor("bird")).toBeTruthy();
    expect(selectedKeys.value).toEqual(["bird"]);

    setBirdY(main, 7);
    sceneTabs.activate(prefab);
    expect(openScene.value).toBe(prefab);
    sceneTabs.activate(main);
    expect(birdY(main)).toBe(7); // unsaved changes stay with the tab
    expect(main.sync.nodeFor("bird")!.transform!.position.y).toBe(7);

    answer = async () => ({ ok: false });
    expect(await sceneTabs.close([main])).toBe(0);
    expect(asked).toEqual(["Close main.scene.json?"]);
    expect(openScenes.value).toEqual([main, prefab]);

    answer = async () => ({ ok: true });
    expect(await sceneTabs.close([main])).toBe(1);
    expect(openScenes.value).toEqual([prefab]);
    expect(openScene.value).toBe(prefab); // its neighbour
    expect(await sceneTabs.close([main])).toBe(0); // closed already

    await sceneTabs.open(DEMO_SCENE);
    expect(openScenes.value.map((s) => s.path)).toEqual([PREFAB, DEMO_SCENE]);
    expect(switches).toBeGreaterThan(0); // play mode stops before the tab changes

    await sceneTabs.closeAll();
    expect(openScenes.value).toEqual([]);
    expect(openScene.value).toBeNull();
    expect(engine.world.root.children.map((c) => c.name)).toEqual(["SceneCamera"]); // only the editor's own tools are left
  });

  it("closing the played tab stops play first: kept values land in the open tab and count as unsaved changes", async () => {
    await sceneTabs.open(DEMO_SCENE);
    const main = openScene.value!;
    onSwitch = () => {
      // Play mode's stop writes "Keep values" into the active tab (playSession.ts writeKeptValues).
      const active = openScene.peek();
      if (active && openScenes.peek().includes(active)) setBirdY(active, 9);
      onSwitch = () => {};
    };
    answer = async () => ({ ok: false });
    expect(await sceneTabs.close([main])).toBe(0);
    expect(asked).toEqual(["Close main.scene.json?"]); // the kept values made it dirty
    expect(openScene.value).toBe(main);
    expect(birdY(main)).toBe(9);
  });

  it("a scene still loading its history isn't a tab yet; closing every tab meanwhile opens nothing and saves nothing", async () => {
    const migrated: string[] = [];
    const off = sceneOpenMigrations.register({ id: "test.migration", failure: "migrate", migrate: async (s) => void migrated.push(s.path) });
    try {
      await sceneTabs.open(DEMO_SCENE);
      await sceneTabs.settled();
      expect(migrated).toEqual([DEMO_SCENE]);
      const main = openScene.value!;

      const gate = deferred<void>();
      storage.gate = gate.promise;
      const opening = sceneTabs.open(PREFAB);
      const again = sceneTabs.open(PREFAB); // opening it twice makes one tab
      await tick(); // the history is loading now
      expect(openScene.value).toBe(main);
      expect(openScenes.value).toEqual([main]);
      await sceneTabs.closeAll();
      storage.gate = null;
      gate.resolve();
      await Promise.all([opening, again]);
      await sceneTabs.settled();
      expect(openScenes.value).toEqual([]);
      expect(migrated).toEqual([DEMO_SCENE]);

      const saves = storage.saves;
      setBirdY(main, 3); // closed: its edits aren't written
      await tick();
      await tick();
      expect(storage.saves).toBe(saves);

      await sceneTabs.open(PREFAB);
      await sceneTabs.open(PREFAB);
      expect(openScenes.value.map((s) => s.path)).toEqual([PREFAB]);
      openScene.value!.stack.execute(new SetField("top", "engine.Transform", "position", [0, 1, 0])); // an open tab's are
      await vi.waitFor(() => expect(storage.saves).toBeGreaterThan(saves));
    } finally {
      off();
    }
  });

  it("an edit can't race the saved history's load: the unsaved changes are still offered back (ADR 0316)", async () => {
    await sceneTabs.open(DEMO_SCENE);
    await sceneTabs.settled();
    setBirdY(openScene.value!, 5);
    expect(await sceneTabs.close([openScene.value!])).toBe(1); // the change stays in the history
    await sceneTabs.settled();

    const gate = deferred<void>();
    storage.gate = gate.promise;
    const opening = sceneTabs.open(DEMO_SCENE);
    await tick(); // the history is loading now
    // Whatever tab is showing can be edited; it mustn't be the one whose history is still loading.
    const showing = openScene.value;
    if (showing) setBirdY(showing, 9);
    storage.gate = null;
    gate.resolve();
    await opening;
    await sceneTabs.settled();
    expect(status.value?.text ?? "").not.toContain("changed outside the editor");
    expect(asked).toEqual(["Close main.scene.json?", "Restore unsaved changes?"]);
    expect(birdY(openScene.value!)).toBe(5);
  });

  it("a scene that fails to open brings the previous tab back", async () => {
    await sceneTabs.open(DEMO_SCENE);
    const main = openScene.value!;
    select(["bird"]);
    await sceneTabs.open("scenes/missing.scene.json");
    expect(status.value?.kind).toBe("error");
    expect(status.value?.text).toContain("Couldn't open scenes/missing.scene.json");
    expect(openScene.value).toBe(main);
    expect(openScenes.value).toEqual([main]);
    expect(main.sync.nodeFor("bird")).toBeTruthy();
    expect(selectedKeys.value).toEqual(["bird"]);
  });

  it("offers unsaved changes back on reopening, and ignores the answer once the tab has closed", async () => {
    await sceneTabs.open(DEMO_SCENE);
    await sceneTabs.settled();
    const first = openScene.value!;
    const savedY = birdY(first);
    setBirdY(first, 5);
    expect(await sceneTabs.close([first])).toBe(1); // "close without saving": the change stays in the history
    await sceneTabs.settled();

    await sceneTabs.open(DEMO_SCENE);
    await sceneTabs.settled();
    const second = openScene.value!;
    expect(asked).toEqual(["Close main.scene.json?", "Restore unsaved changes?"]);
    expect(birdY(second)).toBe(5); // restored while open
    expect(status.value?.text).toBe(`Restored the unsaved changes to ${DEMO_SCENE}.`);
    setBirdY(second, 6);
    expect(await sceneTabs.close([second])).toBe(1);
    await sceneTabs.settled();

    const restore = deferred<{ ok: boolean }>();
    answer = (options) => (options.title.startsWith("Restore") ? restore.promise : Promise.resolve({ ok: true }));
    status.value = null;
    await sceneTabs.open(DEMO_SCENE);
    const third = openScene.value!;
    await vi.waitFor(() => expect(asked.filter((t) => t.startsWith("Restore"))).toHaveLength(2));
    expect(third.stack.dirty).toBe(false);
    expect(await sceneTabs.close([third])).toBe(1);
    restore.resolve({ ok: true });
    await sceneTabs.settled();
    expect(birdY(third)).toBe(savedY); // not restored into the closed tab
    expect(status.value).toBeNull();
  });
});

describe("the scene tabs are the only writer of openScene and openScenes", () => {
  const SRC = resolve(__dirname, "..");
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) return files(p);
      return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !/\.d\.ts$/.test(name) ? [p] : [];
    });

  it("writes them in one place, in sceneTabs.ts", () => {
    const writes = files(SRC).flatMap((f) =>
      [...readFileSync(f, "utf8").matchAll(/\bopenScenes?\.value\s*=(?!=)/g)].map((m) => `${relative(SRC, f).replaceAll("\\", "/")}: ${m[0].replace(/\s*=$/, "")}`),
    );
    expect(writes.sort()).toEqual(["editor/sceneTabs.ts: openScene.value", "editor/sceneTabs.ts: openScenes.value"]);
  });
});
