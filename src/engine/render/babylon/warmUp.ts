/**
 * ADR 0080 on Babylon: warm up shader pipelines by drawing meshes once, hidden, and report the shader
 * variants that get compiled anyway.
 *
 * Babylon's WebGPU engine makes a render pipeline at the first draw that needs one, keyed on the
 * effect (a material's compiled shaders for one set of defines, shared between materials with the same
 * defines and kept for the engine's life by `Effect.PersistentMode`) and the fixed state: vertex layout,
 * target formats and sample count, blend, depth and cull (`webgpuCacheRenderPipeline.js`). Compiling an
 * effect alone (`forceCompilationAsync`) doesn't make the pipeline. So each warm mesh is drawn for real,
 * in the frame graph's own passes (main, geometry, shadows when it casts them), scaled to nothing just in
 * front of the view camera: it passes culling and is drawn, but covers no pixel. Each is marked a warm-up draw
 * (`warmDraws.ts`, ADR 0816 §3): a pass that culls by more than the view (a shadow map's casters) draws it anyway.
 *
 * Besides MeshRenderers' meshes it draws what the renderer builds for other content (`WarmCustom`):
 * a particle effect's draws holding one particle each, a world-space UI canvas's plane, a terrain detail kind's meshes
 * (in the shadow maps too when it casts). Built-in
 * materials are also drawn with the renderer's reflection-probe copies (`probeVariants`). While the tier crossfades
 * LOD changes, a mesh with levels is also drawn as a fade batch draws it (ADR 0542 §4), so a first transition doesn't
 * wait for that variant; a tier change that switches crossfade on warms everything again (`pipelineTierKey`). A
 * lightmapped renderer (ADR 0690 §7, `WarmMesh.lightmapped`) is drawn as a lightmapped batch draws it, with a placeholder
 * atlas at its atlas's scale (`WarmMesh.lightmapScale`).
 *
 * Two passes over a mesh (ADR 0698 §4): it is first drawn with the materials the scene draws it with (`busy` and
 * `units`; with a mesh with levels, its fade too, ADR 0700 §1), and queued again for its extra variants (blend, keyword,
 * probe copies and their fades). A load or a quality change waits for both (`variantsPending`; ADR 0821, gap 18: left
 * to play, the variants compiled for tens of seconds of it); for content a script makes in play the variants are drawn
 * a few at a time in the background, which nothing waits for. A draw needing one of those before it's
 * warm waits for its pipeline instead of stalling the frame (`asyncPipelines.ts` on WebGPU; on WebGL2 Babylon links
 * programs with `KHR_parallel_shader_compile` and skips a mesh until its program has linked, ADR 0700 §2).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { meshesIfLoaded, type ModelMesh } from "../../scene/models";
import type { WarmMesh } from "../../scene/warmUp";
import type { WarmMiss } from "../../scene/warmRecording";
import { nextBatchSize } from "../batchSize";
import { Graphics } from "../Graphics";
import { addLodFade, canFade, LOD_FADE_ATTRIBUTE, markFadeSource } from "./lodFade";
import { cloneMaterial } from "./materialClone";
import { unmarked } from "./materialDirty";
import { canLightmap, markLightmapSource, setLightmapST, warmLightmapAtlas } from "./lightmapPlugin";
import { meshOf } from "./modelVertices";
import { onDefaultLayer } from "./layerMasks";
import { impostorMaterial } from "./impostorMaterial";
import { setThinInstanceMatrices } from "./thinInstanceMatrices";
import { drawBlends } from "./queues";
import { markWarmDraw } from "./warmDraws";
import type { MaterialInstancing } from "../../scene/material";
import "@babylonjs/core/Meshes/instancedMesh.js"; // Mesh.createInstance
import { normalizeAssetPath } from "../../scene/assetPath";
import { onceWarner } from "../../core/onceWarnings";

/** The most Babylon meshes a warm batch makes when pipelines compile as Babylon makes them: each new one stalls its frame. */
const BATCH = 6;
/** The most a batch takes when pipelines compile asynchronously (`asyncPipelines.ts`): no stall. */
const ASYNC_BATCH = 24;
/** A first batch's size; later ones follow the time their effects took (`EFFECT_BUDGET_MS`). */
const START_BATCH = 4;
/**
 * The most Babylon meshes a background batch takes (ADR 0698 §4), as Unreal's `r.ShaderPipelineCache.BackgroundBatchSize`
 * and Unity's `ShaderVariantCollection.WarmUpProgressively(n)`: a few at a time, so gameplay keeps its frame rate.
 */
const BACKGROUND_BATCH = 4;
/**
 * Milliseconds a batch may spend creating Babylon effects. Each new effect preprocesses Babylon's PBR
 * shader in JavaScript, about 10 ms in the pirates sample: 24 meshes at once made 220 ms frames. Batches
 * grow while their meshes share effects that already exist, and shrink when they don't.
 */
