import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { joinPath, openFolderProject, type EditorProject } from "../../../../editor/projects";
import { currentProject, status } from "../../../../editor/state";
import { MemoryFileSystem, ROOT } from "../../../../editor/testing";
import { followPropertyRename } from "./propertyRenames";

const FX = "fx/a.particles.json";
const SCENE = "scenes/main.scene.json";
const PREFAB = "prefabs/torch.prefab.json";
const OUTER = "prefabs/brazier.prefab.json";
let fs: MemoryFileSystem;
let project: EditorProject;
const json = (path: string) => JSON.parse(String(fs.files.get(joinPath(ROOT, path))));
const put = (path: string, value: unknown) => fs.files.set(joinPath(ROOT, path), JSON.stringify(value, null, 2));
const system = (effect: string, overrides?: Record<string, unknown>) => ({ type: "engine.ParticleSystem", data: { effect: `asset:${effect}`, ...(overrides ? { overrides } : {}) } });
const node = (scene: string, id: string) => json(scene).nodes.find((n: { id: string }) => n.id === id);

beforeEach(async () => {
  fs = new MemoryFileSystem();
  put("project.json", { mainScene: SCENE });
  put(FX, { format: "myco.particles@2", properties: [{ name: "Speed", type: "float", value: 1, exposed: true }], systems: [], nodes: [], edges: [] });
  put(PREFAB, { format: "myco.scene@5", nodes: [{ id: "root", name: "Torch", components: [system(FX, { Speed: 2 })] }] });
  put(OUTER, { format: "myco.scene@5", nodes: [{ id: "root", name: "Brazier" }, { id: "t", parent: "root", prefab: PREFAB }] });
  put(SCENE, {
    format: "myco.scene@5",
    nodes: [
      { id: "a", name: "A", components: [system(FX, { Speed: 3, Other: 1 })] },
      { id: "b", name: "B", components: [system("fx/other.particles.json", { Speed: 4 })] },
      { id: "c", prefab: PREFAB, overrides: [{ component: "engine.ParticleSystem", field: "overrides", value: { Speed: 5 } }] },
      {
        id: "d",
        prefab: PREFAB,
        overrides: [
          { component: "engine.ParticleSystem", field: "effect", value: "asset:fx/other.particles.json" },
          { component: "engine.ParticleSystem", field: "overrides", value: { Speed: 6 } },
        ],
      },
      { id: "e", prefab: OUTER, overrides: [{ target: ["t"], component: "engine.ParticleSystem", field: "overrides", value: { Speed: 7 } }] },
    ],
  });
  project = await openFolderProject(fs, ROOT);
  currentProject.value = project;
});

afterEach(() => {
  currentProject.value = null;
  status.value = null;
});

describe("following a particle effect's property rename into ParticleSystem overrides (ADR 0620)", () => {
  it("renames the override key on systems drawing the effect, in scenes and prefabs, and leaves other effects' alone", async () => {
    const changed = await followPropertyRename(project, FX, "Speed", "Rate");
    expect(changed.sort()).toEqual([PREFAB, SCENE].sort());
    expect(node(SCENE, "a").components[0].data.overrides).toEqual({ Rate: 3, Other: 1 });
    expect(node(SCENE, "b").components[0].data.overrides).toEqual({ Speed: 4 });
    expect(node(PREFAB, "root").components[0].data.overrides).toEqual({ Rate: 2 });
  });

  it("follows prefab instances' overrides by the effect they draw: the prefab's, the instance's own, a nested prefab's", async () => {
    await followPropertyRename(project, FX, "Speed", "Rate");
    expect(node(SCENE, "c").overrides[0].value).toEqual({ Rate: 5 });
    expect(node(SCENE, "d").overrides[1].value).toEqual({ Speed: 6 }); // the instance draws another effect
    expect(node(SCENE, "e").overrides[0].value).toEqual({ Rate: 7 });
    expect(status.value?.text).toBe("Renamed the Speed override to Rate in 2 files.");
  });
});
