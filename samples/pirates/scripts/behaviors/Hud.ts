import { Audio, Camera, GameBehavior, GameObject, Replicated, Time, Transform, UICanvas, UIView, Vector3, behavior, defineSystem } from "myco";
import { chartMarkers, chartPoint, compass, edgeMarker, edgeStatus, flagChartedBy, flagSeenBy, type MapMarker, type SeaShip } from "../awareness";
import { Battery, CLOUD_RADIUS, Obstacle, Phase, Pickup, PowerUp, RELOAD, RESULTS_SECONDS, SHIP_HP, TEAM_COLORS, cloudSpots, flag, game, inCloudAmong, myShip, ranking, ships, type CloudSpot, type ObstacleView, type PickupView, type ShipInfo } from "../data";
import { batteryLabels, controlsHelp } from "../controls";
import { HARBOUR_SNAPSHOT, STORM_PARAMETER, UI_CLICK } from "../sounds";
import { arenaRadius } from "../systems";
import { createHudModel, type ChartMark, type HudFacts, type HudStores, type MarkerView, type ScreenFacts } from "../hudModel";
import { CHART } from "../hudFormat";

/** A ship's name on the scoreboard. */
export function captain(s: ShipInfo, names?: ReadonlyMap<number, string>): string {
  return names?.get(s.data.team) ?? (s.rep.isOwnedLocally ? "You" : s.data.bot ? `Bot ${s.data.team + 1}` : `Captain ${s.data.team + 1}`);
}

/** Names by team, from the lobby when there is one (lobby.ts sets it). */
let captainNames: (() => ReadonlyMap<number, string>) | null = null;
export function setCaptainNames(names: (() => ReadonlyMap<number, string>) | null): void {
  captainNames = names;
}

/** UI pixels the screen is designed for, upright (the HUD canvas scales with the canvas height). */
const UI_HEIGHT = 720;
/** Off-screen markers stay this far (UI pixels) inside the screen: clear of the clock above, and the power-ups, bars and help below. */
const MARKER_INSETS = { top: 72, right: 48, bottom: 196, left: 48 };
/** The leaderboard (top left) and the minimap (top right) in UI pixels, for markers to keep clear of: right or left edge, bottom. */
const BOARD = { right: 12 + 240, top: 12, rowHeight: 26, chrome: 8 * 2 + 16 };
const MINIMAP = { left: 12 + 176, bottom: 12 + 196 };
const PICKUP_COLORS: Record<number, string> = { [PowerUp.wind]: "#66b3ff", [PowerUp.ghost]: "#b48cff", [PowerUp.storm]: "#8c99b0" };



/**
 * The heads-up display. On the screen: the match clock (top middle); the leaderboard (top left:
 * rank, captain, score and the flag's holder, this captain's row highlighted); along the bottom
 * middle, power-ups in effect, then the port battery, the hull's health and the starboard battery,
 * then the controls; a line in the middle while sunk, and the results when the match ends. Over
 * it: a minimap (top right: the arena, its islands, fog clouds, power-ups, the flag and the ships
 * this captain's chart shows), a warning near and past the arena's edge, markers at the screen's
 * edge for the flag and (outside) the way back, a note while this ship hides in fog, and the
 * "Leave the match?" dialog (the `leave` action). It reads this client's ship and the replicated match.
 *
 * The screens are a Svelte component (ADR 0423), ui/Hud.svelte, mounted by the node's UIView: each
 * frame the script works out what it shows (texts, the leaderboard, the results, the minimap's dots,
 * bars, colours and marker positions) and sets the parts that changed in its view model (`hudModel.ts`,
 * one Svelte store per part), which the component gets once as its `model` prop; the dialog's
 * buttons call back through the `on` prop.
 */
@behavior("pirates.Hud", { worlds: ["client"] })
export class Hud extends GameBehavior {
  /**
   * True while the "Leave the match?" dialog is open: the `leave` action opens and closes it. The helm then
   * holds its course and doesn't fire (client.ts, `heldHelm`).
   */
  leaving = false;

  /**
   * Leaves the match for the room (lobby.ts sets it when this World is the page's lobby match);
   * without it the dialog has no Leave button.
   */
  leaveMatch: (() => void) | null = null;

  /** Replaces "Next match in…" under the results (a lobby's match says where players go next). */
  resultsNote: string | null = null;

  /** The arena's islands and rocks, as circles (`pirates.Chart` gathers them). */
  land: readonly { x: number; z: number; r: number }[] = [];

