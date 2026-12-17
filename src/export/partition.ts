// The export's partition step (ADR 0786 §1.3, wave 4, T33): a scene whose `settings.partition` is enabled ships its
// partition build as `project/<scene>.partition/` (`partition.json`, `cells.mycocells`, `persistent.scene.json`, and
// `hlod.mycocells` once HLODs are built), listed in the manifest, so the player streams it (`scene/partition/files.ts`:
// it looks for `<scene>.partition/partition.json`). The archives are copied as they are: the player reads cells by
// HTTP range (`serve.mjs` answers ranges, `webBuild.ts`), so they are never compressed as a whole or split.
//
// Where the build comes from is a port (`BuildPartition`): the Node exporter's (`partitionNode.ts`) reuses the editor's
// cache (`.myco/partition/<hash>/`) when it is of the scene as it is, else builds it there first. A build the project
// folder already holds at `<scene>.partition/` is replaced by the port's (it may be stale); without a port the step
// leaves the plan alone. No file access here.
import { formatJson } from "../engine/core/jsonText";
import { isScenePath } from "../engine/scene/scenePath";
import { partitionFolderOf } from "../engine/scene/partition/files";
import { readPartitionSettings } from "../engine/scene/partition/settings";
import { MANIFEST_FILE, type GameManifest } from "./format";
import { ExportError } from "./exportError";
import { copiedPath, type WebBuildPlan } from "./webBuild";

/** One file of a scene's partition build, by its name in the build's folder (`partition.json`, …). */
export interface PartitionFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/**
 * A scene's partition build: its files, and whether it was built now (false: the cache was current). Rejects when the
 * build fails (the export stops: a partitioned scene without its cells would load whole).
 */
export type BuildPartition = (scenePath: string) => Promise<{ readonly files: readonly PartitionFile[]; readonly built: boolean }>;

/** The scenes of `plan` whose partition is enabled, read through `read` (a project file's text or bytes). */
export async function partitionedScenes(plan: WebBuildPlan, read: (path: string) => Promise<string | Uint8Array>): Promise<string[]> {
  const out: string[] = [];
  for (const path of plan.copies) {
    if (!isScenePath(path)) continue;
    const raw = await read(path).catch(() => null);
    if (raw === null) continue;
    let file: { settings?: { partition?: unknown } } | null;
    try {
      file = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
    } catch {
      continue;
    }
    const settings = file?.settings?.partition;
    if (settings !== undefined && readPartitionSettings(settings, [])?.enabled) out.push(path);
  }
  return out;
}

/**
 * Add the partition builds of `plan`'s partitioned scenes as `project/<scene>.partition/<file>`, in the manifest's files;
 * any other file the project had in that folder is dropped (an older build's). Returns the plan unchanged when there is
 * none.
 */
export async function withPartitions(plan: WebBuildPlan, read: (path: string) => Promise<string | Uint8Array>, build: BuildPartition, log: (line: string) => void = () => {}): Promise<WebBuildPlan> {
  const scenes = await partitionedScenes(plan, read);
  if (!scenes.length) return plan;
  const binaries = new Map(plan.binaries ?? []);
  const added: string[] = [];
  const folders: string[] = [];
  for (const scene of scenes) {
    const folder = partitionFolderOf(scene);
    folders.push(`${folder}/`);
    let result: Awaited<ReturnType<BuildPartition>>;
    try {
      result = await build(scene);
    } catch (err) {
      throw new ExportError(`${scene} is partitioned, but its partition couldn't be built: ${(err as Error)?.message ?? err}`);
    }
    let bytes = 0;
    for (const f of result.files) {
      const path = `${folder}/${f.path}`;
      binaries.set(copiedPath(path), f.bytes);
      added.push(path);
      bytes += f.bytes.byteLength;
    }
    log(`${scene}: partition ${result.built ? "built" : "from the cache"}, ${result.files.length} files, ${(bytes / 1024).toFixed(1)} KB, in ${folder}/.`);
  }
  const inFolders = (f: string) => folders.some((d) => f.startsWith(d));
  const copies = plan.copies.filter((f) => !inFolders(f));
  const manifest: GameManifest = { ...plan.manifest, files: [...new Set([...plan.manifest.files.filter((f) => !inFolders(f)), ...added])].sort() };
  const generated = new Map(plan.generated);
  generated.set(MANIFEST_FILE, formatJson(manifest));
  return { ...plan, manifest, copies, generated, binaries };
}
