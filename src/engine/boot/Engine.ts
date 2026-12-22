import { Input } from "../input/Input";
import type { StorageBackend } from "../platform/Storage";
import { createRenderSurface } from "../render/createRenderSurface";
import type { AssetSource } from "../scene/Assets";
import { SceneManager } from "../scene/SceneManager";
import { BootstrapError, bootstrapLinks, resolveBootstrap, templateConfig, type ResolveBootstrapOptions } from "../core/bootstrap";
import { wantsToRender } from "../core/bootstrapTopology";
import type { AudioSettings } from "../audio/settings";
import { onAudioConfigured } from "../audio/audioConfigure";
import { resolveSettings, validateBootstrap, type ProjectSettings, type ProjectSettingsInput } from "../core/settings";
import "../settingsSections"; // every built-in domain's project.json section (ADR 0509)
import "../render/partitionPorts"; // world partition's camera source and tier budgets (ADR 0786)
import type { AutoQuality } from "../render/autoQuality";
import { LinkApplier, type LinkedWorldAction } from "./linkApplier";
import { bootProject } from "./projectBoot";
import type { ProjectContext } from "./projectContext";
import { ViewAllocator } from "./viewAllocator";
import { SettingsHold } from "./settingsHold";
import { Graphics } from "../render/Graphics";
import { listSystemCatalog } from "../core/systems";
import { onceWarner } from "../core/onceWarnings";
import { World, type WorldKind } from "../core/World";
import { notifyEngineLifecycle } from "../core/engineLifecycle";
import { WorldHandleImpl } from "./WorldHandle";
import type { ListenDefaults, WorldOwner, WorldViewState } from "../core/worldOwner";
import { DEFAULT_WORLD_TAGS, type Bootstrap, type BootstrapConfig, type BootstrapEngine, type BootstrapSetting, type LinkConfig, type WorldConfig, type WorldHandle } from "../core/worlds";

export type { WorldViewState } from "../core/worldOwner";

export interface EngineOptions {
  /** Project settings (usually the game's `project.json`). */
  project?: ProjectSettingsInput;
  /**
   * Asset sources, e.g. `Assets.fromGlob(import.meta.glob("./**\/*.png", { eager: true, import: "default" }))`.
   * Registered while the Engine lives; `dispose()` removes them (ADR 0319).
   */
  assets?: AssetSource | AssetSource[];
  /** Element the canvas is placed in. Omit (or pass `headless: true`) to run without rendering. */
  container?: HTMLElement;
  headless?: boolean;
  /**
   * @internal ADR 0341: an audio-only Engine (the Audio Studio's runtime): it draws nothing (as `headless`), but its
   * Worlds play sound as the World with the view does, so the audio plugin listens to and mixes them.
   */
  audioOnly?: boolean;
  /**
   * @internal The game launch (`launchGame`, ADR 0236) fills the default World with the entry scene after the Engine is
   * made: its autoloads wait for that scene (they start after its preparation, ADR 0351 §9), not the World's creation.
   */
  autoloadsWithFirstScene?: boolean;
  /** Storage backend for saves/settings (ADR 0024). Defaults to files under Tauri, IndexedDB in browsers, memory when headless. */
  storage?: StorageBackend;
  /**
   * "runtime" for games (default); "editor" for the scene editor's Editor World (ADR 0016, 0022).
   * Without a `bootstrap` option, an editor (or server) Engine gets that one World and ignores the
   * project's bootstrap.
   */
  kind?: WorldKind;
  /**
   * Graphics quality (ADR 0050, 0055): `"player"` (default) activates the player's saved tier, or
   * detects one when the project allows it; `"keep"` leaves the active tier alone (the editor's
   * Play mode, so its previewed tier stays).
   */
  quality?: "player" | "keep";
  /**
   * Which Worlds to create (ADR 0032): a declarative config or a code bootstrap. Default: the
   * project's `bootstrap` setting, else the default bootstrap (one World).
   */
  bootstrap?: BootstrapSetting | Bootstrap;
  /**
   * Imports a code bootstrap's script (`"bootstrap": "scripts/Bootstrap.ts"`) and returns its
   * `bootstrap` export. The editor passes its script loader (ADR 0030); games import the function
   * and pass it as `bootstrap` instead.
   */
  loadScript?: ResolveBootstrapOptions["loadScript"];
}

