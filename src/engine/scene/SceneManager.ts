import { World } from "../core/World";
import { Assets } from "./Assets";
import { MATERIAL_MAPS, isMaterialPath } from "./material";
import { isModelPath, loadModel } from "./models";
import type { GameObject } from "../core/GameObject";
import { splitSpriteRef } from "./importSettings";
import { SceneInstance, collectAssetRefs, instantiateFile, loadSceneFile } from "./SceneLoader";
import { warmSet, warmSetEmpty, type WarmSet } from "./warmUp";
import { _startWorldServicesForScene } from "../core/worldServices";
import { resolvedComponents } from "./resolvedScene";
import { normalizeAssetPath } from "./assetPath";
import { sceneNodeName } from "./scenePath";
import type { LoadPhase, LoadProgress, LoadProgressCallback } from "../core/loadProgress";
import type { LoadTicket } from "../core/worldLifecycle";
import { LOAD_DEADLINE_MS, phaseOf, type PhaseRunOptions } from "../core/phaseRun";
import { partitionedSceneBuild } from "./partition/sceneLoad";
import { openPartition, startPartition, type OpenedPartition } from "./partition/runtime";

export interface LoadSceneOptions {
  /** Keep already-loaded scene nodes instead of replacing them (ADR 0016). */
  additive?: boolean;
  /** Called with 0..1 over the load, and the phase it's in (ADR 0616). */
  onProgress?: LoadProgressCallback;
  /** ADR 0615: enter `held` at the swap instead of going on playing (replacing loads only; not on server Worlds). */
  hold?: boolean;
  /** ADR 0615: aborting it before the swap rejects the load with an `AbortError` and leaves the old scene in place. */
  signal?: AbortSignal;
}

const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
const NOTHING_TO_WARM: WarmSet = { meshes: [], prefabs: [], effects: [], worldUI: false };

/** A load's phases in order, and their progress weights until a recorded warm file gives their times (ADR 0616 §1). */
const PHASES: readonly LoadPhase[] = ["assets", "shaders", "lighting", "frame"];
const DEFAULT_WEIGHTS: Readonly<Record<LoadPhase, number>> = { assets: 0.35, shaders: 0.45, lighting: 0.15, frame: 0.05 };

/** The phases' weights: the last playtest's times when there are any (`WarmSet.phases`), else the defaults. */
function phaseWeights(times: Partial<Record<LoadPhase, number>> | undefined): Readonly<Record<LoadPhase, number>> {
  if (!times) return DEFAULT_WEIGHTS;
  const w: Record<LoadPhase, number> = { assets: 0, shaders: 0, lighting: 0, frame: 0 };
  let sum = 0;
  for (const p of PHASES) {
    const t = times[p];
    if (typeof t === "number" && Number.isFinite(t) && t > 0) sum += w[p] = t;
  }
  return sum > 0 ? w : DEFAULT_WEIGHTS;
}

/**
 * One load's progress over its phases (ADR 0616 §1): phases only move forward (a report for a phase already over is
 * ignored), a phase with nothing to do counts as done, and the overall fraction never goes back.
 */
class LoadMeter {
  private index = 0;
  private last: LoadProgress | null = null;
  private readonly sum: number;

  constructor(
    private readonly weights: Readonly<Record<LoadPhase, number>>,
    private readonly send: (detail: LoadProgress) => void,
  ) {
    this.sum = PHASES.reduce((s, p) => s + weights[p], 0);
  }

  report(phase: LoadPhase, done: number, total: number): void {
    const i = PHASES.indexOf(phase);
    if (i < this.index) return;
    this.index = i;
    let before = 0;
    for (let k = 0; k < i; k++) before += this.weights[PHASES[k]];
    // Nothing counted yet is no progress within the phase: units may still come (the shaders phase goes on after the
    // swap). A phase with nothing to do still counts as done once the next one reports.
    const fraction = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
    const progress = Math.max(this.last?.progress ?? 0, Math.min(1, (before + this.weights[phase] * fraction) / this.sum));
    const l = this.last;
    if (l && l.phase === phase && l.done === done && l.total === total && l.progress === progress) return;
    this.send((this.last = { progress, phase, done, total }));
  }

  /** Ready: the end of the frame phase. */
  complete(): void {
    this.report("frame", 1, 1);
  }
}

/** The meter and deadline of each load whose readiness may still be asked for (`installReadiness`). */
const loads = new WeakMap<LoadTicket, { meter: LoadMeter; deadlineAt: number }>();

