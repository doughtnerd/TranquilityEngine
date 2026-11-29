/**
 * The model import pipeline (ADR 0504): reads `.obj` (with its `.mtl`), `.fbx`, `.gltf` and `.glb` files through
 * three.js's loaders (ADR 0088), bakes them into the scene's renderer-neutral model data with their skeletons, skins
 * and clips (ADR 0371), and reads and writes a game build's baked copies (ADR 0090). Internal.
 *
 * The scene owns model data and its cache (`scene/models.ts`: `loadModel`, `meshesIfLoaded`…) and asks a
 * `ModelImporter` to read files. Importing this module, or just `install.ts`, installs the pipeline as that
 * importer: `engine/index.ts` (so anything importing `myco`) and `engine/launch.ts` import `install.ts`, whose
 * declarations are empty, so the public API's declarations still reach no three.js type (ADR 0010).
 *
 * - `parse.ts` reads a file (or its baked copy); `bake.ts` turns a loaded three.js scene into model data, with
 *   `surfaces.ts` (materials), `rig.ts` (skeleton, skins, morphs, takes) and `names.ts`; `animation.ts` finishes the
 *   clips and bone map and resolves sub-assets; `gltf.ts`, `wavefront.ts` and `bakedModel.ts` are the file formats.
 * - three.js is imported only here (ADR 0088, 0504), and only as types until a file is parsed (ADR 0082).
 */
import "./install";

export { bakeModelFile } from "./parse";
export { bakeMeshes, type BakeOptions } from "./bake";
export { CLIP_SUB_ASSET_PREFIX, SKELETON_SUB_ASSET, loadModelSubAsset, modelSubAssetKinds, modelSubAssets, modelSubAssetsIfLoaded, type ModelSubAsset } from "./animation";
export type { ModelAnimation } from "./types";
