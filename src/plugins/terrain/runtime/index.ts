// The Terrain plugin's runtime half (ADR 0689 §2): the Terrain Component, the World service that loads terrain assets
// (CPU heights and splat weights, in every kind of World: colliders and `heightAt` need them on servers too), and the
// lazy `terrain` render feature. `myco` exports its public parts (`./public.ts`).
// Runtime code: never imports from `src/editor/` or the plugin's `editor/` folder; never imports Babylon (the
// feature's code loads on demand).
import type { RenderFeatureSpec } from "../../../engine/render/renderFeatures";
import type { RuntimePlugin } from "../../runtimeContext";
import { terrainManifest } from "../manifest";
import { Terrain } from "./Terrain";
import { TERRAIN_DATA_SERVICE, TERRAIN_DATA_SYSTEM } from "./terrainLoading";

export * from "./public";

/** In `content`, after the other plugins' content features; loaded the first time a World has a Terrain. */
const TERRAIN_SPEC: RenderFeatureSpec = { name: "terrain", phase: "content", types: [Terrain], lazy: true, holdsFirstFrame: true };

/**
 * SWITCH POINT (ADR 0827 stage (a), task A6). The feature is written against the render interface and asks the host for the
 * `terrain` built-in drawer (`terrainFeature.ts`). Until `render/babylon/hostBuiltins.ts` lists that drawer's loader, the
 * registration stays on the path it had, the same drawer over the Babylon host (`terrainLegacyFeature.ts`). Add
 * `terrain: () => import("./builtinTerrain"),` to the loaders there, set this to true, and delete `terrainLegacyFeature.ts`.
 */
const TERRAIN_ON_BUILTIN = false;

export const terrainRuntimePlugin: RuntimePlugin = {
  manifest: terrainManifest,
  activate(context) {
    context.registerComponents([Terrain]);
    context.registerWorldService(TERRAIN_DATA_SERVICE);
    context.registerEngineSystems([TERRAIN_DATA_SYSTEM]);
    if (TERRAIN_ON_BUILTIN) context.registerRenderFeature({ spec: TERRAIN_SPEC, builtins: ["terrain"], load: () => import("./terrainFeature").then((m) => m.createTerrainFeature) });
    else context.registerRenderFeature({ spec: TERRAIN_SPEC, load: () => import("./terrainLegacyFeature").then((m) => m.createTerrainFeature) });
  },
};