/**
 * ADR 0616: a World that draws gets ready through its surface. The hooks ask the World's surface when they run, since
 * the surface can change between loads (a view handed from one World to another); a surface that can't tell (a test
 * surface, a renderer that failed to start) makes the World ready at once. Set once per World, unless set already.
 */
function installReadiness(world: World): void {
  const life = world._lifecycle;
  life.readiness ??= (ticket) => {
    const surface = world.render;
    const load = loads.get(ticket);
    if (!surface?.loadReadiness || !load) return Promise.resolve();
    // A paused World draws no frames, so its readiness phases could only end by their deadline: it's ready at the swap,
    // and what it didn't compile compiles when it's next drawn.
    if (life.state === "paused") return Promise.resolve();
    // `?? resolve`: a surface stand-in may answer nothing; that's "ready".
    return surface.loadReadiness(world, (phase, done, total) => load.meter.report(phase, done, total), load.deadlineAt) ?? Promise.resolve();
  };
  life.activationReadiness ??= () => world.render?.activationReadiness?.(world, Date.now() + LOAD_DEADLINE_MS) ?? Promise.resolve();
}

/**
 * Loads scene files as scene nodes under the World root (ADR 0016). Acts on the current World
 * (ADR 0032): the one whose frame is running, else the Engine's default World. A load captures
 * that World when called, so the swap lands there even though it happens later.
 *
 * ```ts
 * await SceneManager.load("scenes/level1.scene.json");
 * await SceneManager.load("scenes/hud.scene.json", { additive: true });
 * ```
 */
export class SceneManager {
  /** The most recently loaded scene node. */
  static get activeScene(): GameObject | null {
    return World.require().activeScene;
  }

  /** All loaded scene nodes, oldest first. */
  static get scenes(): GameObject[] {
    return World.require().sceneNodes;
  }

  /**
   * Load a scene file. Assets are preloaded first; the swap happens at the end of the current
   * frame (or immediately when the engine isn't mid-frame). Resolves with the new scene node.
   */
  static async load(path: string, options: LoadSceneOptions = {}): Promise<GameObject> {
    const world = World.require();
    const life = world._lifecycle;
    // ADR 0615: the World's lifecycle tracks every load (a replacing load replaces the one before; unloading cancels).
    const ticket = life.beginLoad(path, options);
    // ADR 0616 §1: progress over the phases up to readiness, reported to the lifecycle and the caller; ready by 15 s, or later while a phase still gets work done (ADR 0819).
    // Until the assets are in there's no deadline (a slow download must not swap the scene in without them); from then on
    // the load is ready within LOAD_DEADLINE_MS unless a phase is still getting work done then (`prepareAssets` gives the time).
    let deadlineAt = Date.now() + LOAD_DEADLINE_MS;
    const send = (detail: LoadProgress) => {
      life.progress(ticket, detail);
      options.onProgress?.(detail.progress, detail);
    };
    let meter = new LoadMeter(DEFAULT_WEIGHTS, send);
    if (world.render) installReadiness(world);
    let file: ReturnType<typeof loadSceneFile>;
    // ADR 0786 §1.3: a partitioned scene with a build loads its persistent part; its cells stream once it's in.
    let partition: OpenedPartition | null = null;
    try {
      file = loadSceneFile(path);
      const built = partitionedSceneBuild(path, file.settings);
      const content = built?.persistent ?? path;
      if (built) file = loadSceneFile(content);
      // World services (ADR 0135) the scene needs: by its settings, the World's tags, or its Components.
      await _startWorldServicesForScene(world, { path, settings: file.settings as Readonly<Record<string, unknown>> | undefined, componentTypes: () => sceneComponentTypes(path) });
      ticket.throwIfCancelled();

      // What the scene can show, warmed up before the swap (ADR 0080): its own content, the prefabs it
      // and the project's scripts name, and its `preload` list. Their assets load with the scene's.
      const warm = world.render ? warmSet(content) : NOTHING_TO_WARM; // headless Worlds draw nothing
      if (warm.phases) meter = new LoadMeter(phaseWeights(warm.phases), send); // the last playtest's phase times weigh the phases
      const m = meter;
      const phases: PhaseRunOptions = { what: `The load of "${path}"`, deadlineAt, report: (phase, done, total) => m.report(phase, done, total) };
      deadlineAt = await prepareAssets(world, [content, ...warm.prefabs], warm, phases);
      ticket.throwIfCancelled();
      if (built) partition = await openPartition(built, world);
      ticket.throwIfCancelled();
    } catch (err) {
      partition?.dispose();
      life.settle(ticket, err);
      throw err;
    }

    const node = await new Promise<GameObject>((resolve, reject) => {
      const op = () => {
        let sceneNode: GameObject | undefined;
        try {
          ticket.throwIfCancelled(); // replaced, aborted, or its World unloaded while it prepared: no swap
          // The World's first scene brings the project's autoloads, now that its preparation is done (Engine.createWorld).
          if (world._autoloadsPending) SceneManager.loadAutoloads(world);
          // Build the new scene first and swap only once it stands: a scene that fails half way (an unknown component
          // type, a missing prefab, an override aimed at nothing) leaves the loaded scenes as they were (ADR 0574). One
          // batch, so the new scene still wakes after the old ones are gone (their onDisable/onDestroy run first).
          const node = world._batch(() => {
            const old = options.additive ? null : world.sceneNodes;
            const made = (sceneNode = world._createNode(sceneNodeName(path), world.root.entity, { transform: false }));
            made.addBehavior(SceneInstance, { source: path });
            instantiateFile(world, file, made, path);
            // The new scene is the active one before the old ones go: what their onDisable/onDestroy create without a
            // parent lands in it, not under the World root, where it would persist (ADR 0630).
            world.setSceneNode(made.entity);
            if (partition) startPartition(world, made, path, partition);
            if (old) {
              for (const scene of old) world._destroyNode(scene.entity);
              world._flushDestroyed();
            }
            return made;
          });
          life.swapped(ticket); // a holding load enters held now
          resolve(node);
        } catch (err) {
          // A scene that fails to load leaves nothing of itself behind (its nodes are already taken back).
          if (sceneNode?.isValid) world._destroyNodeNow(sceneNode.entity);
          partition?.dispose(); // a runtime already started stops with its scene node
          life.settle(ticket, err);
          reject(err);
        }
      };
      world.atFrameEnd(op); // now, with this World current (after an await, another may be), or at the end of its frame
    });
    // Ready once the renderer's readiness phases end (ADR 0616), at once without a renderer.
    const ready = () => {
      if (life.alive) meter.complete();
      life.settle(ticket);
    };
    const readiness = life.readiness;
    if (!readiness) ready();
    else {
      loads.set(ticket, { meter, deadlineAt });
      readiness(ticket).then(ready, (err: unknown) => life.settle(ticket, err));
    }
    return node;
  }