const EFFECT_BUDGET_MS = 12;
/** Meshes a batch takes behind a loading screen with async compiles, whatever their effects cost: nobody sees those frames (ADR 0698 §1). */
const LOAD_BATCH = 256;
/** Frames a batch waits for its materials (textures, shader imports) before it's given up. */
const MAX_FRAMES = 240;
/** Frames a warm mesh whose model is still loading is put back before it's dropped. */
const MAX_RETRIES = 600;
/** How small a warm mesh is drawn, and how far past the near plane: it covers no pixel. */
const WARM_SCALE = 1e-5;
/** Names of warm meshes start with this; the report and editor overlays skip them. */
export const WARM_PREFIX = "myco.warm:";

/** What a custom warm item built: meshes to draw this batch, and how to free them. */
export interface WarmParts {
  meshes: Mesh[];
  /** Those of `meshes` that cast shadows: drawn into the shadow maps too (a terrain detail's, ADR 0761). */
  casters?: AbstractMesh[];
  /** Whether everything is ready to draw (effects compiled, textures loaded). */
  ready(): boolean;
  dispose(): void;
}

/**
 * Content the renderer builds itself to warm (particle effects, world-space UI): `build` makes it
 * hidden at `at` (the warm meshes' world matrix: a point just past the camera's near plane, scaled to
 * nothing), or returns null while something it needs is still loading (it's asked again later).
 */
export interface WarmCustom {
  /** What it is, for the tier re-warm's bookkeeping and logs. */
  key: string;
  build(at: Matrix, position: Vector3, camera: Camera): WarmParts | null;
}

/** A queued warm item. */
export type WarmItem = WarmMesh | WarmCustom;

/** @internal Whether `w` is an item a feature builds itself (a decal batch, a particle draw, a skinned mesh), not a mesh the warmer makes. */
export const isCustom = (w: WarmItem): w is WarmCustom => typeof (w as WarmCustom).build === "function";

/** What a warm item draws, so warming it again (another load, `rewarm`) is recognised: a custom item's key, a mesh's layout. */
const warmKey = (w: WarmItem): string => (isCustom(w) ? w.key : `mesh|${w.mesh}|${w.material}|${w.materials?.join(",") ?? ""}|${w.castShadows}|${w.receiveShadows}|${w.lightmapped ?? ""}|${w.lightmapScale ?? ""}`);

/**
 * What the warmer asks of the scene's material library (`BabylonMaterialLibrary`, ADR 0127), so warm
 * draws use the materials the scene's draws use.
 */
export interface WarmMaterials {
  /** The shared Babylon material of a material asset (what renderers without overrides draw with), or null. */
  material(path: string): BabylonMaterial | null;
  /**
   * What each of a warm mesh's model meshes draws with, resolved as a MeshRenderer's material slots are
   * (ADR 0089: `materials[i]`, then `material`, then the model's import settings, then its own): one
   * material, or a multi-material (its submeshes set on `mesh`).
   */
  slotMaterials(w: WarmMesh, sources: readonly ModelMesh[]): (src: ModelMesh, mesh: Mesh) => BabylonMaterial;
  /** Whether the material is a shader graph's (graph copies share the compiled program; no blend copy). */
  isGraph(material: BabylonMaterial): boolean;
  /** Whether the material opts out of fog (ADR 0071), which changes its shader. */
  fogless(material: BabylonMaterial): boolean;
  /** Whether textures are still loading: a material's texture changes its shader, so a batch waits for them. */
  loading(): boolean;
  /**
   * How renderers drawing a material asset batch (ADR 0108): warm meshes draw the same way (instanced,
   * thin-instanced or plain), since instancing is part of the shader variant.
   */
  instancing(path: string | null, levelsApplied?: boolean): MaterialInstancing;
  /**
   * Extra copies of a material in the keyword combinations scripts may switch to (`"variants": "all"`,
   * ADR 0106), drawn too so those variants compile now; each with its dispose.
   */
  warmVariants(material: BabylonMaterial): { material: BabylonMaterial; dispose(): void }[];
}

/** What the warmer needs from the renderer. */
export interface WarmDeps {
  scene: Scene;
  materials: WarmMaterials;
  /**
   * The renderer's reflection-probe copies of a built-in material, one per captured probe (ADR 0054;
   * box projection changes the shader, ADR 0110), so meshes entering a probe's box don't compile then.
   * They're the renderer's own copies, kept: not disposed with the batch.
   */
  probeVariants?(base: PBRMaterial): PBRMaterial[];
  /** Whether the World applies levels per view now (ADR 0542 §3): auto batches then draw thin (ADR 0544), and warm so. */
  levelsApplied?(): boolean;
  /** With async pipeline compiles (WebGPU): resolves once the compiles started so far finish. Without, warm draws compile (and stall) as they go. */
  compiling?(): Promise<void>;
  /** Milliseconds spent creating effects so far (`effectClock`), to size the batches; without it batches keep their largest size. */
  effectMs?(): number;
  /** Asynchronous pipeline compiles still running: a background batch waits until none is, as Unreal's background mode. */
  pendingCompiles?(): number;
  /**
   * Whether the World waits for readiness behind its loading screen now (ADR 0616): batches are `LOAD_BATCH` then, the
   * extra variants' too (ADR 0821, gap 18).
   */
  loading?(): boolean;
}

