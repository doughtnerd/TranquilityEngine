/**
 * World handles (ADR 0032): the only cross-World API. A handle controls a World's lifetime and
 * setup (scenes, systems, pausing) but never exposes its nodes, so Worlds stay isolated.
 */
import { connectWorld, connectWorlds, listenWorld } from "../net/links";
import { netSession } from "../net/session";
import { SceneManager } from "../scene/SceneManager";
import { World } from "../core/World";
import type { WorldHandle, WorldLoadOptions, WorldTag } from "../core/worlds";
import type { WorldChange, WorldState } from "../core/worldLifecycle";
import type { LoadProgress } from "../core/loadProgress";
import { _releaseWorldServices } from "../core/worldServices";
import type { WorldOwner } from "../core/worldOwner";
import { _registerWorldHandle } from "../core/worldHandles";

/** One warning a page about pausing the World the player is looking at (ADR 0548). */
let warnedPause = false;

/** @internal One per World, made by its Engine. */
export class WorldHandleImpl implements WorldHandle {
  /** @internal Set by the Engine when the World is destroyed. */
  _alive = true;
  // A true private field: nothing reachable from a handle leads to the World's nodes.
  readonly #world: World;
  readonly #owner: WorldOwner;

  /** @internal */
  constructor(world: World, owner: WorldOwner) {
    this.#world = world;
    this.#owner = owner;
    _registerWorldHandle(this, world);
  }

  get name(): string {
    return this.#world.name;
  }

  get tags(): readonly WorldTag[] {
    return this.#world.worldTags;
  }

  get alive(): boolean {
    return this._alive && this.#world._lifecycle.alive;
  }

  get state(): WorldState {
    return this.#world._lifecycle.state;
  }

  get loading(): boolean {
    return this.#world._lifecycle.loading;
  }

  get ready(): boolean {
    return this.#world._lifecycle.ready;
  }

  get holdPending(): boolean {
    return this.#world._lifecycle.holdPending;
  }

  get loadProgress(): LoadProgress | null {
    return this.#world._lifecycle.loadProgress;
  }

  /** @deprecated Use `state === "paused"`. */
  get paused(): boolean {
    return this.#world._lifecycle.state === "paused";
  }

  hasTag(tag: WorldTag): boolean {
    return this.#world.worldTags.includes(tag);
  }

  async load(path: string, options: WorldLoadOptions = {}): Promise<void> {
    const world = this.live();
    await World._runIn(world, () => SceneManager.load(path, options));
  }

  /** @deprecated Use `load(path, options)`. */
  loadScene(path: string, options: { additive?: boolean } = {}): Promise<void> {
    return this.load(path, options.additive ? { additive: true } : {});
  }

  whenReady(): Promise<void> {
    if (!this.alive) return Promise.reject(new Error(`World "${this.name}" has been unloaded; whenReady() can't be used on it.`));
    return this.#world._lifecycle.whenReady();
  }

  activate(): Promise<void> {
    return this.live()._lifecycle.activate();
  }

