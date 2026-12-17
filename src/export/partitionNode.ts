// The Node exporter's partition builds (ADR 0786 §1.3, wave 4, T33): `withPartitions`' port. A scene's build is the
// editor's cache, `<project>/.myco/partition/<hash>/` (what the World Partition panel's Build and `npm run partition`
// write), when the cache's manifest is of the scene as it is now (`partitionStale`); else it is built now, through the
// editor's own build (`editor/partition/build.ts`), and written to the cache for the next export. Reads the scene
// through `Assets` (the export's project context must be active) and the project's scripts for the node names they
// look up. The engine's components and the model importer (for meshes' bounds) load on the first partitioned scene. A
// scene whose settings name an HLOD description gets its proxies too, built in this thread (`hlodBuild.ts`).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BuildPartition, PartitionFile } from "./partition";

/** Where the cache is and what the scripts say: the project's folder and its scripts' sources. */
export interface NodePartitionOptions {
  readonly root: string;
  readonly scripts: readonly string[];
}

/** `withPartitions`' port for a project folder on disk. */
export function nodePartitionBuilder(options: NodePartitionOptions): BuildPartition {
  return async (scenePath) => {
    await import("../myco"); // every built-in Component, the plugins' too (the build reads their fields)
    await import("../engine/models/install"); // the model importer, for meshes' bounds
    const { Assets } = await import("../engine/scene/Assets");
    const { resolveScene } = await import("../engine/scene/resolvedScene");
    const { readPartitionSettings } = await import("../engine/scene/partition/settings");
    const { buildPartition, partitionCacheFolder, partitionFiles, partitionHash, partitionStale, PARTITION_FILES } = await import("../editor/partition/build");
    const { addHlods, inThreadHlodPorts } = await import("../editor/partition/hlodBuild");
    const file = Assets.get(scenePath) as { settings?: { partition?: unknown } } | undefined;
    const problems: string[] = [];
    const settings = readPartitionSettings(file?.settings?.partition, problems);
    if (!settings) throw new Error(`${scenePath} has no partition settings${problems.length ? ` (${problems.join("; ")})` : ""}`);
    const scene = resolveScene(scenePath);
    const hash = partitionHash(scene, settings, options.scripts);
    const cache = join(options.root, ...partitionCacheFolder(hash).split("/"));
    const cached = await readFile(join(cache, PARTITION_FILES.manifest), "utf8").then((t) => JSON.parse(t) as { sceneHash?: string }, () => null);
    if (cached && !partitionStale(cached as { sceneHash: string }, hash)) {
      const files: PartitionFile[] = [];
      for (const name of [PARTITION_FILES.manifest, PARTITION_FILES.cells, PARTITION_FILES.persistent, PARTITION_FILES.hlod]) {
        const bytes = await readFile(join(cache, name)).catch(() => null);
        if (bytes) files.push({ path: name, bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) });
        else if (name !== PARTITION_FILES.hlod) throw new Error(`the cached build in ${cache} has no ${name}: rebuild it`);
      }
      return { files, built: false };
    }
    const { build } = await addHlods(await buildPartition({ scenePath, scene, settings, scripts: options.scripts }), inThreadHlodPorts());
    const files = partitionFiles(build);
    for (const f of files) {
      const path = join(cache, f.path);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, f.bytes);
    }
    return { files, built: true };
  };
}
