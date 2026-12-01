import { signal } from "@preact/signals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Engine, GameObject, Input } from "../engine";
import { MemoryStorage } from "../engine/platform/Storage";
import type { HistoryLocation } from "./historyPersistence";
import { OrbitCamera } from "./OrbitCamera";
import { createSceneTabs, type SceneTabs } from "./sceneTabs";
import { openScene, openScenes, sceneCamera } from "./state";
import { DEMO_SCENE, demoAssets, demoSettings, sampleProject } from "./testing";

// Open Prefab switches tabs through the session; here the session's tab calls go to a scene-tabs instance of the test's own.
const host = vi.hoisted(() => ({ tabs: null as SceneTabs | null }));
vi.mock("./session", () => ({
  switchScene: (path: string) => host.tabs!.open(path),
}));

const { backFromPrefab, openPrefabFrom, prefabOrigin } = await import("./prefabTabs");

const PREFAB = "prefabs/ground.prefab.json";

describe("prefab tabs (ADR 0122)", () => {
  let engine: Engine;
  let tabs: SceneTabs;

  beforeEach(async () => {
    Input.reset();
    engine = await Engine.create({ headless: true, kind: "editor", project: demoSettings(), assets: demoAssets() });
    sceneCamera.value = OrbitCamera.create(GameObject.create("SceneCamera", { parent: engine.world.root }));
    const project = sampleProject();
    tabs = createSceneTabs({
      world: () => engine.world,
      history: { project: () => project, location: signal<HistoryLocation>("user"), platform: async () => ({ fs: null, userStorage: new MemoryStorage() }) },
      confirm: async () => ({ ok: true }),
    });
    host.tabs = tabs;
  });

  afterEach(async () => {
    await tabs.settled();
    await tabs.closeAll();
    engine.dispose();
    sceneCamera.value = null;
  });

  it("leads back to the scene a prefab was opened from", async () => {
    await tabs.open(DEMO_SCENE);
    const instance = openScene.value!.doc.nodes.find((n) => n.prefab === PREFAB)!;
    await openPrefabFrom([instance.id]);
    expect(openScene.value?.path).toBe(PREFAB);
    expect(prefabOrigin()).toBe(DEMO_SCENE);
    await backFromPrefab();
    expect(openScene.value?.path).toBe(DEMO_SCENE);
  });

  it("forgets where a prefab was opened from once its tab closes and it opens again on its own", async () => {
    await tabs.open(DEMO_SCENE);
    const instance = openScene.value!.doc.nodes.find((n) => n.prefab === PREFAB)!;
    await openPrefabFrom([instance.id]);
    await tabs.close(openScenes.value.filter((s) => s.path === PREFAB));
    await tabs.open(PREFAB); // opened normally (the Assets panel), not with Open Prefab
    expect(openScene.value?.path).toBe(PREFAB);
    expect(prefabOrigin()).toBeNull();
  });
});
