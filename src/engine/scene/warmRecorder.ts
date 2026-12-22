/**
 * ADR 0616 §3: one World's recording of what its warm-up missed, kept while editor play mode's variant report runs.
 * The report hands each missed item over (`miss`) and calls `frame` after each frame; items go under the scene the
 * World last loaded. Each load is timed on its own and its phase times go under its own scene (an additive load's
 * under the additive scene); a load that failed or was cancelled leaves no times, since partial times would skew the
 * next load's weights. The editor takes the records when play stops
 * (`takeWarmRecords` in the editor API) and merges them into the scenes' warm files (`warmRecording.ts`).
 * `render.recordWarmUp: false` in project settings turns it off.
 */
import type { LoadPhase } from "../core/loadProgress";
import type { World } from "../core/World";
import { _observeWorldLifecycle, type LoadTicket } from "../core/worldLifecycle";
import { normalizeAssetPath } from "./assetPath";
import { SceneInstance } from "./SceneLoader";
import { warmMeshKey, type WarmMiss, type WarmPhases, type WarmRecord } from "./warmRecording";
import type { WarmMesh, WarmSkinnedMesh } from "./warmUp";

interface SceneItems {
  meshes: Map<string, WarmMesh>;
  skinned: Map<string, WarmSkinnedMesh>;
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

/** @internal One World's recording (ADR 0616 §3). */
export class WarmRecorder {
  private readonly scenes = new Map<string, SceneItems>();
  /** Each load being timed: its phase now, since when, and the phases it has finished. */
  private readonly timing = new Map<LoadTicket, { phase: LoadPhase; since: number; times: WarmPhases }>();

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
    } else if ("skinned" in item) {
      const key = warmMeshKey(item.skinned);
      if (!items.skinned.has(key)) items.skinned.set(key, { ...item.skinned });
    } else if ("effect" in item) items.effects.add(normalizeAssetPath(item.effect));
    else items.worldUI = true;
  }

  /**
   * After a frame, and when the World's loading flag changes: follow each load's phases (its `progress`). Times are as
   * fine as the calls. A load that ended ready closes its phase and its times become its scene's; one that failed or
   * was cancelled is dropped.
   */
  frame(now = performance.now()): void {
    const loads = this.world._lifecycle.loads;
    for (const [ticket, timed] of this.timing) {
      if (loads.includes(ticket)) continue;
      this.timing.delete(ticket);
      if (ticket.error) continue; // failed or cancelled: partial times say nothing about the scene's next load
      timed.times[timed.phase] = (timed.times[timed.phase] ?? 0) + Math.max(0, now - timed.since);
      this.itemsOf(normalizeAssetPath(ticket.path)).phases = roundPhases(timed.times);
    }
    for (const ticket of loads) {
      const phase = ticket.progress?.phase ?? "assets";
      const timed = this.timing.get(ticket);
      if (!timed) {
        this.timing.set(ticket, { phase, since: now, times: {} });
        continue;
      }
      if (phase === timed.phase) continue;
      timed.times[timed.phase] = (timed.times[timed.phase] ?? 0) + Math.max(0, now - timed.since);
      timed.phase = phase;
      timed.since = now;
    }
  }

  /** What was recorded, per scene, and forget it. */
  take(): SceneWarmRecord[] {
    const out: SceneWarmRecord[] = [];
    for (const [scene, items] of this.scenes) {
      out.push({ scene, record: { meshes: [...items.meshes.values()], effects: [...items.effects], worldUI: items.worldUI, ...(items.skinned.size ? { skinned: [...items.skinned.values()] } : {}), ...(items.phases ? { phases: items.phases } : {}) } });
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
    if (!items) this.scenes.set(scene, (items = { meshes: new Map(), skinned: new Map(), effects: new Set(), worldUI: false }));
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
 * @internal The scene `world` shows or is about to: its newest replacing load in flight (its content is what is being
 * made ready), else the scene it last loaded; null for a World built in code. A name that is the same in the next run.
 */
export function _sceneShown(world: World): string | null {
  const loads = world._lifecycle.loads;
  for (let i = loads.length - 1; i >= 0; i--) if (!loads[i]!.additive) return normalizeAssetPath(loads[i]!.path);
  const source = world.activeScene?.getBehavior(SceneInstance)?.source;
  return source ? normalizeAssetPath(source) : null;
}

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