  private view: UIView | null = null;
  /** Whether the dialog was open last frame (focus and the snapshot change when it opens or closes). */
  private shownLeaving = false;
  /** This ship's hull last frame, to feel hits on a gamepad. */
  private lastHp = SHIP_HP;
  /** The view model the component reads (ADR 0667): the game's facts in stores, by how often they change. */
  private model: HudStores | null = null;
  /** The facts last set in each store (a store is set only when its facts changed). */
  private set: HudFacts | null = null;

  start(): void {
    this.view = this.node.getBehavior(UIView);
    if (!this.view) return;
    this.set = this.facts();
    this.model = createHudModel(this.set);
    this.view.props = {
      model: this.model,
      on: {
        stay: () => {
          if (!this.leaving) return;
          this.leaving = false;
          this.click();
        },
        leave: () => {
          if (!this.leaving || !this.leaveMatch) return;
          this.leaving = false;
          this.click();
          this.leaveMatch();
        },
      },
    };
  }

  /** Leaving the match puts the mix back: no harbour dip, no storm. */
  onDisable(): void {
    if (this.shownLeaving) Audio.clearSnapshot(0.4);
    this.shownLeaving = false;
    Audio.setParameter(STORM_PARAMETER, 0);
  }

  update(): void {
    if (!this.view) return;
    this.leaveKeys();
    // Each group of facts reaches its store when it changed: the component's derived texts and dots follow (the chart moves every frame).
    this.publish(this.facts());
    this.leaveShown();
  }

  /**
   * The "Leave the match?" dialog: the `leave` action (Escape, Start) opens and closes it, as does
   * Keep sailing; Leave goes back to the room. While it's open, Keep sailing has focus, so the
   * arrows or the d-pad move between its buttons, Enter or the south button presses one, and the
   * UI's cancel (Escape, the east button) closes it (ADR 0340).
   */
  private leaveKeys(): void {
    if (this.input.performed("leave")) this.leaving = !this.leaving;
    else if (this.leaving && this.view?.root?.as(UICanvas).canceled) this.leaving = false;
  }

  /** When the dialog opens or closes: Keep sailing takes or gives up focus, and the mix dips under it (the `Harbour` snapshot) or comes back. */
  private leaveShown(): void {
    if (this.leaving === this.shownLeaving) return;
    const stay = this.view?.query("#leave-stay");
    if (!stay) return; // not mounted yet: next frame
    this.shownLeaving = this.leaving;
    if (this.leaving) stay.focus();
    else stay.blur();
    if (this.leaving) Audio.snapshot(HARBOUR_SNAPSHOT, 0.25);
    else Audio.clearSnapshot(0.4);
  }

  /** Set each store whose facts changed since they were last set. */
  private publish(next: HudFacts): void {
    const model = this.model, last = this.set;
    if (!model || !last) return;
    for (const key of Object.keys(next) as (keyof HudFacts)[]) {
      if (sameFacts(last[key], next[key])) continue;
      (last as Record<keyof HudFacts, unknown>)[key] = next[key];
      (model[key] as { set(v: unknown): void }).set(next[key]);
    }
  }