/**
 * @internal Editor: the Engine's timings while play mode's Stats show (`_setTiming`), in milliseconds.
 * `frame`: the frame's real delta time and how long the whole step took; `world`: one World's
 * fixed steps (with start()), update and lateUpdate (with transform propagation), and render sync and render.
 */
export interface EngineTiming {
  frame(dtMs: number, stepMs: number): void;
  world(name: string, fixedMs: number, updateMs: number, renderMs: number): void;
}

/**
 * Owns the Worlds and drives them frame by frame (ADR 0011, 0032). A bootstrap creates the
 * start-up Worlds; game code creates more at runtime through handles. `engine.world` is the
 * default World: the first one the bootstrap made.
 *
 * ```ts
 * const engine = await Engine.create({ container, project, assets });
 * await SceneManager.load("scenes/main.scene.json");
 * engine.start();
 * ```
 */
export class Engine implements BootstrapEngine, WorldOwner {
  readonly settings: ProjectSettings;
  /**
   * @internal The declared bootstrap (ADR 0281), decided here once: the declarative bootstrap passed
   * to `Engine.create`, else `project.json`'s when that's declarative, else null. World templates
   * (`createWorld("Match")`, a lobby's match Worlds) are looked up in it, and lobbies are found in it.
   */
  readonly _declaredBootstrap: BootstrapConfig | null;
  /** @internal Loopback addresses made up for this Engine's Worlds start with it (ADR 0067). */
  readonly _loopbackPrefix = `engine-${nextEngineNumber++}`;
  /** Defaults for listens without a port or host, per transport (ADR 0255): the dedicated server sets them. */
  private readonly listenDefaults = new Map<string, ListenDefaults>();
  private defaultWorld: World | null = null;
  /** Live Worlds, in creation (and step) order. */
  private readonly list: World[] = [];
  private readonly handles = new Map<World, WorldHandleImpl>();
  /** Which surface and which input target each World has (ADR 0034, 0068, 0238). */
  private readonly views: ViewAllocator;
  /** Each World's config as it was created (for editor tools). */
  private readonly configs = new Map<World, WorldConfig>();
  /** Scene loads of the start-up Worlds, which `Engine.create` waits for; null once it's done. */
  private starting: Promise<void>[] | null = [];
  /** The declarative bootstrap's links (ADR 0033, 0062). */
  private readonly links = new LinkApplier({ find: (name) => this._world(name), alive: (world) => this.handles.has(world) });
  private rafId = 0;
  /** Automatic quality (ADR 0055, 0322): watches the first seconds of play and steps the tier down if they're slow. */
  private autoQuality: AutoQuality | null = null;
  /** ADR 0821 (gap 17): Worlds in play whose step waits while their surface makes a new quality tier's shaders. */
  private readonly settling = new SettingsHold<World>();
  /** The process globals this Engine registered (ADR 0319), released by `dispose`. */
  private context: ProjectContext | null = null;
  private lastTime = 0;
  /** @internal ADR 0615: real seconds this Engine has stepped, every World's `Time.realtimeSinceStartup`. */
  _realtime = 0;
  private running = false;
  /** Bumped by each `start()`: a frame callback of an earlier loop (stopped and started again inside a frame) ends. */
  private loopGeneration = 0;
  /** A frame that threw, logged once per message (ADR 0635): the loop goes on. */
  private readonly warnFrameThrew = onceWarner({ prefix: "[myco] ", log: (m) => console.error(m) });
  /** @internal Editor: gets timings while set (play mode's Stats); null costs one check per phase. */
  private timing: EngineTiming | null = null;
  /** Hooks around each frame (the debug link, ADR 0376), in the order added. */
  private readonly frameHooks: EngineFrameHook[] = [];

  private disposed = false;

  private constructor(private readonly options: EngineOptions) {
    this.settings = resolveSettings(options.project ?? {});
    this._declaredBootstrap = declarative(options.bootstrap) ?? declarative(this.settings.bootstrap);
    this.views = new ViewAllocator({
      container: options.headless || options.audioOnly ? null : (options.container ?? null),
      createSurface: (element, world) => createRenderSurface(element, world.settings, world.kind),
      input: Input,
    });
  }

