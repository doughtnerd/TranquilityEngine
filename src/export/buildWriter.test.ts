import { describe, expect, it } from "vitest";
import { MemoryFileSystem } from "../editor/memoryFs";
import { fileSystemFolder, writeWebBuild, type BuildFolder, type FileSource, type WriteBuildOptions } from "./buildWriter";
import { MANIFEST_FORMAT } from "./format";
import type { ImageTranscoder } from "./images";
import { ExportError, type WebBuildPlan } from "./webBuild";

// The build writer (ADR 0296), the one suite for what the Node exporter and the editor's Build /
// Export write: on an in-memory folder through the platform FileSystem adapter.

const OUT = "C:\\Out\\game";
const PLAYER_LIST = JSON.stringify({ files: ["assets/player-x.js", "myco.js", "player.html"] });

/** A file source over a record, counting reads by path. */
function source(files: Record<string, string | Uint8Array>): FileSource & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    read: async (path) => {
      reads.push(path);
      const v = files[path];
      if (v === undefined) throw new Error(`no ${path}`);
      return v;
    },
  };
}

const sidecar = (o: object) => JSON.stringify({ format: "myco.import@1", ...o });
const PNG = new Uint8Array(400).fill(7);

function plan(copies: string[] = ["project.json", "images/big.png", "images/big.png.meta.json", "images/small.png", "music/a.mp3"]): WebBuildPlan {
  return {
    manifest: { format: MANIFEST_FORMAT, name: "Game", mainScene: null, files: copies, scripts: [] },
    copies,
    generated: new Map([["game.json", "{}\n"], ["code/scripts/a.js", "export {};\n"]]),
  };
}

/** Halves an image that has a maxSize, at a quarter of the bytes. */
const halve: ImageTranscoder = async (bytes, r) => ({ bytes: new Uint8Array(bytes.length / 4), width: r.maxSize || 100, height: r.maxSize || 100, sourceWidth: 100, sourceHeight: 100 });

/** `folder`, noting each path written. */
const recording = (folder: BuildFolder, writes: string[]): BuildFolder => ({
  ...folder,
  writeText: (path, text) => (writes.push(path), folder.writeText(path, text)),
  writeBytes: (path, bytes) => (writes.push(path), folder.writeBytes(path, bytes)),
});

function setup(extra: Partial<WriteBuildOptions> & { playerFiles?: Record<string, string | Uint8Array> } = {}) {
  const fs = new MemoryFileSystem();
  const project = source({
    "project.json": '{ "name": "Game" }',
    "images/big.png": PNG,
    "images/big.png.meta.json": sidecar({ maxSize: 50 }),
    "images/small.png": new Uint8Array([1, 2, 3]),
    "music/a.mp3": new Uint8Array([9, 9]),
  });
  const player = source(extra.playerFiles ?? { "files.json": PLAYER_LIST, "assets/player-x.js": "// player", "myco.js": "export {};", "player.html": "<title>player</title>" });
  const progress: [number, number][] = [];
  const writes: string[] = [];
  const options: WriteBuildOptions = {
    project,
    player,
    playerWhere: "the test player",
    folder: recording(fileSystemFolder(fs, OUT), writes),
    platform: "web",
    transcode: halve,
    bake: async () => ({ bytes: new Uint8Array([77]), dropped: [] }),
    progress: (done, total) => progress.push([done, total]),
    ...extra,
  };
  const file = (p: string) => fs.files.get(`${OUT}\\${p.replace(/\//g, "\\")}`);
  return { fs, project, player, progress, options, file, writes };
}

