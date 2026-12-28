/**
 * Bake crowd (ADR 0786 §4.2, T27): for each archetype of a crowd set, its clips (the model's own, or authored clip
 * assets, `.anim.json`, over the model's skeleton) baked to palettes
 * (`<model>.crowdclips`, the full skeleton's and the reduced far skeleton's), its far mesh's vertex animation
 * (`<model>.crowdvat`) and its animated impostor (`<model>.crowdimpostor`), then each clip's measured duration and
 * in-place speed written back into the set. The model is read and the files written through `CrowdBakePorts` (the
 * editor's model loader and project fit it, `editorBakePorts`); the bakes themselves are `engine/models/crowd/`.
 * Archetypes that share a model bake it once, over the union of their clips. Internal to the plugin.
 */
import type { ImportedSkeleton } from "../../../engine/animation/import/skeleton";
import { encodeCrowdClips, selectBones } from "../../../engine/models/crowd/clipsFile";
import { bakeImpostor, encodeImpostor, type ImpostorBakeMesh } from "../../../engine/models/crowd/impostor";
import { bakeClipPalettes, reduceSkeleton, remapWeights } from "../../../engine/models/crowd/palettes";
import { crowdClipName, trackPoseSampler, type SampledClip } from "../../../engine/models/crowd/trackSampler";
import { bakeVat, encodeVat } from "../../../engine/models/crowd/vat";
import { _beginBakeWrite } from "../../../engine/render/bakeWrites";
import { normalizeAssetPath } from "../../../engine/scene/assetPath";
import { crowdBakePaths } from "../runtime/crowdService";
import type { CrowdSet } from "../runtime/types";
import { withBakedClips, type BakedClipInfo } from "./crowdSetEdits";

/** A model as the bake reads it. */
export interface CrowdBakeModel {
  readonly skeleton: Pick<ImportedSkeleton, "bones" | "inverseBinds" | "roles"> | null;
  readonly clips: readonly SampledClip[];
  /** The skinned mesh (every skinned part merged), or null. */
  readonly mesh: ImpostorBakeMesh | null;
}

/** What the bake reads and writes. */
export interface CrowdBakePorts {
  loadModel(ref: string): Promise<CrowdBakeModel>;
  /** An authored clip asset (`.anim.json`) a set names, or null when `ref` isn't one or can't be read. */
  loadClip(ref: string): Promise<SampledClip | null>;
  writeBinary(path: string, bytes: Uint8Array): Promise<void>;
  /** Called after each model: models done of models. */
  progress?(done: number, total: number, model: string): void;
}

/** A bake's result: the set with measured clips, the files written and what was skipped. */
export interface CrowdBakeResult {
  readonly set: CrowdSet;
  readonly files: readonly string[];
  readonly problems: readonly string[];
}

/** Bakes every archetype's model (see the module comment). Throws only if a port does. */
export async function bakeCrowd(set: CrowdSet, ports: CrowdBakePorts): Promise<CrowdBakeResult> {
  const byModel = new Map<string, Set<string>>();
  for (const a of set.archetypes) {
    if (!a.model) continue;
    const refs = byModel.get(a.model) ?? new Set<string>();
    for (const c of a.clips) if (c.clip) refs.add(c.clip);
    byModel.set(a.model, refs);
  }
  const files: string[] = [], problems: string[] = [];
  const measured = new Map<string, Map<string, BakedClipInfo>>();
  let done = 0;
  for (const [model, refs] of byModel) {
    const out = await bakeModel(model, [...refs], ports, files, problems);
    if (out) measured.set(model, out);
    ports.progress?.(++done, byModel.size, model);
  }
  let next = set;
  set.archetypes.forEach((a, i) => {
    const m = measured.get(a.model);
    if (m) next = withBakedClips(next, i, m);
  });
  return { set: next, files, problems };
}

