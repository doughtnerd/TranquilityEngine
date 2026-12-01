/**
 * A client's clock sync (ADR 0033 §7, T12, 0518): how a client World estimates its server's tick
 * from ping round trips and turns that into `time.network`'s `serverTick` (the prediction timeline,
 * RTT/2 plus the command slack ahead) and `interpolationTick` (behind by RTT/2 plus the
 * interpolation buffer). The session tells it what happened (hello sent, welcome or pong arrived,
 * a fixed step or frame) and where the World is on its own tick timeline; this module keeps the
 * smoothed RTT, the clock offset and the outstanding pings. `session.ts` explains the model.
 */
import type { NetworkTime } from "../core/networkTime";

/** A mutable `NetworkTime`, the object on `world.time.network`. */
export type MutableNetworkTime = { -readonly [K in keyof NetworkTime]: NetworkTime[K] };

/** How often a client pings its server, for RTT and the server-tick estimate. */
export const PING_INTERVAL_MS = 100;
/** The interpolation buffer when a link doesn't set `interpolationMs`. */
export const DEFAULT_INTERPOLATION_MS = 100;
/** T12: how many ticks ahead of the server inputs aim to arrive, when a link doesn't set `commandSlack`. */
export const DEFAULT_COMMAND_SLACK_TICKS = 2;

/** Smoothing for RTT and the clock offset (exponential moving averages). */
const RTT_SMOOTHING = 0.125;
const OFFSET_SMOOTHING = 0.1;
/** A clock-offset sample this many ticks off the estimate replaces it instead of nudging it. */
const OFFSET_SNAP_TICKS = 4;
/**
 * Round trips the clock offset trusts (ADR 0629): one at most `OFFSET_RTT_SLACK_TICKS` longer than the shortest of the
 * last `MIN_RTT_WINDOW`. A longer one was held up on one leg (a pong behind a TCP retransmission, a long local frame),
 * and the offset assumes the server answered halfway through, so it would be off by up to half the delay; it still
 * counts towards the RTT. A lasting rise in latency raises the window's minimum once the window has passed.
 */
const MIN_RTT_WINDOW = 16;
const OFFSET_RTT_SLACK_TICKS = 2;
/** Pings whose pongs haven't come back after this long are forgotten (lost). */
const PING_FORGET_MS = 10_000;

/** @internal A client session's clock sync with its server. */
export class ClientClock {
  /** The newest server tick received in any message. -1 before the first. */
  newestServerTick = -1;
  /** The server's tick right now, as estimated (fractional). */
  estimatedServerTick = 0;
  /** The interpolation buffer in ms. */
  interpolationMs = DEFAULT_INTERPOLATION_MS;
  /** T12: extra ticks `serverTick` runs ahead, so inputs arrive before their tick. */
  commandSlack = DEFAULT_COMMAND_SLACK_TICKS;

  private synced = false;
  /** ADR 0615: the next round trip's offset replaces the estimate instead of nudging it (`resync`). */
  private snapNext = false;
  /** Server tick position minus client tick position. */
  private offset = 0;
  private helloSentAt = 0;
  private nextPingAt = 0;
  private pingSequence = 0;
  private readonly pings = new Map<number, number>();
  /** The last `MIN_RTT_WINDOW` round trips, ms, oldest first. */
  private readonly recentRtts: number[] = [];

  /**
   * @param time  what the World's `time.network` shows; this clock writes its `rtt`, `serverTick`
   *   and interpolation fields.
   * @param tickMs  milliseconds per tick.
   */
  constructor(
    private readonly time: MutableNetworkTime,
    private readonly tickMs: number,
  ) {}

  /** A message from the server arrived, tagged with its tick. */
  heard(serverTick: number): void {
    this.newestServerTick = Math.max(this.newestServerTick, serverTick);
  }

  /** The hello went out: the welcome's round trip is measured from now. */
  helloSent(nowMs: number): void {
    this.helloSentAt = nowMs;
  }

  /** The server's welcome arrived: the first round trip. The first ping goes out at the end of this frame. */
  welcomed(nowMs: number, serverTick: number, serverPosition: number, localPosition: number): void {
    this.heard(serverTick);
    this.sample(nowMs - this.helloSentAt, serverPosition, localPosition);
    this.nextPingAt = nowMs;
  }

