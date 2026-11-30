/**
 * ADR 0589 §3: one World's recording of what its warm-up missed, kept while editor play mode's variant report runs.
 * The report hands each missed item over (`miss`) and calls `frame` after each frame; items go under the scene the
 * World last loaded, with that load's phase times. The editor takes the records when play stops
 * (`takeWarmRecords` in the editor API) and merges them into the scenes' warm files (`warmRecording.ts`).
 * `render.recordWarmUp: false` in project settings turns it off.
 */
import type { LoadPhase } from "../core/loadProgress";
import type { World } from "../core/World";
import { _observeWorldLifecycle } from "../core/worldLifecycle";
import { normalizeAssetPath } from "./assetPath";
import { SceneInstance } from "./SceneLoader";
import { warmMeshKey, type WarmMiss, type WarmPhases, type WarmRecord } from "./warmRecording";
import type { WarmMesh } from "./warmUp";

interface SceneItems {
  meshes: Map<string, WarmMesh>;
  effects: Set<string>;
  worldUI: boolean;
  phases?: WarmPhases;
}

/** A scene's record, as the editor takes it. */
export interface SceneWarmRecord {
  /** The scene's project path. */
  readonly scene: string;
  readonly record: WarmRecord;
}

/** @internal One World's recording (ADR 0589 §3). */
export class WarmRecorder {
  private readonly scenes = new Map<string, SceneItems>();
  /** The load being timed: its phase now, since when, and the phases it has finished. */
  private load: { phase: LoadPhase; since: number; times: WarmPhases } | null = null;

  constructor(private readonly world: World) {}

  /** A missed item, recorded under the scene the World last loaded (nothing without one). */
  miss(item: WarmMiss): void {
    const scene = this.scene();
    if (!scene) return;
    const items = this.itemsOf(scene);
    if ("mesh" in item) {
      const key = warmMeshKey(item.mesh);
      const had = items.meshes.get(key);
      if (!had || (item.mesh.blended && !had.blended)) items.meshes.set(key, { ...item.mesh });
    } else if ("effect" in item) items.effects.add(normalizeAssetPath(item.effect));
    else items.worldUI = true;
  }

  /**
   * After a frame, and when the World's loading flag changes: follow the load's phases (`loadProgress`). Times are as
   * fine as the calls; a load that ends closes its phase and its times become the scene's.
   */
  frame(now = performance.now()): void {
    const life = this.world._lifecycle;
    if (!life.loading) {
      if (!this.load) return;
      const { phase, since, times } = this.load;
      times[phase] = (times[phase] ?? 0) + Math.max(0, now - since);
      this.load = null;
      const scene = this.scene();
      if (scene) this.itemsOf(scene).phases = roundPhases(times);
      return;
    }
    const phase = life.loadProgress?.phase ?? "assets";
    if (!this.load) {
      this.load = { phase, since: now, times: {} };
      return;
    }
    if (phase === this.load.phase) return;
    this.load.times[this.load.phase] = (this.load.times[this.load.phase] ?? 0) + Math.max(0, now - this.load.since);
    this.load.phase = phase;
    this.load.since = now;
  }

  /** What was recorded, per scene, and forget it. */
  take(): SceneWarmRecord[] {
    const out: SceneWarmRecord[] = [];
    for (const [scene, items] of this.scenes) {
      out.push({ scene, record: { meshes: [...items.meshes.values()], effects: [...items.effects], worldUI: items.worldUI, ...(items.phases ? { phases: items.phases } : {}) } });
    }
    this.scenes.clear();
    return out;
  }

  /** The scene the World last loaded (its newest scene node's file), or null. */
  private scene(): string | null {
    const source = this.world.activeScene?.getBehavior(SceneInstance)?.source;
    return source ? normalizeAssetPath(source) : null;
  }

  private itemsOf(scene: string): SceneItems {
    let items = this.scenes.get(scene);
    if (!items) this.scenes.set(scene, (items = { meshes: new Map(), effects: new Set(), worldUI: false }));
    return items;
  }
}

function roundPhases(times: WarmPhases): WarmPhases {
  const out: WarmPhases = {};
  for (const [phase, ms] of Object.entries(times) as [LoadPhase, number][]) out[phase] = Math.round(ms);
  return out;
}

const recorders = new WeakMap<World, WarmRecorder>();
let observing = false;

/**
 * @internal The World's recorder, made on first use; null when the project's `render.recordWarmUp` is false.
 * The first one starts following Worlds' loading flags, so a load's start and end are timed between frames too.
 */
export function _warmRecorder(world: World): WarmRecorder | null {
  if (world.settings.render.recordWarmUp === false) return null;
  let recorder = recorders.get(world);
  if (!recorder) {
    recorders.set(world, (recorder = new WarmRecorder(world)));
    if (!observing) {
      observing = true;
      _observeWorldLifecycle<World>({ onChange: (w) => recorders.get(w)?.frame() });
    }
  }
  return recorder;
}

/** @internal What the World's recorder holds, per scene, taken (nothing when it has none). */
export function _takeWarmRecords(world: World): SceneWarmRecord[] {
  return recorders.get(world)?.take() ?? [];
}
