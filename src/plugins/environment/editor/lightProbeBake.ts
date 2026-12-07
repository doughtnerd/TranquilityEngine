/**
 * Bake light probes (ADR 0687 §1): the LightProbeVolume Inspector's button bakes the selected volume in the editor's
 * World (`LightProbeVolume.bake`, answered by the renderer's light probe volume feature), writes the result as
 * `<scene>.probes/<node-id>.lpv` beside the scene, hands the decoded bake to the file loader (so the volume doesn't
 * fetch back what was just written) and points the volume's `bakedData` at the file with `refresh: "baked"`, as one undo
 * step. Mirrors the reflection probe's bake (ADR 0110) and the Water plugin's shoreline bake (ADR 0663 §2).
 */
import type { GameObject } from "../../../engine/core/GameObject";
import { primeProbeVolumeFile } from "../../../engine/render/probeVolume/files";
import { LightProbeVolume, type LightProbeBakeProgress } from "../../../engine/render/probeVolume/LightProbeVolume";
import { decodeProbeVolume } from "../../../engine/render/probeVolume/lpvFile";
import { Assets, normalizeAssetPath } from "../../../engine/scene/Assets";

/** How long a bake may take before the editor gives up on it (a big volume, several bounces). */
const LIGHT_PROBE_BAKE_TIMEOUT_MS = 10 * 60_000;

/** A file-name-safe version of a node id or name. */
const safe = (s: string) => s.replace(/[\\/:*?"<>|#]+/g, "-").trim() || "probes";

/** A scene path without its `.scene.json` / `.prefab.json` (or other) ending: `scenes/hall.scene.json` → `scenes/hall`. */
const sceneStem = (scenePath: string) => scenePath.replace(/\.(scene|prefab)\.json$/i, "").replace(/\.[^./]*$/, "");

/** Where a volume's bake goes: the `.lpv` file its `bakedData` already names (overwritten), else `<scene>.probes/<node id>.lpv`. */
function lightProbeBakePath(scenePath: string, node: GameObject, current: unknown): string {
  const named = typeof current === "string" ? normalizeAssetPath(current).split("#")[0]! : "";
  if (/\.lpv$/i.test(named)) return named;
  return `${sceneStem(scenePath)}.probes/${safe(node.id || node.name)}.lpv`;
}

export interface LightProbeBakeOptions {
  readonly project: { readonly canSave: boolean; readonly name: string; writeBinary(path: string, bytes: Uint8Array): Promise<void> };
  readonly scenePath: string;
  /** The volume's node in the editor's World. */
  readonly node: GameObject;
  readonly onProgress?: (p: LightProbeBakeProgress) => void;
  /** Point the volume at the file (`asset:` path) with `refresh: "baked"`, as one undoable edit; returns why it couldn't, or null. */
  readonly useBake: (ref: string) => string | null;
  readonly timeoutMs?: number;
}

/** Bake, write, then point the volume at the file. Returns the written path; throws if the bake or write fails (nothing is edited then). */
export async function bakeLightProbes(options: LightProbeBakeOptions): Promise<string> {
  const { project, node } = options;
  if (!project.canSave) throw new Error(`${project.name} is read-only: open a project folder to bake.`);
  const volume = node.getBehavior(LightProbeVolume);
  if (!volume) throw new Error(`${node.name} has no LightProbeVolume.`);
  const timeout = options.timeoutMs ?? LIGHT_PROBE_BAKE_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bytes = await Promise.race([
    volume.bake(options.onProgress),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("the bake didn't finish in time: is the scene view showing, and has the scene loaded?")), timeout);
    }),
  ]).finally(() => clearTimeout(timer));
  const path = lightProbeBakePath(options.scenePath, node, volume.bakedData);
  await project.writeBinary(path, bytes);
  try {
    if (Assets.has(path)) primeProbeVolumeFile(Assets.url(path), decodeProbeVolume(bytes));
  } catch {
    // the loader fetches it instead
  }
  const why = options.useBake(`asset:${path}`);
  if (why) throw new Error(`Baked ${path}, but couldn't point the volume at it: ${why}`);
  return path;
}
