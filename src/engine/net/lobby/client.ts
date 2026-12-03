/**
 * The lobby's client side (ADR 0068). `Lobby` is static and page-wide: `Lobby.connect` makes a
 * hidden lobby client World (tagged `lobby-client`, no rendering or input, so no game system runs
 * in it) in the current World's Engine and connects it to a lobby server World. Its state is plain
 * data that menus poll (ADR 0017): `Lobby.state`, `Lobby.rooms`, `Lobby.room`, `Lobby.me`.
 *
 * When the lobby starts a match, the client makes a match client World from the lobby's
 * `clientTemplate`, named `Match <id> Client`, and connects it to the match World with its ticket.
 * It loads behind the screen (ADR 0616): it's created with `start: "held"` and a hidden surface the
 * size of the main view (`Engine._prepareView`), so its first scene swaps in held, gets ready while
 * hidden, and meanwhile the menu keeps playing and shows `matchLoading`. Once that scene is ready the
 * client activates the World, and when it's playing the Engine hands it the main view and input
 * (`Engine._handView`, reusing the hidden surface) and the page's other Worlds that render are paused
 * (not destroyed), before the next frame. When the match ends (or the player leaves it, loaded or
 * not), the match client World goes and the paused Worlds resume.
 *
 * `LobbyClient` is the one instance behind `Lobby`: a page plays one player (tests play several from
 * several pages, each importing the engine afresh).
 */
import { World } from "../../core/World";
import { _worldOf } from "../../core/worldHandles";
import type { WorldHandle } from "../../core/worlds";
import type { WorldChange } from "../../core/worldLifecycle";
import type { LoadProgress } from "../../core/loadProgress";
import { templateConfig } from "../../core/bootstrap";
import { defineBuiltinSystem, SimulationSystemGroup } from "../../core/systems";
import { createBitWriter, type BitWriter } from "../codec";
import { netSession } from "../session";
import { _matchOf } from "./match";
import { hostLobby, lobbyFromConfig, lobbyServerOf } from "./server";
import { C2S, S2C, cleanName, readMap, readMatch, readView, writeMap, type LobbyMe, type LobbyRoom, type LobbyRoomInfo, type LobbyState, type MatchTicket } from "./protocol";
import type { LobbyOptions } from "../../core/lobbyOptions";
import { LOBBY_C2S, LOBBY_S2C } from "./wire";
import type { WorldOwner } from "../../core/worldOwner";
import { bootstrapTopology } from "../../core/bootstrapTopology";
import { uniqueName } from "../../core/uniqueName";

/** The player as the lobby shows them to others. */
export interface LobbyProfile {
  readonly name: string;
}

/** Options for `Lobby.connect`. */
export interface LobbyConnectOptions {
  /** The transport: by default `"websocket"` for a `ws://` or `wss://` address, else `"loopback"`. */
  readonly transport?: string;
  /** Other link options for the lobby connection (timeouts, loopback conditions). */
  readonly link?: Readonly<Record<string, unknown>>;
}

/** The tag of hidden lobby client Worlds. */
export const LOBBY_CLIENT_TAG = "lobby-client";

const clients = new WeakMap<World, LobbyClient>();

/** The match client World, from the lobby's `match` message until it goes. */
interface MatchWorld {
  readonly handle: WorldHandle;
  readonly id: number;
  wasOpen: boolean;
  /** Activation has begun (its scene swapped in held). */
  bringing: boolean;
  /** It has the screen. */
  shown: boolean;
  /** Its load's last progress, for `matchLoading` between reports. */
  progress: LoadProgress | null;
  unwatch: (() => void) | null;
}

/** `matchLoading` before the match World's scene load reports anything (it waits for the server to name the scene). */
const LOAD_STARTING: LoadProgress = Object.freeze({ progress: 0, phase: "assets", done: 0, total: 0 });

/** A promise that ended because its World went or its load was replaced: expected, not an error. */
function endedByLeaving(err: unknown): boolean {
  const name = (err as Error | null)?.name;
  return name === "WorldUnloadedError" || name === "AbortError";
}