  /** @internal Set by the public `myco` module (ADR 0135): turns on the first-party plugins when no host (player, server, editor) has activated any. */
  static _defaultPlugins: (() => void) | null = null;

  /**
   * @internal ADR 0157 (A0.8): called with the project's `audio` settings each time an `Engine.create` reconfigures
   * the one mixer (the editor's Engine, then play mode's), so the audio core's page host can remap live voices'
   * buses. Only the core registers (once its host loaded); the `"babylon"` path has no listener. Returns the removal.
   * The registry lives in `../audio/audioConfigure` so the audio plugin can listen without importing this file.
   */
  static _onAudioConfigured(listener: (settings: AudioSettings) => void): () => void {
    return onAudioConfigured(listener);
  }

  static async create(options: EngineOptions = {}): Promise<Engine> {
    Engine._defaultPlugins?.();
    const engine = new Engine(options);
    const kind = options.kind ?? "runtime";
    notifyEngineLifecycle("created", kind);
    // The editor's Engine holds just the Editor World unless it's told otherwise (ADR 0022).
    const ownWorld = kind !== "runtime" && options.bootstrap === undefined;
    const setting = options.bootstrap ?? engine.settings.bootstrap;
    try {
      const booted = await bootProject(engine.settings, {
        project: options.project,
        assets: options.assets,
        storage: options.storage,
        draws: !options.headless && !options.audioOnly && !!options.container,
        kind,
        quality: options.quality ?? "player",
      });
      engine.context = booted.context;
      engine.autoQuality = booted.autoQuality;
      const bootstrap: Bootstrap = ownWorld ? (e) => void e.createWorld(KIND_WORLDS[kind]) : await resolveBootstrap(setting, { loadScript: options.loadScript });
      await bootstrap(engine);
      const starting = engine.starting!;
      engine.starting = null;
      if (!engine.defaultWorld) throw new Error("The bootstrap created no Worlds.");
      // A declarative bootstrap's links (ADR 0033, 0062): each `from` World connects to its `to`
      // World once both exist. Links naming a Spawnable World (a template) apply when it's created.
      await engine.links.startUp(ownWorld ? [] : bootstrapLinks(setting));
      await Promise.all(starting);
    } catch (err) {
      engine.dispose(); // no half-made Engine left holding a canvas, input listeners or its project context
      throw err;
    }
    World.active = engine.defaultWorld;
    return engine;
  }

  /** The default World: the first one the bootstrap created (the next one, if that's destroyed). */
  get world(): World {
    if (!this.defaultWorld) throw new Error("This Engine has no Worlds yet.");
    return this.defaultWorld;
  }

  /**
   * Create a World in the Engine that's running the current World (ADR 0032), e.g. from a menu's
   * "Host" button. `config` is a WorldConfig or the name of a bootstrap template.
   */
  static createWorld(config: WorldConfig | string): WorldHandle {
    return Engine.current().createWorld(config);
  }

  /** A handle on a World of the current World's Engine, by name, or null. */
  static findWorld(name: string): WorldHandle | null {
    return Engine.current().findWorld(name);
  }

  private static current(): Engine {
    const engine = World.require()._owner;
    if (!(engine instanceof Engine)) throw new Error("The current World doesn't belong to an Engine.");
    return engine;
  }

