/**
 * The particle scalability decision (ADR 0671): pure and renderer-neutral. Each frame the caller hands over its
 * candidates (an instance's key, its effect type's key and the level the tier reads, its distance to the active camera,
 * whether its bounds are in any view, whether it is doing anything) and gets each one's verdict: `run` with a spawn
 * scale, or `culled` with the reason and the type's reaction. Rules, in order:
 * - **distance**: further than the level's `maxDistance` (0: none) from the camera;
 * - **offscreen**: out of every view for `cullOffscreenAfter` seconds or more (0: never; unknown bounds: never);
 * - **instances**: over the type's `maxInstances` (0: none), the least significant of its instances (by distance,
 *   closer first; equals keep the order they were first seen) are culled. One culled this way returns only after it
 *   has ranked inside the cap for `RETURN_HOLD` seconds, so two equal ships don't flicker. Instances culled by
 *   distance or off-screen, and idle ones, take no place under the cap.
 * Instances `bypass`ing (the editor's previewed systems) always run and rank first. Spawn-time admission (one-shot
 * bursts) is `admit`. Babylon never appears here.
 */
import type { CullReaction, EffectTypeLevel } from "../../scene/effectType";

/** Seconds an instance culled for the cap must rank inside it before it plays again. */
export const RETURN_HOLD = 0.5;

/** Why an instance is culled. */
export type CullReason = "distance" | "offscreen" | "instances";

export interface ScalabilityCandidate<K = unknown> {
  /** The instance (compared by identity; kept across frames). */
  key: K;
  /** Its effect type (instances of one type share the cap), e.g. the type's reference. */
  type: string;
  /** The type's level for the tier's particle quality. */
  level: Readonly<EffectTypeLevel>;
  /** Metres from the active camera (to its bounds' centre, or its node). */
  distance: number;
  /** Whether its bounds are in any view; null when it has no known bounds (never culled off-screen). */
  inView: boolean | null;
  /** Doing anything (playing, paused by a script, or with particles alive): idle instances take no place under the cap. */
  active: boolean;
  /** Always run (the editor's previewed systems). */
  bypass?: boolean;
}

export type ScalabilityVerdict = { run: true; spawnScale: number } | { run: false; reason: CullReason; reaction: CullReaction };

/** Instances culled in the last `update`, by reason. */
export interface CulledCounts {
  distance: number;
  offscreen: number;
  instances: number;
}

interface Track {
  /** Seconds continuously out of every view. */
  offscreen: number;
  /** Culled for the cap last frame. */
  capped: boolean;
  /** Seconds a capped instance has ranked inside the cap. */
  inside: number;
  /** First-seen order (ties in significance keep it). */
  order: number;
}

export class ParticleScalability<K = unknown> {
  private readonly tracks = new Map<K, Track>();
  private nextOrder = 0;
  private counts: CulledCounts = { distance: 0, offscreen: 0, instances: 0 };

  /** The verdicts for this frame's candidates (in their order), advancing off-screen and return timers by `dt` seconds. Instances not given are forgotten. */
  update(candidates: readonly ScalabilityCandidate<K>[], dt: number): ScalabilityVerdict[] {
    const counts: CulledCounts = { distance: 0, offscreen: 0, instances: 0 };
    const seen = new Set<K>();
    const verdicts: ScalabilityVerdict[] = new Array(candidates.length);
    const byType = new Map<string, number[]>();
    candidates.forEach((c, i) => {
      seen.add(c.key);
      let t = this.tracks.get(c.key);
      if (!t) this.tracks.set(c.key, (t = { offscreen: 0, capped: false, inside: 0, order: this.nextOrder++ }));
      t.offscreen = c.inView === false ? t.offscreen + Math.max(0, dt) : 0;
      const run: ScalabilityVerdict = { run: true, spawnScale: c.level.spawnScale };
      if (c.bypass) {
        verdicts[i] = run;
        t.capped = false;
        t.inside = 0;
      } else if (c.level.maxDistance > 0 && c.distance > c.level.maxDistance) {
        verdicts[i] = { run: false, reason: "distance", reaction: c.level.cullReaction };
      } else if (c.level.cullOffscreenAfter > 0 && c.inView === false && t.offscreen >= c.level.cullOffscreenAfter) {
        verdicts[i] = { run: false, reason: "offscreen", reaction: c.level.cullReaction };
      } else {
        verdicts[i] = run;
      }
      // Ranked for the cap: every running active instance of a capped type, previewed ones included (they rank first).
      if (verdicts[i]!.run && c.active && c.level.maxInstances > 0) {
        let list = byType.get(c.type);
        if (!list) byType.set(c.type, (list = []));
        list.push(i);
      } else if (!c.bypass) {
        // Culled for another reason, idle or uncapped: it no longer waits to come back under the cap.
        t.capped = false;
        t.inside = 0;
      }
    });

    for (const list of byType.values()) {
      const track = (i: number) => this.tracks.get(candidates[i]!.key)!;
      list.sort((a, b) => {
        const ca = candidates[a]!, cb = candidates[b]!;
        if (!!ca.bypass !== !!cb.bypass) return ca.bypass ? -1 : 1;
        return ca.distance - cb.distance || track(a).order - track(b).order;
      });
      list.forEach((i, rank) => {
        const c = candidates[i]!;
        const t = track(i);
        if (c.bypass) return;
        const cap = c.level.maxInstances;
        if (rank >= cap) {
          t.capped = true;
          t.inside = 0;
        } else if (t.capped) {
          t.inside += Math.max(0, dt);
          if (t.inside >= RETURN_HOLD) {
            t.capped = false;
            t.inside = 0;
          }
        }
        if (t.capped) verdicts[i] = { run: false, reason: "instances", reaction: c.level.cullReaction };
      });
    }

    for (const v of verdicts) if (!v.run) counts[v.reason]++;
    for (const key of [...this.tracks.keys()]) if (!seen.has(key)) this.tracks.delete(key);
    this.counts = counts;
    return verdicts;
  }

  /** Instances culled in the last `update`, by reason. */
  culled(): CulledCounts {
    return { ...this.counts };
  }
}

/**
 * Spawn-time admission for a one-shot instance (a water burst): culled when further than the level's `maxDistance`, or
 * when `playing` instances of its type already fill `maxInstances`; else it runs with the level's spawn scale.
 */
export function admit(level: Readonly<EffectTypeLevel>, distance: number, playing: number): ScalabilityVerdict {
  if (level.maxDistance > 0 && distance > level.maxDistance) return { run: false, reason: "distance", reaction: level.cullReaction };
  if (level.maxInstances > 0 && playing >= level.maxInstances) return { run: false, reason: "instances", reaction: level.cullReaction };
  return { run: true, spawnScale: level.spawnScale };
}