  onChange(listener: (change: WorldChange) => void): () => void {
    const listeners = this.#world._lifecycleListeners;
    if (this.#world._lifecycle.state === "destroyed") return () => {};
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }

  addSystem(name: string): void {
    this.live().addSystem(name);
  }

  removeSystem(name: string): void {
    this.live().removeSystem(name);
  }

  systems(): readonly string[] {
    return this.live().systemNames();
  }

  /**
   * Join this World (the client) to `server` over a transport (ADR 0033), as a bootstrap link does.
   * `server` may belong to another Engine in the same page. Over loopback the client is connecting
   * when this returns (an address is made up unless `options.address` is given); over a transport
   * that listens asynchronously (WebSocket, in Node) it connects once the server listens, and a
   * failure is logged. Either way the connection opens over the next frames: watch for the client's
   * `Connection` node to become `open`.
   *
   * `server` can instead be an address (ADR 0036): a server in another process, such as a
   * dedicated server, e.g. `connect("ws://localhost:7777", "websocket")`.
   */
  connect(server: WorldHandle | string, transport: string, options: Record<string, unknown> = {}): void {
    const world = this.live();
    if (typeof server === "string") {
      connectWorld(world, transport, { ...options, url: server, address: server });
      return;
    }
    if (!(server instanceof WorldHandleImpl) || !server.alive) throw new Error(`Can't connect World "${this.name}" to "${server.name}": it isn't a live World.`);
    if (this.#owner._linkedServer(world) === server.#world) {
      console.warn(`[myco] World "${this.name}" is already connected to "${server.name}" by a link in the project's bootstrap; connect() did nothing.`);
      return;
    }
    connectWorlds(world, server.#world, transport, options).catch((err) =>
      console.error(`[myco] Connecting World "${this.name}" to "${server.name}" over "${transport}" failed:`, err),
    );
  }

  /**
   * Make this World a server and start listening over a transport (ADR 0067), as a bootstrap link
   * does for its server: e.g. a match World created at runtime. Resolves with the address clients
   * connect to (`ws://localhost:7777/match/3`, or a loopback address) and rejects with the reason
   * listening failed. `options` are a link's listen options: `port`, `host`, `path`, `address`,
   * `maxConnections`, `handshakeTimeoutMs`, `idleTimeoutMs`. Over WebSocket in Node, Worlds that
   * listen on the same port share it, each at its own `path`; on the dedicated server a listen
   * without a port uses the server's (`--port`). Over loopback, a `path` makes the address unique.
   *
   * Throws if the World is a network client, or already listens over that transport at that
   * address. Browsers can't listen over WebSocket: that rejects, saying so.
   */
  listen(transport: string, options: Record<string, unknown> = {}): Promise<string> {
    const world = this.live();
    const session = netSession(world);
    if (session?.isClient) throw new Error(`World "${this.name}" is a network client; a World can't be both a server and a client yet.`);
    let already = false;
    try {
      already = !!session?.listensAt(transport, options);
    } catch {
      // No address for it: listenWorld below rejects with the reason.
    }
    if (already) throw new Error(`World "${this.name}" already listens over "${transport}" there (${session!.listening().map((l) => l.address).join(", ") || "still starting"}).`);
    try {
      return listenWorld(world, transport, options);
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  /** Where this World listens (ADR 0067): one address per `listen` or link that has finished starting. Empty if it isn't a server. */
  addresses(): readonly string[] {
    if (!this._alive) return [];
    return netSession(this.#world)?.listening().map((l) => l.address) ?? [];
  }

  pause(options: { audioFadeMs?: number } = {}): void {
    const world = this.live();
    world._lifecycle.pause(options);
    if (!warnedPause && this.#owner._viewStates().some((v) => v.name === world.name && v.mainView && v.takesInput)) {
      warnedPause = true;
      console.warn(`[myco] Pausing World "${world.name}" stops its input and UI too. For a pause menu, set Time.timeScale = 0 instead; pause() is for a World nobody is looking at (ADR 0548).`);
    }
  }

  resume(): void {
    this.live()._lifecycle.resume();
  }

  unload(): Promise<void> {
    if (this.#unloading) return this.#unloading;
    if (!this.alive) return Promise.resolve();
    const world = this.#world;
    // Worlds already unloading don't count: two unloads at once mustn't take the Engine's last World.
    if (this.#owner.worlds().filter((h) => h.alive).length <= 1) throw new Error(`Can't unload World "${world.name}": it's the Engine's last World. Dispose the Engine instead.`);
    world._lifecycle.unload(); // alive is false from here; its loads and waits end
    this.#unloading = (async () => {
      await _releaseWorldServices(world); // the audio's fade, on the audio thread
      if (!this._alive) return; // destroyed meanwhile
      await new Promise<void>((resolve) => {
        const off = this.onChange((c) => c.state === "destroyed" && (off(), resolve()));
        this.#owner._destroyWorld(world); // at the end of its frame, or now
        if ((world._lifecycle.state as string) === "destroyed") resolve();
      });
    })();
    return this.#unloading;
  }

  /** @deprecated Use `unload()`. Tears the World down at once, without the audio fade. */
  destroy(): void {
    const world = this.#world;
    if (!this._alive) throw new Error(`World "${this.name}" has been unloaded.`);
    this.#owner._destroyWorld(world);
  }

  #unloading: Promise<void> | null = null;

  private live(): World {
    if (!this.alive) throw new Error(`World "${this.name}" has been unloaded.`);
    return this.#world;
  }
}
