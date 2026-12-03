// The systems that write the HUD's data (ADR 0681, hudData.ts): what this client knows, once a frame before the UI takes
// it (`before: [UISystemGroup]`). They never know views exist; the engine gives a view what changed (by change version).
// Each writes a field only when its value differs (`put`), so an unchanged fact doesn't wake the view.
import { Camera, GameObject, InputPlayers, PresentationSystemGroup, Time, Transform, UISystemGroup, Vector3, defineSystem, type DataView } from "myco";
import { chartPoint, chartedBy, compass, edgeMarker, edgeStatus, flagChartedBy, flagSeenBy, seenBy, type SeaShip } from "./awareness";
import { Battery, CLOUD_RADIUS, Cloud, FlagState, Obstacle, Phase, Pickup, PowerUp, RELOAD, RESULTS_SECONDS, SHIP_HP, Ship, TEAM_COLORS, cloudSpots, flag, game, inCloudAmong, myShip, ships, type CloudSpot, type ShipInfo } from "./data";
import { controlLabels } from "./controls";
import { arenaRadius } from "./systems";
import { Awareness, ScoreCard, ChartSpot, HudControls, HudMatch, HudPlayer, HudScores, HudScreen, HudTimers, LeaveChoice } from "./hudData";
import { CHART } from "./hudFormat";
import { teamBit } from "./teams";
import { Hud, captainName, captainNames } from "./behaviors/Hud";

/** UI pixels the screen is designed for, upright (the HUD canvas scales with the canvas height). */
const UI_HEIGHT = 720;
/** Off-screen markers stay this far (UI pixels) inside the screen: clear of the clock above, and the power-ups, bars and help below. */
const MARKER_INSETS = { top: 72, right: 48, bottom: 196, left: 48 };
/** The leaderboard (top left) and the minimap (top right) in UI pixels, for markers to keep clear of: right or left edge, bottom. */
const BOARD = { right: 12 + 240, top: 12, rowHeight: 26, chrome: 8 * 2 + 16 };
const MINIMAP = { left: 12 + 176, bottom: 12 + 196 };
const PICKUP_COLORS: Record<number, string> = { [PowerUp.wind]: "#66b3ff", [PowerUp.ghost]: "#b48cff", [PowerUp.storm]: "#8c99b0" };
/** Teams a mask has a bit for (`teamBit`): every team colour. */
const TEAMS = TEAM_COLORS.length;

/** Write `value` to field `key` of a row's view, only when it differs (an `f32` field holds `Math.fround` of what's written). */
function put<T extends object, K extends keyof T>(view: T, key: K, value: T[K]): void {
  const now = view[key];
  if (now === value || (typeof value === "number" && now === Math.fround(value))) return;
  view[key] = value;
}