/** @internal What `effectClock` measures of `createEffect`. */
export interface EffectClock {
  /** Milliseconds spent in `createEffect` so far (shader preprocessing runs there). */
  ms(): number;
  /** Effects made so far that weren't Babylon's cached ones: each is a shader compile (ADR 0616's frame phase). */
  created(): number;
  /** Effects made that are still compiling (neither ready, failed nor disposed). */
  compiling(): number;
  dispose(): void;
}

/** @internal A running total of the time `engine` spends in `createEffect`, and of the effects it made (`EffectClock`). */
export function effectClock(engine: AbstractEngine): EffectClock {
  let total = 0;
  let created = 0;
  const seen = new WeakSet<object>();
  const pending = new Set<Effect>();
  const create = engine.createEffect;
  engine.createEffect = ((...args: Parameters<AbstractEngine["createEffect"]>) => {
    const t = performance.now();
    let effect: Effect | undefined;
    try {
      return (effect = create.apply(engine, args));
    } finally {
      total += performance.now() - t;
      if (effect && !seen.has(effect)) {
        seen.add(effect);
        created++;
        if (!effect.isReady()) pending.add(effect);
      }
    }
  }) as AbstractEngine["createEffect"];
  return {
    ms: () => total,
    created: () => created,
    compiling: () => {
      for (const e of pending) if (e.isReady() || e.getCompilationError() || e.isDisposed) pending.delete(e);
      return pending.size;
    },
    dispose: () => {
      if (engine.createEffect !== create) engine.createEffect = create;
      pending.clear();
    },
  };
}

interface Batch {
  meshes: Mesh[];
  /** Custom items' parts (particle draws, world canvases). */
  parts: WarmParts[];
  /** Blended and keyword-variant copies (ADR 0106), disposed with the batch. */
  disposers: (() => void)[];
  /** Blend copies and their bases: a base's textures arrive after it's made, and the copy must follow. */
  blends: [PBRMaterial, PBRMaterial][];
  /** The batch's PBR materials and the textures they had last frame: a change means a new variant to draw. */
  watched: { material: PBRMaterial; albedo: unknown; bump: unknown }[];
  casters: AbstractMesh[];
  frames: number;
  readyFrames: number;
  /** Queued items it took (its meshes and parts may be more): units of ADR 0616's shaders phase. */
  items: number;
  /** The queued items it took: `rewarm` leaves them out while the batch hasn't drawn (ADR 0817). */
  sources: WarmItem[];
  /** Whether it draws the extra variants of items drawn before (ADR 0698 §4). */
  background: boolean;
  /** `effectMs()` when the batch was built, and how many meshes it was meant to take. */
  effectStart: number;
  size: number;
}

/** @internal Queues meshes to warm and draws a batch of them each frame (ADR 0080). */
export class PipelineWarmer {
  private queue: WarmItem[] = [];
  /** Meshes drawn as the scene draws them, waiting to be drawn with their extra variants (ADR 0698 §4). */
  private background: WarmMesh[] = [];
  private batch: Batch | null = null;
  private waiters: (() => void)[] = [];
  private readonly retries = new Map<WarmItem, number>();
  /** True while one of the warmer's own meshes is drawing (`AsyncPipelines` skips only those draws). */
  drawing = false;
  private readonly matrix = new Matrix();
  /** Called when the queue drains (the report keeps quiet for a moment after). */
  onDrained: (() => void) | null = null;
  /** The next batch's size (`nextBatchSize`). */
  private size: number;
  /** Items queued so far (each once while queued, `warmKey`) and drawn or given up on (ADR 0616's shaders phase). */
  private queuedUnits = 0;
  private doneUnits = 0;

  constructor(private readonly deps: WarmDeps) {
    this.size = deps.effectMs ? START_BATCH : this.maxBatch;
  }

  private get maxBatch(): number {
    return this.deps.compiling ? ASYNC_BATCH : BATCH;
  }

  /** Whether batches are `LOAD_BATCH`: async compiles, behind a loading screen. */
  private get loadBatches(): boolean {
    return !!this.deps.compiling && !!this.deps.loading?.();
  }

  /** Whether meshes are queued or being drawn as the scene draws them (not their background variants, ADR 0698 §4). */
  get busy(): boolean {
    return this.queue.length > 0 || (this.batch !== null && !this.batch.background);
  }

  /** Whether meshes still wait to be drawn with their extra variants (ADR 0698 §4): the report keeps quiet meanwhile. */
  get variantsPending(): boolean {
    return this.background.length > 0 || (this.batch?.background ?? false);
  }

  /** Everything queued so far by key (`warmKey`), to warm again when the passes change (`rewarm`). */
  private readonly history = new Map<string, WarmItem>();

  /** Items queued so far and drawn (or given up on) so far: what the warm-up has had to do and has done. */
  get units(): { readonly done: number; readonly total: number } {
    return { done: this.doneUnits, total: this.queuedUnits };
  }

  /**
   * Queue the items of `items` no warm-up has drawn yet (by `warmKey`; a blended one still adds its blended variant):
   * content made after its load warmed, such as what activation's `start()` calls build (ADR 0615).
   */
  addUnwarmed(items: readonly WarmItem[]): Promise<void> {
    return this.add(
      items.filter((w) => {
        const had = this.history.get(warmKey(w));
        return !had || (!isCustom(w) && w.blended && !(had as WarmMesh).blended);
      }),
    );
  }