async function bakeModel(model: string, refs: readonly string[], ports: CrowdBakePorts, files: string[], problems: string[]): Promise<Map<string, BakedClipInfo> | null> {
  if (refs.length === 0) return void problems.push(`${model}: no clips to bake`), null;
  const data = await ports.loadModel(model);
  if (!data.skeleton || !data.mesh) return void problems.push(`${model}: not a skinned model; skipped`), null;
  // Clips the model doesn't have may be authored clip assets over its skeleton.
  const own = new Set(data.clips.map((c) => c.name));
  const authored: SampledClip[] = [];
  for (const r of refs) {
    const name = crowdClipName(r);
    if (own.has(name)) continue;
    const clip = await ports.loadClip(r);
    if (clip) authored.push({ name, source: clip.source });
  }
  const sampler = trackPoseSampler(data.skeleton, authored.length ? [...data.clips, ...authored] : data.clips);
  const usable = refs.filter((r) => {
    try {
      sampler.duration(r);
      return true;
    } catch (e) {
      problems.push(`${model}: ${(e as Error).message}`);
      return false;
    }
  });
  if (usable.length === 0) return null;
  const palettes = bakeClipPalettes(data.skeleton, sampler, usable);
  const reduced = reduceSkeleton(data.skeleton);
  const farPalettes = selectBones(palettes, reduced.kept);
  const skin = remapWeights(data.mesh.joints, data.mesh.weights, data.mesh.influences, reduced);
  const farMesh: ImpostorBakeMesh = { ...data.mesh, joints: skin.joints, weights: skin.weights };
  const paths = crowdBakePaths(model);
  const write = async (path: string, bytes: Uint8Array) => {
    await ports.writeBinary(path, bytes);
    files.push(path);
  };
  // All three made before the first is written: one that can't be leaves the bake there was. A running crowd reads them
  // together, when they are all written.
  const clips = encodeCrowdClips({ palettes, reduced: { palettes: farPalettes, kept: reduced.kept } });
  const vat = encodeVat(bakeVat(farPalettes, farMesh)), impostor = encodeImpostor(bakeImpostor(farPalettes, farMesh));
  const written = _beginBakeWrite(normalizeAssetPath(paths.palettes));
  try {
    await write(paths.palettes, clips);
    await write(paths.vat, vat);
    await write(paths.impostor, impostor);
  } finally {
    written();
  }
  return new Map(palettes.clips.map((c) => [c.name, { duration: c.duration, speed: c.speed }]));
}

/** The skinned parts of a model merged into one bake mesh (parts with another influence count than the first are left out). */
export function mergeSkinnedParts(parts: readonly { positions: Float32Array; normals: Float32Array | null; colors?: Float32Array | null; indices: Uint32Array; joints: Uint16Array; weights: Float32Array; influences: number }[]): ImpostorBakeMesh | null {
  const first = parts[0];
  if (!first) return null;
  const use = parts.filter((p) => p.influences === first.influences);
  const vertices = use.reduce((n, p) => n + p.positions.length / 3, 0);
  const tris = use.reduce((n, p) => n + p.indices.length, 0);
  const k = first.influences;
  const positions = new Float32Array(vertices * 3), normals = new Float32Array(vertices * 3), colors = new Float32Array(vertices * 4);
  const joints = new Uint16Array(vertices * k), weights = new Float32Array(vertices * k), indices = new Uint32Array(tris);
  const anyColors = use.some((p) => p.colors), anyNormals = use.some((p) => p.normals);
  let v = 0, t = 0;
  for (const p of use) {
    const n = p.positions.length / 3;
    positions.set(p.positions, v * 3);
    if (p.normals) normals.set(p.normals, v * 3);
    else for (let i = 0; i < n; i++) normals[(v + i) * 3 + 1] = 1;
    if (p.colors) colors.set(p.colors, v * 4);
    else colors.fill(1, v * 4, (v + n) * 4);
    joints.set(p.joints, v * k);
    weights.set(p.weights, v * k);
    for (let i = 0; i < p.indices.length; i++) indices[t + i] = p.indices[i]! + v;
    v += n;
    t += p.indices.length;
  }
  return { positions, normals: anyNormals ? normals : null, colors: anyColors ? colors : null, indices, joints, weights, influences: k };
}