/** The HUD's own facts, on its node: this ship, the match, its clocks, the flag, the banners and markers, the controls. */
defineSystem({
  name: "pirates.HudFacts",
  group: PresentationSystemGroup,
  before: [UISystemGroup],
  worlds: ["client"],
  query: [HudPlayer, HudMatch, HudTimers, HudScores, HudScreen, HudControls],
  onUpdate(rows) {
    const hud = GameObject.findObjectOfType(Hud);
    const input = InputPlayers.get(0);
    if (!hud || !input) return;
    const ship = myShip();
    const g = game();
    const names = captainNames?.();
    const all = ships();
    const viewer = ship?.data.team ?? -1;
    const clouds = cloudSpots();
    const sea = all.map(seaShip);
    const f = flag();
    const theFlag = f ? { x: f.node.transform!.position.x, z: f.node.transform!.position.z, carrier: f.data.carrier } : null;
    // What this captain can tell: fog clouds hide other ships (and the flag with a hidden holder); ghosts are left off the chart.
    const seenFlag = flagSeenBy(viewer, theFlag, sea, clouds);
    const chartedFlag = flagChartedBy(viewer, theFlag, sea, clouds);
    const playing = g?.phase === Phase.playing;
    const afloat = !!ship && ship.data.sunk <= 0 && playing;
    const radius = arenaRadius();
    const labels = controlLabels(input);

    for (const r of rows) {
      const p = r.hudPlayer as DataView<typeof HudPlayer.schema>;
      put(p, "present", !!ship);
      put(p, "team", viewer);
      put(p, "hp", ship ? Math.max(0, ship.data.hp) : SHIP_HP);
      put(p, "maxHp", SHIP_HP);
      put(p, "color", ship ? (TEAM_COLORS[ship.data.team] ?? "") : "");
      put(p, "sunk", ship ? Math.max(0, ship.data.sunk) : 0);
      put(p, "battery", (ship?.data.battery ?? Battery.starboard) === Battery.port ? "port" : "starboard");
      put(p, "reloadPort", ship?.data.reloadPort ?? 0);
      put(p, "reloadStarboard", ship?.data.reloadStarboard ?? 0);
      put(p, "reloadTime", RELOAD);
      put(p, "wind", ship?.data.wind ?? 0);
      put(p, "ghost", ship?.data.ghost ?? 0);
      put(p, "cloud", !!ship?.data.cloud);

      const m = r.hudMatch as DataView<typeof HudMatch.schema>;
      put(m, "phase", g?.phase === Phase.over ? "over" : playing ? "playing" : "waiting");
      put(m, "winner", g?.phase === Phase.over ? g.winner : -1);
      put(m, "resultsNote", hud.resultsNote ?? "");
      put(m, "stormIsMine", !!g && g.stormTeam === ship?.data.team);

      const t = r.hudTimers as DataView<typeof HudTimers.schema>;
      put(t, "timeLeft", g?.timeLeft ?? 0);
      put(t, "storm", g?.storm ?? 0);
      put(t, "resultsLeft", g ? RESULTS_SECONDS - g.results : 0);

      const s = r.hudScores as DataView<typeof HudScores.schema>;
      put(s, "holder", seenFlag?.carrier ?? -1);
      const flagState = chartedFlag ? (chartedFlag.carrier < 0 ? "loose" : "held") : seenFlag ? "ghost" : "hidden";
      put(s, "flag", flagState);
      put(s, "flagHolder", flagState === "held" ? captainOf(all, chartedFlag!.carrier, names) : flagState === "ghost" ? captainOf(all, seenFlag!.carrier, names) : "");

      const screen = r.hudScreen as DataView<typeof HudScreen.schema>;
      writeEdge(screen, afloat ? ship : null, radius);
      put(screen, "fog", fog(afloat ? ship : null, clouds));
      writeMarkers(screen, ship, playing ? chartedFlag : null, afloat ? edgeStatus(ship.node.transform!.position.x, ship.node.transform!.position.z, radius) : null, all.length);

      const c = r.hudControls as DataView<typeof HudControls.schema>;
      put(c, "steer", labels.steer);
      put(c, "port", labels.port);
      put(c, "starboard", labels.starboard);
      put(c, "fire", labels.fire);
      put(c, "drop", labels.drop);
      put(c, "leave", labels.leave);
    }
  },
});

/** Every ship's leaderboard row and who can tell it's there (awareness.ts's rules, for every team at once). */
defineSystem({
  name: "pirates.Captains",
  group: PresentationSystemGroup,
  before: [UISystemGroup],
  worlds: ["client"],
  query: [Transform, Ship, ScoreCard, Awareness],
  onUpdate(rows) {
    const me = myShip()?.node ?? null;
    const names = captainNames?.();
    let clouds: CloudSpot[] | null = null;
    for (const r of rows) {
      const data = r.ship as DataView<typeof Ship.schema>;
      const c = r.scoreCard as DataView<typeof ScoreCard.schema>;
      const mine = r.node === me;
      put(c, "team", data.team);
      put(c, "name", captainName(data, mine, names));
      put(c, "color", TEAM_COLORS[data.team] ?? "#ffffff");
      put(c, "score", Math.floor(data.score));
      put(c, "kills", data.kills);
      put(c, "sinks", data.sinks);
      put(c, "mine", mine);
      put(c, "sunk", data.sunk > 0);

      clouds ??= cloudSpots();
      const p = r.transform.position;
      const sea: SeaShip = { team: data.team, x: p.x, z: p.z, sunk: data.sunk > 0, mine: false, ghost: data.ghost > 0 };
      let seen = 0;
      let charted = 0;
      for (let team = -1; team < TEAMS; team++) {
        if (seenBy(team, sea, clouds)) seen |= teamBit(team);
        if (chartedBy(team, sea, clouds)) charted |= teamBit(team);
      }
      const a = r.awareness as DataView<typeof Awareness.schema>;
      put(a, "seenBy", seen);
      put(a, "chartedBy", charted);
    }
  },
});

