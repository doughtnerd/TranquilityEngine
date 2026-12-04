// The match's rules, on the server (ADR 0017, 0033): the clock and the result, the flag (its
// holder scores a point a second; a sunk holder drops it where it sank), power-ups growing at
// their spots and what they do, ghost ships' fog clouds, and the storm's lightning. Weather and
// wave height follow the replicated match state in every World (weather.ts).
import { GameObject, Replicated, Transform, defineSystem, FixedStepSimulationSystemGroup } from "myco";
import { Actors } from "./behaviors/Actors";
import {
  CLOUD_PREFAB,
  CLOUD_SECONDS,
  Cloud,
  FLAG_COOLDOWN,
  FLAG_REACH,
  Fx,
  FxKind,
  GHOST_SECONDS,
  LIGHTNING_DAMAGE,
  MATCH_SECONDS,
  PICKUP_PREFABS,
  PICKUP_REACH,
  PICKUP_RESPAWN,
  Phase,
  Pickup,
  PickupSpot,
  PowerUp,
  RESULTS_SECONDS,
  STORM_SECONDS,
  WIND_SECONDS,
  clouds,
  flag,
  flagHolder,
  game,
  lightningClock,
  pickLightningTarget,
  ranking,
  ships,
  type CloudView,
  type PickupView,
  type ShipInfo,
} from "./data";
import { damage, helmOf, resetShip } from "./systems";

/** A match's result: teams in finishing order, with their scores. */
export interface MatchResult {
  readonly winner: number;
  readonly order: readonly { team: number; bot: boolean; score: number; kills: number; sinks: number }[];
}

/**
 * What happens when a match ends. Without a lobby, the results show for `RESULTS_SECONDS` and a
 * new match starts; a lobby's match World replaces this to hand the result back (lobby.ts).
 */
let matchOver: ((result: MatchResult) => "restart" | "hold") | null = null;
export function onMatchOver(handler: ((result: MatchResult) => "restart" | "hold") | null): void {
  matchOver = handler;
}

/**
 * Whether a match World waiting for its first ship may start. Without a lobby, always; a lobby's match
 * World waits for its players' clients to be ready (lobby.ts, ADR 0616).
 */
let startGate: ((world: object) => boolean) | null = null;
export function setMatchStartGate(gate: ((world: object) => boolean) | null): void {
  startGate = gate;
}

/** How long a match lasts; the lobby's settings can change it. */
let matchLength = MATCH_SECONDS;
export function setMatchLength(seconds: number): void {
  matchLength = seconds;
}

/** Where the flag started, per World, so a new match puts it back. */
const flagHome = new WeakMap<object, { x: number; z: number }>();

function startMatch(world: object): void {
  const g = game();
  if (!g) return;
  g.phase = Phase.playing;
  g.timeLeft = matchLength;
  g.storm = 0;
  g.stormTeam = -1;
  g.winner = -1;
  g.results = 0;
  for (const s of ships()) {
    s.data.score = 0;
    s.data.kills = 0;
    s.data.sinks = 0;
    resetShip(s.node, s.data, world);
  }
  const f = flag();
  const home = flagHome.get(world);
  if (f && home) {
    f.data.carrier = -1;
    f.data.holder = null;
    f.data.cooldown = 0;
    f.node.transform!.position.set(home.x, 0, home.z);
  }
  for (const c of clouds()) GameObject.destroy(c.node);
}

/**
 * The clock: a match starts when the first ship is on the water (and, in a lobby, once its players' clients are
 * ready or have had 20 s, `setMatchStartGate`), ends when time runs out, and (without a lobby) restarts.
 */
