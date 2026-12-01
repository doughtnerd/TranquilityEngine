// Booting the editor's plugins (ADR 0134) keeps the saved layout's plugin panels, even though plugin
// modules load the layout store before they are activated.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// The editor's module graph, loaded once while the file is collected (outside any test's time): each test then imports
// it afresh (`vi.resetModules`), which evaluates the modules again but no longer transforms them.
import "../corePanels";
import "./editorBoot";
import "../../plugins/catalogue";

const KEY = "myco.editor.layout";

beforeEach(() => {
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("editorBoot", () => {
  it("restores a saved layout's Shader Graph and Sky tabs", async () => {
    await import("../corePanels");
    const { activatePanel, defaultLayout, instancesOf, movePanel } = await import("../layout/model");
    const { registeredPanels } = await import("../layout/registeredPanels");
    const { applyEditorPlugins } = await import("./editorPlugins");
    const { FIRST_PARTY_MANIFESTS } = await import("../../plugins/catalogue");
    applyEditorPlugins(undefined);
    const start = defaultLayout(registeredPanels());
    const [shaderGraph] = instancesOf(start, "shadergraph");
    const [hierarchy] = instancesOf(start, "hierarchy");
    const saved = JSON.stringify(activatePanel(movePanel(start, shaderGraph!, { kind: "tab", group: "hierarchy" }), "sky", registeredPanels()));
    applyEditorPlugins(FIRST_PARTY_MANIFESTS.map((m) => m.name)); // every plugin off again
    vi.resetModules();

    const storage = new Map([[KEY, saved]]);
    vi.stubGlobal("localStorage", { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v) });
    await import("../corePanels"); // as main.tsx boots: the built-in panels, then the plugins
    await import("./editorBoot");
    const { layout } = await import("../layout/store");
    const { openTypes } = await import("../layout/model");
    const panels = openTypes(layout.value);
    expect(panels).toContain("shadergraph");
    expect(panels).toContain("sky");
    expect(layout.value.docks.flatMap((d) => d.groups).find((g) => g.panels.includes(hierarchy!))!.panels).toEqual([hierarchy, shaderGraph]);
    expect(layout.value.panelInfo.shadergraph?.title).toBe("Shader Graph");
    expect(JSON.parse(storage.get(KEY)!)).toEqual(layout.value); // and remembered as it is
  });
});