  /** What the game knows now, for the HUD: no texts or colours of its own (hudFormat.ts makes those in the component). */
  private facts(): HudFacts {
    const ship = myShip();
    const g = game();
    const names = captainNames?.();
    const hp = ship ? Math.max(0, ship.data.hp) : SHIP_HP;

    // A gamepad feels each hit on this ship.
    if (ship && hp < this.lastHp && ship.data.sunk <= 0) this.input.rumble(0.35 + 0.4 * Math.min(1, (this.lastHp - hp) / 25), 0.6, 160);
    this.lastHp = ship ? hp : SHIP_HP;

    // What this captain can tell: fog clouds hide other ships (and the flag with a hidden holder) on
    // the water and the chart; ghost ships are left off the chart (awareness.ts).
    const all = ships();
    const viewer = ship?.data.team ?? -1;
    const clouds = cloudSpots();
    const sea = all.map(seaShip);
    const f = flag();
    const theFlag = f ? { x: f.node.transform!.position.x, z: f.node.transform!.position.z, carrier: f.data.carrier } : null;
    const seenFlag = flagSeenBy(viewer, theFlag, sea, clouds);
    const chartedFlag = flagChartedBy(viewer, theFlag, sea, clouds);
    const order = ranking(all);

    const playing = g?.phase === Phase.playing;
    const afloat = !!ship && ship.data.sunk <= 0 && playing;
    const radius = arenaRadius();
    const markers = this.markers(ship, playing ? chartedFlag : null, afloat ? edgeStatus(ship.node.transform!.position.x, ship.node.transform!.position.z, radius) : null, order.length);
    const labels = batteryLabels(this.input);
    return {
      player: {
        present: !!ship,
        hp,
        maxHp: SHIP_HP,
        color: ship ? (TEAM_COLORS[ship.data.team] ?? null) : null,
        sunk: ship ? Math.max(0, ship.data.sunk) : 0,
        battery: (ship?.data.battery ?? Battery.starboard) === Battery.port ? "port" : "starboard",
        reloadPort: ship?.data.reloadPort ?? 0,
        reloadStarboard: ship?.data.reloadStarboard ?? 0,
        reloadTime: RELOAD,
        wind: ship?.data.wind ?? 0,
        ghost: ship?.data.ghost ?? 0,
        cloud: !!ship?.data.cloud,
      },
      match: {
        phase: g?.phase === Phase.over ? "over" : playing ? "playing" : "waiting",
        winner: g?.phase === Phase.over ? g.winner : -1,
        resultsNote: this.resultsNote,
        stormIsMine: !!g && g.stormTeam === ship?.data.team,
      },
      timers: { timeLeft: g?.timeLeft ?? 0, storm: g?.storm ?? 0, resultsLeft: g ? RESULTS_SECONDS - g.results : 0 },
      scores: {
        order: order.map((s) => ({ team: s.data.team, name: captain(s, names), color: TEAM_COLORS[s.data.team] ?? "#ffffff", score: Math.floor(s.data.score), kills: s.data.kills, mine: s.rep.isOwnedLocally, sunk: s.data.sunk > 0 })),
        holder: seenFlag?.carrier ?? -1,
        flag: chartedFlag
          ? chartedFlag.carrier < 0
            ? { state: "loose", holderName: "" }
            : { state: "held", holderName: captainOf(all, chartedFlag.carrier, names) }
          : seenFlag
            ? { state: "ghost", holderName: captainOf(all, seenFlag.carrier, names) }
            : { state: "hidden", holderName: "" },
      },
      chart: { marks: this.chart(viewer, sea, clouds, theFlag, radius) },
      markers: { flag: markers.flag, home: markers.home },
      screen: { edge: this.edge(afloat ? ship : null, radius), fog: this.fog(afloat ? ship : null, clouds) },
      controls: { port: labels.port, starboard: labels.starboard, help: controlsHelp(this.input) },
      leave: { open: this.leaving, canLeave: !!this.leaveMatch },
    };
  }

  private click(): void {
    Audio.play(UI_CLICK);
  }

  /** The minimap's marks, placed on the chart: land, fog clouds, power-ups, the loose flag and the ships this captain can see. */
  private chart(viewer: number, sea: readonly SeaShip[], clouds: readonly CloudSpot[], theFlag: { x: number; z: number; carrier: number } | null, radius: number): ChartMark[] {
    const pickups: { x: number; z: number; power: number }[] = [];
    for (const rep of GameObject.findObjectsOfType(Replicated)) {
      const data = rep.node.isValid ? (rep.node.getData(Pickup) as PickupView | null) : null;
      if (data) pickups.push({ x: rep.node.transform!.position.x, z: rep.node.transform!.position.z, power: data.kind });
    }
    const scale = CHART / (radius * 2);
    const at = (x: number, z: number) => chartPoint(x, z, radius, CHART);
    const out: ChartMark[] = [];
    for (const o of this.land) out.push({ kind: "land", ...at(o.x, o.z), size: o.r * 2 * scale });
    for (const m of chartMarkers({ viewer, ships: sea, clouds, flag: theFlag, pickups })) {
      const p = at(m.x, m.z);
      if (m.kind === "cloud") out.push({ kind: "cloud", ...p, size: CLOUD_RADIUS * 2 * scale });
      else if (m.kind === "pickup") out.push({ kind: "pickup", ...p, color: PICKUP_COLORS[m.power] ?? "#ffffff" });
      else if (m.kind === "flag") out.push({ kind: "flag", ...p });
      else out.push({ kind: "ship", ...p, color: TEAM_COLORS[m.team] ?? "#ffffff", mine: m.mine, holder: m.holder });
    }
    return out;
  }

  /** Near or past the arena's edge (null inside): which way back, and the warning's pulse. */
  private edge(ship: ShipInfo | null, radius: number): ScreenFacts["edge"] {
    const p = ship?.node.transform!.position;
    const at = p ? edgeStatus(p.x, p.z, radius) : null;
    if (!at || at.state === "inside") return null;
    const way = compass(at.homeX, at.homeZ);
    if (at.state === "outside") return { state: "outside", way, pulse: Math.round((0.75 + 0.25 * Math.sin(Time.time * 8)) * 20) / 20 };
    return { state: "near", way, pulse: 1 };
  }