  /**
   * Create a World in this Engine. See `Engine.createWorld`. Its scenes load in the background
   * (`Engine.create` waits for the start-up Worlds'), and it steps from the next frame on.
   */
  createWorld(config: WorldConfig | string): WorldHandle {
    const c = this.resolveConfig(config);
    // Check everything before anything changes, so a bad config leaves the Engine as it was.
    const problems = validateBootstrap({ worlds: [c] }, listSystemCatalog()).map((p) => p.replace(/^bootstrap\.worlds\[0\]/, "World config"));
    if (this.list.some((w) => w.name === c.name)) problems.push(`There's already a World named "${c.name}" in this Engine.`);
    if (c.start === "held" && (c.tags ?? DEFAULT_WORLD_TAGS).includes("server")) problems.push(`World config: start "held" isn't allowed on a server World; holding it would drop every client (ADR 0615).`);
    if (problems.length > 0) throw new BootstrapError(`Can't create the World "${c.name}"`, problems);

    const tags = c.tags ?? DEFAULT_WORLD_TAGS;
    const kind: WorldKind = tags.includes("editor") ? "editor" : tags.includes("server") ? "server" : "runtime";
    const world = new World(kind, this.settings, { name: c.name, tags });
    world._owner = this;
    // ADR 0615: real time is the Engine's from the start, so a World made later doesn't see it jump on its first
    // frame (its network session times handshakes and pings by it).
    world.time.realtimeSinceStartup = this._realtime;
    world._audioOnly = this.options.audioOnly === true;
    if (c.tickRate !== undefined) world.time.fixedDeltaTime = 1 / c.tickRate;
    if (c.timeScale !== undefined) world.time.timeScale = c.timeScale;
    world._lifecycle.configure({ start: c.start, activationBudgetMs: c.activationBudgetMs });

    // Tags decide the rest of its systems, and keep deciding as the catalog changes (ADR 0032):
    // only the World's own choices are recorded.
    for (const name of c.systems?.include ?? []) world.addSystem(name);
    for (const name of c.systems?.exclude ?? []) world.removeSystem(name);

    this.configs.set(world, c);

    const handle = new WorldHandleImpl(world, this);
    this.handles.set(world, handle);
    this.list.push(world);
    const first = !this.defaultWorld;
    if (first) this.defaultWorld = world;
    // A server World doesn't want the view unless it asks; any other World does unless it says no.
    this.views.add(world, { renders: wantsToRender({ renders: c.renders, tags }), input: c.input });

    // Autoloads are game-wide nodes (a GameManager, say): they go in the default World only. With a first scene they
    // start with it, after its preparation (its services, the audio's preload packages: a music prefab's sounds in a
    // preloaded package played before it loaded, and were refused); without one, now.
    const scenes = c.scenes ?? [];
    const waitForScene = scenes.length > 0 || (c.scenes === undefined && this.options.autoloadsWithFirstScene === true);
    if (first && !waitForScene) World._runIn(world, () => SceneManager.loadAutoloads(world));
    else if (first) world._autoloadsPending = true;
    let loading = Promise.resolve();
    scenes.forEach((path, i) => {
      loading = loading.then(() => (handle.alive ? handle.loadScene(path, { additive: i > 0 }) : undefined));
    });
    if (first && scenes.length > 0) {
      // The first scene failed to load: the autoloads still come.
      loading = loading.catch((err: unknown) => {
        if (world._autoloadsPending && handle.alive) World._runIn(world, () => SceneManager.loadAutoloads(world));
        throw err;
      });
    }
    if (this.starting) this.starting.push(loading);
    else loading.catch((err) => console.error(`[myco] World "${c.name}" couldn't load its scenes:`, err));
    // Links this World completes (ADR 0062); the start-up Worlds' are applied by `Engine.create`, once they all exist.
    if (!this.starting) this.links.worldCreated(world);
    return handle;
  }

  /**
   * @internal The server World a link connected `client` to, while that connection lasts or is
   * still being made (`WorldHandle.connect` skips connecting them again).
   */
  _linkedServer(client: World): World | null {
    return this.links.linkedServer(client);
  }

  /**
   * @internal The dedicated server (ADR 0323): call `act` for each World created at runtime that one
   * of `links` names as its server, at the start of the next frame (`LinkApplier.watch`). Returns the removal.
   */
  _watchLinks(links: readonly LinkConfig[], act: LinkedWorldAction): () => void {
    return this.links.watch(links, act);
  }

  /** A handle on one of this Engine's Worlds, by name, or null. */
  findWorld(name: string): WorldHandle | null {
    const world = this.list.find((w) => w.name === name);
    return world ? this.handles.get(world)! : null;
  }

  /** @internal The handle on one of this Engine's Worlds, or null (`Component.world`, ADR 0132). */
  _handleOf(world: World): WorldHandle | null {
    return this.handles.get(world) ?? null;
  }

  /** Handles on every World, in creation (and step) order. For the editor and bootstraps, not game scripts. */
  worlds(): readonly WorldHandle[] {
    return this.list.map((w) => this.handles.get(w)!);
  }

  /** A WorldConfig as given, or the declared bootstrap's template by name (validated). */
  private resolveConfig(config: WorldConfig | string): WorldConfig {
    return typeof config === "string" ? templateConfig(this._declaredBootstrap ?? undefined, config) : config;
  }

