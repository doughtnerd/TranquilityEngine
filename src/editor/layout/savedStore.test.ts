import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { StorageBackend } from "../../engine/platform/Storage";
import { editorPlatform } from "../projectPlace";
import { joinPath } from "../projects";
import { currentProject, status } from "../state";
import { ROOT, closeTestProject, openTestProject, useBuiltinPanels } from "../testing";
import { closePanel, defaultLayout, instancesOf, openTypes } from "./model";
import { addVersion, newLayoutFile, layoutFileText, type LayoutFile } from "./saved";
import {
  activeLayoutFile,
  applyDefaultLayout,
  applySavedLayout,
  deleteLayout,
  layoutModified,
  layoutsWithPanels,
  pluginPanelTypes,
  removePanelsFromLayouts,
  renameLayout,
  restoreLayoutVersion,
  saveLayout,
  saveLayoutAs,
  savedLayouts,
  setLayoutScopes,
  whyNoProjectLayouts,
  whyNoSave,
} from "./savedStore";
import { layout } from "./store";
import { registeredPanels } from "./registeredPanels";

useBuiltinPanels();

/** Per-user storage, the editor's own (in-memory under Node): emptied before each test. */
let storage: StorageBackend;
const typesOf = (l = layout.value) => openTypes(l);
const closeType = (type: string) => (layout.value = closePanel(layout.value, instancesOf(layout.value, type)[0]!, registeredPanels()));

/**
 * Let the editor read the layouts again: opening or closing a project reads them (as does the window
 * regaining focus), over in-memory storage and files, so a task turn finishes the read.
 */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Close any project and read the layouts again, as the editor does when a project closes. */
async function rereadWithoutProject(): Promise<void> {
  await openTestProject();
  closeTestProject();
  await settled();
}

beforeEach(async () => {
  storage = (await editorPlatform()).userStorage;
  for (const key of await storage.list("settings")) await storage.delete("settings", key);
  await rereadWithoutProject(); // nothing from the last test
  applyDefaultLayout();
});
afterEach(() => {
  closeTestProject();
  applyDefaultLayout();
});

