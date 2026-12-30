/**
 * @internal The core frame's `RenderHost` (ADR 0834; `docs/design/0827-render-core/core-frame.md` §2 and §5's task F2):
 * the services the plugin-facing render interface (`render/feature/host.ts`) offers, served by the render core instead
 * of Babylon. The core's surface (`CoreSurface.ts`) makes one when its core has started; its render features
 * (`coreFeatures.ts`) are built from it, each through its own view ({@link CoreRenderHost.forFeature}).
 *
 * **Routing.** Each member goes to the core where the core frame has the piece and to the "cannot draw yet" table
 * (`cannotDraw.ts`) where it has not, so a World with every plugin loaded runs frames and warns once for each missing
 * thing, naming its task:
 *
 * - **Built-in drawers** (`makeBuiltin`): a drawer with a core half registered (`hooks.ts`, `registerBuiltinDrawer`;
 *   CM3 seam S0i: the skinning and terrain drawers' halves, whose features the plugins drive) answers that half's
 *   feature. Without one, a drawer whose key is a row of the table is a feature that draws nothing and
 *   warns, the first time its World holds what it draws, with the drawer's key ({@link missingDrawer}). A drawer whose
 *   row has left is drawn by its core half, which its task wires (the World's rows are the row writers of `hooks.ts`:
 *   the `meshes` drawer's half is F3's), and its feature here is silent. A key the feature's registration does not
 *   declare in its `builtins` is refused, as on Babylon's backend (`babylon/featureHost.ts`, ADR 0827 §2.3).
 * - **The quad, decal and dynamic-mesh services** (2D batches, decal volumes, ribbons): the decals are the decal rows'
 *   writer's (`decalRows.ts`, by `decalService.ts`) while the surface has it. For the others, what a feature makes with them
 *   draws nothing yet; the first one made warns with the feature's own name (its registration's spec: `tilemaps`,
 *   `lines`, `decals`, `lights2dVolumes`, `skinnedSprites`), which the table names with its task.
 * - **Drawables, meshes, materials, textures, the screen layer**: no plugin reaches these directly
 *   today (only Babylon's own drawers do, and those have no core half yet); each answers a handle of this host's own, so
 *   a caller can hold and free it, and the first use warns with the service's row (`featureDrawables`, ...). The core's
 *   rows for them are F3's (drawables and mesh bytes, `frame/worldRows.ts`, `meshBytes.ts`) and C15's host half
 *   (material rows and textures, `frame/materialRows.ts`), which take these members over.
 * - **Shader slots** ({@link CoreRenderHost.slots}; CM3 seam S0h): a contribution is linted as on every backend
 *   (`feature/slotRegistry.ts`: a fault throws, and so does a second contribution of one owner) and registered with
 *   the core's shader registry (`shaderRegistry.ts`, `ShaderRegistry.contribute`): its WGSL is composed into the
 *   frame's templates for **every material**, as Babylon's backend puts a contribution on every material, until what
 *   `register` returned is called. What the core's frame cannot take (a slot with no point yet, a contribution's own
 *   uniforms and textures, text that does not compose, a core drawn in a worker) is warned once by name and leaves
 *   the frame as it was. The `shaderSlots` row is still said, once: no plugin's contribution is written for the
 *   core's templates until task D5a ports them and removes the row.
 * - **Passes** ({@link CoreRenderHost.passes}): a kernel or a full-screen draw a feature declares as a `PassSpec` runs
 *   inside the core frame (`hostPasses.ts`, over task D8a's runner); what a spec asks that a host pass is not is
 *   refused by name, and a core frame drawn in a worker refuses every pass until task W12b.
 * - **The lighting rig**: what features contribute is kept ({@link CoreRenderHost.contributed}) for the rig's writer
 *   (task F4) to read; **assets** ({@link CoreRenderHost.assets}) are the core's mesh and texture uploads, one per host,
 *   whose memory report is the surface's diagnostics' (`Assets.memory()`, `render/core/assets.ts`); the row writers
 *   hand their bytes through it.
 * - **Views**: `viewCamera` is the World's first canvas camera by depth, as Babylon's renderer reads it (`framePlan.ts`'s
 *   `canvasCameras`); the policy is a game's; there is no preview inset (the editor moves last, stage (e)); `exposure`
 *   is unknown (null) until the core frame's exposure exists (D11a′); `warm` waits for the warm-up API (C4b).
 *
 * Per frame it allocates nothing: a missing drawer's check is a few component counts until it has warned, then nothing.
 *
 * Imports nothing of Babylon and nothing under `render/babylon/` (`src/engine/tests/coreFramePath.test.ts`).
 */