  /** @internal Create a World from the declared bootstrap's template `template`, named `name` (a lobby's match Worlds, ADR 0068). */
  _createFromTemplate(template: string, name: string): WorldHandle {
    return this.createWorld({ ...templateConfig(this._declaredBootstrap ?? undefined, template), name });
  }

  /** @internal Defaults for this Engine's Worlds' listens over `transport` that give no port or host (ADR 0255). */
  _listenDefaults(transport: string): ListenDefaults | undefined {
    return this.listenDefaults.get(transport);
  }

  /**
   * @internal Set (or with null, clear) the default port and host for `transport` listens that give
   * none: the dedicated server sets the WebSocket one to its first server World's port (and `--host`),
   * so Worlds created at runtime that listen without a port share it, by path (ADR 0067).
   */
  _setListenDefaults(transport: string, defaults: ListenDefaults | null): void {
    if (defaults) this.listenDefaults.set(transport, { ...defaults });
    else this.listenDefaults.delete(transport);
  }

  /**
   * @internal Destroy a World and everything in it (`WorldHandle.destroy`). Mid-frame, it stops
   * stepping now and is torn down at the end of its frame. Destroying the default World makes
   * the next one the default; the last World can't be destroyed (dispose the Engine instead).
   */
  _destroyWorld(world: World): void {
    const handle = this.handles.get(world);
    const index = this.list.indexOf(world);
    if (!handle || index < 0) return;
    // ADR 0615: Worlds already unloading don't count, so destroying one beside an unload can't leave no live World.
    if (!this.list.some((w) => w !== world && w._lifecycle.alive)) throw new Error(`Can't destroy World "${world.name}": it's the Engine's last World. Dispose the Engine instead.`);
    handle._alive = false;
    world._lifecycle.unload(); // ADR 0615: its pending loads and waits end now
    this.list.splice(index, 1);
    this.handles.delete(world);
    if (this.defaultWorld === world) this.defaultWorld = this.list[0];
    this.views.retire(world);
    world.atFrameEnd(() => this.tearDown(world));
    if (World.active === world && !world.inFrame) World.active = this.defaultWorld;
  }

  private tearDown(world: World): void {
    world._destroyAll(); // releases its objects from the render surface (`atFrameEnd` runs this with the World current)
    world._lifecycle.destroyed();
    this.configs.delete(world);
    this.views.release(world);
  }

  /** @internal Editor: the live World named `name`, or null. For editor tools; game code goes through handles. */
  _world(name: string): World | null {
    return this.list.find((w) => w.name === name) ?? null;
  }

  /** @internal Editor: the config the live World named `name` was created from, or null. */
  _worldConfig(name: string): Readonly<WorldConfig> | null {
    const world = this._world(name);
    return world ? (this.configs.get(world) ?? null) : null;
  }

  /** @internal Editor: every World's view and input state, in creation order. */
  _viewStates(): WorldViewState[] {
    return this.list.map((w) => ({ name: w.name, ...this.views.state(w), paused: w._frozen || w._lifecycle.state === "paused", frozen: w._frozen, state: w._lifecycle.state }));
  }

  /**
   * @internal Give the main view, and local input with it, to the World named `name` (a lobby's
   * match World over the paused menu, ADR 0068), as if it had always had it: its own surface in
   * the Engine's container, laid out as the main canvas was. The World that had the view keeps its
   * surface, hidden, and isn't drawn meanwhile. Returns a function that hands the view back (a
   * no-op once done); it also comes back when the World given it is destroyed. If the World that
   * had it is destroyed meanwhile, the World given the view keeps it. Hand-overs nest: handing
   * back an outer one hands back the ones over it too.
   */
  _handView(name: string): () => void {
    return this.views.handView(this.requireWorld(name));
  }

  /**
   * @internal Give the World named `name` a hidden surface the size of the main view, drawn each frame
   * (a lobby's match World loading behind the menu, ADR 0616): its frames, held and activating idle
   * frames included, draw there while nobody sees it, and it isn't heard (`World._surfaceHidden`).
   * A later `_handView(name)` shows that surface instead of making one. It goes with the World.
   * Headless, there's no surface, but the World is still marked hidden.
   */
  _prepareView(name: string): void {
    this.views.prepareView(this.requireWorld(name));
  }