describe("saved layouts (ADR 0174)", () => {
  it("saves the working layout as a project file in .layouts/ and lists it; Default can't be saved over", async () => {
    const { fs } = await openTestProject();
    await settled();
    expect(whyNoSave()).toMatch(/Default/);
    closeType("code");
    const file = await saveLayoutAs("Scripting", ["project"]);
    expect(file).toBe("scripting.layout.json");
    const text = fs.files.get(joinPath(ROOT, ".layouts/scripting.layout.json")) as string;
    expect(JSON.parse(text)).toMatchObject({ format: "myco.layout@1", name: "Scripting", head: 1 });
    expect(savedLayouts.value.map((s) => [s.name, !!s.project, !!s.user])).toEqual([["Scripting", true, false]]);
    expect(activeLayoutFile.value).toBe(file);
    expect(layoutModified.value).toBe(false);
  });

  it("Save Layout As with a name a layout already has overwrites that layout in its own file (ADR 0614)", async () => {
    const { fs } = await openTestProject();
    await settled();
    const file = await saveLayoutAs("Scripting", ["project"]);
    closeType("code");
    applyDefaultLayout(); // saving from another layout, as from the menu
    closeType("history");
    // The same name (spaces trimmed, as names are matched), kept for me only: still the same layout.
    expect(await saveLayoutAs("  Scripting ", ["user"])).toBe(file);
    expect(savedLayouts.value.map((s) => s.file)).toEqual(["scripting.layout.json"]);
    expect([...fs.files.keys()].filter((p) => p.includes(".layouts"))).toEqual([joinPath(ROOT, ".layouts/scripting.layout.json")]);
    const saved = savedLayouts.value[0]!;
    expect(saved.newest.versions.map((v) => [v.seq, v.parent])).toEqual([[1, 0], [2, 1]]); // the old arrangement stays a version
    expect(saved.user).toEqual(saved.project); // written where it was kept too, so the copies stay mirrored
    expect(activeLayoutFile.value).toBe(file);
    expect(typesOf()).not.toContain("history");
    expect(layoutModified.value).toBe(false);
    // A name differing in case is another layout.
    expect(await saveLayoutAs("scripting", ["user"])).toBe("scripting-2.layout.json");
  });

  it("saves user layouts to per-user storage, one entry per file", async () => {
    await saveLayoutAs("Mine", ["user"]);
    expect(await storage.list("settings")).toEqual(["layouts/mine.layout.json"]);
    await rereadWithoutProject();
    expect(savedLayouts.value.map((s) => s.name)).toEqual(["Mine"]);
  });

  it("switches between layouts, marks changes, and saves over a layout as a new version", async () => {
    await openTestProject();
    const file = (await saveLayoutAs("Full", ["user", "project"]))!;
    closeType("history");
    expect(layoutModified.value).toBe(true);
    await saveLayout();
    const saved = savedLayouts.value.find((s) => s.file === file)!;
    expect(saved.newest.versions.map((v) => [v.seq, v.parent])).toEqual([[1, 0], [2, 1]]);
    expect(saved.user).toEqual(saved.project); // mirrored
    applyDefaultLayout();
    expect(typesOf()).toContain("history");
    expect(applySavedLayout(file)).toBe(true);
    expect(typesOf()).not.toContain("history");
    await restoreLayoutVersion(file, 1);
    expect(typesOf()).toContain("history");
    expect(savedLayouts.value[0]!.newest.head).toBe(1);
  });

  it("renames (the file follows), moves between places and deletes", async () => {
    const { fs } = await openTestProject();
    await settled();
    const file = (await saveLayoutAs("Audio", ["project"]))!;
    await renameLayout(file, "Mixing");
    expect(fs.files.has(joinPath(ROOT, ".layouts/audio.layout.json"))).toBe(false);
    expect(fs.files.has(joinPath(ROOT, ".layouts/mixing.layout.json"))).toBe(true);
    expect(activeLayoutFile.value).toBe("mixing.layout.json");
    await setLayoutScopes("mixing.layout.json", ["user"]);
    expect(fs.files.has(joinPath(ROOT, ".layouts/mixing.layout.json"))).toBe(false);
    expect(await storage.list("settings")).toEqual(["layouts/mixing.layout.json"]);
    await deleteLayout("mixing.layout.json");
    expect(savedLayouts.value).toEqual([]);
    expect(activeLayoutFile.value).toBeNull();
  });

  it("reads layouts committed to the project, and can't write project layouts in a read-only project", async () => {
    const committed: LayoutFile = newLayoutFile("Team", defaultLayout(registeredPanels()), 1);
    await openTestProject({ ".layouts/team.layout.json": layoutFileText(committed), ".layouts/notes.txt": "x" });
    await settled();
    expect(savedLayouts.value.map((s) => s.name)).toEqual(["Team"]);
    expect(whyNoProjectLayouts(null)).toMatch(/no project/);
  });

  it("won't rename a layout one of whose copies is in a read-only project (the old file would stay beside it)", async () => {
    const { project } = await openTestProject();
    await settled();
    const file = (await saveLayoutAs("Audio", ["user", "project"]))!;
    // The same folder, now read-only (its files still read from the test's folder).
    currentProject.value = new Proxy(project, { get: (target, key) => (key === "canSave" ? false : Reflect.get(target, key, target)) });
    await settled();
    expect(savedLayouts.value.map((s) => [s.file, !!s.user, !!s.project])).toEqual([[file, true, true]]);
    await renameLayout(file, "Mixing");
    expect(savedLayouts.value.map((s) => [s.file, s.name])).toEqual([["audio.layout.json", "Audio"]]);
    expect(await storage.list("settings")).toEqual(["layouts/audio.layout.json"]);
    expect(activeLayoutFile.value).toBe(file);
    expect(status.value?.text).toMatch(/Can't rename the layout “Audio”: this project is read-only/);
  });

  it("finds the layouts holding a plugin's panels, and removes them as a new version", async () => {
    await openTestProject();
    const file = (await saveLayoutAs("With worlds", ["project"]))!;
    expect(layoutsWithPanels(["worlds"]).map((l) => l.name)).toEqual(["Current layout", "With worlds"]);
    await removePanelsFromLayouts(["worlds"], "Removed the Worlds panel");
    expect(typesOf()).not.toContain("worlds");
    const saved = savedLayouts.value.find((s) => s.file === file)!;
    expect(saved.newest.versions.at(-1)!.label).toBe("Removed the Worlds panel");
    expect(saved.newest.head).toBe(2);
    expect(layoutsWithPanels(["worlds"])).toEqual([]);
    // The old arrangement is one Restore away.
    await restoreLayoutVersion(file, 1);
    expect(typesOf()).toContain("worlds");
  });

  it("lists the newer copy of a layout kept in both places", async () => {
    const old = newLayoutFile("Shared", defaultLayout(registeredPanels()), 1);
    const newer = addVersion({ ...old, name: "Shared (team)" }, defaultLayout(registeredPanels()), 50);
    await storage.save("settings", "layouts/shared.layout.json", layoutFileText(old));
    await openTestProject({ ".layouts/shared.layout.json": layoutFileText(newer) });
    await settled();
    expect(savedLayouts.value.map((s) => s.name)).toEqual(["Shared (team)"]);
  });
});

describe("plugin panels in layouts (ADR 0174)", () => {
  it("knows a plugin's panel types from what the layouts remember, even when it was never on", async () => {
    const l = structuredClone(layout.value);
    const id = "11111111-1111-4111-8111-111111111111";
    l.instances[id] = { type: "acme.graph" };
    l.docks[0]!.groups[0]!.panels.push(id);
    l.panelInfo["acme.graph"] = { title: "Acme Graph", plugin: "acme.tools", pluginTitle: "Acme Tools" };
    layout.value = l;
    expect(pluginPanelTypes(["acme.tools"])).toEqual(["acme.graph"]);
    expect(pluginPanelTypes(["other"])).toEqual([]);
    expect(layoutsWithPanels(["acme.graph"]).map((x) => x.name)).toEqual(["Current layout"]);
  });
});