/** Everything on the minimap, placed on the chart: ships, land, fog clouds, power-ups and the flag (shown while loose). */
defineSystem({
  name: "pirates.ChartSpots",
  group: PresentationSystemGroup,
  before: [UISystemGroup],
  worlds: ["client"],
  onUpdate(_rows, state) {
    const radius = arenaRadius();
    const scale = CHART / (radius * 2);
    const place = (spot: DataView<typeof ChartSpot.schema>, x: number, z: number, size: number, color: string, shown: boolean): void => {
      const at = chartPoint(x, z, radius, CHART);
      put(spot, "x", at.x);
      put(spot, "y", at.y);
      put(spot, "size", size);
      put(spot, "color", color);
      put(spot, "shown", shown);
    };
    for (const r of state.query(Transform, ChartSpot, Ship)) {
      const data = r.ship as DataView<typeof Ship.schema>;
      const p = r.transform.position;
      place(r.chartSpot as DataView<typeof ChartSpot.schema>, p.x, p.z, 0, TEAM_COLORS[data.team] ?? "#ffffff", data.sunk <= 0);
    }
    for (const r of state.query(Transform, ChartSpot, Obstacle)) {
      const w = r.transform.worldPosition;
      const size = (r.obstacle as DataView<typeof Obstacle.schema>).radius * r.transform.worldScale.x * 2 * scale;
      place(r.chartSpot as DataView<typeof ChartSpot.schema>, w.x, w.z, size, "", true);
    }
    for (const r of state.query(Transform, ChartSpot, Cloud)) {
      const p = r.transform.position;
      place(r.chartSpot as DataView<typeof ChartSpot.schema>, p.x, p.z, CLOUD_RADIUS * 2 * scale, "", true);
    }
    for (const r of state.query(Transform, ChartSpot, Pickup)) {
      const p = r.transform.position;
      place(r.chartSpot as DataView<typeof ChartSpot.schema>, p.x, p.z, 0, PICKUP_COLORS[(r.pickup as DataView<typeof Pickup.schema>).kind] ?? "#ffffff", true);
    }
    for (const r of state.query(Transform, ChartSpot, FlagState)) {
      const p = r.transform.position;
      place(r.chartSpot as DataView<typeof ChartSpot.schema>, p.x, p.z, 0, "", (r.flag as DataView<typeof FlagState.schema>).carrier < 0);
    }
  },
});

/** The leave dialog: whether this match has a harbour to go back to (the lobby gives the HUD a way to leave). */
defineSystem({
  name: "pirates.LeaveChoice",
  group: PresentationSystemGroup,
  before: [UISystemGroup],
  worlds: ["client"],
  query: [LeaveChoice],
  onUpdate(rows) {
    const canLeave = !!GameObject.findObjectOfType(Hud)?.leaveMatch;
    for (const r of rows) put(r.leaveChoice as DataView<typeof LeaveChoice.schema>, "canLeave", canLeave);
  },
});

/** Near or past the arena's edge ("" inside): which way back, and the warning's pulse. */
function writeEdge(screen: DataView<typeof HudScreen.schema>, ship: ShipInfo | null, radius: number): void {
  const p = ship?.node.transform!.position;
  const at = p ? edgeStatus(p.x, p.z, radius) : null;
  if (!at || at.state === "inside") {
    put(screen, "edge", "");
    return;
  }
  put(screen, "edge", at.state);
  put(screen, "way", compass(at.homeX, at.homeZ));
  put(screen, "pulse", at.state === "outside" ? Math.round((0.75 + 0.25 * Math.sin(Time.time * 8)) * 20) / 20 : 1);
}

/** Whether this ship is inside a fog cloud: its own ("own"), another's ("other"), or none (""). */
function fog(ship: ShipInfo | null, clouds: readonly CloudSpot[]): string {
  const p = ship?.node.transform!.position;
  if (!p || !inCloudAmong(clouds, p.x, p.z)) return "";
  return inCloudAmong(clouds.filter((c) => c.team === ship!.data.team), p.x, p.z) ? "own" : "other";
}

/** Markers at the screen's edge: the flag (or its holder) when it's off screen, and the way back when outside the arena. */
function writeMarkers(screen: DataView<typeof HudScreen.schema>, ship: ShipInfo | null, seenFlag: { x: number; z: number; carrier: number } | null, at: ReturnType<typeof edgeStatus> | null, rows: number): void {
  const out: Record<"flag" | "home", { left: number; top: number; label: string } | null> = { flag: null, home: null };
  const camera = Camera.main;
  if (camera) {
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
  }
  writeMarker(screen.flagMarker, out.flag);
  writeMarker(screen.homeMarker, out.home);
}

function writeMarker(view: DataView<typeof HudScreen.schema>["flagMarker"], marker: { left: number; top: number; label: string } | null): void {
  put(view, "shown", !!marker);
  if (!marker) return;
  put(view, "left", marker.left);
  put(view, "top", marker.top);
  put(view, "label", marker.label);
}

function seaShip(s: ShipInfo): SeaShip {
  const p = s.node.transform!.position;
  return { team: s.data.team, x: p.x, z: p.z, sunk: s.data.sunk > 0, mine: s.rep.isOwnedLocally, ghost: s.data.ghost > 0 };
}

function captainOf(all: readonly ShipInfo[], team: number, names?: ReadonlyMap<number, string>): string {
  const s = all.find((x) => x.data.team === team);
  return s ? captainName(s.data, s.rep.isOwnedLocally, names) : `ScoreCard ${team + 1}`;
}