  /** Whether this ship is inside a fog cloud, its own or another's. */
  private fog(ship: ShipInfo | null, clouds: readonly CloudSpot[]): ScreenFacts["fog"] {
    const p = ship?.node.transform!.position;
    if (!p || !inCloudAmong(clouds, p.x, p.z)) return null;
    return inCloudAmong(clouds.filter((c) => c.team === ship!.data.team), p.x, p.z) ? "own" : "other";
  }

  /** Markers at the screen's edge: the flag (or its holder) when it's off screen, and the way back when outside the arena. */
  private markers(ship: ShipInfo | null, seenFlag: { x: number; z: number; carrier: number } | null, at: ReturnType<typeof edgeStatus> | null, rows: number): { flag: MarkerView | null; home: MarkerView | null } {
    const out: { flag: MarkerView | null; home: MarkerView | null } = { flag: null, home: null };
    const camera = Camera.main;
    if (!camera) return out;
    // The camera's view: its middle is half the canvas, in canvas pixels; the HUD scales those to UI pixels.
    const middle = camera.worldToScreenPoint(camera.node.transform!.localToWorld.transformPoint({ x: 0, y: 0, z: 10 }));
    const width = middle.x * 2, height = middle.y * 2;
    const k = height > 0 ? UI_HEIGHT / height : 1;
    const uiWidth = width * k, uiHeight = height * k;
    let taken: { x: number; y: number } | null = null;
    const place = (marker: "flag" | "home", x: number, z: number, label: string): void => {
      const s = camera.worldToScreenPoint(new Vector3(x, 1, z));
      const m = edgeMarker(s.x * k, s.y * k, s.z, uiWidth, uiHeight, MARKER_INSETS);
      if (!m) return;
      // Two markers in one spot (the flag in the middle, seen from outside the arena): slide this one along the edge.
      if (taken && Math.abs(taken.x - m.x) < 64 && Math.abs(taken.y - m.y) < 64) {
        const onSide = m.x <= MARKER_INSETS.left + 1 || m.x >= uiWidth - MARKER_INSETS.right - 1;
        if (onSide) m.y = taken.y + (taken.y > uiHeight / 2 ? -66 : 66);
        else m.x = taken.x + (taken.x > uiWidth / 2 ? -70 : 70);
      }
      // Keep clear of the leaderboard (top left) and the minimap (top right): drop below them.
      const boardBottom = BOARD.top + BOARD.chrome + rows * BOARD.rowHeight;
      if (m.x - 32 < BOARD.right && m.y - 18 < boardBottom) m.y = boardBottom + 22;
      if (m.x + 32 > uiWidth - MINIMAP.left && m.y - 18 < MINIMAP.bottom) m.y = MINIMAP.bottom + 22;
      taken = m;
      out[marker] = { left: Math.round(m.x - 32), top: Math.round(m.y - 18), label };
    };
    const p = ship?.node.transform!.position;
    const distance = (x: number, z: number) => (p ? `${Math.round(Math.hypot(x - p.x, z - p.z))} m` : "");
    if (at?.state === "outside") place("home", 0, 0, "Battle");
    const mine = !!ship && !!seenFlag && seenFlag.carrier === ship.data.team;
    if (seenFlag && !mine) place("flag", seenFlag.x, seenFlag.z, distance(seenFlag.x, seenFlag.z));
    return out;
  }
}

/** Gathers the arena's islands and rocks for the minimap (they don't move, but arenas change). */
defineSystem({
  name: "pirates.Chart",
  phase: "lateUpdate",
  worlds: ["client"],
  query: [Transform, Obstacle],
  run(rows) {
    const hud = GameObject.findObjectOfType(Hud);
    if (!hud) return;
    const out: { x: number; z: number; r: number }[] = [];
    for (const row of rows) {
      const w = row.transform.worldPosition;
      out.push({ x: w.x, z: w.z, r: (row.obstacle as ObstacleView).radius * row.transform.worldScale.x });
    }
    hud.land = out;
  },
});

function seaShip(s: ShipInfo): SeaShip {
  const p = s.node.transform!.position;
  return { team: s.data.team, x: p.x, z: p.z, sunk: s.data.sunk > 0, mine: s.rep.isOwnedLocally, ghost: s.data.ghost > 0 };
}

function captainOf(all: readonly ShipInfo[], team: number, names?: ReadonlyMap<number, string>): string {
  const s = all.find((x) => x.data.team === team);
  return s ? captain(s, names) : `Captain ${team + 1}`;
}

/** Equal plain data: primitives, arrays and objects of them (the facts a store was last set to). */
function sameFacts(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!sameFacts((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  return true;
}
