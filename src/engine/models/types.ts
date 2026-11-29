// What the model import pipeline adds to the scene's model data (ADR 0504). Scene's `ModelMesh` and `ModelData`
// (`scene/models.ts`) are renderer-neutral and know nothing of three.js or animation; the pipeline's meshes also carry
// their three.js geometry and materials, their skin and morph targets, and the model its skeleton, takes and clips.
// They are declared here, beside the code that makes them, by merging into scene's interfaces.
import type { BufferGeometry, Material } from "three";
import type { ImportedSkeleton, MeshSkin, MorphTargetData } from "../animation/import/skeleton";
import type { ImportedTake } from "../animation/import/channels";
import type { ImportedClip } from "../animation/import/clips";

declare module "../scene/models" {
  interface ModelMesh {
    /** three.js's geometry, for models loaded from files; built-in and baked meshes have only `data`. */
    readonly geometry?: BufferGeometry;
    /** The model's own materials for this mesh, as the engine's default lit material (one per geometry group); absent for built-in and baked meshes. */
    readonly materials?: readonly Material[];
    // Skinning (ADR 0371; the fields `render/skinning/skinData.ts` `SkinnedModelFields` reads):
    /** Its skin: joint indices into the model's skeleton (`ModelData.animation.skeleton`) and weights; absent: not skinned. */
    readonly skin?: MeshSkin | null;
    /** Its morph targets (deltas in the baked mesh's space); absent: none. */
    readonly morphTargets?: readonly MorphTargetData[];
  }
  interface ModelData {
    /** Its skeleton, takes and clips (ADR 0371); absent for a model with neither. */
    readonly animation?: ModelAnimation;
  }
}

/** @internal A model's animation (ADR 0371): what `model.glb#Skeleton` and `model.glb#Anim/<name>` name. */
export interface ModelAnimation {
  /** The skeleton every skinned mesh's joints index (one per model), or null. */
  readonly skeleton: ImportedSkeleton | null;
  /** The file's animations, whole. */
  readonly takes: readonly ImportedTake[];
  /** The clips cut from them by the sidecar (`animation.clips`), each a 0371 track model for the compile (T19). */
  readonly clips: readonly ImportedClip[];
  /** Profile role → bone: the sidecar's `boneMap`, else the core's guess, else empty. */
  readonly boneMap: Readonly<Record<string, string>>;
  /** Where `boneMap` came from. */
  readonly boneMapSource: "sidecar" | "guessed" | "none";
}

