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

export const terrainRuntimePlugin: RuntimePlugin = {
  manifest: terrainManifest,
  activate(context) {
    context.registerComponents([Terrain]);
    context.registerWorldService(TERRAIN_DATA_SERVICE);
    context.registerEngineSystems([TERRAIN_DATA_SYSTEM]);
    context.registerRenderFeature({ spec: TERRAIN_SPEC, builtins: ["terrain"], load: () => import("./terrainFeature").then((m) => m.createTerrainFeature) });
  },
};