  /**
   * Resolves when the current World has no load in flight and the latest reached readiness (ADR 0616): at once if
   * nothing is loading; rejects if that load failed, if the newest replacing load failed (a later additive load doesn't
   * hide it, ADR 0619), or if the World is unloaded first.
   */
  static whenReady(): Promise<void> {
    return World.require()._lifecycle.whenReady();
  }

  /**
   * Warm up prefabs and materials ahead of time (ADR 0080): their textures and models load, and the
   * renderer draws each once, hidden, so the shader pipelines they need exist before they're spawned.
   * For content chosen at runtime (a boss before its arena opens); scene loads already warm what their
   * scene, its `settings.preload` list and the project's scripts name.
   *
   * ```ts
   * await SceneManager.preload(["prefabs/boss.prefab.json"]);
   * ```
   */
  static async preload(paths: string[]): Promise<void> {
    const world = World.require();
    if (!world.render) return; // headless: nothing to draw, so nothing to warm
    const warm = warmSet(null, paths);
    await prepareAssets(world, warm.prefabs, warm);
  }

  /** Unload a scene node and everything in it (at the end of the frame). */
  static unload(scene: GameObject): void {
    if (!scene.isSceneNode) throw new Error(`${scene.name} is not a scene node.`);
    scene.world._destroyNode(scene.entity);
  }

  /** @internal Instance autoload files under the World root; they persist across loads. */
  static loadAutoloads(world: World): void {
    world._autoloadsPending = false;
    for (const path of world.settings.autoload) {
      instantiateFile(world, loadSceneFile(path), world.root, path);
    }
  }
}

/**
 * Load what the scene files at `files` need before they're instantiated: images, models, material
 * textures; then warm up `warm`'s meshes (ADR 0080) once textures are in, since a
 * texture that hasn't loaded gives a material a different shader variant.
 *
 * For a scene load, `phases` runs them as ADR 0616's assets phase (models and textures, one unit each) and shaders
 * phase (the warm-up's units), each with its deadlines: a phase that stops progressing for 5 s is left to finish
 * unwatched, and the load goes on.
 */