defineSystem({
  name: "pirates.Match",
  group: FixedStepSimulationSystemGroup,
  worlds: ["server"],
  before: ["pirates.Sail"],
  onUpdate(_rows, state) {
    const g = game();
    if (!g) return;
    const f = flag();
    if (f && !flagHome.has(state.world)) flagHome.set(state.world, { x: f.node.transform!.position.x, z: f.node.transform!.position.z });
    if (g.phase === Phase.waiting) {
      if (ships().length > 0 && (startGate?.(state.world) ?? true)) startMatch(state.world);
      return;
    }
    if (g.phase === Phase.playing) {
      g.timeLeft = Math.max(0, g.timeLeft - state.dt);
      if (g.timeLeft > 0) return;
      const order = ranking(ships());
      g.phase = Phase.over;
      g.winner = order[0]?.data.team ?? -1;
      g.results = 0;
      g.storm = 0;
      const result: MatchResult = { winner: g.winner, order: order.map((s) => ({ team: s.data.team, bot: s.data.bot !== 0, score: Math.floor(s.data.score), kills: s.data.kills, sinks: s.data.sinks })) };
      holdResults.set(state.world, (matchOver?.(result) ?? "restart") === "hold");
      return;
    }
    g.results += state.dt;
    if (g.results >= RESULTS_SECONDS && !holdResults.get(state.world)) startMatch(state.world);
  },
});
const holdResults = new WeakMap<object, boolean>();

/** The flag: picked up by the nearest ship that sails over it, carried above its holder, dropped where the holder sinks. Its holder scores a point a second. */
defineSystem({
  name: "pirates.Flag",
  group: FixedStepSimulationSystemGroup,
  worlds: ["server"],
  after: ["pirates.Collide"],
  onUpdate(_rows, state) {
    const f = flag();
    const g = game();
    if (!f || !g) return;
    const all = ships();
    const p = f.node.transform!.position;
    f.data.cooldown = Math.max(0, f.data.cooldown - state.dt);
    if (f.data.carrier >= 0) {
      const holder = flagHolder(f);
      if (!holder || holder.data.sunk > 0 || g.phase === Phase.over) {
        if (holder) holder.data.flag = 0;
        f.data.carrier = -1;
        f.data.holder = null;
        f.data.cooldown = FLAG_COOLDOWN;
        p.y = 0;
        if (holder && holder.data.sunk > 0) Fx.send({ kind: FxKind.flag, x: p.x, y: 0, z: p.z });
        return;
      }
      const h = holder.node.transform!.position;
      p.set(h.x, 0, h.z);
      if (g.phase === Phase.playing) holder.data.score += state.dt;
      return;
    }
    if (f.data.cooldown > 0 || g.phase !== Phase.playing) return;
    let best: ShipInfo | null = null, bestD = FLAG_REACH;
    for (const s of all) {
      if (s.data.sunk > 0) continue;
      const q = s.node.transform!.position;
      const d = Math.hypot(q.x - p.x, q.z - p.z);
      if (d < bestD) {
        best = s;
        bestD = d;
      }
    }
    if (!best) return;
    f.data.carrier = best.data.team;
    f.data.holder = best.node;
    best.data.flag = 1;
    Fx.send({ kind: FxKind.flag, x: p.x, y: 1, z: p.z });
  },
});

/** Power-ups: each spot grows one (its kind, or any), a ship that sails through takes it, and the spot grows another later. */
defineSystem({
  name: "pirates.PickupSpots",
  group: FixedStepSimulationSystemGroup,
  worlds: ["server"],
  after: ["pirates.Flag"],
  query: [Transform, PickupSpot],
  onUpdate(rows, state) {
    const g = game();
    if (!g || g.phase !== Phase.playing) return;
    const pickups: { node: GameObject; data: PickupView }[] = [];
    for (const rep of GameObject.findObjectsOfType(Replicated)) {
      const data = rep.node.isValid ? (rep.node.getData(Pickup) as PickupView | null) : null;
      if (data) pickups.push({ node: rep.node, data });
    }
    let index = 0;
    for (const row of rows) {
      const spot = row.pickupSpot;
      spot.index = ++index;
      if (pickups.some((p) => p.data.spot === spot.index)) continue;
      spot.timer -= state.dt;
      if (spot.timer > 0) continue;
      const kind = spot.kind || 1 + Math.floor(Math.random() * 3);
      const w = row.transform.worldPosition;
      const node = GameObject.instantiate(PICKUP_PREFABS[kind], { parent: GameObject.findObjectOfType(Actors)?.node ?? null, position: [w.x, 0, w.z] });
      const data = node.getData(Pickup) as PickupView;
      data.kind = kind;
      data.spot = spot.index;
      spot.timer = PICKUP_RESPAWN;
    }
    const all = ships().filter((s) => s.data.sunk <= 0);
    for (const pickup of pickups) {
      const p = pickup.node.transform!.position;
      const taker = all.find((s) => Math.hypot(s.node.transform!.position.x - p.x, s.node.transform!.position.z - p.z) < PICKUP_REACH);
      if (!taker) continue;
      apply(taker, pickup.data.kind);
      Fx.send({ kind: FxKind.pickup, x: p.x, y: 0.5, z: p.z });
      GameObject.destroy(pickup.node);
    }
  },
});

