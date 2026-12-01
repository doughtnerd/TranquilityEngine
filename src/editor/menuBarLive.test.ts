// The menu bar's live state (ADR 0550): what Edit's clipboard items act on follows the editor focus, in whichever
// editor window it is (ADR 0174), as the Assets panel's own keys do.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lastAssetBrowser, openFolder, resetAssetBrowser } from "./assetSelection";
import { selectAssets } from "./inspectorTarget";
import { liveMenuState } from "./menuBarLive";
import { openFolderProject, useProjectAssets } from "./projects";
import { currentProject } from "./state";
import { ROOT, demoFolder, useCoreAssetKinds } from "./testing";
import { registerEditorWindow } from "./windows/editorWindows";

useCoreAssetKinds();

type Listener = (e: Event) => void;

/** An editor window (a detached panel window, ADR 0174), registered as the editor registers one; `focus` focuses an element in it. */
function editorWindow() {
  const listeners = new Map<string, Listener[]>();
  const document = {
    addEventListener: (type: string, l: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), l]),
    removeEventListener: (type: string, l: Listener) => listeners.set(type, (listeners.get(type) ?? []).filter((x) => x !== l)),
    querySelector: () => null,
  };
  const win = { document } as unknown as Window;
  (win as { window: unknown }).window = win;
  const close = registerEditorWindow(win);
  const focus = (target: unknown) => {
    for (const l of listeners.get("focusin") ?? []) l({ target } as unknown as Event);
  };
  return { close, focus };
}

/** An element inside a root matching `root` (".asset-browser", ".hierarchy"), as `closest` sees it. */
const inside = (root: string) => ({ closest: (sel: string) => (sel.split(",").some((s) => s.trim() === root) ? {} : null) });

const cleanups: (() => void)[] = [];

beforeEach(async () => {
  const project = await openFolderProject(demoFolder(), ROOT);
  useProjectAssets(project);
  currentProject.value = project;
  resetAssetBrowser();
});

afterEach(() => {
  cleanups.splice(0).forEach((c) => c());
  currentProject.value = null;
});

describe("Edit's clipboard items (ADR 0241)", () => {
  it("act on the Assets panel's files while it has the focus, in a detached window too, and on the nodes after a press elsewhere", () => {
    openFolder("images");
    selectAssets(["images/background.png"]);
    expect(lastAssetBrowser.value.folder.value).toBe("images");
    const detached = editorWindow();
    cleanups.push(detached.close);

    detached.focus(inside(".asset-browser"));
    const assets = liveMenuState().assets;
    expect(assets).not.toBeNull(); // it was null: the menu read the main window's focus, so Delete removed nodes
    expect(assets!.copy).toBeNull();

    detached.focus(inside(".hierarchy"));
    expect(liveMenuState().assets).toBeNull();
  });
});
