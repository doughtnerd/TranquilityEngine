// The Lightmaps plugin (ADR 0690 §8): listed with both halves; its editor half registers the Lighting panel and the
// `lightmaps` asset kind (a scene's `<scene>.lightmaps/lightmaps.json`) and removes them when deactivated; the panel's
// settings are written to the scene file's `settings.lightmapping` through the SDK as undo steps.
import { afterEach, describe, expect, it } from "vitest";
import { assetKind } from "../../editor/assetBrowser";
import { kindLabel, registeredKind } from "../../editor/assetKindLookup";
import { panels } from "../../editor/contributions";
import { CommandStack, SceneDocument } from "../../editor/document";
import { registeredPanels } from "../../editor/layout/registeredPanels";
import { editor } from "../../editor/sdk";
import { isPluginActive } from "../../editor/sdk/plugins";
import { openScene, type OpenScene } from "../../editor/state";
import { useCoreAssetKinds } from "../../editor/testing";
import { lightmapSettingsJson, sceneLightmapSettings, DEFAULT_LIGHTMAP_SETTINGS } from "../../engine/render/lightmaps/settings";
import { EDITOR_PLUGINS } from "../editor";
import { RUNTIME_PLUGINS } from "../runtime";
import { useEditorPlugins } from "../testEditorPlugins";
import { lightmapsEditorPlugin } from "./editor";
import { lightmapsRuntimePlugin } from "./runtime";

useCoreAssetKinds();
const editorHalf = useEditorPlugins([lightmapsEditorPlugin], "each");
afterEach(() => {
  openScene.value = null;
});

describe("the Lightmaps plugin (ADR 0690 §8)", () => {
  it("is listed with its runtime half, sharing one manifest", () => {
    expect(EDITOR_PLUGINS).toContain(lightmapsEditorPlugin);
    expect(RUNTIME_PLUGINS).toContain(lightmapsRuntimePlugin);
    expect(lightmapsRuntimePlugin.manifest).toBe(lightmapsEditorPlugin.manifest);
    expect(lightmapsEditorPlugin.manifest).toMatchObject({ name: "myco.lightmaps", server: false });
  });

  it("registers the Lighting panel, on demand, and the lightmaps kind for a bake's file only", () => {
    expect(registeredPanels().get("lighting")).toMatchObject({ title: "Lighting", beside: "inspector", owner: { plugin: "myco.lightmaps", pluginTitle: "Lightmaps" } });
    expect(panels.get("lighting")?.onDemand).toBe(true);
    expect(assetKind("scenes/bay.lightmaps/lightmaps.json")).toBe("lightmaps");
    expect(assetKind("Scenes/Bay.LIGHTMAPS/Lightmaps.json")).toBe("lightmaps");
    expect(kindLabel("lightmaps")).toBe("Lightmaps");
    // Only inside a lightmaps folder: another lightmaps.json is plain JSON, the atlases are images.
    expect(assetKind("data/lightmaps.json")).toBe("json");
    expect(assetKind("scenes/bay.lightmaps/light-0.png")).toBe("image");
  });

  it("removes everything when deactivated", () => {
    editorHalf.off();
    expect(isPluginActive("myco.lightmaps")).toBe(false);
    expect(registeredKind("lightmaps")).toBeUndefined();
    expect(assetKind("scenes/bay.lightmaps/lightmaps.json")).toBe("json");
    expect(panels.get("lighting")).toBeUndefined();
    expect(registeredPanels().has("lighting")).toBe(false);
  });
});

describe("scene settings through the SDK (ADR 0690 §5)", () => {
  const openDoc = () => {
    const doc = new SceneDocument({ format: "myco.scene@5", nodes: [] }, "scenes/a.scene.json");
    const scene = { path: doc.path, doc, stack: new CommandStack(doc) } as unknown as OpenScene;
    openScene.value = scene;
    return scene;
  };

  it("writes settings.lightmapping as an undo step, only the keys that differ, and removes it at the defaults", () => {
    const scene = openDoc();
    expect(editor.scene.writeSetting("lightmapping", lightmapSettingsJson({ ...DEFAULT_LIGHTMAP_SETTINGS, samples: 64 }), "Change Lightmapping")).toBeNull();
    expect(scene.doc.toJSON().settings).toEqual({ lightmapping: { samples: 64 } });
    expect(sceneLightmapSettings(scene.doc.settings).samples).toBe(64);
    scene.stack.undo();
    expect(scene.doc.toJSON().settings).toBeUndefined();
    scene.stack.redo();
    expect(editor.scene.writeSetting("lightmapping", lightmapSettingsJson(DEFAULT_LIGHTMAP_SETTINGS), "Change Lightmapping")).toBeNull();
    expect(scene.doc.toJSON().settings).toBeUndefined();
  });

  it("refuses with no scene open", () => {
    expect(editor.scene.writeSetting("lightmapping", { samples: 8 }, "Change Lightmapping")).toMatch(/open a scene/);
  });
});