/** One player's connection to a lobby: the page-wide one behind `Lobby`. */
class LobbyClient {
  private currentState: LobbyState = "offline";
  /** The last refusal or disconnect reason ("" for none). */
  error = "";
  private roomList: readonly LobbyRoomInfo[] = [];
  private currentRoom: LobbyRoom | null = null;
  private slot = -1;
  private myName = "";
  private engine: WorldOwner | null = null;
  private world: WorldHandle | null = null;
  /** The lobby server World this client made for `"local"`, destroyed with it. */
  private localServer: WorldHandle | null = null;
  private address = "";
  private transport = "";
  private wasOpen = false;
  private match: MatchWorld | null = null;
  /** Worlds paused while a match plays, resumed after. */
  private paused: WorldHandle[] = [];
  private detachView: (() => void) | null = null;

  /** Where the client is: offline, connecting, in the lobby, in a room, starting, or in a match. */
  get state(): LobbyState {
    this.checkAlive();
    return this.currentState;
  }

  /** Public rooms. */
  get rooms(): readonly LobbyRoomInfo[] {
    this.checkAlive();
    return this.roomList;
  }

  /** The room the player is in, or null. */
  get room(): LobbyRoom | null {
    this.checkAlive();
    return this.currentRoom;
  }

  /** The player's slot in their room and whether they're its host, or null outside a room. */
  get me(): LobbyMe | null {
    const room = this.room;
    if (!room || this.slot < 0) return null;
    return { slot: this.slot, host: room.hostSlot === this.slot, name: this.myName };
  }

  /** The match client World while a match plays, else null. */
  get matchWorld(): WorldHandle | null {
    return this.match?.handle.alive ? this.match.handle : null;
  }

  /**
   * How far the match client World has loaded, from the lobby starting the match until it takes the
   * screen (ADR 0616); null otherwise. Progress 0 until its scene load begins (the server names the
   * scene), then the load's own progress, and 1 while it activates.
   */
  get matchLoading(): LoadProgress | null {
    const m = this.match;
    if (!m || m.shown || !m.handle.alive) return null;
    const h = m.handle;
    const now = h.loadProgress;
    if (now) m.progress = now;
    else if (!h.loading && (h.state === "held" || h.state === "activating")) {
      if (m.progress?.progress !== 1) m.progress = Object.freeze({ progress: 1, phase: "frame", done: m.progress?.total ?? 0, total: m.progress?.total ?? 0 });
    }
    return m.progress ?? LOAD_STARTING;
  }

