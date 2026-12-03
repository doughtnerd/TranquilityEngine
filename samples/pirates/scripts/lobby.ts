// King of Pirates in a lobby (ADR 0068). project.json's "Lobby" template runs the lobby service;
// each room's match is a "Match" World (tagged "server" and "match") and each player's page joins it
// with a "MatchClient" World (tagged "client" and "match-client"). Neither template names a scene:
//
// - The match World loads the arena its room chose (`Match.current.settings.arena`), takes the
//   ship count and match length from the room's settings, gives each player's ship their room slot
//   as its team, names bots, tells every client the arena and the captains' names (RPCs), and when
//   the clock runs out shows the results for `LOBBY_RESULTS_SECONDS`, then ends the match with them
//   (`Match.current.end`): the players are back in their room, which shows the results.
// - The match client World loads the arena the server names and puts the captains' names and
//   "back to the harbour in…" on the HUD, and gives the HUD's "Leave the match?" dialog its Leave
//   (`Lobby.leaveMatch()`). It loads behind the menu, held (ADR 0616): once it's ready the lobby
//   activates it and it takes the screen, and from its first playing frame it tells the server
//   `ClientReady`. The match World keeps the match waiting until every player's client is ready, or
//   for `READY_WAIT_SECONDS` at most; bots are always ready.
import { Connection, ConnectionState, GameObject, Lobby, Match, SceneManager, defineRpc, defineSystem, str, u8, type MatchInfo, FixedStepSimulationSystemGroup } from "myco";
import { DEFAULT_SHIPS, MATCH_SECONDS, Phase, game, myShip, ships } from "./data";
import { Hud, setCaptainNames } from "./behaviors/Hud";
import { onMatchOver, setMatchLength, setMatchStartGate, type MatchResult } from "./rules";
import { setPlayerTeam, setShipCount } from "./systems";

/** The arenas a room can choose (the lobby's `arena` setting), by key. */
export const ARENAS: readonly { readonly key: string; readonly name: string; readonly scene: string }[] = [
  { key: "bay", name: "Island Bay", scene: "scenes/island-bay.scene.json" },
  { key: "open", name: "Open Ocean", scene: "scenes/open-ocean.scene.json" },
  { key: "maze", name: "Rocky Maze", scene: "scenes/rocky-maze.scene.json" },
];

/** Match lengths a room can choose (the `length` setting, in seconds). */
export const MATCH_LENGTHS: readonly { readonly key: string; readonly name: string }[] = [
  { key: "120", name: "2 minutes" },
  { key: "180", name: "3 minutes" },
  { key: "300", name: "5 minutes" },
  { key: "480", name: "8 minutes" },
];

/** Ships in a match (the `ships` setting): players first, bots fill the rest. */
export const SHIP_COUNTS: readonly string[] = ["2", "3", "4", "5", "6", "7", "8"];

/** Bots' names, by team. */
export const BOT_NAMES: readonly string[] = ["Calico Jack", "Anne Bonny", "Blackbeard", "Mary Read", "Black Bart", "Grace O'Malley", "Ching Shih", "Red Legs"];

/** Seconds a lobby match shows its results before the players go back to their room. */
export const LOBBY_RESULTS_SECONDS = 8;

/** The arena for a room's settings (Island Bay when it names none). */
export function arenaOf(settings: Readonly<Record<string, string>> | null | undefined): (typeof ARENAS)[number] {
  return ARENAS.find((a) => a.key === settings?.arena) ?? ARENAS[0];
}

/** The ship count for a room's settings. */
export function shipsOf(settings: Readonly<Record<string, string>> | null | undefined): number {
  const n = Math.round(Number(settings?.ships));
  return Number.isFinite(n) && n >= 2 && n <= 8 ? n : DEFAULT_SHIPS;
}

/** The match length for a room's settings, in seconds. */
export function lengthOf(settings: Readonly<Record<string, string>> | null | undefined): number {
  const n = Number(settings?.length);
  return Number.isFinite(n) && n > 0 ? n : MATCH_SECONDS;
}

/** Server to client: the arena scene the match plays in. */
export const ArenaChosen = defineRpc("pirates.Arena", { scene: str });
/** Server to client: a captain's name, by team. */
export const CaptainNamed = defineRpc("pirates.Captain", { team: u8, name: str });
/** Client to server: the match client World is on screen and playing (its first playing frame, after activation). */
export const ClientReady = defineRpc("pirates.ClientReady", {});

