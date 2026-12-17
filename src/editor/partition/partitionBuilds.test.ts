// ADR 0786 §1.8 (T26): the World Partition panel's Build caches the build in the project's .myco/partition/<hash>/
// and serves it so play mode streams it; a later session reads the cache back; the map and the scene view's debug
// lines come from the manifest; a cell's nodes are what clicking it selects.
import { afterEach, describe, expect, it } from "vitest";
import { Assets } from "../../engine/scene/Assets";
import { partitionBuildPaths } from "../../engine/scene/partition/files";
import { CellStateCode } from "../../engine/scene/partition/types";
import { scene } from "../../engine/scene/sceneBuilder";
import { buildScenePartition, currentPartitionHash, editorPartitionBuilder, forgetPartitionBuilds, loadCachedPartition, sceneBuilds, type PartitionProject } from "./partitionBuilds";
import { partitionOverlay } from "./partitionOverlay";
import { cellNodeKeys, partitionLines, partitionMap } from "./partitionView";
import type { ThemeTokens } from "../theme";

const SCENE = "scenes/city.scene.json";

/** A folder in memory. */
function folder() {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>();
  const fs: NonNullable<PartitionProject["fileSystem"]> = {
    exists: async (p) => files.has(p) || dirs.has(p),
    mkdir: async (p) => void dirs.add(p),
    writeBinary: async (p, d) => void files.set(p, d.slice()),
    readBinary: async (p) => files.get(p)!,
  };
  return { files, fs };
}

function project(fs: PartitionProject["fileSystem"]): PartitionProject {
  const file = scene("city")
    .node("lamp", (n) => n.component("engine.Transform", { position: [130, 0, 10] }).component("engine.MeshRenderer", { mesh: "builtin:cube" }))
    .node("sign", (n) => n.component("engine.Transform", { position: [140, 0, 20] }).component("engine.MeshRenderer", { mesh: "builtin:cube" }))
    .node("far", (n) => n.component("engine.Transform", { position: [10, 0, 300] }).component("engine.MeshRenderer", { mesh: "builtin:cube" }))
    .toJSON();
  const assets = Assets.fromObject({ [SCENE]: { ...file, settings: { partition: { enabled: true, levels: 1 } } } });
  Assets.clearSources();
  Assets.addSource(assets);
  return { root: "/proj", fileSystem: fs, assets, scripts: new Map() };
}

afterEach(() => {
  forgetPartitionBuilds();
  Assets.clearSources();
});

