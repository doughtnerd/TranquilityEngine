/**
 * Bake crowd's ports in the editor (ADR 0786 §4.2, T27): models read through the engine's model loader (the import
 * pipeline's skeleton, clips and skins), authored clip assets read from the project, and files written into the open
 * project. Internal to the plugin.
 */
import "../../../engine/models/types";
import { ANIM_SOURCE_SUFFIX, parseAnimSource } from "../../../engine/animation/animSource";
import type { SampledClip } from "../../../engine/models/crowd/trackSampler";
import { Assets } from "../../../engine/scene/Assets";
import { normalizeAssetPath } from "../../../engine/scene/assetPath";
import { loadModel } from "../../../engine/scene/models";
import { assetRefPath } from "../../../editor/sdk";
import { mergeSkinnedParts, type CrowdBakeModel, type CrowdBakePorts } from "./bakeCrowd";

/** What a bake writes into. */
export interface CrowdBakeProject {
  writeBinary(path: string, bytes: Uint8Array): Promise<void>;
}

/** Reads a model for the bake: its skeleton, clips and every skinned part merged. */
export async function readBakeModel(ref: string): Promise<CrowdBakeModel> {
  const data = await loadModel(assetRefPath(ref));
  const animation = data.animation;
  const parts = data.meshes.flatMap((m) =>
    m.skin && !m.hidden ? [{ positions: m.data.positions, normals: m.data.normals, colors: m.data.colors ?? null, indices: m.data.indices, joints: m.skin.joints, weights: m.skin.weights, influences: m.skin.influences }] : [],
  );
  return { skeleton: animation?.skeleton ?? null, clips: animation?.clips ?? [], mesh: mergeSkinnedParts(parts) };
}

/** Reads an authored clip asset (`.anim.json`) for the bake, or null when `ref` isn't one the project has. */
async function readBakeClip(ref: string): Promise<SampledClip | null> {
  const path = normalizeAssetPath(ref);
  if (!path.endsWith(ANIM_SOURCE_SUFFIX) || !Assets.has(path)) return null;
  const { value } = parseAnimSource(Assets.json(path), path);
  return { name: path, source: value };
}

/** The editor's ports over `project`. */
export function editorBakePorts(project: CrowdBakeProject, progress?: CrowdBakePorts["progress"]): CrowdBakePorts {
  return { loadModel: readBakeModel, loadClip: readBakeClip, writeBinary: (path, bytes) => project.writeBinary(path, bytes), progress };
}
