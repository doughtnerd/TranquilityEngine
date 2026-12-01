/**
 * What a session received and its readers haven't had yet (ADR 0033, 0518): registered-kind
 * messages queued per kind until drained (capped, oldest dropped), and RPC rows kept until both
 * fixedUpdate and update readers have seen them. The session routes into these; `drain` and
 * `RpcDef.read` read out of them.
 */
import type { GameObject } from "../core/GameObject";
import type { BitReader } from "./codec";
import type { NetPeer } from "./peer";
import type { Channel } from "./Transport";

/**
 * Undrained messages kept per kind per World. Past it the oldest unreliable one is dropped (it may be lost anyway, and a
 * newer one supersedes it); only a queue of nothing but reliable ones drops its oldest reliable one (ADR 0629).
 */
export const MAX_QUEUED = 1024;

/** A received message of a registered kind. */
export interface NetMessage {
  readonly peer: NetPeer;
  /** The connection node it came over. */
  readonly node: GameObject;
  /** The sender's tick when it queued the message (see the header in `session.ts`). */
  readonly tick: number;
  readonly channel: Channel;
  /** The body. */
  readonly data: Uint8Array;
  /** A reader over the body. */
  reader(): BitReader;
}

/** @internal Registered-kind messages per local kind id, in arrival order, until drained. */
export class MessageInbox {
  private readonly queues = new Map<number, NetMessage[]>();

  push(kind: number, message: NetMessage): void {
    let queue = this.queues.get(kind);
    if (!queue) this.queues.set(kind, (queue = []));
    if (queue.length >= MAX_QUEUED) {
      // A kind can travel both ways (a snapshot part too big for a datagram goes reliably): a flood of unreliable
      // ones mustn't push out a reliable one that came before it.
      const stale = queue.findIndex((m) => m.channel === "unreliable");
      queue.splice(stale >= 0 ? stale : 0, 1);
    }
    queue.push(message);
  }

  /**
   * ADR 0615: a message that arrived while its World doesn't step. Reliable ones are all kept, in
   * order and uncapped (spawns, despawns, game messages must not be lost); of unreliable ones only
   * the newest tick's (snapshot parts), so a World that plays again reads fresh state, not a backlog.
   */
  pushIdle(kind: number, message: NetMessage): void {
    let queue = this.queues.get(kind);
    if (!queue) this.queues.set(kind, (queue = []));
    if (message.channel === "unreliable") {
      let newest = -1;
      for (const m of queue) if (m.channel === "unreliable" && m.tick > newest) newest = m.tick;
      if (message.tick < newest) return;
      if (message.tick > newest && newest >= 0) {
        let kept = 0;
        for (const m of queue) if (m.channel !== "unreliable") queue[kept++] = m;
        queue.length = kept;
      }
    }
    queue.push(message);
  }

  /** Everything of `kind` since the last drain. */
  drain(kind: number): NetMessage[] {
    const queue = this.queues.get(kind);
    if (!queue || queue.length === 0) return [];
    this.queues.set(kind, []);
    return queue;
  }
}

/** The frame and fixed-step counters RPC rows are kept by (`world.time`). */
export interface FrameClock {
  readonly frameCount: number;
  readonly fixedStepCount: number;
}

/** A received RPC, kept until both fixedUpdate and update readers have had it. */
interface RpcRowEntry {
  readonly row: Readonly<Record<string, unknown>>;
  /** The frame it arrived in: update and lateUpdate readers see it then. */
  readonly frame: number;
  /** The fixed step fixedUpdate readers see it in: the one it arrived at, or the next. */
  readonly step: number;
}

/** @internal RPC rows by RPC id: fixedUpdate readers see each once per fixed step, update readers once per frame. */
export class RpcInbox {
  private readonly rows = new Map<string, RpcRowEntry[]>();

  constructor(private readonly clock: FrameClock) {}

  /** A row arrived; `fixed`: during a fixed step's receive (its readers see it this step, else the next). */
  push(id: string, row: Readonly<Record<string, unknown>>, fixed: boolean): void {
    const t = this.clock;
    let list = this.rows.get(id);
    if (!list) this.rows.set(id, (list = []));
    list.push({ row, frame: t.frameCount, step: fixed ? t.fixedStepCount : t.fixedStepCount + 1 });
  }

  /** Rows for the current reader: this fixed step's for fixedUpdate (`fixed`), this frame's otherwise. */
  read(id: string, fixed: boolean): Readonly<Record<string, unknown>>[] {
    const list = this.rows.get(id);
    if (!list || list.length === 0) return [];
    const t = this.clock;
    return fixed ? list.filter((r) => r.step === t.fixedStepCount).map((r) => r.row) : list.filter((r) => r.frame === t.frameCount).map((r) => r.row);
  }

  /** Forget rows both kinds of reader have had: from an earlier frame, and an earlier fixed step. */
  prune(): void {
    const t = this.clock;
    for (const [id, list] of this.rows) {
      if (list.length === 0) continue;
      this.rows.set(id, list.filter((r) => r.frame >= t.frameCount || r.step >= t.fixedStepCount));
    }
  }
}