/** Seconds a lobby match waits for its players' clients to be ready before it starts without them. */
export const READY_WAIT_SECONDS = 20;

/** A ship's captain in a match: the player in that slot, or the bot's name. */
function captainName(match: MatchInfo, team: number, bot: boolean): string {
  if (bot) return BOT_NAMES[team % BOT_NAMES.length];
  return match.players.find((p) => p.slot === team && !p.bot)?.name || `Captain ${team + 1}`;
}

// --- the match World (server) -----------------------------------------------------------------------

// The room's settings decide the ship count; each player's ship sails under their slot's colours,
// and waits until the lobby has matched its connection to a player.
setShipCount(() => (Match.current ? shipsOf(Match.current.settings) : DEFAULT_SHIPS));
setPlayerTeam((connectionId) => {
  const match = Match.current;
  if (!match) return undefined;
  const player = match.players.find((p) => !p.bot && p.connectionId === connectionId);
  return player ? player.slot : "wait";
});

/** Each match's results, kept while they show. */
const pendingResults = new WeakMap<MatchInfo, Record<string, string>>();

onMatchOver((result: MatchResult) => {
  const match = Match.current;
  if (!match) return "restart"; // no lobby: show the results, then play again
  const order = result.order.map((r) => ({ ...r, name: captainName(match, r.team, r.bot) }));
  const out: Record<string, string> = { winner: order[0]?.name ?? "" };
  order.forEach((r, i) => (out[String(i + 1)] = `${r.name}${r.bot ? " (bot)" : ""}   ${r.score} pts   ${r.kills} sunk`));
  pendingResults.set(match, out);
  return "hold";
});

/** The room's match length, set before each World's clock runs (it's read when a match starts). */
defineSystem({
  name: "pirates.MatchLength",
  group: FixedStepSimulationSystemGroup,
  worlds: ["server"],
  before: ["pirates.Match"],
  onUpdate() {
    setMatchLength(Match.current ? lengthOf(Match.current.settings) : MATCH_SECONDS);
  },
});

interface ServerMatch {
  loading: boolean;
  /** Connections whose client said `ClientReady`. */
  ready: Set<number>;
  /** Slots of human players that have had a connection: one that has none now left, and isn't waited for. */
  connected: Set<number>;
  /** Seconds since the match World's first frame, for `READY_WAIT_SECONDS`. */
  waited: number;
  /** Connections told the arena and the names. */
  told: Set<number>;
  /** The names last sent, to send again only when they change. */
  names: string;
}
const serverMatches = new WeakMap<object, ServerMatch>();

// A lobby's match starts once every human player's client is ready (bots always are), or after READY_WAIT_SECONDS;
// a player whose client isn't ready by then joins the match under way.
setMatchStartGate((world) => {
  const match = Match.current;
  if (!match) return true;
  const st = serverMatches.get(world);
  if (!st) return false;
  if (st.waited >= READY_WAIT_SECONDS) return true;
  // A player not connected yet is waited for; one who connected and left isn't.
  return match.players.every((p) => p.bot || (p.connectionId > 0 ? st.ready.has(p.connectionId) : st.connected.has(p.slot)));
});

/**
 * A match World's setup and ending: loads the room's arena, names bots, tells clients the arena
 * and the captains, and ends the match once its results have shown.
 */
defineSystem({
  name: "pirates.LobbyMatch",
  worlds: ["match"],
  after: ["pirates.SpawnShips"],
  query: [Connection],
  onUpdate(rows, state) {
    const match = Match.current;
    if (!match || match.ended) return;
    let st = serverMatches.get(state.world);
    if (!st) serverMatches.set(state.world, (st = { loading: false, told: new Set(), names: "", ready: new Set(), connected: new Set(), waited: 0 }));
    st.waited += state.dt;
    for (const p of match.players) if (!p.bot && p.connectionId > 0) st.connected.add(p.slot);
    for (const m of ClientReady.read()) {
      const c = m.connection.getData(Connection) as { id: number } | null;
      if (c) st.ready.add(c.id);
    }
    const arena = arenaOf(match.settings);
    if (!st.loading) {
      st.loading = true;
      SceneManager.load(arena.scene).catch((err: Error) => console.error(`[pirates] The match couldn't load ${arena.scene}: ${err.message}`));
    }
    for (const p of match.players) if (p.bot && !p.name) p.name = BOT_NAMES[p.slot % BOT_NAMES.length];

    const captains = ships().map((s) => ({ team: s.data.team, name: captainName(match, s.data.team, s.data.bot !== 0) }));
    const key = captains.map((c) => `${c.team}:${c.name}`).join("|");
    const changed = key !== st.names;
    st.names = key;
    for (const row of rows) {
      const c = row.connection as { id: number; state: number };
      if (c.state !== ConnectionState.open) continue;
      const fresh = !st.told.has(c.id);
      if (fresh) {
        st.told.add(c.id);
        ArenaChosen.send({ scene: arena.scene }, row.node);
      }
      if (fresh || changed) for (const cap of captains) CaptainNamed.send(cap, row.node);
    }

    const g = game();
    const results = pendingResults.get(match);
    if (g && g.phase === Phase.over && results && g.results >= LOBBY_RESULTS_SECONDS) match.end(results);
  },
});

