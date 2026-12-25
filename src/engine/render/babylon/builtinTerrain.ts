// The `terrain` builtin (ADR 0827 §2.3, ADR 0689 §2): the backend's terrain drawing (`BabylonTerrainDrawing` for each terrain,
// `BabylonTerrainDetails` for its details, ADR 0761) as the ports the Terrain plugin's feature draws through
// (`render/feature/terrain.ts`). The plugin's feature (`TerrainBuiltinOptions.feature`) chooses patches and uploads; this
// maker gives it the drawing, the main view's camera and the detail meshes' sources (models, materials, warm-up), and
// returns it as a facade whose drawer the renderer runs with its own sync context (the camera a terrain's patches are chosen
// for is the frame's main view's, as it was when the plugin built the drawing from the Babylon host). Loaded by
// `hostBuiltins.ts` on first need, so a game without terrain never downloads the terrain drawing.
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { Component } from "../../core/Component";
import type { World } from "../../core/World";
import { Assets, normalizeAssetPath } from "../../scene/Assets";
import { meshesIfLoaded } from "../../scene/models";
import type { FeatureSyncContext as NeutralSyncContext } from "../feature/host";
import { facade, type BuiltinMaker } from "./builtinFacade";
import type { BabylonFeature, FeatureSyncContext } from "./feature";
import { plannedViewOf } from "./featureViews";
import { BabylonTerrainDetails, type DetailMeshSources } from "./terrain/detailDrawing";
import { BabylonTerrainDrawing, canvasImageLoader, terrainCameraInfo } from "./terrain/terrainDrawing";

/** @internal */
export const make: BuiltinMaker<"terrain"> = ({ babylon: host }, options) => {
  const images = canvasImageLoader((ref) => Assets.bytes(normalizeAssetPath(ref)));
  // Detail meshes and materials as a MeshRenderer's (ADR 0761 §3): models through the model cache, materials through the
  // library; each kind warmed up as it's made (ADR 0080).
  const sources: DetailMeshSources = {
    grass: options.grass,
    meshes: meshesIfLoaded,
    material: (path: string) => host.materials.material(path),
    slotMaterials: (req, src) => host.materials.slotMaterials(req, src),
    warm: (items) => host.warm(items),
    warnOnce: (key, message) => host.warnOnce(key, message),
  };
  /** The main view's camera as the renderer's sync context last gave it (null before a sync, or without one). */
  let camera: TargetCamera | null = null;
  const feature = options.feature({
    create: (name) => new BabylonTerrainDrawing(host.scene, name, options.geometry, images),
    createDetails: (name) => new BabylonTerrainDetails(host.scene, name, sources),
    view: (out) => terrainCameraInfo(camera ?? (host.scene.activeCamera as TargetCamera | null), out),
  });
  const ctx: NeutralSyncContext = { view: null, viewInfo: null, ready: false };
  const drawer: BabylonFeature = {
    sync(world: World, c: FeatureSyncContext): void {
      camera = c.viewCamera;
      ctx.view = c.view;
      ctx.viewInfo = plannedViewOf(c.viewCamera);
      ctx.ready = c.ready;
      feature.sync(world, ctx);
    },
    release: (c: Component) => feature.release?.(c),
    diagnostics: () => feature.diagnostics!(),
    drawn: () => feature.drawn!(),
    casters: (out) => feature.casters!(out),
    loaded: () => feature.loaded!(),
    dispose: () => feature.dispose(),
  };
  return facade(host, drawer);
};
