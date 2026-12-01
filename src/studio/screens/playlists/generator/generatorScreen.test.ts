// The Library's generator rows over a project in memory (ADR 0567): their kind and preset follow an open generator's
// unsaved edits at once (a file the project holds no value for shows none: generatorEntries.test.ts).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openAssetDocument } from "../../../../editor/assetDocuments";
import { joinPath, openFolderProject, useProjectAssets } from "../../../../editor/projects";
import { activatePlugins, deactivatePlugin, type EditorPlugin } from "../../../../editor/sdk/plugins";
import { currentProject } from "../../../../editor/state";
import { MemoryFileSystem, ROOT } from "../../../../editor/testing";
import { applyBlipPreset } from "../../../../engine/audio/generators/blipPresets";
import { emptyGenerator, emptyGeneratorBody, formatGenerator } from "../../../../engine/audio/generators/format";
import type { GeneratorAsset } from "../../../../engine/audio/generators/types";
import { registerStudioAssetKinds } from "../../../../plugins/audio/editor/studioAssets";
import type { StudioAudioRuntime } from "../../../runtime/studioAudioHost";
import { createRouter } from "../../../shell/route";
import { provideStudio } from "../../../shell/studioServices";
import { closeGeneratorFile, followGeneratorRoute, generatorTarget, libraryGeneratorRows, missingGenerator } from "./generatorScreen";

const plugin: EditorPlugin = { manifest: { name: "studio-generator-rows-test", version: "1.0.0" } as EditorPlugin["manifest"], activate: registerStudioAssetKinds };
beforeAll(() => activatePlugins([plugin]));
afterAll(() => deactivatePlugin(plugin.manifest.name));

const ZAP = "audio/zap.generator.json";
let fs: MemoryFileSystem;

beforeEach(async () => {
  let hash = "#/playlists";
  provideStudio({ router: createRouter({ get: () => hash, set: (h) => void (hash = h), listen: () => () => {} }), runtime: {} as StudioAudioRuntime });
  fs = new MemoryFileSystem();
  fs.files.set(joinPath(ROOT, "project.json"), "{}");
  fs.files.set(joinPath(ROOT, ZAP), formatGenerator(emptyGeneratorBody("synth")));
  const project = await openFolderProject(fs, ROOT);
  useProjectAssets(project);
  currentProject.value = project;
});

afterEach(() => {
  currentProject.value = null;
});

describe("a generator the route names (ADR 0641)", () => {
  // A typed URL (or a stale hand-off) can name a generator the open project lacks: the editor used to stay blank.
  it("is 'not found' when the project doesn't hold it, and Close drops it from the route", () => {
    let hash = "#/playlists?asset=audio%2Fgone.generator.json";
    const router = createRouter({ get: () => hash, set: (h) => void (hash = h), listen: () => () => {} });
    provideStudio({ router, runtime: {} as StudioAudioRuntime });
    const stop = followGeneratorRoute(router.route);
    try {
      expect(generatorTarget.value).toEqual({ kind: "file", path: "audio/gone.generator.json", via: null });
      expect(missingGenerator.value).toBe("audio/gone.generator.json");
      closeGeneratorFile();
      expect(router.route.value.asset).toBeUndefined();
      expect(generatorTarget.value).toBeNull();
      expect(missingGenerator.value).toBeNull();
      router.open({ asset: ZAP }); // one the project holds opens as before
      expect(generatorTarget.value).toEqual({ kind: "file", path: ZAP, via: null });
      expect(missingGenerator.value).toBeNull();
    } finally {
      stop();
      closeGeneratorFile();
    }
  });
});

describe("the Library's generator rows", () => {
  it("show an open generator's unsaved edit before it is written", () => {
    const rows = () => libraryGeneratorRows("").map((r) => [r.name, r.kind, r.preset]);
    expect(rows()).toEqual([["zap", "synth", null]]);
    const doc = openAssetDocument<GeneratorAsset>(currentProject.peek()!, ZAP, "generator");
    doc.edit({ ...emptyGenerator("blip"), ...applyBlipPreset(emptyGeneratorBody("blip"), "coin", 1) });
    expect(fs.files.get(joinPath(ROOT, ZAP))).toContain('"synth"'); // the write is still to come
    expect(rows()).toEqual([["zap", "blip", "coin"]]);
  });
});