  /** Queue `items` (what's already queued, by `warmKey`, isn't queued twice); resolves when everything queued so far has been drawn. */
  add(items: readonly WarmItem[]): Promise<void> {
    // A blended mesh covers the unblended one (it draws both), not the other way round.
    const covers = (w: WarmItem, had: WarmItem) => !isCustom(w) && w.blended && !(had as WarmMesh).blended;
    for (const w of items) {
      const key = warmKey(w);
      const queued = this.queue.findIndex((q) => warmKey(q) === key);
      if (queued < 0) {
        this.queue.push(w);
        this.queuedUnits++;
      } else if (covers(w, this.queue[queued]!)) this.queue[queued] = w;
      const had = this.history.get(key);
      if (!had || covers(w, had)) this.history.set(key, w);
    }
    if (!this.busy) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /**
   * The passes changed (a new quality tier switched shadows, cascades or probes): warm everything warmed
   * so far again, so the new variants compile now rather than as each mesh comes into view (ADR 0080).
   */
  rewarm(): Promise<void> {
    // ADR 0817: a batch placed and not yet drawn was never drawn under the old passes: it draws once, under the new.
    const undrawn = this.batch && !this.batch.background && this.batch.frames === 0 ? this.batch.sources : null;
    const all = [...this.history.values()].filter((m) => !this.queue.includes(m) && !undrawn?.includes(m));
    return all.length ? this.add(all) : Promise.resolve();
  }

  /** Before the frame graph runs: place this frame's batch in front of `camera`, its shadow casters onto `casters`. */
  beforeRender(camera: Camera | null, casters: AbstractMesh[]): void {
    // The extra variants follow the queue. Behind a loading screen they are drawn at the load's speed and readiness
    // waits for them too (ADR 0821, gap 18: left to gameplay as Unreal's background mode does, they compiled for 20 to
    // 30 s of play on the owner's integrated GPU, with frames stalled behind them). In play (content a script made)
    // a few at a time, and only once the last ones' pipelines are made: the GPU process compiles them on its main
    // thread, and the page's calls wait for it meanwhile (ADR 0698 §4).
    const background = !this.queue.length && this.background.length > 0 && (!!this.deps.loading?.() || !(this.deps.pendingCompiles?.() ?? 0));
    if (!this.batch && (this.queue.length || background) && camera) {
      const b = this.build(camera, !this.queue.length);
      // Everything taken is still loading (put back): nothing to draw this frame.
      if (b.meshes.length || b.parts.length) this.batch = b;
    }
    if (!this.batch) return;
    casters.push(...this.batch.casters);
    // A material asset's textures load after it's made (and after the copy was taken): keep the
    // copies in step, and count the batch as drawn only once nothing changes.
    for (const [blend, base] of this.batch.blends) {
      if (blend.albedoTexture === base.albedoTexture && blend.bumpTexture === base.bumpTexture) continue;
      blend.albedoTexture = base.albedoTexture;
      blend.bumpTexture = base.bumpTexture;
    }
    for (const w of this.batch.watched) {
      if (w.albedo === w.material.albedoTexture && w.bump === w.material.bumpTexture) continue;
      w.albedo = w.material.albedoTexture;
      w.bump = w.material.bumpTexture;
      this.batch.readyFrames = 0;
    }
  }

  /** After the frame: a batch that has drawn twice with every material ready is done. */
  afterRender(): void {
    const b = this.batch;
    if (!b) return;
    b.frames++;
    if (!this.deps.materials.loading() && b.meshes.every((m) => m.isReady(true, m.hasInstances)) && b.parts.every((p) => p.ready())) b.readyFrames++;
    if (b.readyFrames < 2 && b.frames < MAX_FRAMES) return;
    if (this.deps.effectMs && !this.loadBatches) this.size = nextBatchSize(b.size, this.deps.effectMs() - b.effectStart, this.maxBatch, EFFECT_BUDGET_MS);
    this.drop(b);
    this.batch = null;
    if (b.background) return;
    this.doneUnits += b.items;
    if (!this.queue.length) this.drained();
  }

  dispose(): void {
    if (this.batch) this.drop(this.batch);
    this.batch = null;
    this.queue = [];
    this.background = [];
    this.doneUnits = this.queuedUnits;
    this.drained();
  }

  private drained(): void {
    const waiters = this.waiters;
    this.waiters = [];
    const finish = () => {
      for (const w of waiters) w();
      this.onDrained?.();
    };
    // With async compiles, the warm draws only started them: done once the pipelines are in the cache.
    const compiling = this.deps.compiling?.();
    if (compiling) void compiling.then(finish);
    else finish();
  }

  private drop(b: Batch): void {
    for (const m of b.meshes) m.dispose();
    for (const d of b.disposers) d();
    for (const p of b.parts) p.dispose();
  }

  /** Mark draws of `target` (a warm mesh's `_draw`) as the warmer's, on the instance. */
  private own<T extends object>(target: T, method: "_draw"): void {
    const t = target as unknown as Record<string, (...args: unknown[]) => unknown>;
    const original = t[method];
    if (typeof original !== "function") return;
    t[method] = (...args: unknown[]) => {
      const was = this.drawing;
      this.drawing = true;
      try {
        return original.apply(target, args);
      } finally {
        this.drawing = was;
      }
    };
  }

  /** A batch from the queue, or (`background`) from the meshes waiting for their extra variants. */
  private build(camera: Camera, background: boolean): Batch {
    const b: Batch = { meshes: [], parts: [], disposers: [], blends: [], watched: [], casters: [], frames: 0, readyFrames: 0, items: 0, sources: [], background, effectStart: this.deps.effectMs?.() ?? 0, size: this.loadBatches ? LOAD_BATCH : background && !this.deps.loading?.() ? Math.min(this.size, BACKGROUND_BATCH) : this.size };
    const from: WarmItem[] = background ? this.background : this.queue;
    const forward = camera.getDirection(Vector3.Forward(this.deps.scene.useRightHandedSystem));
    const at = camera.globalPosition.add(forward.scale(Math.max(camera.minZ, 0.01) * 4));
    Matrix.ComposeToRef(new Vector3(WARM_SCALE, WARM_SCALE, WARM_SCALE), Quaternion.Identity(), at, this.matrix);
    const later: WarmItem[] = [];
    let taken = 0;
    // Each material's extra copies (`extrasOf`), shared by the batch's meshes: alone, and as a multi-material's part.
    const extras = new Map<BabylonMaterial, BabylonMaterial[]>();
    const multiExtras = new Map<BabylonMaterial, BabylonMaterial[]>();
    while (from.length && taken < b.size) {
      const w = from.shift()!;
      const retry = () => {
        // Something it needs is still loading: try again later, for a while.
        const n = (this.retries.get(w) ?? 0) + 1;
        this.retries.set(w, n);
        if (n < MAX_RETRIES) later.push(w);
        else if (!background) this.doneUnits++; // given up on: the variant report names it if it's drawn
      };
      if (isCustom(w)) {
        const parts = w.build(this.matrix.clone(), at.clone(), camera);
        if (!parts) {
          retry();
          continue;
        }
        this.retries.delete(w);
        b.items++;
        b.sources.push(w);
        for (const m of parts.meshes) {
          this.own(m, "_draw");
          markWarmDraw(m);
        }
        if (parts.casters) {
          for (const c of parts.casters) markWarmDraw(c);
          b.casters.push(...parts.casters);
        }
        b.parts.push(parts);
        taken += Math.max(1, parts.meshes.length);
        continue;
      }
      const sources = meshesIfLoaded(w.mesh);
      if (sources === null) {
        retry();
        continue;
      }
      this.retries.delete(w);
      b.items++;
      b.sources.push(w);
      if (!background) this.background.push(w); // its extra variants, later
      const mats = this.deps.materials;
      const base = w.material ? mats.material(w.material) : null;
      // What each model mesh draws with: its slots' materials (ADR 0089), one material or a multi-material.
      const drawnOf = mats.slotMaterials(w, sources);
      // As the renderer: slot 0's material asset says how it batches.
      const mode = mats.instancing(w.materials?.[0] || w.material || null, this.deps.levelsApplied?.() ?? false);
      // `fade`: drawn as a crossfade batch draws it (ADR 0542 §4): the fade plugin's variant, never a caster.
      // `card`: a model's impostor card (ADR 0770), which draws without a lightmap and never casts.
      const place = (mesh: Mesh, material: BabylonMaterial, fogOf: BabylonMaterial, fade = false, card = false) => {
        if (fade) addLodFade(material);
        mesh.material = material;
        const pbrs = material instanceof MultiMaterial ? material.subMaterials : [material];
        for (const m of pbrs) {
          if (m instanceof PBRMaterial && !b.watched.some((x) => x.material === m)) b.watched.push({ material: m, albedo: m.albedoTexture, bump: m.bumpTexture });
        }
        mesh.receiveShadows = w.receiveShadows;
        mesh.applyFog = !mats.fogless(fogOf);
        mesh.isPickable = false;
        // On the Default layer before it first draws, as the renderer would put it at its next sync (`onDefaultLayer`):
        // a layer set after the draw marks its lights dirty, and every pass works its defines out again (CPU pass 3).
        onDefaultLayer(mesh);
        // ADR 0690 §7: a lightmapped renderer draws the lightmapped variant (a placeholder atlas stands in for its own).
        const lightmap = w.lightmapped && !card && canLightmap(material) ? warmLightmapAtlas(w.lightmapped, w.lightmapScale) : null;
        // Instances and thin instances draw through their source's `_draw` too.
        this.own(mesh, "_draw");
        markWarmDraw(mesh);
        b.meshes.push(mesh);
        taken++; // counted in Babylon meshes: a model of many parts, or a blend copy, is several draws and effects
        // Drawn as the scene draws it (ADR 0108): an instance of a hidden source, a thin instance, or plain.
        if (mode === "auto") {
          mesh.isVisible = false;
          if (fade) markFadeSource(mesh);
          if (lightmap) markLightmapSource(mesh, lightmap);
          const instance = mesh.createInstance(`${mesh.name}:instance`);
          instance.isPickable = false;
          markWarmDraw(instance);
          onDefaultLayer(instance);
          instance.freezeWorldMatrix(this.matrix.clone());
          if (lightmap) setLightmapST(instance, [1, 1, 0, 0]);
          if (fade) instance.instancedBuffers[LOD_FADE_ATTRIBUTE] = 0;
          else if (w.castShadows && !card) b.casters.push(instance);
        } else if (mode === "thin") {
          mesh.freezeWorldMatrix(Matrix.Identity());
          setThinInstanceMatrices(mesh, this.matrix.toArray() as Float32Array, true);
          if (lightmap) markLightmapSource(mesh, lightmap, new Float32Array([1, 1, 0, 0]));
          if (fade) markFadeSource(mesh, new Float32Array(1));
          else if (w.castShadows && !card) b.casters.push(mesh);
        } else {
          mesh.freezeWorldMatrix(this.matrix.clone());
          if (lightmap) markLightmapSource(mesh, lightmap);
          if (w.castShadows && !card) b.casters.push(mesh);
        }
      };
      // The copies a material is also drawn in, once per batch: blended (a script fading the renderer), keyword combinations, probe copies.
      const extrasOf = (m: BabylonMaterial, inMulti: boolean): BabylonMaterial[] => {
        const key = inMulti ? multiExtras : extras;
        let out = key.get(m);
        if (out) return out;
        out = [];
        const builtin = m instanceof PBRMaterial && !mats.isGraph(m);
        if (w.blended && m === base && builtin) {
          // What a renderer fading its colour draws (`applyBuiltinOverrides`: alpha below 1 blends).
          // Freed with the textures Babylon's clone copies, or every warm-up left a set of them in the scene.
          const { material: blend, dispose } = cloneMaterial(m, `${WARM_PREFIX}${m.name}:blend`)!; // a PBR material always clones
          // Unmarked: each setter would walk every submesh of the scene for the copy's, and no mesh draws it yet.
          unmarked(this.deps.scene, () => {
            blend.alpha = 0.5;
            blend.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
          });
          b.disposers.push(dispose);
          b.blends.push([blend, m]);
          out.push(blend);
        }
        for (const v of mats.warmVariants(m)) {
          out.push(v.material);
          b.disposers.push(v.dispose);
        }
        // Probe copies are made of a mesh's one built-in material only, not of a multi-material's parts (`syncMesh`).
        if (builtin && !inMulti) out.push(...(this.deps.probeVariants?.(m) ?? []));
        key.set(m, out);
        return out;
      };
      for (const src of sources) {
        const plain = meshOf(this.deps.scene, `${WARM_PREFIX}${src.name}`, src);
        const drawn = drawnOf(src, plain);
        place(plain, drawn, drawn);
        // A mesh with levels may crossfade (an `LODGroup` with `fade: "crossfade"` is what the editor adds to it,
        // ADR 0542 §2) while the tier allows it: its fade variants too, in every copy below (ADR 0542 §4).
        // The fade of the material the scene draws it with is drawn with it, at the load's speed, as Unity warms
        // `LOD_FADE_CROSSFADE` with the rest (ADR 0700 §1): a transition can come as soon as the camera moves. The extra
        // copies' fades wait for the background batches (drawn again there: no compile).
        const fades = Graphics.tier.lodCrossfade && mode !== "off" && (src.lods?.levels.length ?? 1) > 1;
        // A model's impostor (ADR 0770): its card on the impostor material, drawn by the first mesh that carries it,
        // plain and as a crossfade from the last mesh level draws it, at the load's speed (a far object starts on it).
        const impostor = src.lods?.impostor;
        if (!background && impostor && sources.find((s) => s.lods?.impostor === impostor) === src) {
          const material = impostorMaterial(this.deps.scene, impostor);
          place(meshOf(this.deps.scene, `${WARM_PREFIX}${src.name}:impostor`, impostor.card), material, material, false, true);
          if (Graphics.tier.lodCrossfade && mode !== "off") place(meshOf(this.deps.scene, `${WARM_PREFIX}${src.name}:impostor:fade`, impostor.card), material, material, true, true);
        }
        if (!background) {
          if (fades && canFade(drawn)) {
            const faded = meshOf(this.deps.scene, `${WARM_PREFIX}${src.name}:fade`, src);
            place(faded, drawnOf(src, faded), drawn, true);
          }
          continue;
        }
        // A multi-material's parts are varied on the whole mesh: a pipeline doesn't depend on which indices draw.
        const multi = drawn instanceof MultiMaterial;
        const parts = multi ? [...new Set(drawn.subMaterials.filter((m): m is BabylonMaterial => !!m))] : [drawn];
        for (const part of parts) {
          for (const variant of extrasOf(part, multi)) {
            place(meshOf(this.deps.scene, `${WARM_PREFIX}${src.name}`, src), variant, part);
            if (fades && canFade(variant)) place(meshOf(this.deps.scene, `${WARM_PREFIX}${src.name}:fade`, src), variant, part, true);
          }
        }
      }
    }
    from.push(...later);
    return b;
  }
}

/**
 * @internal What a drawn object is, for the variant report: words naming it, the prefab (or asset) to preload, and
 * the warm item that would have warmed it (ADR 0616 §3: a MeshRenderer's mesh, a particle effect, world UI).
 */
export interface DescribedDraw {
  what: string;
  prefab?: string;
  warm?: WarmMiss;
}

/** @internal Where the variant report records what the warm-up missed (ADR 0616 §3, `WarmRecorder`). */
export interface WarmRecordSink {
  /** A missed item. */
  miss(item: WarmMiss): void;
  /** After each frame (the recorder follows the load's phases). */
  frame(): void;
}

/**
 * @internal Editor play mode (ADR 0080): logs, once each, the shader variants a mesh draws with that
 * weren't warmed up, naming the node and its prefab and what differs from the nearest variant of its material that
 * was (the one with the fewest other defines: the last one seen is usually another pass's), so a remaining hitch
 * points at its fix. Quiet for a moment after a warm-up drains or the World starts,
 * while loaded content draws for the first time. Each miss's warm item also goes to the recorder
 * (ADR 0616 §3), a mesh marked blended when its material blended.
 */
export class VariantReport {
  private readonly known = new WeakSet<Effect>();
  /** The known effects' defines per material name, to say what a new variant changed against the nearest of them. */
  private readonly byMaterial = new Map<string, Set<string>>();
  /** Per material and defines, what else named the program it drew with (`effectInputs`). */
  private readonly inputs = new Map<string, string[]>();
  private readonly warnOnce = onceWarner();
  private grew = false;
  private quietUntil = 0;
  /** The quiet now is one in play (`quiet`): the scene's new variants are counted (`late`, the first as `firstLate`). */
  private counted = false;
  private late = 0;
  private firstLate = "";
  private readonly restore: () => void;