  /** Whether a ping is due. */
  pingDue(nowMs: number): boolean {
    return nowMs >= this.nextPingAt;
  }

  /** Start a ping now: its sequence number, and the RTT to report to the server. */
  ping(nowMs: number): { seq: number; rtt: number } {
    const seq = this.pingSequence++;
    this.pings.set(seq, nowMs);
    for (const [s, at] of this.pings) if (nowMs - at > PING_FORGET_MS) this.pings.delete(s);
    this.nextPingAt = nowMs + PING_INTERVAL_MS;
    return { seq, rtt: this.time.rtt };
  }

  /** A pong arrived. False for one this clock didn't send or already forgot. */
  ponged(nowMs: number, seq: number, serverPosition: number, localPosition: number): boolean {
    const sentAt = this.pings.get(seq);
    if (sentAt === undefined) return false;
    this.pings.delete(seq);
    this.sample(nowMs - sentAt, serverPosition, localPosition);
    return true;
  }

  /** ADR 0615: the World plays again after not stepping: ping at once, and take that sample's offset whole. */
  resync(nowMs: number): void {
    this.nextPingAt = nowMs;
    this.snapNext = true;
  }

  /**
   * Update `time.network` for the World at `position` on its own tick timeline (a fixed step's own
   * tick, or the frame's position). Neither `serverTick` nor `interpolationTick` goes backwards.
   */
  update(position: number): void {
    if (!this.synced) return;
    const time = this.time;
    this.estimatedServerTick = position + this.offset;
    const halfRtt = time.rtt / 2 / this.tickMs;
    // T12: plus the command slack, so inputs tagged with serverTick reach the server ahead of it.
    time.serverTick = Math.max(time.serverTick, Math.floor(this.estimatedServerTick + halfRtt + this.commandSlack));
    const interpolation = Math.max(0, this.estimatedServerTick - halfRtt - this.interpolationMs / this.tickMs);
    const whole = Math.floor(interpolation);
    if (whole > time.interpolationTick || (whole === time.interpolationTick && interpolation - whole > time.interpolationFraction)) {
      time.interpolationTick = whole;
      time.interpolationFraction = interpolation - whole;
    }
  }

  /**
   * Forget the server's timeline and the link's round trip. serverTick and interpolationTick never
   * go back while connected; across connections they must, or a client reconnecting to a restarted
   * server would tag inputs far ahead (the server drops them) and hold every ghost at its last state.
   * The RTT belonged to the old link, so it reads 0 until the new one measures it, like a new connection's.
   */
  reset(): void {
    this.synced = false;
    this.offset = 0;
    this.estimatedServerTick = 0;
    this.newestServerTick = -1;
    this.pings.clear();
    this.recentRtts.length = 0;
    const t = this.time;
    t.serverTick = t.interpolationTick = 0;
    t.interpolationFraction = 0;
    t.rtt = 0;
  }

  /** One round trip measured, and where the server was when it answered. */
  private sample(rtt: number, serverPosition: number, localPosition: number): void {
    this.time.rtt = this.synced ? this.time.rtt + (rtt - this.time.rtt) * RTT_SMOOTHING : rtt;
    const recent = this.recentRtts;
    const shortest = recent.length > 0 ? Math.min(...recent) : rtt;
    recent.push(rtt);
    if (recent.length > MIN_RTT_WINDOW) recent.shift();
    // ADR 0629: a held-up round trip would move the offset by half the hold-up (serverTick would jump, then stall,
    // since it never goes back; or the estimate would fall behind). A resync takes its sample whatever it is.
    if (this.synced && !this.snapNext && rtt > shortest + OFFSET_RTT_SLACK_TICKS * this.tickMs) return;
    // The server answered about RTT/2 ago, so it's that much further on now.
    const offset = serverPosition + rtt / 2 / this.tickMs - localPosition;
    if (!this.synced || this.snapNext || Math.abs(offset - this.offset) > OFFSET_SNAP_TICKS) this.offset = offset;
    else this.offset += (offset - this.offset) * OFFSET_SMOOTHING;
    this.synced = true;
    this.snapNext = false;
  }
}
