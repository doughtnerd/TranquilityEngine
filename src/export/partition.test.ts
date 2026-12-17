// ADR 0786 §1.3 (wave 4, T33): the export ships a partitioned scene's build as `project/<scene>.partition/`, listed in
// the manifest (so the player finds `<scene>.partition/partition.json` and streams), replacing any older build the
// project held there; the Node exporter takes the build from the editor's cache when it is current, else builds it and
// fills the cache.
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Assets } from "../engine/scene/Assets";
import { partitionBuildPaths } from "../engine/scene/partition/files";
import { readArchiveToc } from "../engine/scene/partition/cellFile";
import { MANIFEST_FILE, type GameManifest } from "./format";
import { partitionedScenes, withPartitions, type BuildPartition } from "./partition";
import { nodePartitionBuilder } from "./partitionNode";
import type { WebBuildPlan } from "./webBuild";

const CITY = "scenes/city.scene.json";
const PLAIN = "scenes/menu.scene.json";
const partitioned = (enabled = true) => JSON.stringify({ format: "myco.scene@6", settings: { partition: { enabled, cellSize: 64 } }, nodes: [] });

function plan(files: string[]): WebBuildPlan {
  const manifest = { files: [...files].sort() } as unknown as GameManifest;
  return { manifest, copies: files, generated: new Map([[MANIFEST_FILE, "{}"]]) };
}

describe("the export's partition step (ADR 0786 §1.3)", () => {
  it("finds only scenes whose partition is on", async () => {
    const texts: Record<string, string> = { [CITY]: partitioned(), [PLAIN]: partitioned(false), "scenes/bad.scene.json": "{" };
    const scenes = await partitionedScenes(plan([CITY, PLAIN, "scenes/bad.scene.json", "images/a.png"]), async (p) => texts[p] ?? "");
    expect(scenes).toEqual([CITY]);
  });

  it("ships the build as <scene>.partition/, in the manifest, replacing an older one the project held", async () => {
    const texts: Record<string, string> = { [CITY]: partitioned(), [PLAIN]: partitioned(false) };
    const old = "scenes/city.partition/hlod.mycocells";
    const built: string[] = [];
    const build: BuildPartition = async (scene) => {
      built.push(scene);
      return { built: true, files: [{ path: "partition.json", bytes: new Uint8Array([123, 125]) }, { path: "cells.mycocells", bytes: new Uint8Array(40) }, { path: "persistent.scene.json", bytes: new Uint8Array([123, 125]) }] };
    };
    const lines: string[] = [];
    const out = await withPartitions(plan([CITY, PLAIN, old]), async (p) => texts[p] ?? "", build, (l) => lines.push(l));
    expect(built).toEqual([CITY]);
    expect([...out.binaries!.keys()].sort()).toEqual(["project/scenes/city.partition/cells.mycocells", "project/scenes/city.partition/partition.json", "project/scenes/city.partition/persistent.scene.json"]);
    expect(out.copies).toEqual([CITY, PLAIN]);
    expect(out.manifest.files).toEqual(["scenes/city.partition/cells.mycocells", "scenes/city.partition/partition.json", "scenes/city.partition/persistent.scene.json", CITY, PLAIN]);
    expect(JSON.parse(out.generated.get(MANIFEST_FILE)!).files).toEqual(out.manifest.files);
    expect(lines[0]).toMatch(/city\.scene\.json: partition built, 3 files/);
    // The player finds it where the export put it.
    const source = Assets.fromObject({ "scenes/city.partition/partition.json": {} });
    Assets.addSource(source);
    try {
      expect(partitionBuildPaths(CITY)?.cells).toBe("scenes/city.partition/cells.mycocells");
    } finally {
      Assets.removeSource(source);
    }
  });

  it("leaves a plan without partitioned scenes alone, and stops the export when a build fails", async () => {
    const p = plan([PLAIN]);
    expect(await withPartitions(p, async () => partitioned(false), async () => ({ built: true, files: [] }))).toBe(p);
    await expect(withPartitions(plan([CITY]), async () => partitioned(), async () => Promise.reject(new Error("no models")))).rejects.toThrow(/city\.scene\.json is partitioned, but its partition couldn't be built: no models/);
  });
});

describe("the Node exporter's partition builds (ADR 0786 §1.3)", () => {
  let dir = "";
  const sources: ReturnType<typeof Assets.fromObject>[] = [];
  afterEach(() => {
    for (const s of sources.splice(0)) Assets.removeSource(s);
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  const serveScene = (x: number, hlod: string | null = null) => {
    const scene = {
      format: "myco.scene@6",
      settings: { partition: { enabled: true, cellSize: 64, hlod } },
      nodes: [{ id: "crate", name: "Crate", components: [{ type: "engine.Transform", data: { position: [x, 0, 10] } }, { type: "engine.MeshRenderer", data: { mesh: "builtin:cube" } }] }],
    };
    const s = Assets.fromObject({ [CITY]: scene, "scenes/city.hlod.json": { layers: [{ name: "far", builder: "approximate", cells: 4, loadRange: "always", texel: 0.5 }] } });
    Assets.addSource(s);
    sources.push(s);
  };

  it("builds into the editor's cache, reuses it while the scene is unchanged, and builds again when it changes", async () => {
    dir = mkdtempSync(join(tmpdir(), "myco-export-partition-"));
    const builder = nodePartitionBuilder({ root: dir, scripts: [] });
    serveScene(10);
    const first = await builder(CITY);
    expect(first.built).toBe(true);
    expect(first.files.map((f) => f.path).sort()).toEqual(["cells.mycocells", "partition.json", "persistent.scene.json"]);
    expect(readArchiveToc(first.files.find((f) => f.path === "cells.mycocells")!.bytes).entries.length).toBe(1);
    const cache = join(dir, ".myco", "partition");
    expect(readdirSync(cache)).toHaveLength(1);
    const again = await builder(CITY);
    expect(again.built).toBe(false);
    expect(again.files.map((f) => Array.from(f.bytes))).toEqual(first.files.map((f) => Array.from(f.bytes)));
    // The crate moves to another cell: the cache is stale, so it builds again (beside the old one).
    for (const s of sources.splice(0)) Assets.removeSource(s);
    serveScene(100);
    const moved = await builder(CITY);
    expect(moved.built).toBe(true);
    expect(readdirSync(cache)).toHaveLength(2);
    expect(existsSync(join(cache, readdirSync(cache)[0]!, "partition.json"))).toBe(true);
  }, 60_000);

  it("builds the HLOD proxies a scene's settings name, in its own thread, and ships hlod.mycocells (ADR 0786 §2.3)", async () => {
    dir = mkdtempSync(join(tmpdir(), "myco-export-partition-"));
    serveScene(10, "asset:scenes/city.hlod.json");
    const built = await nodePartitionBuilder({ root: dir, scripts: [] })(CITY);
    expect(built.files.map((f) => f.path).sort()).toEqual(["cells.mycocells", "hlod.mycocells", "partition.json", "persistent.scene.json"]);
    const manifest = JSON.parse(new TextDecoder().decode(built.files.find((f) => f.path === "partition.json")!.bytes)) as { hlodCells: { key: string }[] };
    expect(manifest.hlodCells.map((h) => h.key)).toEqual(["0,0,0"]);
    const again = await nodePartitionBuilder({ root: dir, scripts: [] })(CITY); // the cache holds the HLODs too
    expect(again.built).toBe(false);
    expect(again.files.map((f) => f.path).sort()).toContain("hlod.mycocells");
  }, 60_000);
});
