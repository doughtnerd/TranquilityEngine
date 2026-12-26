/**
 * @internal The core frame's `RenderHost` (ADR 0834; `docs/design/0827-render-core/core-frame.md` §2 and §5's task F2):
 * the services the plugin-facing render interface (`render/feature/host.ts`) offers, served by the render core instead
 * of Babylon. The core's surface (`CoreSurface.ts`) makes one when its core has started, the moment Babylon's renderer
 * makes its feature host and hands it to the render features, and hands this one over then.
 *
 * **Seam T12: every member is here with its final signature and does nothing**, answering the neutral value: a handle
 * of 0 (none), an empty object that ignores its calls, null, false. Task F2 fills it: drawables, meshes, materials,
 * textures, passes and the lighting rig routed to the core's writers, and each built-in drawer (`makeBuiltin`) routed
 * to its core half or to the "cannot draw yet" table (`cannotDraw.ts`) with its one warning.
 *
 * Imports nothing of Babylon and nothing under `render/babylon/` (`src/engine/tests/coreFramePath.test.ts`).
 */
import type { Component } from "../../../core/Component";
import type { ProjectSettings } from "../../../core/settings";
import type { World } from "../../../core/World";
import type { Camera } from "../../components";
import type { DecalBatch, DecalHost, DecalLook } from "../../decals";
import type { DynamicMesh, DynamicMeshHost } from "../../dynamicMeshes";
import type { MaterialId, MeshId, PassId, TextureId } from "../../feature/ids";
import type { BuiltinFeatureKey, BuiltinFeatures, RenderFeature, RenderHost, WarmItem } from "../../feature/host";
import type { PassHost } from "../../feature/passes";
import type { DrawableHost, LightingHost, MaterialHost, MeshHost, ProbeLookup, ScreenLayersHook, TextureHost } from "../../feature/services";
import type { SlotRegistry } from "../../feature/slots";
import type { QuadBatch, QuadBatchHost } from "../../quadBatches";
import type { PixelGrid } from "../../RenderSurface";
import { GAME_POLICY, type RenderPolicy } from "../../renderPolicy";
import type { CoreHost } from "../CoreHost";
import type { CannotDraw } from "./cannotDraw";

/** What the core's render host is made from: the surface's core and the surface's own answers. */
export interface CoreRenderHostParts {
  /** The surface's core. */
  readonly core: CoreHost;
  /** The project settings the surface was made with. */
  readonly settings: ProjectSettings;
  /** The surface's "cannot draw yet" warnings. */
  readonly cannotDraw: CannotDraw;
  /** The surface's device-pixel grid now. */
  pixelGrid(): PixelGrid;
  /** The World the surface draws, or null before its first sync. */
  world(): World | null;
}

const NONE = 0;
/** Does nothing: the neutral answer of every write until F2. */
function nothing(): void {}

/** A quad batch that ignores every call (F2 routes 2D batches to the core or to the table). */
function inertQuadBatch(): QuadBatch {
  return {
    setQuads: nothing,
    setTriangles: nothing,
    setMatrix: nothing,
    setOrder: nothing,
    place: 0,
    setMaterial: nothing,
    setTint: nothing,
    setMask: nothing,
    setBlend: nothing,
    setLayer: nothing,
    setVisible: nothing,
    dispose: nothing,
  };
}

/** A decal batch that ignores every call and has loaded. */
function inertDecalBatch(): DecalBatch {
  return { setInstances: nothing, setOrder: nothing, setVisible: nothing, loaded: () => true, dispose: nothing };
}

/** A dynamic mesh that ignores every call and has loaded. */
function inertDynamicMesh(): DynamicMesh {
  return { setGeometry: nothing, setLook: nothing, setMatrix: nothing, setShadows: nothing, setVisible: nothing, loaded: () => true, dispose: nothing };
}

/** A feature that draws nothing: what `makeBuiltin` answers until F2 routes each drawer. */
function inertFeature(): RenderFeature {
  return { sync: nothing, dispose: nothing };
}

/** The core frame's `RenderHost`: see the file's header. */
export class CoreRenderHost implements RenderHost {
  readonly drawables: DrawableHost = {
    create: () => null,
    setMatrix: nothing,
    setMesh: nothing,
    setMaterials: nothing,
    setFlags: nothing,
    setParams: nothing,
    setLod: nothing,
    free: nothing,
  };
  readonly meshes: MeshHost = { create: () => NONE as MeshId, update: nothing, free: nothing };
  readonly materials: MaterialHost = { resolve: () => NONE as MaterialId, setValue: nothing, setTexture: nothing };
  readonly textures: TextureHost = { create: () => NONE as TextureId, upload: nothing, free: nothing };
  readonly passes: PassHost = { declare: () => NONE as PassId, setEnabled: nothing };
  readonly lighting: LightingHost = { contribute: nothing };
  readonly slots: SlotRegistry = { register: () => nothing };
  readonly probes: ProbeLookup = { any: false, version: 0, lookup: () => null, reflected: nothing };
  readonly quads: QuadBatchHost = { createBatch: () => inertQuadBatch(), textureSize: () => null, onCameraRender: () => nothing, ySorted: () => false };
  readonly decals: DecalHost = { createBatch: (_name: string, _look: DecalLook) => inertDecalBatch() };
  readonly dynamicMeshes: DynamicMeshHost = { createMesh: () => inertDynamicMesh() };
  readonly settings: ProjectSettings;

  constructor(private readonly parts: CoreRenderHostParts) {
    this.settings = parts.settings;
  }

  policy(): Readonly<RenderPolicy> {
    return GAME_POLICY;
  }

  world(): World | null {
    return this.parts.world();
  }

  viewCamera(): Camera | null {
    return null;
  }

  previewRect(): { x: number; top: number; width: number; height: number } | null {
    return null;
  }

  pixelGrid(): PixelGrid {
    return this.parts.pixelGrid();
  }

  setScreenLayer(_draw: ScreenLayersHook | null): void {}

  setPreviewLayer(_draw: ScreenLayersHook | null): void {}

  warnOnce(_key: string, _message: string): void {}

  warm(_items: readonly WarmItem[]): void {}

  exposure(): number | null {
    return null;
  }

  makeBuiltin<K extends BuiltinFeatureKey>(_key: K, _options: BuiltinFeatures[K]): RenderFeature {
    return inertFeature();
  }

  /** A component a feature built from this host owned was destroyed (the surface's `release`). F2 routes it. */
  release(_component: Component): void {}

  /** The surface is disposed: frees what the host made. F2 fills it. */
  dispose(): void {}
}