import type { Component } from "../../../core/Component";
import type { ProjectSettings } from "../../../core/settings";
import type { World } from "../../../core/World";
import { Camera } from "../../camera";
import { Environment } from "../../components";
import type { DecalBatch, DecalHost, DecalLook } from "../../decals";
import type { DynamicMesh, DynamicMeshHost } from "../../dynamicMeshes";
import type { DrawableId, Handle, MaterialId, MeshId, TextureId } from "../../feature/ids";
import type { BuiltinFeatureKey, BuiltinFeatures, RenderFeature, RenderHost, WarmItem } from "../../feature/host";
import type { DrawableHost, LightDesc, LightingContribution, LightingHost, MaterialHost, MeshHost, ProbeLookup, ScreenLayersHook, TextureHost } from "../../feature/services";
import { SlotContributions } from "../../feature/slotRegistry";
import type { SlotRegistry } from "../../feature/slots";
import type { QuadBatch, QuadBatchHost } from "../../quadBatches";
import type { PixelGrid } from "../../RenderSurface";
import { specNeeded, type RenderFeatureRegistration } from "../../renderFeatures";
import { GAME_POLICY, type RenderPolicy } from "../../renderPolicy";
import { Assets, type AssetMemory } from "../assets";
import type { CoreHost } from "../CoreHost";
import type { CannotDraw } from "./cannotDraw";
import { decalsOf } from "./decalService";
import { HostPasses } from "./hostPasses";
import { shaderRegistry } from "./shaderRegistry";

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
  /**
   * The core half of built-in drawer `key` as the surface resolved it when it started (`hooks.ts`,
   * `registerBuiltinDrawer`; CM3 seam S0i), already given the surface's context: called with the options
   * `makeBuiltin` was handed, it answers the drawer's feature. Null, or the member left out: the drawer has no core
   * half, and is routed to the "cannot draw yet" table as the header says.
   */
  drawer?<K extends BuiltinFeatureKey>(key: K): ((options: BuiltinFeatures[K]) => RenderFeature) | null;
}

/** Does nothing. */
function nothing(): void {}

/** A sky asset as the environment map: what the `sky` drawer draws (the Sky plugin's procedural sky, ADR 0112). */
const SKY_ASSET = /\.sky\.json$/i;

/** A quad batch that ignores every call. */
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

/** A drawer drawn by its core half (its row has left the table): the half draws; the feature does nothing. */
function drawnElsewhere(): RenderFeature {
  return { sync: nothing, dispose: nothing };
}

/**
 * A built-in drawer the core frame does not draw yet (`key` is its row): the first sync whose World holds what it draws
 * (`holds`) warns once with `key`, and nothing after. It has loaded and settled (nothing to wait for).
 */
function missingDrawer(key: string, cannotDraw: CannotDraw, holds: (world: World) => boolean): RenderFeature {
  let warned = false;
  return {
    sync(world: World): void {
      if (warned || !holds(world)) return;
      warned = true;
      cannotDraw.warnOnce(key);
    },
    dispose: nothing,
  };
}

/** The handles this host gives where the core frame has no row yet: whole numbers from 1, never reused. */
class LocalHandles {
  private last = 0;
  next<H extends Handle<string>>(): H {
    return ++this.last as H;
  }
}

/** The core frame's `RenderHost`: see the file's header. */
export class CoreRenderHost implements RenderHost {
  readonly drawables: DrawableHost;
  readonly meshes: MeshHost;
  readonly materials: MaterialHost;
  readonly textures: TextureHost;
  /**
   * The passes a feature declares as data (`hostPasses.ts`, the design's `PassHost`): each runs inside the core
   * frame, with its buffers by name, and is declared again on a replaced device. Beyond `PassHost`'s two calls it
   * answers whether a pass ran, frees one, and gives a named buffer's handle.
   */
  readonly passes: HostPasses;
  readonly lighting: LightingHost;
  /** Plugins' shader contributions, registered with the core's shader registry (see the header, "Shader slots"). */
  readonly slots: SlotRegistry;
  readonly probes: ProbeLookup = { any: false, version: 0, lookup: () => null, reflected: nothing };
  readonly quads: QuadBatchHost;
  readonly decals: DecalHost;
  readonly dynamicMeshes: DynamicMeshHost;
  readonly settings: ProjectSettings;
  /**
   * The core's mesh and texture uploads (`render/core/assets.ts`): one per host, so its memory report
   * ({@link memory}) covers every byte the World's writers hand the core through it.
   */
  readonly assets = new Assets();
  /**
   * What the World's features contributed to the lighting rig (ADR 0252), the latest of each field; the rig's writer
   * (task F4) reads it. A field nobody contributed is undefined.
   */
  readonly contributed: { sun?: LightDesc | null; skyEnvironment?: TextureId | null; skyFog?: number } = {};