describe("the editor's partition builds (ADR 0786 §1.8)", () => {
  it("builds into the project's cache and serves it for play, then reads it back in a later session", async () => {
    const { files, fs } = folder();
    const p = project(fs);
    expect(partitionBuildPaths(SCENE)).toBeNull();
    const built = await buildScenePartition(p, SCENE);
    const dir = `/proj/.myco/partition/${built.hash}`;
    expect([...files.keys()].sort()).toEqual([`${dir}/cells.mycocells`, `${dir}/partition.json`, `${dir}/persistent.scene.json`]);
    expect(built.hash).toBe(currentPartitionHash(p, SCENE));
    const paths = partitionBuildPaths(SCENE)!;
    expect(paths.folder).toBe(`.myco/partition/${built.hash}`);
    expect(Assets.json(paths.manifest)).toEqual(built.manifest);
    expect(sceneBuilds.value.get(SCENE)).toBe(built);
    // Clicking cell 0,1,0 selects its nodes.
    expect(cellNodeKeys(built.build!.classification, built.scene!, "0,1,0")).toEqual(["lamp", "sign"]);
    // A later session: nothing served until the cache is read back.
    forgetPartitionBuilds();
    expect(partitionBuildPaths(SCENE)).toBeNull();
    const again = (await loadCachedPartition(p, SCENE))!;
    expect(again.manifest).toEqual(built.manifest);
    expect(again.build).toBeNull();
    expect(again.bytes).toBe(built.bytes);
    expect(partitionBuildPaths(SCENE)?.folder).toBe(paths.folder);
    // A project in memory builds and serves, and has no cache to read.
    forgetPartitionBuilds();
    const memory = project(null);
    await buildScenePartition(memory, SCENE);
    expect(partitionBuildPaths(SCENE)).not.toBeNull();
    expect(await loadCachedPartition(memory, SCENE)).toBeNull();
  });

  it("gives Export this session's build, else the cache's, else a new one, always of the scene as it is now (ADR 0786 §1.3)", async () => {
    const { files, fs } = folder();
    const p = project(fs);
    const exportStep = editorPartitionBuilder(p);
    const first = await exportStep(SCENE);
    expect(first.built).toBe(true);
    expect(first.files.map((f) => f.path).sort()).toEqual(["cells.mycocells", "partition.json", "persistent.scene.json"]);
    const hash = currentPartitionHash(p, SCENE)!;
    expect(files.has(`/proj/.myco/partition/${hash}/partition.json`)).toBe(true); // cached, as the panel's Build
    const again = await exportStep(SCENE);
    expect(again).toEqual({ files: first.files, built: false }); // this session's
    forgetPartitionBuilds();
    const later = await editorPartitionBuilder(p)(SCENE); // a later session: the cache
    expect(later.built).toBe(false);
    expect(later.files.map((f) => [f.path, f.bytes.byteLength]).sort()).toEqual(first.files.map((f) => [f.path, f.bytes.byteLength]).sort());
    // The scene changes: its build is stale, so Export builds it again.
    const changed = Assets.json<{ nodes: unknown[] }>(SCENE)!;
    Assets.addSource(Assets.fromObject({ [SCENE]: { ...changed, nodes: changed.nodes.slice(0, 1) } }));
    const rebuilt = await editorPartitionBuilder(p)(SCENE);
    expect(rebuilt.built).toBe(true);
    expect(currentPartitionHash(p, SCENE)).not.toBe(hash);
  });

  it("refuses a scene that isn't partitioned", async () => {
    const p = project(null);
    Assets.addSource(Assets.fromObject({ "scenes/plain.scene.json": scene("plain").toJSON() }));
    await expect(buildScenePartition(p, "scenes/plain.scene.json")).rejects.toThrow(/no partition settings/);
  });

  it("maps the cells and draws their borders by level, by state while playing, and HLOD borders by layer", async () => {
    const built = await buildScenePartition(project(null), SCENE);
    const m = { ...built.manifest, hlodCells: [{ layer: 1, key: "1,0,0", bounds: [0, 2, 0, 512, 3, 512] as const, offset: 0, length: 4 }] };
    const map = partitionMap(m);
    expect(map.cells.map((c) => [c.key, c.square])).toEqual([
      ["0,0,2", [0, 256, 128, 384]],
      ["0,1,0", [128, 0, 256, 128]],
    ]);
    expect(map.extent).toEqual([0, 0, 512, 512]);
    expect(map.maxBytes).toBe(Math.max(...m.cells.map((c) => c.length)));
    expect(partitionLines(m, "none", null)).toEqual([]);
    const lines = partitionLines(m, "cells", (i) => (i === 0 ? CellStateCode.ACTIVE : CellStateCode.LOADING));
    expect(lines.map((l) => l.token)).toEqual(["success", "warning"]);
    expect(lines[1]!.points[0]).toEqual([129, m.cells[1]!.bounds[1], 1]); // inset 1 m, at the content's floor
    expect(partitionLines(m, "cells", null).map((l) => l.token)).toEqual(["accent", "accent"]);
    expect(partitionLines(m, "hlod", null)).toEqual([{ points: [[1.5, 2, 1.5], [510.5, 2, 1.5], [510.5, 2, 510.5], [1.5, 2, 510.5]], token: "link" }]);
    const tokens = { accent: "#102030", success: "#00ff00", warning: "#ffaa00" } as unknown as ThemeTokens;
    const overlay = partitionOverlay(m, "cells", () => CellStateCode.ACTIVE, tokens);
    expect(overlay.lines.map((l) => [l.color, l.closed])).toEqual([
      [0x00ff00, true],
      [0x00ff00, true],
    ]);
    expect(partitionOverlay(null, "cells", null, tokens)).toEqual({ lines: [], handles: [] });
  });
});
