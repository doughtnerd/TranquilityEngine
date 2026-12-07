import { Animator, GameBehavior, GameObject, NavAgent, Time, behavior, field } from "myco";

/**
 * A walker on the market square (station 6). The prefab holds what it is (the `NavAgent` that walks it on the baked
 * navmesh, the `Animator` whose graph blends idle and walk by speed and looks at the camera, the `AudioSpeaker`); this
 * only decides where to go next and tells the graph how fast it moves:
 *
 * - when it has arrived (or a path failed), it waits a few seconds, then heads for another of `stops`' children;
 * - every frame it sets the graph's `speed` parameter from the agent's velocity.
 */
@behavior("techdemo.Townsfolk")
export class Townsfolk extends GameBehavior {
  /** A node whose children are the places to stroll to. */
  @field(GameObject) stops: GameObject | null = null;
  /** Seconds to linger at a stop: a random time between these. */
  @field(Number) dwellMin = 2;
  @field(Number) dwellMax = 7;
  /** Seeds the walker's own choices, so walkers differ but a run repeats. */
  @field(Number) seed = 1;

  private state = 0;
  private dwell = 0;
  private last = -1;
  private agent: NavAgent | null = null;
  private animator: Animator | null = null;

  awake(): void {
    this.state = (this.seed * 2654435761) >>> 0 || 1;
    this.agent = this.node.getComponent(NavAgent);
    this.animator = this.node.getComponent(Animator);
    this.dwell = this.random() * this.dwellMin;
  }

  update(): void {
    const agent = this.agent;
    if (!agent) return;
    this.animator?.set("speed", agent.velocity.length);
    const state = agent.pathState;
    if (state === "following" || state === "partial") return;
    this.dwell -= Time.deltaTime;
    if (this.dwell > 0) return;
    const stops = this.stops?.children ?? [];
    if (stops.length === 0) return;
    let i = Math.floor(this.random() * stops.length);
    if (i === this.last) i = (i + 1) % stops.length;
    this.last = i;
    agent.setDestination(stops[i]!.transform!.worldPosition);
    this.dwell = this.dwellMin + this.random() * (this.dwellMax - this.dwellMin);
  }

  private random(): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state / 0x100000000;
  }
}