  constructor(
    engine: AbstractEngine,
    private readonly scene: Scene,
    /**
     * The node a mesh draws for (and the prefab it came from), or null for what isn't content (editor
     * helpers). Given a renderer's mesh, a particle draw's mesh, or a world canvas's plane.
     */
    private readonly describe: (drawn: AbstractMesh) => DescribedDraw | null,
    /** Where misses are recorded, asked each time (null: nowhere; ADR 0616 §3). */
    private readonly recorder: () => WarmRecordSink | null = () => null,
  ) {
    // Babylon's materials ask for their effect on every prepare and get the cached one back: only an effect not seen
    // before is news. (Counting the engine's compiled effects on each call cost 2 ms a frame with 400 of them.)
    const effects = (engine as unknown as { _compiledEffects: Record<string, Effect> })._compiledEffects;
    const seen = new WeakSet<Effect>(Object.values(effects));
    const create = engine.createEffect;
    engine.createEffect = ((...args: Parameters<AbstractEngine["createEffect"]>) => {
      const effect = create.apply(engine, args);
      if (!seen.has(effect)) {
        seen.add(effect);
        this.grew = true;
      }
      return effect;
    }) as AbstractEngine["createEffect"];
    this.restore = () => {
      engine.createEffect = create;
    };
    this.quiet();
    this.scan(true);
  }

