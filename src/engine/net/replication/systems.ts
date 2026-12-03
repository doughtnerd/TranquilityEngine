/**
 * Replication's built-in systems (ADR 0033, T11). They're in every World's catalog and do nothing
 * in Worlds that aren't network servers or clients. Order within a frame:
 *
 * - `engine.ReplicationReceive` (update, after `engine.NetReceive`, before the update scripts):
 *   a client reads the snapshots that arrived this frame (in either receive pass), spawns,
 *   matches and despawns ghosts, and queues its ack.
 * - `engine.ReplicationInterpolate` (update, right after): a client sets every ghost to its
 *   interpolated values, so update and lateUpdate scripts, systems, transform propagation and
 *   rendering all see this frame's poses.
 * - `engine.ReplicationSend` (lateUpdate, after the lateUpdate scripts, before `engine.NetSend`):
 *   a server reads acks and sends one snapshot per connection with the state the tick's game
 *   simulation (fixedUpdate, update and lateUpdate scripts and systems before it) left. Then
 *   `engine.NetSend` sends it, and the client's ack, at the end of the same frame.
 *
 * Held and activating client Worlds (ADR 0615) don't step: after the session's idle pump, their idle
 * frame reads what arrived, applies ghosts' newest state at once (spawns and despawns included), and
 * sends the ack. Paused Worlds read nothing: the session keeps it until they play.
 */
import { defineBuiltinSystem, PresentationSystemGroup, SimulationSystemGroup } from "../../core/systems";
import { _afterIdlePump } from "../idlePump";
import { clientReplication } from "./client";
import { serverReplication } from "./server";
// Prediction (T13) works on ghosts, so it comes with replication: engine.PredictionTick and engine.PredictionSmooth.
import "../prediction";

defineBuiltinSystem({
  name: "engine.ReplicationReceive",
  group: SimulationSystemGroup,
  after: ["engine.NetReceive"],
  before: ["engine.UpdateScripts"],
  onUpdate: ({ world }) => clientReplication(world)?.receive(),
});
defineBuiltinSystem({
  name: "engine.ReplicationInterpolate",
  group: SimulationSystemGroup,
  after: ["engine.ReplicationReceive"],
  before: ["engine.UpdateScripts"],
  onUpdate: ({ world }) => clientReplication(world)?.interpolate(),
});
defineBuiltinSystem({
  name: "engine.ReplicationSend",
  group: PresentationSystemGroup,
  after: ["engine.LateUpdateScripts"],
  before: ["engine.NetSend"],
  onUpdate: ({ world }) => serverReplication(world)?.run(),
});

// After the session's idle pump each frame, so it reads what the pump just received.
_afterIdlePump((world) => {
  const state = world._lifecycle.state;
  if (state !== "held" && state !== "activating") return;
  const replication = clientReplication(world);
  if (!replication) return;
  replication.receive();
  replication.applyNewest();
  replication.session.flush(); // the ack, this frame
});