  /**
   * Connect to a lobby. `address` is a lobby server's address (`"ws://host:7777"`), or `"local"`
   * to run the project's lobby World in this page over loopback (single-player and hot-seat play).
   * Returns at once; watch `state`.
   */
  connect(address: string, profile: LobbyProfile, options: LobbyConnectOptions = {}): void {
    if (this.world) this.disconnect();
    this.error = "";
    const engine = World.active?._owner ?? null;
    if (!engine) throw new Error("Lobby.connect needs an Engine: call it from a World's code (a script or system), after Engine.create.");
    this.engine = engine;
    this.myName = cleanName(profile?.name, "Player");
    try {
      let transport = options.transport ?? (/^wss?:\/\//i.test(address) ? "websocket" : "loopback");
      let target = address;
      if (address === "local") {
        transport = "loopback";
        target = this.startLocal(engine);
      }
      const world = engine.createWorld({ name: freeWorldName(engine, "Lobby Client"), tags: [LOBBY_CLIENT_TAG], renders: false, input: false });
      this.world = world;
      clients.set(_worldOf(world)!, this);
      this.address = target;
      this.transport = transport;
      this.wasOpen = false;
      world.connect(target, transport, { ...(options.link ?? {}) });
      this.currentState = "connecting";
      this.send((w) => {
        w.writeVarUint(C2S.hello);
        w.writeString(this.myName);
      });
    } catch (err) {
      this.fail(`Couldn't connect to the lobby: ${(err as Error).message}`);
    }
  }

  /** Make (or find) this page's lobby server World and listen over loopback; its address. */
  private startLocal(engine: WorldOwner): string {
    let handle = engine.worlds().find((h) => {
      const w = _worldOf(h);
      return !!w && (lobbyServerOf(w) !== null || !!engine._worldConfig(h.name)?.lobby);
    });
    if (!handle) {
      // The lobby the dedicated server would run (ADR 0256, 0281), so a page and the server agree.
      const topology = bootstrapTopology(engine._declaredBootstrap ?? undefined);
      const config = topology?.serverLobby;
      if (!config) throw new Error(topology?.lobbyProblems[0] ?? 'the project has no server World or template with a "lobby" config to run locally.');
      handle = engine.createWorld({ ...config, name: freeWorldName(engine, config.name) });
      this.localServer = handle;
    }
    const world = _worldOf(handle)!;
    if (!lobbyServerOf(world)) {
      const options = engine._worldConfig(handle.name)?.lobby;
      if (options) hostLobby(world, options);
    }
    const session = netSession(world);
    const existing = session?.listening().find((l) => l.transport === "loopback");
    if (existing) return existing.address;
    void handle.listen("loopback").catch((err: Error) => this.fail(`The local lobby couldn't listen: ${err.message}`));
    return netSession(world)!.listening().find((l) => l.transport === "loopback")!.address;
  }

  /** Leave the lobby: the match client World, the hidden lobby World and a local lobby go. */
  disconnect(): void {
    this.leaveMatchWorld();
    const world = this.world;
    this.world = null;
    if (world?.alive) world.destroy();
    if (this.localServer?.alive) this.localServer.destroy();
    this.localServer = null;
    this.reset("offline");
  }

  // --- actions ----------------------------------------------------------------------------------

  /** Join the fullest public room waiting with these settings, or make one. */
  quickMatch(settings: Readonly<Record<string, string>> = {}): void {
    this.send((w) => {
      w.writeVarUint(C2S.quick);
      writeMap(w, settings);
    });
  }

  /** Make a room and join it as its host. */
  createRoom(options: { name?: string; public?: boolean; settings?: Readonly<Record<string, string>> } = {}): void {
    this.send((w) => {
      w.writeVarUint(C2S.create);
      w.writeString(options.name ?? "");
      w.writeBool(options.public ?? true);
      writeMap(w, options.settings ?? {});
    });
  }

  /** Join a room by its code. */
  joinRoom(code: string): void {
    this.send((w) => {
      w.writeVarUint(C2S.join);
      w.writeString(String(code));
    });
  }

  leaveRoom(): void {
    this.send((w) => w.writeVarUint(C2S.leave));
  }

  setReady(ready: boolean): void {
    this.send((w) => {
      w.writeVarUint(C2S.ready);
      w.writeBool(!!ready);
    });
  }

  /** Host only: change a room setting. */
  setSetting(key: string, value: string): void {
    this.send((w) => {
      w.writeVarUint(C2S.set);
      w.writeString(String(key));
      w.writeString(String(value));
    });
  }

  /** Host only: remove the member in `slot`. */
  kick(slot: number): void {
    this.send((w) => {
      w.writeVarUint(C2S.kick);
      w.writeVarUint(Math.max(0, Math.floor(slot)));
    });
  }

  /** Host only: start now (once the room has `minPlayers`). */
  start(): void {
    this.send((w) => w.writeVarUint(C2S.start));
  }

  /** Leave the match: its client World goes and the player is back in the room. */
  leaveMatch(): void {
    if (!this.match) return;
    this.leaveMatchWorld();
    this.currentState = this.currentRoom ? "room" : "lobby";
  }

  private send(write: (w: BitWriter) => void): void {
    const world = this.world?.alive ? _worldOf(this.world) : null;
    const session = world ? netSession(world) : null;
    if (!session?.serverPeer) {
      this.error = "The lobby isn't connected.";
      return;
    }
    const w = createBitWriter();
    write(w);
    session.send(LOBBY_C2S, "server", "reliable", w.finish());
  }

  // --- each frame -------------------------------------------------------------------------------

  /** `engine.LobbyClient`, in the hidden World: lobby messages, the connection and the match World. */
  update(world: World): void {
    const session = netSession(world);
    const peer = session?.serverPeer ?? null;
    if (peer?.state === "open") this.wasOpen = true;
    if (!peer || peer.state === "closed") {
      const reason = session?.closed.at(-1)?.reason ?? "the connection closed";
      this.fail(this.wasOpen ? `Lost the lobby connection: ${reason}` : `Couldn't connect to the lobby: ${reason}`);
      return;
    }
    for (const m of session!.drain(LOBBY_S2C)) {
      try {
        const r = m.reader();
        const op = r.readVarUint();
        if (op === S2C.state) {
          const view = readView(r);
          this.roomList = view.rooms;
          this.currentRoom = view.room;
          this.slot = view.slot;
          this.myName = view.name;
        } else if (op === S2C.error) {
          this.error = r.readString();
        } else if (op === S2C.match) {
          this.startMatch(readMatch(r));
        } else if (op === S2C.matchEnd) {
          const id = r.readVarUint();
          readMap(r); // the results are in the room's view too
          if (this.match?.id === id) this.leaveMatchWorld();
        }
      } catch (err) {
        this.error = `The lobby sent something unreadable: ${(err as Error).message}`;
      }
    }
    this.watchMatch();
    if (this.match) this.currentState = "match";
    else if (!this.wasOpen) this.currentState = "connecting";
    else if (!this.currentRoom) this.currentState = "lobby";
    else this.currentState = this.currentRoom.state === "waiting" ? "room" : "starting";
  }

  private startMatch(m: MatchTicket): void {
    const engine = this.engine;
    if (!engine) return;
    this.leaveMatchWorld();
    if (!m.clientTemplate) {
      this.error = "The lobby has no clientTemplate, so this page can't join its match.";
      return;
    }
    let handle: WorldHandle;
    const name = freeWorldName(engine, `Match ${m.matchId} Client`);
    try {
      // Held at its first scene's swap: it gets ready behind the screen, and plays until then so it can
      // hear which scene to load (ADR 0616, 0615).
      handle = engine.createWorld({ ...templateConfig(engine._declaredBootstrap ?? undefined, m.clientTemplate), name, start: "held" });
    } catch (err) {
      this.error = `Couldn't create the match client World from template "${m.clientTemplate}": ${(err as Error).message}`;
      return;
    }
    const match: MatchWorld = { handle, id: m.matchId, wasOpen: false, bringing: false, shown: false, progress: null, unwatch: null };
    this.match = match;
    const view = engine._viewStates().find((s) => s.name === name);
    // No other World had the main view, so it took it at creation: it's on screen already, nothing to hide behind.
    if (view?.renders && !view.mainView) {
      try {
        engine._prepareView(name); // drawn hidden, at the main view's size, until it takes the screen
      } catch (err) {
        console.warn(`[myco] The match World couldn't get a hidden view: ${(err as Error).message}`);
      }
    }
    match.unwatch = handle.onChange((change) => this.matchChanged(engine, match, change));
    try {
      handle.connect(this.matchAddress(m), m.transport, { ticket: m.ticket });
    } catch (err) {
      this.error = `Couldn't join the match: ${(err as Error).message}`;
      this.leaveMatchWorld();
      return;
    }
  }

  /** The match World's lifecycle moved (at the end of its frame): bring it in once its scene is held, show it once it plays. */
  private matchChanged(engine: WorldOwner, match: MatchWorld, change: WorldChange): void {
    if (this.match !== match || !match.handle.alive) return;
    if (this.arenaFailed(match)) return;
    if (change.state === "held" && !match.bringing) {
      match.bringing = true;
      void this.bringIn(match);
    } else if (change.state === "playing" && change.previous === "activating" && !match.shown) {
      match.shown = true;
      this.takeScreen(engine, match.handle); // in this listener, so before the next frame
    }
  }

  /**
   * Whether the match World's arena load failed before it swapped in (it never got held): then there's nothing to show,
   * so it says so and leaves instead of loading forever. It reads the load itself (ADR 0662), the newest holding load
   * (the arena the server named; a replacement replaces it), not a loading-flag edge, which another load in flight hides.
   */
  private arenaFailed(match: MatchWorld): boolean {
    if (match.bringing || match.shown || !match.handle.alive) return false;
    const arena = _worldOf(match.handle)?._lifecycle.lastHoldingLoad;
    if (!arena || arena.error == null) return false;
    this.error = `The match couldn't load its arena; see the console.`;
    console.warn(`[myco] ${this.error}`);
    this.leaveMatchWorld();
    return true;
  }

  /** Wait for the held match World's readiness (shaders, lighting, a clean frame), then activate it. */
  private async bringIn(match: MatchWorld): Promise<void> {
    const handle = match.handle;
    try {
      try {
        await handle.whenReady();
      } catch (err) {
        if (endedByLeaving(err)) throw err;
        // Its scene swapped in; what didn't get ready compiles when first drawn. Better shown than stuck.
        console.warn(`[myco] The match World "${handle.name}" didn't get ready: ${(err as Error).message}. Showing it anyway.`);
      }
      if (this.match !== match || !handle.alive) return;
      await handle.activate(); // the screen changes hands in `matchChanged`, when it's playing
    } catch (err) {
      if (this.match !== match || endedByLeaving(err)) return; // left or cancelled mid-load
      this.error = `The match couldn't start: ${(err as Error).message}`;
      console.warn(`[myco] ${this.error}`);
    }
  }

  /** The match's address from here: over a URL, the lobby's URL with the match's path (so proxies and wss:// carry over). */
  private matchAddress(m: MatchTicket): string {
    if (m.transport === this.transport && /^wss?:\/\//i.test(this.address)) {
      try {
        const url = new URL(this.address);
        url.pathname = m.path;
        url.search = "";
        return url.toString();
      } catch {
        // Fall through to the server's address.
      }
    }
    return m.address;
  }

  /** The match client World's connection went: back to the room. */
  private watchMatch(): void {
    const match = this.match;
    if (!match) return;
    const world = _worldOf(match.handle);
    if (!world) {
      this.leaveMatchWorld();
      return;
    }
    const session = netSession(world);
    const peer = session?.serverPeer ?? null;
    if (peer?.state === "open") match.wasOpen = true;
    if (this.arenaFailed(match)) return;
    if (!peer || peer.state === "closed") {
      const reason = session?.closed.at(-1)?.reason ?? "";
      if (reason && !match.wasOpen) this.error = `Couldn't join the match: ${reason}`;
      this.leaveMatchWorld();
    }
  }

  /** Give the match World the screen, then pause the page's other rendering Worlds, fading their sound out. */
  private takeScreen(engine: WorldOwner, match: WorldHandle): void {
    const states = engine._viewStates();
    // The Engine hands its main view, and local input with it, to the match World (an Engine draws
    // one World per surface, ADR 0032): it fills the screen as the menu did, in the editor's game
    // view and the player alike. The view comes back when the match World goes. It's handed over
    // before the menu pauses: by then nobody is looking at the menu (ADR 0615).
    if (states.find((s) => s.name === match.name)?.renders) {
      try {
        this.detachView = engine._handView(match.name);
      } catch (err) {
        console.warn(`[myco] The match World couldn't take the screen: ${(err as Error).message}`);
      }
    }
    for (const s of states) {
      const handle = engine.findWorld(s.name);
      if (!handle || handle === match || handle.hasTag(LOBBY_CLIENT_TAG) || !s.renders || s.state !== "playing" || handle.hasTag("server")) continue;
      handle.pause({ audioFadeMs: 300 }); // its sounds fade and pause, its network stays connected (ADR 0615)
      this.paused.push(handle);
    }
  }

  private leaveMatchWorld(): void {
    const match = this.match;
    this.match = null;
    match?.unwatch?.();
    this.detachView?.();
    this.detachView = null;
    if (match?.handle.alive) {
      // Still loading behind the screen: unload it (its pending load, readiness and activation reject with
      // WorldUnloadedError, which `bringIn` expects). On screen: tear it down now, so the view and the menu
      // come back this frame.
      if (match.shown) match.handle.destroy();
      else void match.handle.unload().catch((err: unknown) => console.warn(`[myco] The match World couldn't unload: ${(err as Error).message}`));
    }
    for (const h of this.paused.splice(0)) if (h.alive) h.resume();
  }

  private fail(reason: string): void {
    this.error = reason;
    this.leaveMatchWorld();
    const world = this.world;
    this.world = null;
    if (world?.alive) world.destroy();
    this.reset("offline");
    this.error = reason;
  }

  private reset(state: LobbyState): void {
    this.currentState = state;
    this.roomList = [];
    this.currentRoom = null;
    this.slot = -1;
    this.wasOpen = false;
  }

  /** The hidden World went with its Engine: offline. */
  private checkAlive(): void {
    if (this.world && !this.world.alive) {
      this.world = null;
      this.leaveMatchWorld();
      this.reset("offline");
    }
  }
}

/** `base`, or `base 2`, `base 3`… if a World of that name exists. */
function freeWorldName(engine: WorldOwner, base: string): string {
  return uniqueName(base, (n) => engine._world(n) !== null);
}

/**
 * Lobbies and matchmaking (ADR 0068), client side: static and page-wide, usable from any World.
 * Menus poll its state.
 *
 * ```ts
 * Lobby.connect("ws://play.example.com:7777", { name: "Anne" });  // or "local"
 * Lobby.quickMatch({ arena: "bay" });
 * if (Lobby.state === "room") Lobby.setReady(true);
 * ```
 */
export class Lobby {
  private constructor() {}

