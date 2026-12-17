/**
 * Whether a scene load streams (ADR 0786 §1.3, T28): a scene whose `partition` settings are enabled and whose build is
 * in `Assets` (`files.ts`) loads its persistent part and streams its cells; one enabled but not built loads whole, as
 * before, with one warning naming the build command. Renderer-free. Internal: not public API.
 */
import { onceWarner } from "../../core/onceWarnings";
import { partitionBuildPaths, type PartitionBuildPaths } from "./files";
import { readPartitionSettings } from "./settings";

const warn = onceWarner({ prefix: "[myco] " });

/** The build `SceneManager.load` streams `path` from, or null to load the scene whole. */
export function partitionedSceneBuild(path: string, settings: unknown): PartitionBuildPaths | null {
  const raw = settings && typeof settings === "object" ? (settings as Record<string, unknown>).partition : undefined;
  if (raw === undefined) return null;
  const partition = readPartitionSettings(raw, []);
  if (!partition?.enabled) return null;
  const paths = partitionBuildPaths(path);
  if (!paths) warn(`partition-unbuilt:${path}`, `"${path}" is partitioned but has no build, so it loads whole. Build it in the World Partition panel, or run \`npm run partition -- <project> ${path}\` before exporting.`);
  return paths;
}
