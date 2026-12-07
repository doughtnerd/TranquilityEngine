import { Animator, Audio, AudioListener, GameBehavior, GameObject, Time, behavior, field } from "myco";

/**
 * Calls out when the listener (the camera) comes near (station 6): says a dialogue event through `Audio.say`, which
 * picks a line by the `topic` argument and speaks it from this node on its speaker channel, with the subtitle the
 * built-in display shows in the player's language (ADR 0355, 0357). The node's `AudioSpeaker`, the line table and the
 * dialogue file hold the rest; this only chooses when, and asks the Animator for its talk gesture.
 */
@behavior("techdemo.Barker")
export class Barker extends GameBehavior {
  /** The dialogue event (`market.vendor`, `market.passerby`). */
  @field(String) event = "market.passerby";
  /** The event's `topic` argument; empty: none (the event has no arguments). */
  @field(String) topic = "";
  /** The listener must be this close, metres. */
  @field(Number) radius = 7;
  /** Seconds between calls at the least. */
  @field(Number) interval = 14;

  private quiet = 0;
  private listener: GameObject | null = null;

  start(): void {
    this.quiet = this.interval * 0.5;
  }

  update(): void {
    this.quiet -= Time.deltaTime;
    if (this.quiet > 0) return;
    this.listener ??= GameObject.findObjectOfType(AudioListener)?.node ?? null;
    const at = this.listener?.transform?.worldPosition;
    const me = this.transform.worldPosition;
    if (!at || Math.hypot(at.x - me.x, at.y - me.y, at.z - me.z) > this.radius) return;
    // After the sun sets behind the headland the vendors sell off the day's leftovers.
    const topic = this.topic && this.lateNow() ? "late" : this.topic;
    const line = Audio.say(this.event, { node: this.node, ...(topic ? { args: { topic } } : {}) });
    if (line.state !== "ended") this.node.getComponent(Animator)?.request("Talk");
    this.quiet = this.interval;
  }

  /** One call in three after the first minute is the end-of-day one. */
  private lateNow(): boolean {
    return Time.time > 60 && Math.random() < 0.33;
  }
}
