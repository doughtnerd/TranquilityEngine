/**
 * World partition's components (ADR 0786 §1.2, §1.4, §1.7; flagged as new public surface, exported by T28 with the
 * `WorldPartition` facade): `Streaming` says how a node is streamed and on which content layers; `StreamingSource`
 * streams cells around its node. Both are plain data: the partition build reads `Streaming` (T12) and the service's
 * sources module reads `StreamingSource` each frame (`sources.ts`). Renderer-free.
 */
import { Component } from "../../core/Component";
import { component, field } from "../../core/registry";
import { DEFAULT_SOURCE, type SourcePriority, type StreamingMode } from "./types";

/** The `Streaming.mode` choices. */
export const STREAMING_MODES: readonly StreamingMode[] = ["auto", "static", "actor", "always"];

/**
 * How the partition build treats this node and its children (§1.2): `auto` lets the classifier decide (static when it
 * only draws and collides and nothing references it), `static` and `actor` force a kind, `always` keeps it loaded with
 * the scene (the persistent part).
 */
@component("engine.Streaming")
export class Streaming extends Component {
  @field(String, { choices: STREAMING_MODES, description: "How the partition build streams this node: auto (the classifier decides), static rows, an actor, or always loaded." })
  mode: StreamingMode = "auto";
  /** Content layers this node is on (§1.1); empty: the default layer, always active. */
  @field([String], { description: "Content layers this node is on (scripts turn layers on and off); empty: the default layer, always active." })
  layers: string[] = [];
  /**
   * On a prefab instance's root that streams as an actor: when its cell deactivates the instance is parked rather than
   * destroyed, and a cell that needs an instance with the same prefab and overrides takes it back (wave 4, T35,
   * `recycle.ts`). Its declared fields, its nodes' poses and active flags reset to what they were when it was made;
   * `onDisable` and `onEnable` run, `awake` and `start` don't again.
   */
  @field(Boolean, { description: "Recycle this prefab instance: park it when its cell deactivates and reuse it for the next cell that needs the same prefab, instead of destroying and instantiating (fields reset; onEnable runs again, start doesn't)." })
  recycle = false;
}

/** The `StreamingSource.priority` choices. */
export const SOURCE_PRIORITIES: readonly SourcePriority[] = ["normal", "high"];

/**
 * Streams the partition's cells around this node (§1.4). A World with a partition and no source streams around its
 * main camera.
 */
@component("engine.StreamingSource")
export class StreamingSource extends Component {
  /** Multiplies the partition's load and activate ranges. */
  @field(Number, { description: "Multiplies the partition's load and activate ranges around this source." })
  rangeScale: number = DEFAULT_SOURCE.rangeScale;
  /** `high` sources (a teleport target, a cutscene's next shot) load before `normal` ones. */
  @field(String, { choices: SOURCE_PRIORITIES, description: "High sources (a teleport target, a cutscene's next shot) load before normal ones." })
  priority: SourcePriority = DEFAULT_SOURCE.priority;
  /** Seconds of the node's velocity to look ahead: a car at 30 m/s with 1.5 loads 45 m further ahead. */
  @field(Number, { description: "Seconds of the node's velocity to look ahead when choosing cells (a car at 30 m/s with 1.5 loads 45 m further ahead)." })
  predict: number = DEFAULT_SOURCE.predict;
}