  /** The page-wide client. */
  private static readonly client = new LobbyClient();

  /** Turn on the lobby service in a server World (as a World config's `"lobby"` does). */
  static host(world: WorldHandle, options: LobbyOptions): void {
    const w = _worldOf(world);
    if (!w) throw new Error(`Lobby.host: World "${world.name}" isn't a live World of an Engine.`);
    hostLobby(w, options);
  }

  /** Connect to a lobby server (`"ws://host:7777"`), or `"local"` to run the project's lobby World in this page. Returns at once. */
  static connect(address: string, profile: LobbyProfile, options?: LobbyConnectOptions): void {
    Lobby.client.connect(address, profile, options);
  }

  static disconnect(): void {
    Lobby.client.disconnect();
  }

  /** `"offline" | "connecting" | "lobby" | "room" | "starting" | "match"`. */
  static get state(): LobbyState {
    return Lobby.client.state;
  }

  /** The last refusal or disconnect reason ("" for none). */
  static get error(): string {
    return Lobby.client.error;
  }

  /** Public rooms: code, name, member count, settings. */
  static get rooms(): readonly LobbyRoomInfo[] {
    return Lobby.client.rooms;
  }

  /** The room the player is in (members, ready flags, host, settings, countdown), or null. */
  static get room(): LobbyRoom | null {
    return Lobby.client.room;
  }

