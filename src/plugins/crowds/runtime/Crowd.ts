/**
 * The Crowd Component (ADR 0786 §4.1, §4.7, §4.8): populates the lanes of a `*.crowdlanes.json` near the World's
 * streaming sources with agents of a `*.crowdset.json`, simulated as typed-array rows (never entities) and drawn by the
 * renderer from the rows the crowd writes each frame. Agents near a source are promoted into a pool of `heroPrefab`
 * instances made when the crowd starts.
 *
 * Put it on a node in a scene or a prefab. The crowd starts once both assets are loaded (`running`); until then the
 * queries find nothing. Ambient crowds are client-local: each client simulates its own from the same seed.
 */
import { Component } from "../../../engine/core/Component";
import { AssetRef, component, field } from "../../../engine/core/registry";
import type { CrowdApi, CrowdRaycastHit, CrowdReaction, CrowdStats, CrowdVector } from "./api";

@component("engine.Crowd")
export class Crowd extends Component {
  @field(AssetRef, { kind: "crowdset", animatable: false, description: "The crowd set (*.crowdset.json): archetypes, their variants, clips and tier distances." })
  set = "";
  @field(AssetRef, { kind: "crowdlanes", animatable: false, description: "The lanes agents walk (*.crowdlanes.json)." })
  lanes = "";
  @field(Number, { integer: true, animatable: false, description: "The most agents at once. Memory is reserved for all of them when the crowd starts." })
  capacity = 5000;
  @field(Number, { integer: true, animatable: false, description: "Seeds spawning and choices at lane nodes: the same seed and lanes give the same crowd." })
  seed = 1;
  @field(Number, { description: "Multiplies the lanes' agents per metre (and the quality tier's crowd density)." })
  density = 1;
  @field(Number, { animatable: false, description: "Metres from a streaming source within which agents live (the partition's activate range)." })
  range = 256;
  @field(AssetRef, { kind: "prefab", animatable: false, description: "The character agents near the camera are promoted into (an Animator, a CharacterController). None: no promotion." })
  heroPrefab = "";

  /** @internal The running crowd, set by the crowds service once its assets have loaded (null before). */
  _api: CrowdApi | null = null;

  /** Whether the crowd is running (its assets loaded). */
  get running(): boolean {
    return this._api !== null;
  }

  /** Live agents, promoted ones included. */
  get count(): number {
    return this._api?.count ?? 0;
  }

  /** Agents by tier, simulation time and the hero pool's counters, updated each frame; null until running. */
  get stats(): Readonly<CrowdStats> | null {
    return this._api?.stats ?? null;
  }

  /** The ids of agents whose capsule is within `radius` of `center`, into `out` (at most `out.length`); returns how many. */
  overlap(center: CrowdVector, radius: number, out: number[]): number {
    return this._api?.overlap(center, radius, out) ?? 0;
  }

  /** The nearest agent along a ray within `maxDistance`, into `out` (or a record the crowd reuses); null when none. */
  raycast(origin: CrowdVector, direction: CrowdVector, maxDistance: number, out?: CrowdRaycastHit): CrowdRaycastHit | null {
    return this._api ? this._api.raycast(origin, direction, maxDistance, out) : null;
  }

  /** Promotes agent `id` into a hero until `demote` (gameplay touched it); false with no free hero. */
  promote(id: number): boolean {
    return this._api?.promote(id) ?? false;
  }

  /** Puts a promoted agent back into the crowd. */
  demote(id: number): boolean {
    return this._api?.demote(id) ?? false;
  }

  /** Agent `id`'s position into `out`; false once it has despawned. */
  agentPosition(id: number, out: CrowdVector): boolean {
    return this._api?.agentPosition(id, out) ?? false;
  }

  /** Agents within `radius` of `position` stop, or flee from it, for a few seconds; returns how many reacted. */
  react(position: CrowdVector, radius: number, kind: CrowdReaction): number {
    return this._api?.react(position, radius, kind) ?? 0;
  }
}