async function prepareAssets(world: World, files: readonly string[], warm: WarmSet, phases?: PhaseRunOptions): Promise<number> {
  // A slice reference (`images/sheet.png#walk_0`, ADR 0040) preloads its image; a mesh
  // reference (`models/a.fbx#Body`, ADR 0044) its model; a material (ADR 0043) its textures.
  const all = new Set<string>();
  for (const f of files) for (const r of collectAssetRefs(f)) all.add(splitSpriteRef(r).path);
  // As `collectAssetRefs` gives them: without `asset:`.
  for (const m of [...warm.meshes, ...(warm.skinned ?? [])]) {
    if (m.mesh) all.add(splitSpriteRef(normalizeAssetPath(m.mesh)).path);
    if (m.material) all.add(splitSpriteRef(normalizeAssetPath(m.material)).path);
    for (const slot of m.materials ?? []) if (slot) all.add(splitSpriteRef(normalizeAssetPath(slot)).path);
  }
  const refs = [...all];
  // A model's import settings can name material assets for its materials (ADR 0089): their textures too.
  for (const m of refs.filter((p) => isModelPath(p) && Assets.has(p))) {
    try {
      for (const material of Object.values(Assets.importSettings(m).materials)) refs.push(splitSpriteRef(normalizeAssetPath(material)).path);
    } catch {
      // reported when the model loads
    }
  }
  for (const m of refs.filter(isMaterialPath)) {
    try {
      const raw = Assets.has(m) ? Assets.json<Record<string, unknown>>(m) : null;
      for (const key of ["texture", "normalMap", ...MATERIAL_MAPS.map((m) => m.key)]) if (typeof raw?.[key] === "string" && raw[key]) refs.push(splitSpriteRef(raw[key] as string).path);
    } catch {
      // reported when the material is drawn
    }
  }
  const images = [...new Set(refs.filter((p) => IMAGE.test(p)))];
  const models = [...new Set(refs.filter((p) => isModelPath(p) && Assets.has(p)))];
  const render = world.render;
  const textures = render ? images : []; // headless Worlds load no textures
  const loadingModels = new Set(models);
  let texturesDone = 0;
  let changed = () => {};
  const work = Promise.all([
    ...models.map((m) =>
      loadModel(m, world)
        .catch((err) => console.error(`[myco] failed to load the model "${m}":`, err))
        .finally(() => {
          loadingModels.delete(m);
          changed();
        }),
    ),
    render && textures.length
      ? render.preloadTextures(textures, (p) => {
          texturesDone = Math.round(p * textures.length);
          changed();
        })
      : null,
  ]);
  if (!phases) await work;
  else {
    const waitingOn = () => {
      const names = [...loadingModels].slice(0, 3).map((m) => `"${m}"`);
      if (loadingModels.size > 3) names.push(`${loadingModels.size - 3} more model(s)`);
      if (texturesDone < textures.length) names.push(`${textures.length - texturesDone} texture(s)`);
      return names.join(", ");
    };
    const state = () => ({ done: models.length - loadingModels.size + texturesDone, total: models.length + textures.length, waitingOn: waitingOn() });
    // The assets phase waits for every asset, as loads always did: no stall or overall deadline cuts it.
    await phaseOf("assets", work, state, { ...phases, deadlineAt: Infinity, stall: false }, (tick) => (changed = tick));
  }
  // From here the load is ready within LOAD_DEADLINE_MS, or while its shaders, lighting or frame phase still gets work
  // done, within LOAD_LIMIT_MS (ADR 0819).
  const deadlineAt = Date.now() + LOAD_DEADLINE_MS;
  if (phases) phases = { ...phases, deadlineAt };
  if (!render || warmSetEmpty(warm)) return deadlineAt;
  let done = 0, total = 0;
  let warmed = () => {};
  const warming = render.warmUp(warm, (d, t) => {
    done = d;
    total = t;
    warmed();
  });
  if (!phases) await warming;
  else await phaseOf("shaders", warming, () => ({ done, total, waitingOn: `${Math.max(1, total - done)} warm-up draw(s) and pipeline compile(s)` }), phases, (tick) => (warmed = tick));
  return deadlineAt;
}

/**
 * The Component type ids in a scene file and the prefabs it instances, for deciding which World services
 * it needs (ADR 0135): the resolved scene view, so every override kind counts (added Components and
 * added nodes alike).
 */
function sceneComponentTypes(path: string): Set<string> {
  return new Set(resolvedComponents(path).map((c) => c.type));
}