  /** The player's slot and whether they host their room, or null outside a room. */
  static get me(): LobbyMe | null {
    return Lobby.client.me;
  }

  /** The match client World while a match plays, else null. */
  static get matchWorld(): WorldHandle | null {
    return Lobby.client.matchWorld;
  }

  /**
   * While a match loads behind the menu (ADR 0616): how far it has come (`progress` 0..1, `phase`), for a
   * loading bar. Non-null from the lobby starting the match until the match World takes the screen.
   */
  static get matchLoading(): LoadProgress | null {
    return Lobby.client.matchLoading;
  }

  static quickMatch(settings?: Readonly<Record<string, string>>): void {
    Lobby.client.quickMatch(settings);
  }

  static createRoom(options?: { name?: string; public?: boolean; settings?: Readonly<Record<string, string>> }): void {
    Lobby.client.createRoom(options);
  }

  static joinRoom(code: string): void {
    Lobby.client.joinRoom(code);
  }

  static leaveRoom(): void {
    Lobby.client.leaveRoom();
  }

  static setReady(ready: boolean): void {
    Lobby.client.setReady(ready);
  }

  /** Host only. */
  static setSetting(key: string, value: string): void {
    Lobby.client.setSetting(key, value);
  }

  /** Host only. */
  static kick(slot: number): void {
    Lobby.client.kick(slot);
  }

  /** Host only: start once the room has `minPlayers`. */
  static start(): void {
    Lobby.client.start();
  }

  /** Leave the running match and go back to the room. */
  static leaveMatch(): void {
    Lobby.client.leaveMatch();
  }
}

// One built-in for every part of the lobby, in every World (it does nothing in most): a lobby
// server World's rooms (hosted from its config on its first frame), a match World's players, and a
// hidden lobby client World's messages. After the network receive, so this frame's messages are in,
// and before replication's receive (an order that used to follow from which module loaded first).
defineBuiltinSystem({
  name: "engine.Lobby",
  group: SimulationSystemGroup,
  after: ["engine.NetReceive"],
  before: ["engine.ReplicationReceive", "engine.UpdateScripts"],
  onUpdate: ({ world }) => {
    (lobbyServerOf(world) ?? lobbyFromConfig(world))?.update();
    _matchOf(world)?.update();
    clients.get(world)?.update(world);
  },
});

