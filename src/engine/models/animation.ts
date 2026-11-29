// A model's animation once baked (ADR 0371): clips cut from its takes by the sidecar, its bone map and roles, and the
// sub-assets that name them (`model.glb#Skeleton`, `model.glb#Anim/<clip>`).
import { Assets, fetchAssetBytes, normalizeAssetPath } from "../scene/Assets";
import { splitSpriteRef, type ImportSettings } from "../scene/importSettings";
import { loadModel, modelIfLoaded, type ModelData } from "../scene/models";
import { rolesFromBoneMap, type ImportedSkeleton } from "../animation/import/skeleton";
import { clipsFromTakes, defaultModelAnimationSettings, type ImportedClip } from "../animation/import/clips";
import { encodeSkeleton } from "../animation/import/skeletonBinary";
import { boneMapGuesser } from "../animation/import/boneMapGuess";
import { parseSkeletonProfile, type SkeletonProfile } from "../animation/skeletonProfile";
import { warnOnce } from "./three";
import type { ModelAnimation } from "./types";

/**
 * A baked model's animation finished (ADR 0371): clips cut from the takes by the sidecar, and the bone map (the
 * sidecar's, else guessed by the animation core when the Animation plugin installed its guesser) giving the skeleton
 * its roles. Problems warn once each.
 */
export async function finishAnimation(path: string, data: ModelData, settings: ImportSettings): Promise<ModelData> {
  const a = data.animation;
  if (!a) return data;
  const sidecar = settings.animation ?? defaultModelAnimationSettings();
  const problems: string[] = [];
  const clips = clipsFromTakes(a.takes, sidecar, problems);
  for (const p of problems) warnOnce(`${path}: ${p}`);
  let boneMap: Record<string, string> = { ...sidecar.boneMap };
  let source: ModelAnimation["boneMapSource"] = Object.keys(boneMap).length ? "sidecar" : "none";
  let skeleton = a.skeleton;
  if (skeleton && source === "none") {
    const guesser = boneMapGuesser();
    let guessed: Record<string, string> | null = null;
    if (guesser) {
      let profile: SkeletonProfile | null = null;
      if (sidecar.profile) {
        try {
          const profilePath = splitSpriteRef(normalizeAssetPath(sidecar.profile)).path;
          profile = parseSkeletonProfile(JSON.parse(new TextDecoder().decode(await fetchAssetBytes(Assets.url(profilePath))))).value;
        } catch (err) {
          warnOnce(`${path}: couldn't read the skeleton profile ${sidecar.profile} (${(err as Error).message}); guessing the bone map for the built-in Humanoid.`);
        }
      }
      guessed = await guesser(encodeSkeleton(skeleton), skeleton.bones.map((b) => b.name), profile).catch(() => null);
    }
    if (guessed) {
      boneMap = guessed;
      source = "guessed";
    } else warnOnce(`${path}: its bone map wasn't guessed (${guesser ? "the animation core can't run here" : "the Animation plugin isn't active"}); set animation.boneMap in its import settings to give its bones profile roles.`);
  }
  if (skeleton) {
    const { roles, missing } = rolesFromBoneMap(skeleton.bones, boneMap);
    if (missing.length && source === "sidecar") warnOnce(`${path}: animation.boneMap names bones the skeleton lacks (roles ${missing.join(", ")}); those roles are unmapped.`);
    skeleton = { ...skeleton, roles, profile: sidecar.profile };
  }
  return { ...data, animation: { ...a, skeleton, clips, boneMap, boneMapSource: source } };
}

/** @internal A model's skeleton sub-asset name (`model.glb#Skeleton`, ADR 0371). */
export const SKELETON_SUB_ASSET = "Skeleton";
/** @internal The prefix of a model's clip sub-assets (`model.glb#Anim/Run`, ADR 0371). */
export const CLIP_SUB_ASSET_PREFIX = "Anim/";

/** @internal The asset field kinds a model sub-asset satisfies by its name: `Skeleton` a `skeleton` field, `Anim/…` an `animclip` field. */
export function modelSubAssetKinds(sub: string): readonly string[] {
  if (sub === SKELETON_SUB_ASSET) return ["skeleton"];
  if (sub.startsWith(CLIP_SUB_ASSET_PREFIX) && sub.length > CLIP_SUB_ASSET_PREFIX.length) return ["animclip"];
  return [];
}

/** @internal A loaded model's animation sub-assets: `Skeleton` when it has one, then `Anim/<clip>` per clip. */
export function modelSubAssets(data: ModelData): string[] {
  const a = data.animation;
  if (!a) return [];
  return [...(a.skeleton ? [SKELETON_SUB_ASSET] : []), ...a.clips.map((c) => `${CLIP_SUB_ASSET_PREFIX}${c.name}`)];
}

/** @internal The animation sub-assets of the model at `path` once it has loaded (null while it loads or failed; the load isn't started). */
export function modelSubAssetsIfLoaded(path: string): readonly string[] | null {
  const data = modelIfLoaded(path);
  return data ? modelSubAssets(data) : null;
}

/** @internal What a model sub-asset reference resolves to (ADR 0371): `asset:hero.glb#Skeleton` or `asset:hero.glb#Anim/Run`. */
export type ModelSubAsset = { readonly kind: "skeleton"; readonly skeleton: ImportedSkeleton } | { readonly kind: "clip"; readonly clip: ImportedClip };

/** @internal The skeleton or clip a model sub-asset reference names, loading the model; null when the model has no such sub-asset. */
export async function loadModelSubAsset(ref: string): Promise<ModelSubAsset | null> {
  const { path, slice } = splitSpriteRef(normalizeAssetPath(ref));
  if (slice === null) return null;
  const a = (await loadModel(path)).animation;
  if (!a) return null;
  if (slice === SKELETON_SUB_ASSET) return a.skeleton ? { kind: "skeleton", skeleton: a.skeleton } : null;
  if (!slice.startsWith(CLIP_SUB_ASSET_PREFIX)) return null;
  const clip = a.clips.find((c) => c.name === slice.slice(CLIP_SUB_ASSET_PREFIX.length));
  return clip ? { kind: "clip", clip } : null;
}
