// The HUD's services (ADR 0668): what the game knows, for ui/Hud.svelte and ui/LeaveDialog.svelte. Each client World gets
// its own instance the first time its view mounts, and the engine updates it once a frame; the views get its `model` (the
// facts in stores split by how often they change, hudModel.ts) and derive what they show (hudFormat.ts). The HUD script
// (behaviors/Hud.ts) keeps the game's side: the leave dialog's opening and closing, rumble, the mix.
import { Camera, GameObject, InputPlayers, Replicated, Time, Vector3, defineUIService, type PlayerInput } from "myco";
import { writable } from "svelte/store";
import { chartMarkers, chartPoint, compass, edgeMarker, edgeStatus, flagChartedBy, flagSeenBy, type SeaShip } from "./awareness";
import { Battery, CLOUD_RADIUS, Phase, Pickup, PowerUp, RELOAD, RESULTS_SECONDS, SHIP_HP, TEAM_COLORS, cloudSpots, flag, game, inCloudAmong, myShip, ranking, ships, type CloudSpot, type PickupView, type ShipInfo } from "./data";
import { batteryLabels, controlsHelp } from "./controls";
import { arenaRadius } from "./systems";
import { createHudModel, type ChartMark, type HudFacts, type MarkerView, type ScreenFacts } from "./hudModel";
import { CHART } from "./hudFormat";
import { Hud, captain, captainNames } from "./behaviors/Hud";

/** UI pixels the screen is designed for, upright (the HUD canvas scales with the canvas height). */
const UI_HEIGHT = 720;
/** Off-screen markers stay this far (UI pixels) inside the screen: clear of the clock above, and the power-ups, bars and help below. */
const MARKER_INSETS = { top: 72, right: 48, bottom: 196, left: 48 };
/** The leaderboard (top left) and the minimap (top right) in UI pixels, for markers to keep clear of: right or left edge, bottom. */
const BOARD = { right: 12 + 240, top: 12, rowHeight: 26, chrome: 8 * 2 + 16 };
const MINIMAP = { left: 12 + 176, bottom: 12 + 196 };
const PICKUP_COLORS: Record<number, string> = { [PowerUp.wind]: "#66b3ff", [PowerUp.ghost]: "#b48cff", [PowerUp.storm]: "#8c99b0" };

/** The HUD: the game's facts in stores, each set when its facts changed. */
defineUIService("ui/Hud.svelte", {
  worlds: ["client"],
  create() {
    const hud = () => GameObject.findObjectOfType(Hud);
    const input = () => InputPlayers.get(0);
    const read = (): HudFacts | null => {
      const h = hud(), i = input();
      return h && i ? facts(h, i) : null;
    };
    let last = read() ?? emptyFacts();
    const model = createHudModel(last);
    return {
      model,
      update() {
        const next = read();
        if (!next) return;
        for (const key of Object.keys(next) as (keyof HudFacts)[]) {
          if (sameFacts(last[key], next[key])) continue;
          (model[key] as { set(v: unknown): void }).set(next[key]);
        }
        last = next;
      },
    };
  },
});

/** The leave dialog: whether this match has a harbour to go back to (a lobby's match does). */
defineUIService("ui/LeaveDialog.svelte", {
  worlds: ["client"],
  create() {
    const canLeave = writable(!!GameObject.findObjectOfType(Hud)?.leaveMatch);
    return {
      model: { canLeave },
      update: () => canLeave.set(!!GameObject.findObjectOfType(Hud)?.leaveMatch),
    };
  },
});

/** Before this World's HUD script and player exist: nothing to show yet. */
function emptyFacts(): HudFacts {
  return {
    player: { present: false, hp: SHIP_HP, maxHp: SHIP_HP, color: null, sunk: 0, battery: "starboard", reloadPort: 0, reloadStarboard: 0, reloadTime: RELOAD, wind: 0, ghost: 0, cloud: false },
    match: { phase: "waiting", winner: -1, resultsNote: null, stormIsMine: false },
    timers: { timeLeft: 0, storm: 0, resultsLeft: 0 },
    scores: { order: [], holder: -1, flag: { state: "hidden", holderName: "" } },
    chart: { marks: [] },
    markers: { flag: null, home: null },
    screen: { edge: null, fog: null },
    controls: { port: "", starboard: "", help: "" },
  };
}

/** What the game knows now, for the HUD: no texts or colours of its own (hudFormat.ts makes those in the component). */
function facts(hud: Hud, input: PlayerInput): HudFacts {
  const ship = myShip();
  const g = game();
  const names = captainNames?.();
  const hp = ship ? Math.max(0, ship.data.hp) : SHIP_HP;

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
  const placed = edgeMarkers(ship, playing ? chartedFlag : null, afloat ? edgeStatus(ship.node.transform!.position.x, ship.node.transform!.position.z, radius) : null, order.length);
  const labels = batteryLabels(input);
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
      resultsNote: hud.resultsNote,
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
    chart: { marks: chart(hud, viewer, sea, clouds, theFlag, radius) },
    markers: { flag: placed.flag, home: placed.home },
    screen: { edge: edge(afloat ? ship : null, radius), fog: fog(afloat ? ship : null, clouds) },
    controls: { port: labels.port, starboard: labels.starboard, help: controlsHelp(input) },
  };
}

/** The minimap's marks, placed on the chart: land, fog clouds, power-ups, the loose flag and the ships this captain can see. */
function chart(hud: Hud, viewer: number, sea: readonly SeaShip[], clouds: readonly CloudSpot[], theFlag: { x: number; z: number; carrier: number } | null, radius: number): ChartMark[] {
  const pickups: { x: number; z: number; power: number }[] = [];
  for (const rep of GameObject.findObjectsOfType(Replicated)) {
    const data = rep.node.isValid ? (rep.node.getData(Pickup) as PickupView | null) : null;
    if (data) pickups.push({ x: rep.node.transform!.position.x, z: rep.node.transform!.position.z, power: data.kind });
  }
  const scale = CHART / (radius * 2);
  const at = (x: number, z: number) => chartPoint(x, z, radius, CHART);
  const out: ChartMark[] = [];
  for (const o of hud.land) out.push({ kind: "land", ...at(o.x, o.z), size: o.r * 2 * scale });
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
function edge(ship: ShipInfo | null, radius: number): ScreenFacts["edge"] {
  const p = ship?.node.transform!.position;
  const at = p ? edgeStatus(p.x, p.z, radius) : null;
  if (!at || at.state === "inside") return null;
  const way = compass(at.homeX, at.homeZ);
  if (at.state === "outside") return { state: "outside", way, pulse: Math.round((0.75 + 0.25 * Math.sin(Time.time * 8)) * 20) / 20 };
  return { state: "near", way, pulse: 1 };
}

/** Whether this ship is inside a fog cloud, its own or another's. */
function fog(ship: ShipInfo | null, clouds: readonly CloudSpot[]): ScreenFacts["fog"] {
  const p = ship?.node.transform!.position;
  if (!p || !inCloudAmong(clouds, p.x, p.z)) return null;
  return inCloudAmong(clouds.filter((c) => c.team === ship!.data.team), p.x, p.z) ? "own" : "other";
}

/** Markers at the screen's edge: the flag (or its holder) when it's off screen, and the way back when outside the arena. */
function edgeMarkers(ship: ShipInfo | null, seenFlag: { x: number; z: number; carrier: number } | null, at: ReturnType<typeof edgeStatus> | null, rows: number): { flag: MarkerView | null; home: MarkerView | null } {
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
