// ADR 0695: the editor stores a model's lightmap UVs into the open project only when it can be saved, skips writes that
// wouldn't change the file, and removes the file when asked.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FileSystem } from "../engine/platform/FileSystem";
import { listedFiles } from "./assetBrowser";
import { lightmapUvStore, projectLightmapUvStore, type LightmapUvStoreProject } from "./lightmapUvStore";
import { joinPath } from "./projectPaths";
import { ROOT, closeTestProject, openTestProject } from "./testing";

function project(canSave = true) {
  const files = new Map<string, Uint8Array>();
  const p = {
    canSave,
    root: "/p",
    fileSystem: { readBinary: async (path: string) => files.get(path.replace("/p/", ""))! } as unknown as FileSystem,
    sizeOf: (path: string) => files.get(path)?.length,
    writeBinary: vi.fn(async (path: string, bytes: Uint8Array) => void files.set(path, bytes)),
    deleteFile: vi.fn(async (path: string) => void files.delete(path)),
  } satisfies LightmapUvStoreProject;
  return { p, files };
}

describe("the editor's lightmap UV store", () => {
  it("writes into a project it can save, once per change", async () => {
    const { p, files } = project();
    const store = lightmapUvStore(() => p);
    await store("models/a.glb.lightmapuv", Uint8Array.of(1, 2, 3, 4));
    expect(Array.from(files.get("models/a.glb.lightmapuv")!)).toEqual([1, 2, 3, 4]);
    await store("models/a.glb.lightmapuv", Uint8Array.of(1, 2, 3, 4));
    expect(p.writeBinary).toHaveBeenCalledTimes(1);
    await store("models/a.glb.lightmapuv", Uint8Array.of(1, 2, 3, 5));
    expect(p.writeBinary).toHaveBeenCalledTimes(2);
    await store("models/a.glb.lightmapuv", null);
    expect(files.has("models/a.glb.lightmapuv")).toBe(false);
    await store("models/a.glb.lightmapuv", null);
    expect(p.deleteFile).toHaveBeenCalledTimes(1);
  });

  it("leaves a read-only project (a sample) and no project alone", async () => {
    const { p } = project(false);
    await lightmapUvStore(() => p)("models/a.glb.lightmapuv", Uint8Array.of(1));
    expect(p.writeBinary).not.toHaveBeenCalled();
    await expect(lightmapUvStore(() => null)("models/a.glb.lightmapuv", Uint8Array.of(1))).resolves.toBeUndefined();
  });
});

describe("a model's stored lightmap UVs in the project", () => {
  afterEach(closeTestProject);

  it("are written into the open project, unlisted, and follow the model when it moves, is copied or deleted", async () => {
    const { project, fs } = await openTestProject({ "models/a.glb": Uint8Array.of(0), "models/a.glb.meta.json": '{ "format": "myco.import@1" }' });
    await projectLightmapUvStore()("models/a.glb.lightmapuv", Uint8Array.of(7, 7));
    expect(project.files).toContain("models/a.glb.lightmapuv");
    expect(listedFiles(project.files).filter((f) => f.startsWith("models/"))).toEqual(["models/a.glb"]);
    const onDisk = (path: string) => fs.files.has(joinPath(ROOT, path));

    await project.move("models/a.glb", "models/b.glb");
    expect(["models/b.glb.lightmapuv", "models/b.glb.meta.json"].every(onDisk)).toBe(true);
    expect(onDisk("models/a.glb.lightmapuv")).toBe(false);
    expect(project.files).toContain("models/b.glb.lightmapuv");

    await project.copyFile("models/b.glb", "models/c.glb");
    expect(onDisk("models/c.glb.lightmapuv") && onDisk("models/b.glb.lightmapuv")).toBe(true);

    await project.deleteFile("models/c.glb");
    expect(onDisk("models/c.glb.lightmapuv") || onDisk("models/c.glb.meta.json")).toBe(false);
    expect(project.files).not.toContain("models/c.glb.lightmapuv");
  });
});