  /**
   * Keep quiet for a moment: content that just loaded draws for the first time. `counted` (ADR 0820): the scene is
   * on screen meanwhile, so what it draws with a new variant is counted and said in one line once the quiet ends.
   */
  quiet(ms = 1500, counted = false): void {
    this.quietUntil = Math.max(this.quietUntil, performance.now() + ms);
    this.counted = counted;
  }

  /** After a frame: look for meshes drawing with an effect compiled since the last look. */
  afterRender(): void {
    this.recorder()?.frame();
    const silent = performance.now() < this.quietUntil;
    if (this.grew) {
      this.grew = false;
      this.scan(silent);
    }
    if (silent || !this.late) return;
    console.info(`[myco] The scene drew ${this.late} shader variant(s) the warm-up hadn't reached yet during play (the first: ${this.firstLate}), so they drew late while they compiled.`);
    this.late = 0;
    this.firstLate = "";
  }

  dispose(): void {
    this.restore();
  }

  private scan(silent: boolean): void {
    for (const mesh of this.scene.meshes) {
      for (const sub of mesh.subMeshes ?? []) {
        const drawnWith = sub.getMaterial();
        const material = drawnWith?.name.replaceAll(WARM_PREFIX, "").replace(/:blend(?=:probe$|$)/, "") ?? "(no material)";
        for (const effect of passEffects(sub)) this.check(effect, material, mesh, silent, drawnWith);
      }
    }
  }

