/**
 * The editor's partition builds (ADR 0786 §1.3, §1.8; T26): the World Partition panel's Build runs the editor's build
 * (`build.ts`) for the open scene, writes it to the project's cache (`.myco/partition/<hash>/`, a hidden folder the
 * project doesn't serve) and serves those files to `Assets` itself, pointing the scene at them
 * (`setPartitionFolderResolver`), so play mode streams the build. A build cached by an earlier session is read back
 * the same way when its hash still matches the scene. Each scene's last build is kept (its report and classification:
 * the panel's problems list and map). When the scene's partition settings name an HLOD description, the Build makes its
 * proxies too (`hlodBuild.ts`, in the import worker) and writes `hlod.mycocells`. The editor's Export ships each partitioned scene's build through the same cache
 * (`editorPartitionBuilder`, `withPartitions`' port): this session's build or the cached one when it is of the scene as
 * it is now, else a new one. Internal to the editor.
 */
import { signal } from "@preact/signals";
import { Assets, type AssetSource } from "../../engine/scene/Assets";
import { setPartitionFolderResolver } from "../../engine/scene/partition/files";
import { readPartitionSettings } from "../../engine/scene/partition/settings";
import type { PartitionManifest, PartitionSettings } from "../../engine/scene/partition/types";
import { resolveScene, type ResolvedScene } from "../../engine/scene/resolvedScene";
import type { BuildPartition, PartitionFile } from "../../export/partition";
import { workerImportGenerators } from "../../engine/models/lod/workerGenerator";
import { buildPartition, partitionCacheFolder, partitionFiles, partitionHash, PARTITION_FILES, type PartitionBuild } from "./build";
import { addHlods, type HlodBuildPorts, type HlodLayerReport } from "./hlodBuild";

/** What a build needs of the project: its files, scripts and, to keep a cache, its folder. */
export interface PartitionProject {
  readonly root: string | null;
  readonly fileSystem: { exists(path: string): Promise<boolean>; mkdir(path: string): Promise<void>; writeBinary(path: string, data: Uint8Array): Promise<void>; readBinary(path: string): Promise<Uint8Array> } | null;
  readonly assets: AssetSource;
  readonly scripts: ReadonlyMap<string, string>;
}

/** A scene's build as the panel shows it. */
export interface SceneBuild {
  readonly scenePath: string;
  readonly hash: string;
  readonly manifest: PartitionManifest;
  /** The resolved scene it was built from (node keys for the map's selection). */
  readonly scene: ResolvedScene | null;
  /** The build itself when made this session (report, classification); null for one read back from the cache. */
  readonly build: PartitionBuild | null;
  /** Bytes of the cell archive. */
  readonly bytes: number;
  /** The HLOD build's lines per layer, when this session built HLODs (null: none built, or read back from the cache). */
  readonly hlod?: readonly HlodLayerReport[] | null;
}

/** Each scene's last build this session, by scene path. */
export const sceneBuilds = signal<ReadonlyMap<string, SceneBuild>>(new Map());

/** The scene's partition settings, or null when it has none (or they are off). */
export function scenePartitionSettings(scenePath: string, problems: string[] = []): PartitionSettings | null {
  if (!Assets.has(scenePath)) return null;
  const file = Assets.json<{ settings?: { partition?: unknown } }>(scenePath);
  const settings = readPartitionSettings(file?.settings?.partition, problems);
  return settings?.enabled ? settings : null;
}

/** The hash a build of the scene as it is now would have (stale when a build's differs). */
export function currentPartitionHash(project: PartitionProject, scenePath: string): string | null {
  const settings = scenePartitionSettings(scenePath);
  return settings ? partitionHash(resolveScene(scenePath), settings, [...project.scripts.values()]) : null;
}

const served = new Map<string, AssetSource>();
const folders = new Map<string, string>();
/** The files each scene's build is served from, with the hash they are of (what Export ships). */
const servedFiles = new Map<string, { readonly hash: string; readonly files: readonly PartitionFile[] }>();

let workerPorts: HlodBuildPorts | null = null;
/** The HLOD build's ports in the editor: the shared import worker (started on first use). */
function editorHlodPorts(): HlodBuildPorts {
  if (!workerPorts) {
    const generators = workerImportGenerators();
    workerPorts = { generate: (request, materials) => generators.hlod(request, materials) };
  }
  return workerPorts;
}

/**
 * Builds `scenePath`'s partition (and its HLODs when its settings name a description, through `hlod`: the import worker
 * by default), caches it in the project's folder (when it has one) and serves it for play.
 */