function apply(ship: ShipInfo, kind: number): void {
  const g = game();
  if (kind === PowerUp.wind) ship.data.wind = WIND_SECONDS;
  else if (kind === PowerUp.ghost) {
    ship.data.ghost = GHOST_SECONDS;
    ship.data.cloud = 1;
  } else if (kind === PowerUp.storm && g) {
    g.storm = STORM_SECONDS;
    g.stormTeam = ship.data.team;
  }
}

/** Power-ups wear off; a ghost ship drops its fog cloud with F (a bot, when it fires); clouds fade. */
defineSystem({
  name: "pirates.PowerUps",
  group: FixedStepSimulationSystemGroup,
  worlds: ["server"],
  after: ["pirates.PickupSpots"],
  onUpdate(_rows, state) {
    for (const s of ships()) {
      s.data.wind = Math.max(0, s.data.wind - state.dt);
      s.data.ghost = Math.max(0, s.data.ghost - state.dt);
      if (s.data.ghost <= 0) s.data.cloud = 0;
      if (!s.data.cloud || s.data.sunk > 0) continue;
      const helm = helmOf(s.node, s.data);
      if (!helm?.drop) continue;
      s.data.cloud = 0;
      const p = s.node.transform!.position;
      const node = GameObject.instantiate(CLOUD_PREFAB, { parent: s.node.parent, position: [p.x, 0, p.z] });
      const cloud = node.getData(Cloud) as CloudView;
      cloud.team = s.data.team;
      cloud.life = CLOUD_SECONDS;
      Fx.send({ kind: FxKind.cloud, x: p.x, y: 0, z: p.z });
    }
    for (const c of clouds()) {
      c.data.life -= state.dt;
      if (c.data.life <= 0) GameObject.destroy(c.node);
    }
  },
});

/** Seconds to the next lightning strike, per World. */
const nextStrike = new WeakMap<object, number>();

/**
 * The storm wears off; while it lasts, lightning strikes a ship other than the one that called it
 * every few seconds, picking the leaders more often (`pickLightningTarget`).
 */
defineSystem({
  name: "pirates.Storm",
  group: FixedStepSimulationSystemGroup,
  worlds: ["server"],
  after: ["pirates.PowerUps"],
  onUpdate(_rows, state) {
    const g = game();
    const storming = !!g && g.storm > 0;
    const clock = lightningClock(nextStrike.get(state.world), storming, state.dt, Math.random());
    if (clock.left === undefined) nextStrike.delete(state.world);
    else nextStrike.set(state.world, clock.left);
    if (!g || !storming) return;
    g.storm = Math.max(0, g.storm - state.dt);
    if (!clock.strike) return;
    const target = pickLightningTarget(ships(), g.stormTeam, Math.random());
    if (target) {
      const p = target.node.transform!.position;
      damage(target, LIGHTNING_DAMAGE);
      Fx.send({ kind: FxKind.lightning, x: p.x, y: 0, z: p.z });
    }
  },
});
