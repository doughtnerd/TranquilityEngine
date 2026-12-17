/**
 * The `Crowd` component's hero pool (ADR 0786 §4.4): `HeroPort` over prefab instances. Every hero is an instance of
 * the crowd's `heroPrefab`, made under the crowd's node when the crowd starts (never later) and kept inactive while
 * free. Taking a hero places it at the agent's position and heading, activates it and plays the agent's clip on its
 * `Animator` (looping, at the agent's phase and rate); its own behaviours (a `CharacterController`, a walker script)
 * move it from there. Each frame its world pose is read back. Releasing deactivates it. A prefab without an `Animator`
 * is only placed. Internal to the crowds plugin.
 */
import { GameObject } from "../../../engine/core/GameObject";
import { Quaternion } from "../../../engine/core/math";
import { Animator } from "../../animation/runtime/public";
import type { Crowd } from "./Crowd";
import type { HeroPort, HeroPose } from "./heroes";

/** Per archetype: its clips' names (the model's, as the agent rows index them) and in-place speeds. */
export interface HeroClips {
  readonly names: readonly string[];
  readonly speeds: Float32Array;
}

export class PrefabHeroPort implements HeroPort {
  private readonly nodes: (GameObject | null)[] = [];
  private readonly turn = new Quaternion();

  constructor(
    private readonly crowd: Crowd,
    private readonly prefab: string,
    private readonly clips: readonly HeroClips[],
  ) {}

  create(hero: number): void {
    const node = this.crowd.instantiate(this.prefab, { parent: this.crowd.node });
    node.setActive(false);
    this.nodes[hero] = node;
  }

  take(hero: number, pose: HeroPose): void {
    const node = this.nodes[hero];
    if (!node?.isValid) return;
    const t = node.transform;
    if (t) {
      t.worldPosition = [pose.x[hero]!, pose.y[hero]!, pose.z[hero]!];
      const h = pose.heading[hero]! / 2;
      t.worldRotation = this.turn.set(0, Math.sin(h), 0, Math.cos(h));
    }
    node.setActive(true);
    const animator = node.getComponent(Animator);
    const clips = this.clips[pose.archetype[hero]!];
    const clip = clips?.names[pose.clipA[hero]!];
    if (animator && clips && clip) {
      const clipSpeed = clips.speeds[pose.clipA[hero]!]!;
      const speed = clipSpeed > 0 ? pose.speed[hero]! / clipSpeed : 1;
      void animator.play(clip, { loop: true, normalizedTime: pose.phaseA[hero]!, speed: speed > 0 ? speed : 1 });
    }
  }

  sync(hero: number, pose: HeroPose): void {
    const node = this.nodes[hero];
    if (!node?.isValid || !node.transform) return;
    const w = node.world, e = node.entity;
    const m = w.worldMatrix64(e), o = e * 16;
    pose.x[hero] = m[o + 12]!;
    pose.y[hero] = m[o + 13]!;
    pose.z[hero] = m[o + 14]!;
    // The node's +Z axis in the ground plane: the yaw the rows use (0 facing +Z).
    pose.heading[hero] = Math.atan2(m[o + 8]!, m[o + 10]!);
  }

  release(hero: number): void {
    const node = this.nodes[hero];
    if (node?.isValid) node.setActive(false);
  }

  /** The crowd stopped: its heroes go with it. */
  dispose(): void {
    for (const node of this.nodes) if (node?.isValid) GameObject.destroy(node);
    this.nodes.length = 0;
  }
}