describe("writeWebBuild", () => {
  it("writes the player (its page as index.html), the project's files, the generated and baked files, with progress", async () => {
    const { options, file, progress } = setup();
    const written = await writeWebBuild(plan([...plan().copies, "models/crate.obj"]), { ...options, project: source({ "project.json": "{}", "images/big.png": PNG, "images/big.png.meta.json": sidecar({}), "images/small.png": new Uint8Array([1]), "music/a.mp3": new Uint8Array([2]), "models/crate.obj": "o crate\n" }) });
    expect(file("index.html")).toEqual(new TextEncoder().encode("<title>player</title>"));
    expect(file("player.html")).toBeUndefined();
    expect(file("myco.js")).toBeInstanceOf(Uint8Array);
    expect(file("assets/player-x.js")).toBeDefined();
    expect(file("project/project.json")).toBe("{}"); // text the source holds as text stays text
    expect(file("project/music/a.mp3")).toEqual(new Uint8Array([2]));
    expect(file("project/models/crate.obj")).toBe("o crate\n");
    expect(file("code/scripts/a.js")).toBe("export {};\n");
    expect(file("project/models/crate.obj.mycomesh")).toEqual(new Uint8Array([77]));
    expect(written.manifest.files).toContain("models/crate.obj.mycomesh");
    expect(JSON.parse(file("game.json") as string)).toEqual(written.manifest);
    const total = 3 + written.copies.length + written.generated.size + written.binaries!.size;
    expect(progress.map(([d]) => d)).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    expect(progress.every(([, t]) => t === total)).toBe(true);
  });

  it("writes a model's cluster file beside its baked model when the bake made one, and lists it (ADR 0781 §2)", async () => {
    const { options, file } = setup();
    const models = { "project.json": "{}", "models/crate.obj": "o crate\n", "models/rock.obj": "o rock\n" };
    const bake = async (path: string) => ({ bytes: new Uint8Array([77]), dropped: [], clusters: path === "models/rock.obj" ? new Uint8Array([1, 2, 3, 4]) : null });
    const written = await writeWebBuild(plan(["project.json", "models/crate.obj", "models/rock.obj"]), { ...options, project: source(models), bake });
    expect(file("project/models/rock.obj.mycoclusters")).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(written.manifest.files).toContain("models/rock.obj.mycoclusters");
    expect(file("project/models/crate.obj.mycoclusters")).toBeUndefined();
    expect(written.manifest.files).not.toContain("models/crate.obj.mycoclusters");
    expect(written.manifest.files).toContain("models/crate.obj.mycomesh");
  });

  it("leaves out a model's .sdf when its baked file carries the fields, and ships it when it doesn't (ADR 0784 §1)", async () => {
    const { options, file, project } = setup();
    const models = { "project.json": "{}", "models/crate.obj": "o crate\n", "models/crate.obj.sdf": new Uint8Array([5]), "models/rock.obj": "o rock\n", "models/rock.obj.sdf": new Uint8Array([6]) };
    const bake = async (path: string) => ({ bytes: new Uint8Array([77]), dropped: [], carriesFields: path === "models/crate.obj" });
    const written = await writeWebBuild(plan(Object.keys(models)), { ...options, project: source(models), bake });
    expect(file("project/models/crate.obj.sdf")).toBeUndefined();
    expect(written.manifest.files).not.toContain("models/crate.obj.sdf");
    expect(project.reads).not.toContain("models/crate.obj.sdf");
    expect(file("project/models/rock.obj.sdf")).toEqual(new Uint8Array([6]));
    expect(written.manifest.files).toContain("models/rock.obj.sdf");
  });

  it("writes a processed image once, in place of its copy, without reading the original for the copy", async () => {
    const { options, file, project, progress, writes } = setup();
    await writeWebBuild(plan(), options);
    expect(file("project/images/big.png")).toEqual(new Uint8Array(100)); // processed
    expect(JSON.parse(file("project/images/big.png.meta.json") as string)).toMatchObject({ maxSize: 50, sourceSize: [100, 100] });
    expect(file("project/images/small.png")).toEqual(new Uint8Array([1, 2, 3])); // no sidecar: as it is
    expect(project.reads.filter((p) => p === "images/big.png")).toEqual(["images/big.png"]); // read once, to process it
    expect(writes.filter((w) => w.includes("big.png")).sort()).toEqual(["project/images/big.png", "project/images/big.png.meta.json"]);
    expect(new Set(writes).size).toBe(writes.length); // each file once
    expect(progress.at(-1)).toEqual([writes.length, writes.length]);
  });

  it("checks the player before anything in the folder is touched: an earlier build survives a broken player", async () => {
    const { options, fs, file } = setup();
    await writeWebBuild(plan(), options);
    fs.files.set(`${OUT}\\stale.txt`, "old");
    const before = new Map(fs.files);
    for (const playerFiles of [{} as Record<string, string>, { "files.json": "not json" }, { "files.json": JSON.stringify({ files: ["myco.js"] }) }]) {
      const broken = setup({ playerFiles }).options;
      const err = await writeWebBuild(plan(), { ...broken, folder: fileSystemFolder(fs, OUT) }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ExportError);
      expect((err as Error).message).toMatch(/game player in the test player/);
      expect(fs.files).toEqual(before);
    }
    expect(file("stale.txt")).toBe("old");
  });

  it("replaces an earlier build, and refuses a folder holding something else before baking or reading anything", async () => {
    const { options, fs, file, project } = setup();
    await writeWebBuild(plan(), options);
    fs.files.set(`${OUT}\\stale.txt`, "old");
    fs.files.set(`${OUT}\\project\\gone.png`, new Uint8Array([1]));
    await writeWebBuild(plan(), options);
    expect(file("stale.txt")).toBeUndefined();
    expect(file("project/gone.png")).toBeUndefined();
    expect(file("game.json")).toBeDefined();

    fs.files.set("C:\\Mine\\notes.txt", "mine");
    project.reads.length = 0;
    let baked = 0;
    const refused = writeWebBuild(plan(["project.json", "models/a.obj"]), { ...options, folder: fileSystemFolder(fs, "C:\\Mine"), bake: async () => (baked++, { bytes: new Uint8Array(), dropped: [] }) });
    await expect(refused).rejects.toThrow(/"C:\\Mine" isn't empty and doesn't hold an earlier build/);
    expect(fs.files.get("C:\\Mine\\notes.txt")).toBe("mine");
    expect([baked, project.reads.length]).toEqual([0, 0]);
  });

  it("writes into an empty or missing folder", async () => {
    const { options, fs, file } = setup();
    await fs.mkdir(OUT);
    await writeWebBuild(plan(), options);
    expect(file("index.html")).toBeDefined();
    const { options: fresh, file: freshFile } = setup();
    await writeWebBuild(plan(), fresh);
    expect(freshFile("game.json")).toBeDefined();
  });

  it("a desktop package: the web build in web/, an earlier package cleared but for its Rust cache", async () => {
    const { options, fs, file } = setup();
    const desktop = { ...options, web: "web", keep: ["src-tauri/target"], kind: "desktop", platform: "desktop" as const };
    fs.files.set(`${OUT}\\notes.txt`, "mine");
    await expect(writeWebBuild(plan(), desktop)).rejects.toThrow(/doesn't hold an earlier desktop build/);
    fs.files.delete(`${OUT}\\notes.txt`);

    await writeWebBuild(plan(), desktop);
    expect(file("web/index.html")).toBeDefined();
    expect(file("web/project/project.json")).toBeDefined();
    expect(file("index.html")).toBeUndefined();
    fs.files.set(`${OUT}\\README.txt`, "readme");
    fs.files.set(`${OUT}\\src-tauri\\tauri.conf.json`, "{}");
    fs.files.set(`${OUT}\\src-tauri\\target\\release\\game.exe`, new Uint8Array([1]));
    await writeWebBuild(plan(), desktop);
    expect(file("README.txt")).toBeUndefined();
    expect(file("src-tauri/tauri.conf.json")).toBeUndefined();
    expect(file("src-tauri/target/release/game.exe")).toEqual(new Uint8Array([1]));
    expect(file("web/game.json")).toBeDefined();
  });

  it("ADR 0376: a release build leaves out the player's debug link files; a build with debugging on ships them", async () => {
    const playerFiles = {
      "files.json": JSON.stringify({ files: ["assets/host-x.js", "assets/player-x.js", "assets/topic-y.js", "myco.js", "player.html"], debug: ["assets/host-x.js", "assets/topic-y.js"] }),
      "assets/host-x.js": "// the debug link",
      "assets/topic-y.js": "// the animation topic",
      "assets/player-x.js": "// player",
      "myco.js": "export {};",
      "player.html": "<title>player</title>",
    };
    const release = setup({ playerFiles });
    await writeWebBuild(plan(), release.options);
    expect(release.player.reads).not.toContain("assets/host-x.js");
    expect(release.file("assets/host-x.js")).toBeUndefined();
    expect(release.file("assets/topic-y.js")).toBeUndefined();
    expect(release.file("assets/player-x.js")).toBeDefined();
    expect(release.writes.some((w) => /host-x|topic-y/.test(w))).toBe(false);

    const debug = setup({ playerFiles });
    const p = plan();
    await writeWebBuild({ ...p, manifest: { ...p.manifest, debug: { link: "ws://localhost:7790/myco-debug" } } }, debug.options);
    expect(debug.file("assets/host-x.js")).toBeDefined();
    expect(debug.file("assets/topic-y.js")).toBeDefined();
  });

  it("names a project file it can't read", async () => {
    const { options } = setup();
    await expect(writeWebBuild(plan(["project.json", "missing.png"]), options)).rejects.toThrow(/Couldn't read missing\.png from the project/);
  });

  it("writes a partitioned scene's build as project/<scene>.partition/ through its partition port (ADR 0786 §1.3)", async () => {
    const scene = JSON.stringify({ format: "myco.scene@6", settings: { partition: { enabled: true } }, nodes: [] });
    const { options, file } = setup({ project: source({ "scenes/city.scene.json": scene }) });
    const written = await writeWebBuild(plan(["scenes/city.scene.json"]), {
      ...options,
      partition: async () => ({ built: false, files: [{ path: "partition.json", bytes: new TextEncoder().encode("{}") }, { path: "cells.mycocells", bytes: new Uint8Array([5, 6]) }] }),
    });
    expect(file("project/scenes/city.partition/cells.mycocells")).toEqual(new Uint8Array([5, 6]));
    expect(file("project/scenes/city.partition/partition.json")).toEqual(new TextEncoder().encode("{}"));
    expect(written.manifest.files).toContain("scenes/city.partition/partition.json");
  });
});

describe("writeWebBuild's texture means (ADR 0821 gap 15)", () => {
  const material = (o: object) => JSON.stringify({ format: "myco.material@1", shader: "lit", ...o });
  const files: Record<string, string | Uint8Array> = {
    "project.json": "{}",
    "materials/wall.material.json": material({ texture: "asset:textures/wall.png", emissionMap: "textures/glow.png" }),
    "materials/sign.material.json": material({ texture: "asset:textures/wall.png", normalMap: "textures/normal.png" }),
    "materials/odd.material.json": material({ texture: "textures/missing.png", emissionMap: "textures/packed.ktx2" }),
    "materials/torn.material.json": material({ texture: "textures/torn.png" }),
    "materials/broken.material.json": "{ nope",
    "textures/wall.png": new Uint8Array(400).fill(1),
    "textures/wall.png.meta.json": sidecar({ maxSize: 50 }),
    "textures/glow.png": new Uint8Array([2]),
    "textures/normal.png": new Uint8Array([3]),
    "textures/unused.png": new Uint8Array([4]),
    "textures/torn.png": new Uint8Array([9]),
    "textures/packed.ktx2": new Uint8Array([5]),
  };
  /** A mean that tells which image it was asked for (its first byte), in numbers no float holds exactly. */
  function means() {
    const asked: number[] = [];
    const mean = async (bytes: Uint8Array) => {
      asked.push(bytes[0]!);
      if (bytes[0] === 9) throw new Error("not an image");
      return Float32Array.of(bytes[0]! / 10, 1 / 3, 0.25, 1);
    };
    return { asked, mean };
  }
  const read = (text: unknown) => JSON.parse(text as string) as { textureMeans?: Record<string, number[]> };

  it("writes the mean of each image a material colours with into game.json, from the image as the project has it", async () => {
    const { options, file } = setup();
    const { asked, mean } = means();
    const written = await writeWebBuild(plan(Object.keys(files)), { ...options, project: source(files), mean });
    const table = read(file("game.json")).textureMeans!;
    expect(Object.keys(table)).toEqual(["textures/glow.png", "textures/wall.png"]);
    // The numbers read back as the floats the mean gave.
    expect(Float32Array.from(table["textures/wall.png"]!)).toEqual(Float32Array.of(0.1, 1 / 3, 0.25, 1));
    expect(Float32Array.from(table["textures/glow.png"]!)).toEqual(Float32Array.of(0.2, 1 / 3, 0.25, 1));
    expect(written.manifest.textureMeans).toEqual(table);
    expect(read(file("game.json"))).toEqual(written.manifest);
    // One image a line: the table stays small.
    expect(file("game.json") as string).toMatch(/"textures\/glow\.png": \[[^\n\]]+\],?\n/);
    // Each colour image once (the wall's source, though the build ships it processed); nothing else.
    expect(asked.sort()).toEqual([1, 2, 9]);
    expect(file("project/textures/wall.png")).toEqual(new Uint8Array(100));
    expect(written.manifest.files).toEqual(plan(Object.keys(files)).manifest.files); // the table is no file of the build
  });

  it("writes no table without a mean, or when no material colours with an image", async () => {
    const { options, file } = setup();
    const written = await writeWebBuild(plan(Object.keys(files)), { ...options, project: source(files) });
    expect(written.manifest.textureMeans).toBeUndefined();
    expect(file("game.json")).toBe("{}\n"); // the plan's own
    const { asked, mean } = means();
    const plain = await writeWebBuild(plan(), { ...options, mean });
    expect(plain.manifest.textureMeans).toBeUndefined();
    expect(file("game.json")).toBe("{}\n");
    expect(asked).toEqual([]);
  });

  it("gives the bake the mean for the images a model stores, and adds the project images its surfaces colour with", async () => {
    const { options, file } = setup();
    const { asked, mean } = means();
    const models = { ...files, "models/crate.obj": "o crate\n" };
    const stored: unknown[] = [];
    const bake = async (_path: string, imageMean?: (bytes: Uint8Array) => Promise<ArrayLike<number> | null>) => {
      stored.push(await imageMean?.(new Uint8Array([7])));
      return { bytes: new Uint8Array([77]), dropped: [], colourTextures: ["textures/unused.png", "textures/gone.png"] };
    };
    await writeWebBuild(plan(Object.keys(models)), { ...options, project: source(models), bake, mean });
    expect(stored).toEqual([Array.from(read(file("game.json")).textureMeans!["textures/unused.png"]!).map((v, i) => (i === 0 ? Number(Math.fround(0.7).toPrecision(9)) : v))]);
    expect(Object.keys(read(file("game.json")).textureMeans!)).toEqual(["textures/glow.png", "textures/unused.png", "textures/wall.png"]);
    expect(asked.sort()).toEqual([1, 2, 4, 7, 9]);
    // Without a mean the bake gets none.
    stored.length = 0;
    await writeWebBuild(plan(Object.keys(models)), { ...options, project: source(models), bake });
    expect(stored).toEqual([undefined]);
  });
});