  private check(effect: Effect, material: string, drawn: AbstractMesh, silent: boolean, drawnWith: BabylonMaterial | null): void {
    const seen = this.byMaterial.get(material);
    if (this.known.has(effect)) {
      // Materials with the same switches share one effect: each of them has drawn with it, not only the first looked at.
      if (seen) seen.add(effect.defines);
      else this.byMaterial.set(material, new Set([effect.defines]));
      if (!this.inputs.has(`${material}\n${effect.defines}`)) this.inputs.set(`${material}\n${effect.defines}`, effectInputs(effect));
      return;
    }
    this.known.add(effect);
    // Worked out before this effect joins the known ones, and only for a draw that's reported.
    const reported = !silent && !drawn.name.startsWith(WARM_PREFIX);
    let change = !reported ? "" : seen ? definesChange(seen, effect.defines) : "not warmed up";
    // The same defines and another program: what else names a program differs (its shader, attributes or textures).
    const inputsKey = `${material}\n${effect.defines}`;
    const inputs = effectInputs(effect);
    if (change === SAME_DEFINES) change = inputsChange(this.inputs.get(inputsKey), inputs);
    this.inputs.set(inputsKey, inputs);
    if (seen) seen.add(effect.defines);
    else this.byMaterial.set(material, new Set([effect.defines]));
    if (!reported && !(silent && this.counted && !drawn.name.startsWith(WARM_PREFIX))) return;
    const described = this.describe(drawn);
    if (!described) return; // not content (editor helpers)
    if (!reported) {
      // ADR 0820: quiet, but on screen: counted for the one line after.
      if (!this.late++) this.firstLate = `${described.what} with ${material.replace(/^material:/, "")}`;
      return;
    }
    if (described.warm) {
      const w = described.warm;
      // A script fading the renderer blends its material: warm the blended variant too.
      const blended = !!drawnWith && drawBlends(drawn, drawnWith);
      this.recorder()?.miss("mesh" in w ? { mesh: { ...w.mesh, blended: w.mesh.blended || blended } } : w);
    }
    const key = `${material}|${change}`;
    this.warnOnce(key, variantWarning(described.what, material, change, described.prefab));
  }
}

/**
 * The variant report's warning. It names the file to add to the scene's `settings.preload`
 * when there is one (the prefab the node came from, else the material asset), in a fixed phrase the
 * editor's message log finds (`preloadSuggestion`) to offer adding it.
 */
function variantWarning(what: string, material: string, change: string, prefab?: string): string {
  const name = material.replace(/^material:/, "");
  const asset = prefab ?? (/^(?:asset:)?([^#]+\.material\.json)/.exec(name)?.[1] ?? null);
  const fix = asset ? `Add ${normalizeAssetPath(asset)} to the scene's settings.preload list` : "Add its prefab to the scene's settings.preload list";
  return `[myco] ${what} drew a shader variant that wasn't warmed up (${name}: ${change}), so it drew late while its shader compiled (or its frame waited, in a browser without asynchronous shader compiles). ${fix}, or SceneManager.preload it, or report the rule the warm-up is missing (ADR 0080).`;
}

/**
 * A submesh's effects in every render pass. Babylon keeps one per pass id, and the frame graph's
 * passes have ids of their own, so `subMesh.effect` (the main pass's) is empty under it.
 */
function passEffects(sub: SubMesh): Effect[] {
  const out: Effect[] = [];
  for (const wrapper of (sub as unknown as { _drawWrappers?: ({ effect: Effect | null } | undefined)[] })._drawWrappers ?? []) if (wrapper?.effect) out.push(wrapper.effect);
  return out;
}

const SAME_DEFINES = "same defines, new state";

/** What names a program besides its defines: its shader, vertex attributes and textures. */
function effectInputs(effect: Effect): string[] {
  const e = effect as unknown as { name: unknown; getAttributesNames?(): string[]; getSamplers?(): string[] };
  const name = typeof e.name === "string" ? e.name : JSON.stringify(e.name);
  return [`shader ${name}`, ...(e.getAttributesNames?.() ?? []).map((a) => `attribute ${a}`), ...(e.getSamplers?.() ?? []).map((t) => `texture ${t}`)];
}

/** A program with the defines of one this material drew with: what it adds to and leaves out of that one's inputs. */
function inputsChange(known: readonly string[] | undefined, next: readonly string[]): string {
  if (!known) return SAME_DEFINES;
  const added = next.filter((x) => !known.includes(x)).map((x) => `+${x}`);
  const removed = known.filter((x) => !next.includes(x)).map((x) => `-${x}`);
  const parts = [...added, ...removed];
  if (!parts.length) return "same defines and inputs: its program was made again";
  return `same defines, ${parts.slice(0, CHANGE_LIMIT).join(" ")}${parts.length > CHANGE_LIMIT ? ` and ${parts.length - CHANGE_LIMIT} more` : ""}`;
}

/** The most defines a change lists of each kind (added, removed); the rest are counted. */
const CHANGE_LIMIT = 8;

/**
 * The defines `next` adds and removes against the nearest of `known` (the one differing in the fewest defines; of
 * equals, the one seen last), briefly.
 */
function definesChange(known: Iterable<string>, next: string): string {
  const lines = (s: string) => new Set(s.split("\n").map((l) => l.replace("#define ", "").trim()).filter(Boolean));
  const b = lines(next);
  let added: string[] = [];
  let removed: string[] = [];
  let fewest = Infinity;
  for (const prev of known) {
    const a = lines(prev);
    const plus = [...b].filter((x) => !a.has(x));
    const minus = [...a].filter((x) => !b.has(x));
    if (plus.length + minus.length > fewest) continue;
    fewest = plus.length + minus.length;
    added = plus;
    removed = minus;
  }
  if (!fewest) return SAME_DEFINES;
  const parts = [...added.slice(0, CHANGE_LIMIT).map((x) => `+${x}`), ...removed.slice(0, CHANGE_LIMIT).map((x) => `-${x}`)];
  const more = Math.max(0, added.length - CHANGE_LIMIT) + Math.max(0, removed.length - CHANGE_LIMIT);
  return more ? `${parts.join(" ")} and ${more} more` : parts.join(" ");
}