  private readonly handles = new LocalHandles();
  /** Keys warned through `warnOnce`, a feature's own messages (`RenderHost.warnOnce`). */
  private readonly warned = new Set<string>();

  constructor(private readonly parts: CoreRenderHostParts) {
    this.settings = parts.settings;
    const said = parts.cannotDraw;
    const handles = this.handles;
    this.drawables = {
      create: () => (said.warnOnce("featureDrawables"), handles.next<DrawableId>()),
      setMatrix: nothing,
      setMesh: nothing,
      setMaterials: nothing,
      setFlags: nothing,
      setParams: nothing,
      setLod: nothing,
      free: nothing,
    };
    this.meshes = { create: () => (said.warnOnce("featureMeshes"), handles.next<MeshId>()), update: nothing, free: nothing };
    this.materials = { resolve: () => (said.warnOnce("featureMaterials"), handles.next<MaterialId>()), setValue: nothing, setTexture: nothing };
    this.textures = { create: () => (said.warnOnce("featureTextures"), handles.next<TextureId>()), upload: nothing, free: nothing };
    this.passes = new HostPasses(
      () => parts.core,
      (key, message) => this.warnOnce(key, message),
    );
    const contributions = new SlotContributions();
    this.slots = {
      register: (contribution) => {
        said.warnOnce("shaderSlots");
        const forget = contributions.register(contribution);
        const off = shaderRegistry(parts.core).contribute(contribution);
        return () => {
          forget();
          off();
        };
      },
    };
    const contributed = this.contributed;
    this.lighting = {
      contribute(c: LightingContribution): void {
        if (c.sun !== undefined) contributed.sun = c.sun;
        if (c.skyEnvironment !== undefined) contributed.skyEnvironment = c.skyEnvironment;
        if (c.skyFog !== undefined) contributed.skyFog = c.skyFog;
      },
    };
    this.quads = this.quadsSaying("quads");
    this.decals = this.decalsSaying("decals");
    this.dynamicMeshes = this.dynamicMeshesSaying("dynamicMeshes");
  }

  /**
   * The host as the feature of `registration` sees it: every service the same, but what it makes with the quad, decal
   * and dynamic-mesh services warns with its own name (the table's row for it), and `makeBuiltin` answers only for the
   * drawers its registration declares (`builtins`, `warmBuiltins`), as on Babylon's backend.
   */
  forFeature(registration: Pick<RenderFeatureRegistration, "spec" | "builtins" | "warmBuiltins">): RenderHost {
    const name = registration.spec.name;
    const declared = [...(registration.builtins ?? []), ...(registration.warmBuiltins ?? [])];
    const host = this;
    const view: RenderHost = {
      drawables: this.drawables,
      meshes: this.meshes,
      materials: this.materials,
      textures: this.textures,
      passes: this.passes,
      lighting: this.lighting,
      slots: this.slots,
      probes: this.probes,
      quads: this.quadsSaying(name),
      decals: this.decalsSaying(name),
      dynamicMeshes: this.dynamicMeshesSaying(name),
      settings: this.settings,
      policy: () => host.policy(),
      world: () => host.world(),
      viewCamera: () => host.viewCamera(),
      previewRect: () => host.previewRect(),
      pixelGrid: () => host.pixelGrid(),
      setScreenLayer: (draw) => host.setScreenLayer(draw),
      setPreviewLayer: (draw) => host.setPreviewLayer(draw),
      warnOnce: (key, message) => host.warnOnce(key, message),
      warm: (items) => host.warm(items),
      exposure: () => host.exposure(),
      makeBuiltin: <K extends BuiltinFeatureKey>(key: K, options: BuiltinFeatures[K]): RenderFeature => {
        if (!declared.includes(key)) {
          throw new Error(`[myco] makeBuiltin("${key}"): the render feature "${name}" doesn't declare "${key}" in its registration's \`builtins\` (ADR 0827 §2.3)`);
        }
        return host.builtin(key, options, registration.spec);
      },
    };
    return view;
  }

  policy(): Readonly<RenderPolicy> {
    return GAME_POLICY;
  }

  world(): World | null {
    return this.parts.world();
  }

