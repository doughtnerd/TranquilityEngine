// ADR 0616 §3 in the editor: play's records merge into each played scene's warm file through the project's file
// writing, and the Assets panel's "Clear Recorded Warm-up" deletes it.
import { afterEach, describe, expect, it } from "vitest";
import { joinPath, readOnlyProject } from "./projects";
import { clearRecordedWarmUp, saveWarmRecords, warmUpAssetItems } from "./sceneWarmRecording";
import { closeTestProject, openTestProject, ROOT, useCoreAssetKinds } from "./testing";

useCoreAssetKinds();

const SCENE = "scenes/bay.scene.json";
const WARM = "scenes/bay.warm.json";
const cube = { mesh: "builtin:cube", material: "asset:materials/red.material.json", castShadows: false, receiveShadows: true, blended: false };
const buoy = { mesh: "asset:models/flag.obj#Buoy", material: "", castShadows: true, receiveShadows: true, blended: false };
const baseFiles: Record<string, string | Uint8Array> = {
  [SCENE]: JSON.stringify({ format: "myco.scene@1", nodes: [] }),
  "materials/red.material.json": JSON.stringify({ format: "myco.material@1" }),
  "models/flag.obj": new TextEncoder().encode("o Buoy\n"),
};

afterEach(() => closeTestProject());

describe("saving play's warm-up records (ADR 0616 §3)", () => {
  it("writes the scene's warm file, merging records from several Worlds, deduped, without items whose files are gone", async () => {
    const { project, fs } = await openTestProject(baseFiles);
    const gone = { ...cube, material: "asset:materials/gone.material.json" };
    const written = await saveWarmRecords(project, [
      { scene: SCENE, record: { meshes: [cube, gone], effects: ["effects/gone.particles.json"], worldUI: false, phases: { assets: 50 } } },
      { scene: SCENE, record: { meshes: [buoy, { ...cube, blended: true }], effects: [], worldUI: true } },
    ]);
    expect(written).toEqual([WARM]);
    const file = JSON.parse(fs.files.get(joinPath(ROOT, WARM)) as string);
    expect(file).toEqual({ format: "myco.warm@1", meshes: [{ ...cube, blended: true }, buoy], effects: [], worldUI: true, phases: { assets: 50 } });
    expect(project.files).toContain(WARM); // served like any project file

    // The next play merges into it; the same items again change nothing.
    expect(await saveWarmRecords(project, [{ scene: SCENE, record: { meshes: [cube], effects: [], worldUI: false } }])).toEqual([]);
  });

  it("writes a file for a scene whose only missed items are skinned meshes (ADR 0816 §4)", async () => {
    const { project, fs } = await openTestProject(baseFiles);
    const body = { mesh: "asset:models/flag.obj#Buoy", material: "asset:materials/red.material.json", castShadows: true, receiveShadows: true };
    expect(await saveWarmRecords(project, [{ scene: SCENE, record: { meshes: [], effects: [], worldUI: false, skinned: [body] } }, { scene: SCENE, record: { meshes: [], effects: [], worldUI: false, skinned: [{ ...body }] } }])).toEqual([WARM]);
    expect(JSON.parse(fs.files.get(joinPath(ROOT, WARM)) as string)).toEqual({ format: "myco.warm@1", meshes: [], effects: [], worldUI: false, skinned: [body] });
  });

  it("makes no file for a scene that only has phase times, or in a project that can't save", async () => {
    const { project } = await openTestProject(baseFiles);
    expect(await saveWarmRecords(project, [{ scene: SCENE, record: { meshes: [], effects: [], worldUI: false, phases: { assets: 10 } } }])).toEqual([]);
    expect(project.files).not.toContain(WARM);
    const readOnly = readOnlyProject("sample", { values: new Map([[SCENE, { format: "myco.scene@1", nodes: [] }]]), texts: new Map() });
    expect(await saveWarmRecords(readOnly, [{ scene: SCENE, record: { meshes: [cube], effects: [], worldUI: false } }])).toEqual([]);
  });
});

describe("Clear Recorded Warm-up (ADR 0616 §3)", () => {
  it("is offered for a single scene, unavailable until something was recorded, and deletes the warm file", async () => {
    const { project, fs } = await openTestProject(baseFiles);
    const done: string[] = [];
    const item = () => warmUpAssetItems(project, [SCENE], (err, scene) => done.push(err ? `error ${scene}` : scene));
    expect(item()).toHaveLength(1);
    expect(item()[0]!.label).toBe("Clear Recorded Warm-up");
    expect(item()[0]!.whyNot).toMatch(/nothing has been recorded/);
    expect(warmUpAssetItems(project, ["materials/red.material.json"], () => {})).toEqual([]); // not a scene
    expect(warmUpAssetItems(project, [SCENE, "models/flag.obj"], () => {})).toEqual([]); // not a single scene

    await saveWarmRecords(project, [{ scene: SCENE, record: { meshes: [cube], effects: [], worldUI: false } }]);
    expect(item()[0]!.whyNot).toBeNull();
    expect(await clearRecordedWarmUp(project, SCENE)).toBe(true);
    expect(fs.files.has(joinPath(ROOT, WARM))).toBe(false);
    expect(project.files).not.toContain(WARM);
    expect(await clearRecordedWarmUp(project, SCENE)).toBe(false);
  });
});