// --- the match client World -----------------------------------------------------------------------

/** This page left its match before the end (the room's match may still be on); the menu says so. */
let leftEarly = false;
export function leftMatchEarly(): boolean {
  return leftEarly;
}
/** The room's match is over (or another began): forget that this page left it early. */
export function forgetLeftMatch(): void {
  leftEarly = false;
}

interface ClientMatch {
  scene: string;
  names: Map<number, string>;
  /** The arena has swapped in: the next frame this system runs is the World's first playing one (it's held until activated). */
  loaded: boolean;
  /** `ClientReady` went to the server. */
  readySent: boolean;
}
const clientMatches = new WeakMap<object, ClientMatch>();
/** Captains' names by the HUD they're shown on (one HUD per client World). */
const namesByHud = new WeakMap<Hud, ReadonlyMap<number, string>>();
setCaptainNames(() => {
  const hud = GameObject.findObjectOfType(Hud);
  return (hud && namesByHud.get(hud)) ?? new Map();
});

/** A match client World loads the arena the server names, and fills in the HUD's names and results note. */
defineSystem({
  name: "pirates.LobbyMatchClient",
  worlds: ["match-client"],
  onUpdate(_rows, state) {
    let st = clientMatches.get(state.world);
    if (!st) clientMatches.set(state.world, (st = { scene: "", names: new Map(), loaded: false, readySent: false }));
    // Once, from the first playing frame after the arena swapped in: the World was held until the lobby
    // activated it, so this is after activation, with the match on screen (ADR 0616).
    if (st.loaded && !st.readySent) {
      st.readySent = true;
      ClientReady.send({}, "server");
    }
    for (const m of ArenaChosen.read()) {
      const arena = ARENAS.find((a) => a.scene === m.scene);
      if (!arena || st.scene === arena.scene) continue;
      st.scene = arena.scene;
      const match = st;
      SceneManager.load(arena.scene)
        .then(() => void (match.loaded = true))
        .catch((err: Error) => {
          if (err.name === "WorldUnloadedError" || err.name === "AbortError") return; // left the match while it loaded
          console.error(`[pirates] The match couldn't load ${arena.scene}: ${err.message}`);
        });
    }
    for (const m of CaptainNamed.read()) st.names.set(m.team, m.name);

    const hud = GameObject.findObjectOfType(Hud);
    if (!hud) return;
    // The HUD's Leave button: back to the room. The match server sees the connection close and
    // removes the ship (a flag it held drops where it was), and a bot takes the slot
    // (systems.ts `pirates.SpawnShips`); a match every player has left ends.
    const ours = Lobby.matchWorld?.name === state.world.name;
    if (ours && !hud.leaveMatch) {
      hud.leaveMatch = () => {
        leftEarly = true;
        Lobby.leaveMatch();
      };
    }
    else if (!ours && hud.leaveMatch) hud.leaveMatch = null;
    const mine = myShip()?.data.team ?? -1;
    const names = new Map([...st.names].filter(([team]) => team !== mine)); // your own ship is "You"
    namesByHud.set(hud, names);
    const g = game();
    if (g?.phase === Phase.over) {
      const left = Math.max(0, Math.ceil(LOBBY_RESULTS_SECONDS - g.results));
      hud.resultsNote = left > 0 ? `Back to the harbour in ${left}` : "Back to the harbour";
    } else hud.resultsNote = null;
  },
});