  /** The World's first canvas camera: enabled, drawing to the canvas, of the least depth (the first so placed). */
  viewCamera(): Camera | null {
    const world = this.parts.world();
    if (!world) return null;
    let main: Camera | null = null;
    const cameras = world._componentsOfType(Camera);
    for (let i = 0; i < cameras.length; i++) {
      const c = cameras[i]!;
      if (!c.isActiveAndEnabled || c.targetTexture !== "" || world.inEditMode(c.node.entity)) continue;
      if (!main || c.depth < main.depth) main = c;
    }
    return main;
  }

  previewRect(): { x: number; top: number; width: number; height: number } | null {
    return null;
  }

  pixelGrid(): PixelGrid {
    return this.parts.pixelGrid();
  }

  setScreenLayer(draw: ScreenLayersHook | null): void {
    if (draw) this.parts.cannotDraw.warnOnce("screenLayers");
  }

  /** The editor's camera preview inset: a game World has none. */
  setPreviewLayer(_draw: ScreenLayersHook | null): void {}

  warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    console.warn(`[myco] ${message}`);
  }

  /** The warm-up API is task C4b's (`frame/warmWait.ts`): until it lands, nothing is warmed ahead of its first draw. */
  warm(_items: readonly WarmItem[]): void {}

  exposure(): number | null {
    return null;
  }

  /**
   * A built-in drawer without the declaration check ({@link forFeature} makes the checked one). The World's `holds`
   * for a drawer is its feature's spec (`spec`): a lazy feature is built when its World needs it, so its drawer holds
   * from its first sync; an eager one holds once the World has a component of its types. Without a spec, the drawer
   * holds from its first sync.
   */
  makeBuiltin<K extends BuiltinFeatureKey>(key: K, options: BuiltinFeatures[K]): RenderFeature {
    return this.builtin(key, options, null);
  }

  /** The GPU memory report of the assets handed to the core ({@link assets}): the surface's diagnostics' part. */
  memory(): AssetMemory {
    return this.assets.memory();
  }

  /** A component a feature built from this host owned was destroyed (the surface's `release`): nothing is held for it. */
  release(_component: Component): void {}

  /**
   * The surface is disposed: the passes declared here are ended and their buffers freed, and what the assets still
   * name is forgotten (the core that held their bytes goes with it).
   */
  dispose(): void {
    this.passes.dispose();
    this.assets.meshes.forget();
  }

  private builtin<K extends BuiltinFeatureKey>(key: K, options: BuiltinFeatures[K], spec: RenderFeatureRegistration["spec"] | null): RenderFeature {
    // A drawer with a core half (`hooks.ts`, `registerBuiltinDrawer`): the half's feature, whatever the table says.
    const drawer = this.parts.drawer?.(key);
    if (drawer) return drawer(options);
    const said = this.parts.cannotDraw;
    if (!said.listed(key)) return drawnElsewhere();
    if (key === "sky") {
      // The sky draws when the World's environment is a sky asset or a live Sky component drives it (ADR 0112, 0135).
      const live = (options as BuiltinFeatures["sky"]).liveSky;
      return missingDrawer(key, said, (world) => (live?.(world) ?? null) !== null || hasSkyEnvironment(world));
    }
    const holds = !spec || spec.lazy || spec.types.length === 0 ? (): boolean => true : (world: World): boolean => specNeeded(spec, world);
    return missingDrawer(key, said, holds);
  }

  /** A quad service whose first batch warns with `key`. */
  private quadsSaying(key: string): QuadBatchHost {
    const said = this.parts.cannotDraw;
    return {
      createBatch: () => (said.warnOnce(key), inertQuadBatch()),
      textureSize: () => null,
      onCameraRender: () => nothing,
      ySorted: () => false,
    };
  }

  /** The core's decal service (`decalRows.ts`); while there is none, one whose first batch warns with `key`. */
  private decalsSaying(key: string): DecalHost {
    const said = this.parts.cannotDraw;
    return { createBatch: (name: string, look: DecalLook) => decalsOf(this.parts.core)?.createBatch(name, look) ?? (said.warnOnce(key), inertDecalBatch()) };
  }

  /** A dynamic-mesh service whose first mesh warns with `key`. */
  private dynamicMeshesSaying(key: string): DynamicMeshHost {
    const said = this.parts.cannotDraw;
    return { createMesh: () => (said.warnOnce(key), inertDynamicMesh()) };
  }
}

/** Whether `world`'s environment map is a sky asset (what the Sky plugin's drawer draws). */
function hasSkyEnvironment(world: World): boolean {
  const list = world._componentsOfType(Environment);
  for (let i = 0; i < list.length; i++) if (list[i]!.isActiveAndEnabled && SKY_ASSET.test(list[i]!.map)) return true;
  return false;
}