export async function buildScenePartition(project: PartitionProject, scenePath: string, hlod?: HlodBuildPorts): Promise<SceneBuild> {
  const settings = scenePartitionSettings(scenePath);
  if (!settings) throw new Error(`${scenePath} has no partition settings turned on (settings.partition, ADR 0786 §1.1).`);
  const scripts = [...project.scripts.values()];
  const scene = resolveScene(scenePath);
  const hash = partitionHash(scene, settings, scripts);
  const { build, report: hlodReport } = await addHlods(await buildPartition({ scenePath, scene, settings, scripts }), hlod ?? editorHlodPorts());
  const folder = partitionCacheFolder(hash);
  const files = partitionFiles(build);
  const fs = project.fileSystem;
  if (fs && project.root) {
    const dir = `${project.root}/${folder}`;
    if (!(await fs.exists(dir))) await fs.mkdir(dir);
    for (const f of files) await fs.writeBinary(`${dir}/${f.path}`, f.bytes);
  }
  serve(scenePath, hash, folder, files);
  return remember({ scenePath, hash, manifest: build.manifest, scene, build, bytes: build.archive.byteLength, hlod: hlodReport });
}

/** Reads back a build an earlier session cached for the scene as it is now; null when there is none (or no folder). */
export async function loadCachedPartition(project: PartitionProject, scenePath: string): Promise<SceneBuild | null> {
  const hash = currentPartitionHash(project, scenePath);
  const fs = project.fileSystem;
  if (!hash || !fs || !project.root) return null;
  const folder = partitionCacheFolder(hash);
  const dir = `${project.root}/${folder}`;
  if (!(await fs.exists(`${dir}/${PARTITION_FILES.manifest}`))) return null;
  const present: { path: string; bytes: Uint8Array }[] = [];
  for (const name of Object.values(PARTITION_FILES) as string[]) if (await fs.exists(`${dir}/${name}`)) present.push({ path: name, bytes: await fs.readBinary(`${dir}/${name}`) });
  serve(scenePath, hash, folder, present);
  const manifest = Assets.json<PartitionManifest>(`${folder}/${PARTITION_FILES.manifest}`);
  const cells = present.find((f) => f.path === PARTITION_FILES.cells);
  return remember({ scenePath, hash, manifest, scene: resolveScene(scenePath), build: null, bytes: cells?.bytes.byteLength ?? 0 });
}

/** Stops serving every build (the project closed). */
export function forgetPartitionBuilds(): void {
  for (const source of served.values()) Assets.removeSource(source);
  served.clear();
  folders.clear();
  servedFiles.clear();
  setPartitionFolderResolver(null);
  sceneBuilds.value = new Map();
}

function remember(b: SceneBuild): SceneBuild {
  const next = new Map(sceneBuilds.peek());
  next.set(b.scenePath, b);
  sceneBuilds.value = next;
  return b;
}

/**
 * The editor's Export's partition step (ADR 0786 §1.3; `withPartitions`' port, as `export/partitionNode.ts` is the
 * command line's): a scene's build as served this session when it is of the scene as it is now, else the project's cache
 * when current (read back and served), else built now (cached and served, as the panel's Build).
 */
export function editorPartitionBuilder(project: PartitionProject): BuildPartition {
  return async (scenePath) => {
    const hash = currentPartitionHash(project, scenePath);
    const held = servedFiles.get(scenePath);
    if (hash && held?.hash === hash) return { files: held.files, built: false };
    if (await loadCachedPartition(project, scenePath)) {
      const read = servedFiles.get(scenePath);
      if (read?.hash === hash) return { files: read.files, built: false };
    }
    await buildScenePartition(project, scenePath);
    return { files: servedFiles.get(scenePath)!.files, built: true };
  };
}

/** Serves `files` under `folder` (JSON parsed, binaries as URLs) and points the scene at it. */
function serve(scenePath: string, hash: string, folder: string, files: readonly PartitionFile[]): void {
  const old = served.get(scenePath);
  if (old) Assets.removeSource(old);
  const map: Record<string, unknown> = {};
  const text = new TextDecoder();
  for (const f of files) map[`${folder}/${f.path}`] = f.path.endsWith(".json") ? JSON.parse(text.decode(f.bytes)) : bytesUrl(f.bytes);
  const source = Assets.fromObject(map);
  Assets.addSource(source);
  served.set(scenePath, source);
  folders.set(scenePath, folder);
  servedFiles.set(scenePath, { hash, files });
  setPartitionFolderResolver((path) => folders.get(path) ?? null);
}

/** A URL for bytes: a blob URL in a browser, a data URL elsewhere. */
function bytesUrl(bytes: Uint8Array): string {
  if (typeof window !== "undefined" && typeof URL.createObjectURL === "function") return URL.createObjectURL(new Blob([bytes.slice()], { type: "application/octet-stream" }));
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:application/octet-stream;base64,${btoa(s)}`;
}