  /**
   * @internal Editor: draw the World named `name` to a surface of its own in `element` (a tile of
   * the tiled game view), synced and rendered in that World's frame. Returns a function that
   * removes the surface; it also goes when the World is destroyed, takes the main view, or the
   * Engine is disposed. The main view (ADR 0034) stays as it is: its World can't have a second.
   */
  _attachView(name: string, element: HTMLElement): () => void {
    return this.views.attachView(this.requireWorld(name), element);
  }

  /**
   * @internal Editor: give local input to the World named `name` and take it from the others,
   * except Worlds whose config sets `input` (ADR 0034). Null gives it back to the main view's World.
   */
  _focusInput(name: string | null): void {
    this.views.focusInput(name === null ? null : this.requireWorld(name));
  }

  private requireWorld(name: string): World {
    const world = this._world(name);
    if (!world) throw new Error(`There's no World named "${name}" in this Engine.`);
    return world;
  }

  /** True while the requestAnimationFrame loop is running. */
  get isRunning(): boolean {
    return this.running;
  }

  /**
   * Start the requestAnimationFrame loop. A frame that throws is logged (once per message) and the loop goes on
   * (ADR 0635); stopping and starting again inside a frame leaves one loop, not two.
   */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    const loop = ++this.loopGeneration;
    const frame = (now: number) => {
      if (!this.running || loop !== this.loopGeneration) return;
      const dt = (now - this.lastTime) / 1000;
      this.lastTime = now;
      try {
        this.step(dt);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const detail = err instanceof Error && err.stack ? err.stack : message;
        this.warnFrameThrew(message, `A frame threw (logged once per message; the loop goes on): ${detail}`);
      }
      if (this.running && loop === this.loopGeneration) this.rafId = requestAnimationFrame(frame);
    };
    this.rafId = requestAnimationFrame(frame);
  }

  stop(): void {
    if (!this.running) return; // never started (headless, stepped by hand): nothing to cancel
    this.running = false;
    cancelAnimationFrame(this.rafId);
  }

  /**
   * Advance one frame by `dt` real seconds. Used by the loop; call it directly in tests.
   * As in Unity's player loop, every unpaused World steps once, in creation order, each on its
   * own clock (ADR 0032). Afterwards the default World is current again.
   */
  step(dt: number): void {
    const timing = this.timing;
    const begun = timing ? performance.now() : 0;
    // Not while a quality change gets ready (gap 17): those frames compile, and aren't the tier's frame rate.
    if (this.autoQuality && !this.settling.active && !this.autoQuality.frame(dt)) this.autoQuality = null;
    this.links.beginFrame();
    // 2. Input snapshot: once per Engine frame, shared by the Worlds that take input
    Input.beginFrame();
    for (const hook of [...this.frameHooks]) if (this.frameHooks.includes(hook)) hook.begin?.(dt); // one removed meanwhile isn't run (ADR 0635)
    this._realtime += Math.max(0, dt);
    for (const world of [...this.list]) {
      if (world._frozen || !this.handles.has(world)) continue; // the editor's freeze, or destroyed earlier this frame
      const life = world._lifecycle;
      const surface = this.views.surfaceOf(world);
      // ADR 0821 (gap 17): a game's World waits, drawn without stepping, while its surface gets ready for a quality
      // tier chosen in play, as it waits for a load. The editor's own World keeps answering the mouse instead.
      const settling = life.alive && world.kind === "runtime" && this.settling.holds(world, surface, Graphics._version, Date.now());
      if (settling) world._idleFrame(dt, surface, true);
      else if (life.steps) this.stepWorld(world, dt);
      else if (life.alive) world._idleFrame(dt, surface); // ADR 0615: held, activating, paused
    }
    if (this.defaultWorld) World.active = this.defaultWorld;
    for (const hook of [...this.frameHooks]) if (this.frameHooks.includes(hook)) hook.end?.(dt);
    timing?.frame(dt * 1000, performance.now() - begun);
  }

  /**
   * @internal Runs `hook` around every frame from now on: `begin` after the input snapshot and before any World steps,
   * `end` after the last World; `dispose` when the Engine goes. Returns the removal (which doesn't call `dispose`).
   * The debug link (ADR 0376) applies a tool's commands at `begin` and sends its samples at `end`.
   */
  _addFrameHook(hook: EngineFrameHook): () => void {
    this.frameHooks.push(hook);
    return () => {
      const i = this.frameHooks.indexOf(hook);
      if (i >= 0) this.frameHooks.splice(i, 1);
    };
  }

  /** @internal Editor play mode (ADR 0080): every surface, now and later, logs shader variants compiled after loading. */
  _setVariantReport(on: boolean): void {
    this.views.setVariantReport(on);
  }

  /** @internal Editor: report frame and per-World phase timings to `timing` from now on (null stops). */
  _setTiming(timing: EngineTiming | null): void {
    this.timing = timing;
  }

  /**
   * @internal Editor: freeze or unfreeze the World named `name` (the game view's per-World Pause, ADR 0615): a frozen
   * World isn't stepped or given idle frames, its state doesn't change and its scripts aren't told.
   */
  _freezeWorld(name: string, frozen: boolean): void {
    this.requireWorld(name)._frozen = frozen;
  }

  /**
   * @internal Editor: advance only the World named `name` one frame by `dt` (play mode's per-World
   * Step), paused or not. Input isn't snapshotted again, so keys pressed meanwhile show next frame.
   */
  _stepWorld(name: string, dt: number): void {
    const world = this.requireWorld(name);
    this._realtime += Math.max(0, dt); // a step is time passing: its real time too (ADR 0615)
    // A World that doesn't step (held, activating, paused) gets its idle frame: a debugger's step mustn't start
    // what's held (ADR 0615).
    if (world._lifecycle.steps) this.stepWorld(world, dt);
    else if (world._lifecycle.alive) world._idleFrame(dt, this.views.surfaceOf(world));
    if (this.defaultWorld) World.active = this.defaultWorld;
  }

  /**
   * @internal Editor: draw every World's view again without stepping (after an edit while the
   * game is paused): transforms are propagated, then each surface is synced and rendered.
   */
  _redraw(): void {
    for (const world of this.list) {
      const surface = this.views.surfaceOf(world);
      if (surface) world.redraw(surface);
    }
    if (this.defaultWorld) World.active = this.defaultWorld;
  }

  /** One World's frame (ADR 0011, 0239): to the surface it has, reporting timings while play mode's Stats show. */
  private stepWorld(world: World, dt: number): void {
    const timing = this.timing;
    world.step(dt, {
      surface: this.views.surfaceOf(world),
      timings: timing ? (fixedMs, updateMs, renderMs) => timing.world(world.name, fixedMs, updateMs, renderMs) : undefined,
    });
  }

  /**
   * Stop the loop, destroy every World's nodes (scripts get onDestroy, audio stops), release GPU resources, then
   * release the project context (ADR 0319): the asset sources it was given go, and storage goes back to the backend
   * of the Engine created before it that's still alive (the editor's, after Play), or the one in use before.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    for (const hook of this.frameHooks.splice(0)) hook.dispose?.();
    const worlds = this.list.splice(0);
    for (const world of worlds) {
      this.handles.get(world)!._alive = false;
      World.active = world;
      world._lifecycle.unload(); // ADR 0615: through unloading without the fade
      world._destroyAll();
      world._lifecycle.destroyed();
    }
    this.handles.clear();
    this.configs.clear();
    this.views.dispose();
    if (World.active && worlds.includes(World.active)) World.active = null;
    this.context?.release();
    this.context = null;
    notifyEngineLifecycle("disposed", this.options.kind ?? "runtime");
  }
}

let nextEngineNumber = 1;

/** @internal What runs around an Engine's frames (`Engine._addFrameHook`). */
export interface EngineFrameHook {
  begin?(dt: number): void;
  end?(dt: number): void;
  dispose?(): void;
}

/** A bootstrap setting or option that's a declarative config (not a code bootstrap, a script path or nothing), or null. */
function declarative(setting: BootstrapSetting | Bootstrap | null | undefined): BootstrapConfig | null {
  return typeof setting === "object" && setting !== null && !Array.isArray(setting) ? setting : null;
}

/** The one World an editor or server Engine gets when it's given no bootstrap. */
const KIND_WORLDS: Record<Exclude<WorldKind, "runtime">, WorldConfig> = {
  editor: { name: "Editor", tags: ["editor"] },
  server: { name: "Server", tags: ["server"] },
};
