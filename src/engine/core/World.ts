/**
 * The World: one self-contained runtime with its own root node, entity storage, systems and
 * physics worlds (ADR 0016). Game code never touches this class directly; it goes through
 * GameObject, GameBehavior, SceneManager and the static facades.
 *
 * Storage follows ADR 0012: entities are generational indices, hierarchy and transforms live in
 * typed arrays indexed by entity, components are indexed per entity and per type.
 */
import { GameObject, type InstantiateOptions } from "./GameObject";
import { Transform } from "./Transform";
import { Component, GameBehavior, type FrameHook, type MessageHook, type MessageArgs, type NamedMessage, type PendingWait } from "./Component";
import type { BufferDef, DataComponentDef, DataStore } from "./data";
import { Mat4 } from "./math";
import { QueryRows } from "./rows";
import { Scheduler, defineBuiltinSystem, FixedStepSimulationSystemGroup, PresentationSystemGroup, SimulationSystemGroup, type QueryTerm, type RowFilter, type RunChildren } from "./systems";
import { FIXED_STEP_GROUP, INITIALIZATION_GROUP, PRESENTATION_GROUP, SIMULATION_GROUP } from "./systemCatalog";
import { resolveSettings, type ProjectSettings, type ProjectSettingsInput } from "./settings";

import type { NetworkTime } from "./networkTime";
import type { WorldTag } from "./worlds";
import type { WorldOwner } from "./worldOwner";
import { _disposeWorldServices, _interpolateWorldServices, _notifyWorldServices, _onComponentAttached, _setWorldServiceLookup, _worldServiceOf } from "./worldServices";
import { WorldLifecycle, _forEachWorldLifecycleObserver, type WorldChange } from "./worldLifecycle";
import { BehaviourLifecycle } from "./behaviourLifecycle";
import { ComponentIndex } from "./componentIndex";
import { ScriptSwap } from "./scriptSwap";
import { WorldData } from "./worldData";
import { WorldRefs } from "./worldRefs";
import { onceWarner } from "./onceWarnings";
import { ChangeLog } from "./changeLog";

export type WorldKind = "runtime" | "editor" | "server";

/** Idle-frame observer errors already logged (ADR 0615, 0582: once per World and message). */
const loggedIdleErrors = new Set<string>();

/** Reads a prefab into a World (set by `scene/SceneLoader.ts`, which the core can't import; ADR 0503). */
let prefabLoader: ((world: World, path: string, options: InstantiateOptions) => GameObject) | null = null;

/** @internal The scene loader registers how `GameObject.instantiate(path)` reads a prefab. */
export function _setPrefabLoader(load: (world: World, path: string, options: InstantiateOptions) => GameObject): void {
  prefabLoader = load;
}

/**
 * @internal The surface a World draws to (ADR 0509): the core's port, what the World itself calls each frame. The
 * renderer's surface (`render/RenderSurface.ts`) declares, by merging into this interface, that a World's surface is
 * one of its own, so `world.render` reads as the renderer's surface where the renderer's types are loaded.
 */
export interface WorldSurface {
  /** Step 8 of the frame: mirror the World's render components into the renderer. */
  sync(world: World): void;
  /** Draw the World's cameras, then its UI. */
  render(world: World): void;
}

/** @internal What one `World.step` draws to and reports (ADR 0239). */
export interface WorldFrame {
  /** The surface the World draws to this frame (its view); none: it runs without drawing. */
  surface?: WorldSurface | null;
  /** Gets the fixed (with start()), update (with lateUpdate and transform propagation) and render phases' durations, in milliseconds. */
  timings?: (fixedMs: number, updateMs: number, renderMs: number) => void;
}

export interface TimeState {
  /** Scaled game time in seconds since the world started. */
  time: number;
  /** Scaled seconds since the last frame (0 while paused). */
  deltaTime: number;
  /** Real seconds since the last frame, clamped to `maxFrameTime`. */
  unscaledDeltaTime: number;
  fixedDeltaTime: number;
  /** Scaled time at the current fixed step. */
  fixedTime: number;
  /** 0..1 progress between the last fixed step and the next; used for interpolation. */
  fixedAlpha: number;
  timeScale: number;
  frameCount: number;
  fixedStepCount: number;
  realtimeSinceStartup: number;
  /** Network ticks and round-trip time, on Worlds linked by a transport (ADR 0033); undefined otherwise. */
  network?: NetworkTime;
}

/** What a World is called and tagged (ADR 0032). */
export interface WorldIdentity {
  /** Unique within its Engine. */
  name?: string;
  tags?: readonly WorldTag[];
}

/** The name and tags a World of `kind` gets when none are given (until tags replace WorldKind, ADR 0032). */
const KIND_IDENTITY: Record<WorldKind, { name: string; tags: readonly WorldTag[] }> = {
  runtime: { name: "Default", tags: ["default", "local"] },
  editor: { name: "Editor", tags: ["editor"] },
  server: { name: "Server", tags: ["server"] },
};

const NONE = -1;
const FLAG_COMPONENT_NODE = 1;
const FLAG_SCENE_NODE = 2;
const FLAG_PENDING_DESTROY = 4;
const FLAG_EDIT_MODE = 8;

/** No `any(…)` groups, no `none(…)` stores: a query of required terms only. */
const NO_GROUPS: readonly (readonly DataStore[])[] = [];
const NO_STORES: readonly DataStore[] = [];

/** What `runAfterPropagation` clears its hook copy with (keeps the slots, drops the references). */
const NO_HOOK = (): void => {};

export class World {
  /** The world static facades (Time, Input, GameObject.instantiate…) act on. */
  static active: World | null = null;

  /** Add a catalog system to this World by name (ADR 0032; T2). */
  addSystem(name: string): void {
    this.scheduler.addSystem(name);
  }

  /** Take a system out of this World (T2). */
  removeSystem(name: string): void {
    this.scheduler.removeSystem(name);
  }

  /** The systems this World runs, by name, in execution order (groups left out). */
  systemNames(): string[] {
    return this.scheduler.names();
  }

  /** @internal */
  static require(): World {
    if (!World.active) throw new Error("No active World. Create an Engine first.");
    return World.active;
  }

  /**
   * @internal Run `fn` with `world` as the current World (ADR 0032), then put the previous one
   * back. The Engine uses it for each World's frame, handles for work done on a World's behalf.
   */
  static _runIn<T>(world: World, fn: () => T): T {
    const previous = World.active;
    World.active = world;
    try {
      return fn();
    } finally {
      World.active = previous;
    }
  }

  readonly kind: WorldKind;
  /** Unique within its Engine (ADR 0032). */
  readonly name: string;
  /**
   * The World's tags: they decide which systems bootstraps add and which per-World components load
   * (ADR 0032, 0033). (Not `tags`: that's the per-node tag storage.)
   */
  readonly worldTags: readonly WorldTag[];
  readonly settings: ProjectSettings;
  readonly time: TimeState;
  readonly root: GameObject;

  /** @internal */ readonly scheduler: Scheduler;
  /** @internal Pending `wait.*` promises (ADR 0018): `Waits` adds to them. */
  get _waits(): PendingWait[] {
    return this.lifecycle.waits;
  }
  /** @internal The owner of this World, its Engine (ADR 0032, 0281): set when the Engine creates it; null for a World made directly. */
  _owner: WorldOwner | null = null;
  /** @internal The World's network session, if it's networked (ADR 0033, 0311): set and read by `net/session.ts`. */
  _net: object | null = null;
  /** @internal Transports this World owns (ADR 0033), closed when it's destroyed: see `createWorldTransport`. */
  readonly _transports = new Set<{ close(): void }>();
  /** @internal Whether local input reaches this World (`WorldConfig.input`): set by the Engine (T1), read by Input (T3). */
  _takesInput = true;
  /** @internal Real time not yet consumed by fixed steps (ADR 0011, 0032): each World has its own. */
  _accumulator = 0;
  /**
   * @internal ADR 0615: what the World does (held, activating, playing, paused, unloading, destroyed), its loads and
   * their readiness. Only a playing World steps; the Engine gives the others an idle frame (`_idleFrame`).
   */
  readonly _lifecycle: WorldLifecycle;
  /** @internal ADR 0615: the handle's `onChange` listeners, told after the observers and World services. */
  readonly _lifecycleListeners = new Set<(change: WorldChange) => void>();
  /**
   * @internal The editor's debugger freeze (ADR 0615, the game view's per-World Pause): the Engine skips the World
   * entirely, without changing its state or calling its scripts. A debugger mustn't change what it observes.
   */
  _frozen = false;
  /**
   * @internal ADR 0616/0615: the World's surface is hidden (a match World loading behind the menu, `Engine._prepareView`).
   * It's drawn, but nobody sees it, so it isn't heard either. Set by the view allocator.
   */
  _surfaceHidden = false;
  /** @internal The surface this World draws to; none: it runs without drawing. */ render: WorldSurface | null = null;
  /**
   * @internal ADR 0341: the World plays sound with no view (an Engine created with `audioOnly`, the Audio Studio's
   * runtime). The audio plugin treats it as the World that has the view: listened to and mixed.
   */
  _audioOnly = false;
  /**
   * @internal The project's autoloads wait for this World's first scene (`SceneManager.load` instantiates them just before
   * it), so they start after the scene's preparation: its World services and the audio's preload packages (ADR 0351 §9).
   */
  _autoloadsPending = false;
  /** True while this World's frame runs (`step`); structural scene changes wait for its end. */
  private framing = false;
  /** Work deferred to the end of the frame (ADR 0011 step 10): scene loads and unloads, World tear-down. */
  private frameEndOps: (() => void)[] = [];
  /** Hooks run after transform propagation (`_afterPropagation`). */
  private afterPropagation: ((world: World) => void)[] = [];
  /** `runAfterPropagation`'s copy of the hooks (reused each frame) and whether a run is in progress. */
  private readonly hookSnapshot: ((world: World) => void)[] = [];
  private runningHooks = false;

  // --- entity storage -------------------------------------------------------------------
  private capacity = 0;
  private highWater = 0;
  private free: number[] = [];
  /** @internal */ generations = new Uint32Array(0);
  /** @internal */ alive = new Uint8Array(0);

  // hierarchy
  /** @internal */ parentOf = new Int32Array(0);
  private firstChild = new Int32Array(0);
  private lastChild = new Int32Array(0);
  private nextSibling = new Int32Array(0);
  private prevSibling = new Int32Array(0);
  private flags = new Uint8Array(0);
  /** @internal */ activeSelf = new Uint8Array(0);
  /** @internal */ activeInHierarchy = new Uint8Array(0);
  /** @internal */ inWorld = new Uint8Array(0);
  /** @internal */ names: string[] = [];
  /** @internal */ ids: string[] = [];
  /** @internal */ tags: string[][] = [];
  /** @internal Each node's layer (ADR 0696), 0 (Default) until set. */ layers = new Uint8Array(0);
  private handles: (GameObject | undefined)[] = [];

  // transforms (struct of arrays)
  /** @internal */ hasTransform = new Uint8Array(0);
  /**
   * @internal Local positions in double precision (ADR 0786 §3, D12): a node 4 km out still moves by a tenth of a
   * millimetre a frame. Rotations and scales stay single precision.
   */
  tPos = new Float64Array(0);
  /** @internal */ tRot = new Float32Array(0);
  /** @internal */ tScl = new Float32Array(0);
  /** @internal World matrices in double precision, composed from `tPos` (read through `worldMatrix64`). */
  tWorld = new Float64Array(0);
  /**
   * The single-precision copy `worldMatrix` returns, written whenever a world matrix is computed: what readers that
   * take a `Float32Array` (and the renderer, until it draws relative to the render origin) see.
   */
  private tWorld32 = new Float32Array(0);
  private worldDirty = new Uint8Array(0);
  /** @internal Incremented whenever a node's world transform may have changed. */ tVersion = new Uint32Array(0);
  /**
   * @internal The nodes whose `tVersion` moved, in order (Unreal's `MarkRenderTransformDirty`): what mirrors world
   * transforms (the visibility stage, the distance field's feed) reads what moved since its cursor, not every node, and
   * looks at everything again when it fell more than the log's capacity behind or `structureVersion` moved.
   */
  readonly _moved = new ChangeLog<number>(16384);
  /**
   * @internal Incremented whenever which components are live and active, or where nodes sit, may have changed: a
   * component added, removed, replaced, enabled or disabled (its node too), a node reparented or destroyed. Services that
   * index components by node (the visibility stage) rebuild only when it moves.
   */
  structureVersion = 0;
  private transformFacades: (Transform | undefined)[] = [];
  private readonly scratch = new Float64Array(16);

  /** Each node's place in a depth-first walk of the tree (`treeOrder`), recomputed when `treeDirty`. */
  private order = new Int32Array(0);
  private treeDirty = false;
  private destroyQueue: (GameObject | Component)[] = [];
  private hasEditMode = false;

  // components, their lifecycle, data components and buffers (ADR 0528)
  private readonly components = new ComponentIndex();
  private readonly lifecycle = new BehaviourLifecycle({
    isNodeLive: (e) => this.activeInHierarchy[e] === 1 && this.inWorld[e] === 1,
    activeChanged: () => this.structureVersion++,
    inEditMode: (e) => this.inEditMode(e),
    treeOrder: () => this.treeOrder(),
  });
  private readonly data = new WorldData(0, new WorldRefs(this));
  /** Nodes flagged as scenes, alive (so `activeScene` needn't look when there are none). */
  private sceneNodeCount = 0;
  /** Scene nodes whose subtree `reallyDestroyNode` is taking down, innermost last (`_defaultParent`). */
  private readonly scenesTearingDown: number[] = [];
  private readonly warnTeardown = onceWarner({ prefix: "[myco] " });
  private tearingDownWorld = false;

  constructor(kind: WorldKind = "runtime", settings: ProjectSettingsInput | ProjectSettings = {}, identity: WorldIdentity = {}) {
    this.kind = kind;
    this.name = identity.name ?? KIND_IDENTITY[kind].name;
    this.worldTags = [...(identity.tags ?? KIND_IDENTITY[kind].tags)];
    this.settings = resolveSettings(settings); // an Engine passes its resolved settings, which come back as they are
    this.time = {
      time: 0,
      deltaTime: 0,
      unscaledDeltaTime: 0,
      fixedDeltaTime: this.settings.time.fixedDeltaTime,
      fixedTime: 0,
      fixedAlpha: 0,
      timeScale: 1,
      frameCount: 0,
      fixedStepCount: 0,
      realtimeSinceStartup: 0,
    };
    this.scheduler = new Scheduler(this);
    const world = this;
    this._lifecycle = new WorldLifecycle({
      get name() {
        return world.name;
      },
      isServer: this.worldTags.includes("server"),
      atFrameEnd: (op) => this.atFrameEnd(op),
      broadcast: (hook) => World._runIn(this, () => this.lifecycle.broadcast(this._componentsOfType(GameBehavior), hook)),
      enteringPlaying: () => {
        this._accumulator = 0;
      },
      changed: (change) => this.lifecycleChanged(change),
    });
    this.grow(256);
    const root = this.allocate(kind === "runtime" ? "Runtime" : kind === "editor" ? "Editor" : "Server", false);
    this.inWorld[root] = 1;
    this.activeInHierarchy[root] = 1;
    this.root = this.handle(root);
  }

  // --- nodes ----------------------------------------------------------------------------

  /** @internal Create a node under `parent` (an entity index). */
  _createNode(name: string, parent: number, options: { transform?: boolean; id?: string } = {}): GameObject {
    const e = this.allocate(name, options.transform ?? true);
    if (options.id) this.ids[e] = options.id;
    this.link(e, parent);
    this.refreshActive(e);
    return this.handle(e);
  }

  /** @internal */
  handle(e: number): GameObject {
    let h = this.handles[e];
    if (!h || h.generation !== this.generations[e]) {
      h = new GameObject(this, e, this.generations[e]);
      this.handles[e] = h;
    }
    return h;
  }

  /** @internal */
  isAlive(e: number, generation: number): boolean {
    return e >= 0 && e < this.capacity && this.alive[e] === 1 && this.generations[e] === generation;
  }

  /** @internal */ parentEntity(e: number): number { return this.parentOf[e]; }

  /** @internal */
  /** @internal How many children entity `e` has (what `childEntities(e).length` gives, without the array). */
  childCount(e: number): number {
    let n = 0;
    for (let c = this.firstChild[e]; c !== NONE; c = this.nextSibling[c]) n++;
    return n;
  }

  childEntities(e: number): number[] {
    const out: number[] = [];
    for (let c = this.firstChild[e]; c !== NONE; c = this.nextSibling[c]) out.push(c);
    return out;
  }

  /** @internal */ isComponentNode(e: number): boolean { return (this.flags[e] & FLAG_COMPONENT_NODE) !== 0; }
  /** @internal */ setComponentNode(e: number, value: boolean): void {
    this.flags[e] = value ? this.flags[e] | FLAG_COMPONENT_NODE : this.flags[e] & ~FLAG_COMPONENT_NODE;
  }
  /** @internal */ isSceneNode(e: number): boolean { return (this.flags[e] & FLAG_SCENE_NODE) !== 0; }
  /** @internal */ setSceneNode(e: number): void {
    if (!this.isSceneNode(e)) this.sceneNodeCount++;
    this.flags[e] |= FLAG_SCENE_NODE;
  }
  /** @internal */ isPendingDestroy(e: number): boolean { return (this.flags[e] & FLAG_PENDING_DESTROY) !== 0; }

  /**
   * @internal Mark a node as the root of a subtree being edited (ADR 0026). Inside it, GameBehavior
   * hooks don't run, built-in activation side effects (e.g. audio playback) are skipped (unless the
   * component opts in with `_activatesInEditMode`, as UIView does) and user
   * systems don't see its nodes, so a scene open in the editor stays still. Editor tools outside
   * the subtree keep running.
   */
  setEditMode(e: number, value: boolean): void {
    this.flags[e] = value ? this.flags[e] | FLAG_EDIT_MODE : this.flags[e] & ~FLAG_EDIT_MODE;
    if (value) this.hasEditMode = true;
  }

  /** @internal True if the node or an ancestor is an edit-mode root. */
  inEditMode(e: number): boolean {
    if (!this.hasEditMode) return false;
    for (let n = e; n !== NONE; n = this.parentOf[n]) if (this.flags[n] & FLAG_EDIT_MODE) return true;
    return false;
  }

  /** @internal Move a node to `index` among its siblings (clamped). */
  _setSiblingIndex(e: number, index: number): void {
    const parent = this.parentOf[e];
    if (parent === NONE) return;
    const siblings = this.childEntities(parent).filter((c) => c !== e);
    const i = Math.max(0, Math.min(index, siblings.length));
    this.unlink(e);
    this.parentOf[e] = parent;
    const next = i < siblings.length ? siblings[i] : NONE;
    const prev = i > 0 ? siblings[i - 1] : NONE;
    this.prevSibling[e] = prev;
    this.nextSibling[e] = next;
    if (prev === NONE) this.firstChild[parent] = e;
    else this.nextSibling[prev] = e;
    if (next === NONE) this.lastChild[parent] = e;
    else this.prevSibling[next] = e;
    this.treeChanged();
  }

  /** @internal Data components present on a node, in definition order of their stores. */
  _dataComponentsOf(e: number): DataComponentDef[] {
    return this.data.definitionsOn(e);
  }

  /** Scene nodes directly under the root, oldest first (ADR 0016). */
  get sceneNodes(): GameObject[] {
    return this.childEntities(this.handle(0).entity)
      .filter((c) => this.isLiveScene(c))
      .map((c) => this.handle(c));
  }

  /**
   * @internal Where a node made without a parent goes (`GameObject.create`, `instantiate`): the active scene, else, while
   * the World's last scene is being torn down, that scene (so what its onDisable/onDestroy create goes with it, ADR
   * 0631, with a warning), else the World root.
   */
  _defaultParent(): GameObject {
    const scene = this.activeScene;
    if (scene) return scene;
    const dying = this.scenesTearingDown[this.scenesTearingDown.length - 1];
    if (dying !== undefined) {
      const name = this.names[dying];
      if (!this.tearingDownWorld) this.warnTeardown(name, `"${name}" was unloaded with no other scene loaded, and its teardown (onDisable/onDestroy) created nodes without a parent: they are destroyed with it. Give them a persistent parent (GameObject.makePersistent) to keep them.`);
      return this.handle(dying);
    }
    return this.root;
  }

  /** The most recently loaded scene node, or null. */
  get activeScene(): GameObject | null {
    if (this.sceneNodeCount === 0) return null;
    // From the last child back, without listing them: every GameObject.create without a parent asks.
    for (let c = this.lastChild[0]; c !== NONE; c = this.prevSibling[c]) if (this.isLiveScene(c)) return this.handle(c);
    return null;
  }

  /** A scene node not queued for destruction. */
  private isLiveScene(e: number): boolean {
    return (this.flags[e] & (FLAG_SCENE_NODE | FLAG_PENDING_DESTROY)) === FLAG_SCENE_NODE;
  }

  /** @internal Reparent; returns false if it would create a cycle. */
  _setParent(e: number, parent: number, keepWorldTransform: boolean): boolean {
    for (let p = parent; p !== NONE; p = this.parentOf[p]) if (p === e) return false;
    if (this.parentOf[e] === parent) return true;
    this.structureVersion++;
    if (keepWorldTransform && this.hasTransform[e]) {
      // Not `this.scratch`: computing the new parent's world matrix below uses it.
      const world = new Float64Array(16);
      Mat4.copy(world, 0, this.worldMatrix64(e), e * 16);
      this.unlink(e);
      this.link(e, parent);
      const parentInv = new Float64Array(16);
      const local = new Float64Array(16);
      Mat4.invert(parentInv, 0, this.worldMatrix64(parent), parent * 16);
      Mat4.multiply(local, 0, parentInv, 0, world, 0);
      Mat4.decompose(local, 0, this.tPos, e * 3, this.tRot, e * 4, this.tScl, e * 3);
    } else {
      this.unlink(e);
      this.link(e, parent);
    }
    // A component node moved away from its owner becomes a normal node (ADR 0009).
    if (this.isComponentNode(e)) {
      this.setComponentNode(e, false);
      console.warn(`[myco] Component node "${this.names[e]}" was reparented and is now a normal node.`);
    }
    this.markTransformDirty(e);
    this.treeChanged();
    this.refreshActive(e);
    return true;
  }

  /** @internal */
  _setActive(e: number, active: boolean): void {
    if (!!this.activeSelf[e] === active) return;
    this.activeSelf[e] = active ? 1 : 0;
    this.refreshActive(e);
  }

  /** @internal The World's instance of World service `id` (ADR 0135), or null while it isn't running here. */
  service<T = unknown>(id: string): T | null {
    return _worldServiceOf(this, id) as T | null;
  }

  /** @internal Queue a node (and its subtree) for destruction at the end of the frame. */
  _destroyNode(e: number): void {
    if (e === 0) throw new Error("The World root cannot be destroyed.");
    if (this.isPendingDestroy(e)) return;
    this.flags[e] |= FLAG_PENDING_DESTROY;
    this.destroyQueue.push(this.handle(e));
  }

  /**
   * @internal Destroy a node and its subtree right away, leaving the rest of the destroy queue for step 10.
   * For nodes no script pass is iterating over: ones the scene loader made in this load (a `removeNode`
   * override, a load that failed half way). Flushing the whole queue mid-frame would remove behaviours
   * from the hook lists a pass is walking.
   */
  _destroyNodeNow(e: number): void {
    if (e === 0) throw new Error("The World root cannot be destroyed.");
    if (!this.alive[e]) return;
    this.reallyDestroyNode(e);
  }

  // --- components -----------------------------------------------------------------------

  /** @internal */
  _addComponent<T extends Component>(e: number, type: new () => T, init?: Partial<T>): T {
    const c = new type();
    c._node = this.handle(e);
    this.structureVersion++;
    this.components.add(e, c);
    this.lifecycle.track(c);
    if (init) Object.assign(c, init);
    c._onAttach();
    _onComponentAttached(this, type); // a World service it needs starts (ADR 0135)
    this.lifecycle.refresh(c); // inside a batch: when it ends
    return c;
  }

  /**
   * @internal Editor (ADR 0125): swap script types reloaded while this World runs. `classFor` gives
   * the class now registered for an old component class (undefined: keep it); `dataFor` the new
   * definition for an old data component definition. Each component of a replaced class is replaced
   * by an instance of the new class that takes its place, with every own property copied (references
   * to other replaced components re-pointed), not awoken or started again; the old one gets
   * onDisable first and the new one onEnable. Data stores move to the new definitions, keeping the
   * fields both have. Returns how many components were swapped.
   */
  _swapScriptTypes(classFor: (old: Function) => (new () => Component) | undefined, dataFor: (old: DataComponentDef) => DataComponentDef | undefined): number {
    this.data.swapDefinitions(dataFor);
    // Components: make the replacements first, so references between them can be re-pointed.
    const swap = new ScriptSwap(this.components.all(), classFor);
    if (swap.replaced.size === 0) return 0;
    swap.carryStatics();
    for (const [old, next] of swap.replaced) {
      this.lifecycle.retiring(old);
      old._onDetach();
      swap.carryState(old, next);
      old._destroyed = true;
      this.components.replace(old, next);
      this.lifecycle.replaced(old, next);
      const queued = this.destroyQueue.indexOf(old);
      if (queued >= 0) this.destroyQueue[queued] = next;
    }
    this.structureVersion++;
    // Then each replacement starts where its old instance was: onEnable, and start() if it hadn't run.
    for (const next of swap.replaced.values()) {
      next._onAttach();
      this.lifecycle.refresh(next);
    }
    return swap.replaced.size;
  }

  /** @internal Queue a component for removal at the end of the frame. */
  _removeComponent(c: Component): void {
    if (c._destroyed || this.destroyQueue.includes(c)) return;
    this.destroyQueue.push(c);
  }

  /** @internal Remove a component right away. Only safe outside script iteration (e.g. while loading). */
  _removeComponentImmediate(c: Component): void {
    this.reallyRemoveComponent(c);
  }

  /** @internal Backs GameObject.instantiate. */
  _instantiatePrefab(path: string, options: InstantiateOptions): GameObject {
    if (!prefabLoader) throw new Error(`GameObject.instantiate("${path}"): no scene loader is loaded to read the prefab.`);
    return prefabLoader(this, path, options);
  }

  /** @internal */
  _componentsOf(e: number): readonly Component[] {
    return this.components.of(e);
  }

  /**
   * @internal Put a node's components in the order of `ordered` (the same components): its list,
   * and the creation sequence that orders hooks within one node (ADR 0007, 0029).
   */
  _reorderComponents(e: number, ordered: readonly Component[]): void {
    this.components.reorder(e, ordered);
    this.lifecycle.orderChanged();
  }

  /** @internal All live components of a type (including subclasses), in creation order. */
  _componentsOfType<T extends Component>(type: abstract new () => T): readonly T[] {
    return this.components.ofType(type);
  }

  /**
   * @internal Bring a component's lifecycle state up to date: awake on first activation, then
   * onEnable/onDisable on transitions (inside `_batch`, when it ends). The single place lifecycle transitions happen.
   */
  _refreshComponent(c: Component): void {
    this.lifecycle.refresh(c);
  }

  /**
   * @internal Defer awake/onEnable/onDisable for components created or changed inside `fn` until it returns, then
   * run them in tree order. Used by the scene loader so references resolve before awake.
   */
  _batch<T>(fn: () => T): T {
    return this.lifecycle.batch(fn);
  }

  // --- the frame (ADR 0011, 0239) ---------------------------------------------------------------

  /**
   * @internal Run one frame of this World by `dt` real seconds, with it as the current World, in
   * ADR 0011's order: begin frame (the clock), start() for new behaviors, fixed steps at the World's
   * own rate, update and lateUpdate, transform propagation, render sync and render to `surface`
   * (if any), then the end of frame: deferred destroys, buffers, and the work `atFrameEnd` queued.
   * The input snapshot (step 2) is the Engine's: one per Engine frame, shared by its Worlds.
   * `timings`, when given, gets the fixed, update and render phases' durations in milliseconds.
   */
  step(dt: number, frame: WorldFrame = {}): void {
    const { surface, timings } = frame;
    const time = this.time;
    const settings = this.settings.time;
    const previous = World.active;
    World.active = this;
    this.framing = true;
    let mark = timings ? performance.now() : 0, fixedMs = 0, updateMs = 0;
    try {
      // 1. Begin frame
      this.advanceClock(dt);

      // 2b. The initialization group (ADR 0335, 0679): the Engine's device snapshot becomes this World's input data
      this.scheduler.run(INITIALIZATION_GROUP, time.unscaledDeltaTime);

      // 3. start() for newly enabled behaviors
      this.lifecycle.runPendingStarts();

      // 4. Fixed steps, at this World's own rate: the fixed-step group accumulates and runs its children (ADR 0679)
      this.scheduler.run(FIXED_STEP_GROUP, time.deltaTime);
      // Rendered Worlds show interpolating bodies between their last two fixed steps (ADR 0093).
      if (surface) _interpolateWorldServices(this, time.fixedAlpha);
      if (timings) [fixedMs, mark] = [performance.now() - mark, performance.now()];

      // 5–6. update and lateUpdate
      this.lifecycle.resolveWaits("update", time);
      this.scheduler.run(SIMULATION_GROUP, time.deltaTime);
      this.scheduler.run(PRESENTATION_GROUP, time.deltaTime);

      // 7. Transform propagation
      this.propagateTransforms();
      this.runAfterPropagation();
      if (timings) [updateMs, mark] = [performance.now() - mark, performance.now()];

      // 8–9. Render sync and render
      if (surface) {
        surface.sync(this);
        surface.render(this);
      }
      timings?.(fixedMs, updateMs, performance.now() - mark);
    } finally {
      // 10. End of frame: deferred destroys, buffers, then scene loads and other deferred work
      this._flushDestroyed();
      this.data.clearBuffers();
      const ops = this.frameEndOps;
      this.frameEndOps = [];
      this.framing = false;
      try {
        for (const op of ops) op();
      } finally {
        World.active = previous;
      }
    }
  }

  /**
   * @internal Step 1 alone: advance the clock by `dt` real seconds (clamped to `maxFrameTime`, scaled
   * by `timeScale`) without running anything. `step` does this first; a World that's drawn but never
   * stepped (a thumbnail's) uses it so time-driven drawing (particles) moves.
   */
  advanceClock(dt: number): void {
    const time = this.time;
    // A frame of NaN or negative seconds counts as 0 (ADR 0631): NaN would make game time NaN for good.
    const real = dt > 0 ? dt : 0;
    // ADR 0615: real time is the Engine's, the same in every World, paused or not; a World without one counts its own.
    time.realtimeSinceStartup = this._owner?._realtime ?? time.realtimeSinceStartup + Math.min(real, Number.MAX_VALUE);
    time.unscaledDeltaTime = Math.min(real, this.settings.time.maxFrameTime);
    // ADR 0635: a scale written straight to `time` that's negative or non-finite counts as 0, like a NaN frame.
    const scale = time.timeScale >= 0 && time.timeScale < Infinity ? time.timeScale : 0;
    time.deltaTime = time.unscaledDeltaTime * scale;
    time.time += time.deltaTime;
    time.frameCount++;
  }

  /**
   * @internal Draw this World to `surface` again without stepping (an edit while the game is paused):
   * transforms are propagated, then the surface is synced and rendered, with this World current.
   */
  redraw(surface: WorldSurface): void {
    World._runIn(this, () => {
      this.propagateTransforms();
      this.runAfterPropagation();
      surface.sync(this);
      surface.render(this);
    });
  }

  /**
   * @internal ADR 0615: an Engine frame for a World that doesn't step (held, activating, paused). Observers pump its
   * network; an activating World runs a slice of its deferred `start()` calls within its budget; a held or activating
   * World with a surface is drawn without stepping (readiness frames), and so is any World while `draw` says its
   * surface is getting ready for changed graphics settings (ADR 0821, gap 17). Game time stays frozen.
   */
  _idleFrame(dt: number, surface: WorldSurface | null, draw = false): void {
    const life = this._lifecycle;
    if (this._owner?._realtime !== undefined) this.time.realtimeSinceStartup = this._owner._realtime;
    this.time.deltaTime = this.time.unscaledDeltaTime = 0;
    World._runIn(this, () => {
      _forEachWorldLifecycleObserver((o) => {
        try {
          o.idleFrame?.(this, dt);
        } catch (err) {
          // Contained like an engine system that throws (ADR 0582): logged once per message, the other Worlds still step.
          const key = `${this.name}|${(err as Error)?.message ?? String(err)}`;
          if (!loggedIdleErrors.has(key)) {
            loggedIdleErrors.add(key);
            console.error(`[myco] World "${this.name}": a lifecycle observer's idle frame threw:`, err);
          }
        }
      });
      const activating = life.state === "activating";
      const startsDone = activating ? this.lifecycle.runPendingStarts(performance.now() + life.activationBudgetMs) : false;
      if (activating || life.state === "held" || draw) {
        this.propagateTransforms();
        this.runAfterPropagation();
        if (surface) {
          surface.sync(this);
          surface.render(this);
        }
      }
      this._flushDestroyed();
      if (startsDone && !this.activationChecking) {
        const check = life.activationReadiness;
        if (!check) life.activated();
        else {
          this.activationChecking = true;
          check().then(
            () => life.activated(),
            (err: unknown) => {
              console.error(`[myco] World "${this.name}": the readiness check after activation failed; it plays anyway.`, err);
              life.activated();
            },
          ).finally(() => (this.activationChecking = false));
        }
      }
    });
  }

  /** An activation's readiness check (after its starts) is running. */
  private activationChecking = false;

  /** ADR 0615: observers first, then World services, then the handle's listeners. */
  private lifecycleChanged(change: WorldChange): void {
    _forEachWorldLifecycleObserver((o) => {
      try {
        o.onChange?.(this, change);
      } catch (err) {
        console.error(`[myco] A World lifecycle observer failed on World "${this.name}":`, err);
      }
    });
    _notifyWorldServices(this, change);
    for (const listener of [...this._lifecycleListeners]) {
      if (!this._lifecycleListeners.has(listener)) continue; // unsubscribed by an earlier listener (ADR 0635)
      try {
        listener(change);
      } catch (err) {
        console.error(`[myco] A listener of World "${this.name}"'s changes threw:`, err);
      }
    }
    if (change.state === "destroyed") this._lifecycleListeners.clear();
  }

  /** @internal True while this World's frame runs: structural changes made now wait for its end. */
  get inFrame(): boolean {
    return this.framing;
  }

  /**
   * @internal Run `op` at the end of this World's frame (step 10, after deferred destroys) if its frame
   * is running, else now, with this World current. Scene loads, World tear-down.
   */
  atFrameEnd(op: () => void): void {
    if (this.framing) this.frameEndOps.push(op);
    else World._runIn(this, op);
  }

  /**
   * @internal Apply the deferred destroys and component removals requested so far: now outside a frame
   * (the editor, tests, between frames), at the end of the frame inside one, where step 10 applies them.
   */
  applyDestroys(): void {
    if (!this.framing) this._flushDestroyed();
  }

  /** @internal Run one per-frame hook on all active, started behaviors. */
  _runHook(hook: FrameHook): void {
    this.lifecycle.runHook(hook);
  }

  /**
   * @internal Tear the World down: destroy every node under the root now (scripts get
   * onDisable/onDestroy, audio stops, renderers release) and free the physics world.
   */
  _destroyAll(): void {
    this.scheduler.dispose(); // systems' onDestroy, while the World's nodes are still there (ADR 0678)
    this.tearingDownWorld = true; // what scenes' teardown creates goes with them, unannounced: the whole World is going
    try {
      for (const e of this.childEntities(0)) this._destroyNode(e);
      this._flushDestroyed();
    } finally {
      this.tearingDownWorld = false;
    }
    _disposeWorldServices(this); // reverse start order; a load finishing later starts nothing (ADR 0135)
    // Its connections and listen addresses go with it (a loopback address is page-wide).
    for (const t of this._transports) t.close();
    this._transports.clear();
  }

  /**
   * @internal Step 10: apply deferred destroys and component removals, even inside a frame (the scene
   * loader and unloads, which need the nodes gone at once). Others call `applyDestroys`.
   */
  _flushDestroyed(): void {
    while (this.destroyQueue.length) {
      const queue = this.destroyQueue;
      this.destroyQueue = [];
      for (const item of queue) {
        if (item instanceof Component) this.reallyRemoveComponent(item);
        else if (item.isValid) this.reallyDestroyNode(item.entity);
      }
    }
  }

  /** Step 7: compute world matrices for every dirty transform (reads compute them on demand too). */
  private propagateTransforms(): void {
    for (let e = 0; e < this.highWater; e++) if (this.alive[e] && this.worldDirty[e]) this.computeWorld(e);
  }

  /**
   * @internal Run `hook` after each transform propagation (step 7, and `redraw`), before render sync; the nodes it moves
   * are propagated again. For nodes that follow something only known in world space once propagation is done: the
   * animation plugin's BoneAttachments (ADR 0370's frame order, step 7; 0372). Hooks run in the order added, with this
   * World current; one that throws is logged and the rest still run. Returns the function that removes it.
   */
  _afterPropagation(hook: (world: World) => void): () => void {
    this.afterPropagation.push(hook);
    return () => {
      const i = this.afterPropagation.indexOf(hook);
      if (i >= 0) this.afterPropagation.splice(i, 1);
    };
  }

  /** Step 7's tail: the `_afterPropagation` hooks, then propagation again for what they moved. */
  private runAfterPropagation(): void {
    const hooks = this.afterPropagation;
    const n = hooks.length;
    if (!n) return;
    // The hooks as they were at the start (one may add or remove hooks), copied into a reused array: no per-frame
    // allocation. A nested run (a hook that steps propagation again) takes its own copy.
    const nested = this.runningHooks;
    const snapshot = nested ? hooks.slice() : this.hookSnapshot;
    for (let i = 0; i < n; i++) snapshot[i] = hooks[i]!;
    this.runningHooks = true;
    try {
      for (let i = 0; i < n; i++) {
        const hook = snapshot[i]!;
        try {
          hook(this);
        } catch (err) {
          console.error("[myco] a post-propagation hook failed:", err);
        }
      }
    } finally {
      this.runningHooks = nested;
      if (!nested) for (let i = 0; i < n; i++) snapshot[i] = NO_HOOK; // drop references, keep the array's size
    }
    this.propagateTransforms();
  }

  // --- isolation (ADR 0032, T3) ---------------------------------------------------------------

  /**
   * @internal Throw if `value` is a node or component of another World. Engine APIs that store or
   * link a reference call this, since Worlds can't reach each other's nodes (ADR 0032).
   */
  _assertOwns(value: unknown, what: string): void {
    const other = value instanceof GameObject ? value.world : value instanceof Component ? value._node?.world : undefined;
    if (!other || other === this) return;
    const label = value instanceof GameObject ? String(value) : `${value!.constructor.name} component`;
    throw new Error(`${what}: ${label} belongs to World "${other.name}", not "${this.name}". Worlds are isolated; they exchange data only through a transport (ADR 0032).`);
  }

  /** @internal `_assertOwns` on each value of a record or array, one level deep (buffer records, component inits). */
  _assertOwnsAll(record: unknown, what: string): void {
    if (typeof record !== "object" || record === null) return;
    this._assertOwns(record, what);
    // No arrays allocated: this runs on every buffer push (physics events, gameplay records).
    const values = record as Record<string, unknown>;
    for (const key in values) {
      const v = values[key];
      if (typeof v !== "object" || v === null) continue;
      if (Array.isArray(v)) for (const item of v) this._assertOwns(item, what);
      else this._assertOwns(v, what);
    }
  }

  // --- transforms -------------------------------------------------------------------------

  /** @internal Mark a node's transform (and its subtree's world transforms) as changed. */
  markTransformDirty(e: number): void {
    if (this.firstChild[e] === NONE) {
      // A leaf (most moving nodes): no subtree to walk, so no stack to allocate.
      this.worldDirty[e] = 1;
      this.tVersion[e]++;
      this._moved.push(e);
      return;
    }
    const stack = [e];
    while (stack.length) {
      const n = stack.pop()!;
      this.worldDirty[n] = 1;
      this.tVersion[n]++;
      this._moved.push(n);
      for (let c = this.firstChild[n]; c !== NONE; c = this.nextSibling[c]) stack.push(c);
    }
  }

  /** @internal The world matrix storage (`array`, read at `e * 16`), computed on demand; single precision (see `worldMatrix64`). */
  worldMatrix(e: number): Float32Array {
    if (this.worldDirty[e]) this.computeWorld(e);
    return this.tWorld32;
  }

  /** @internal The world matrices in double precision (`array`, read at `e * 16`), computed on demand (ADR 0786 §3). */
  worldMatrix64(e: number): Float64Array {
    if (this.worldDirty[e]) this.computeWorld(e);
    return this.tWorld;
  }

  /** @internal */
  transformOf(e: number): Transform | null {
    if (!this.hasTransform[e]) return null;
    let t = this.transformFacades[e];
    if (!t) this.transformFacades[e] = t = new Transform(this, e);
    return t;
  }

  /** @internal */
  _addTransform(e: number): Transform {
    if (!this.hasTransform[e]) {
      this.hasTransform[e] = 1;
      this.resetTransform(e);
      this.markTransformDirty(e);
    }
    return this.transformOf(e)!;
  }

  private computeWorld(e: number): void {
    const p = this.parentOf[e];
    if (p !== NONE && this.worldDirty[p]) this.computeWorld(p);
    const o = e * 16;
    if (this.hasTransform[e]) {
      if (p === NONE) {
        Mat4.compose(this.tWorld, o, this.tPos, e * 3, this.tRot, e * 4, this.tScl, e * 3);
      } else {
        Mat4.compose(this.scratch, 0, this.tPos, e * 3, this.tRot, e * 4, this.tScl, e * 3);
        Mat4.multiplyAffine(this.tWorld, o, this.tWorld, p * 16, this.scratch, 0);
      }
    } else if (p === NONE) {
      Mat4.identity(this.tWorld, o);
    } else {
      Mat4.copy(this.tWorld, o, this.tWorld, p * 16);
    }
    const w = this.tWorld, w32 = this.tWorld32;
    for (let i = o; i < o + 16; i++) w32[i] = w[i];
    this.worldDirty[e] = 0;
  }

  // --- data components & buffers ------------------------------------------------------------

  /** @internal */
  _dataStore(def: DataComponentDef): DataStore {
    return this.data.store(def);
  }

  /** @internal */
  _singleData(def: DataComponentDef): object | null {
    return this.data.single(def, (e) => this.inWorld[e] === 1);
  }

  /** @internal */
  _buffer<T>(def: BufferDef<T>): T[] {
    return this.data.buffer(def);
  }

  /**
   * @internal A system query's rows (ADR 0064): the nodes active in the hierarchy (outside edit mode)
   * with every term, and accepted by `includes` (predicted systems), collected once into a buffer
   * reused by the same query next run.
   */
  _query(terms: readonly (typeof Transform | DataComponentDef)[], includes?: (node: GameObject) => boolean): QueryRows {
    const dataTerms = terms.filter((t): t is DataComponentDef => t !== Transform);
    const needsTransform = terms.includes(Transform);
    const stores = dataTerms.map((d) => this._dataStore(d));
    return new QueryRows(this, dataTerms, stores, () => {
      const smallest = stores.length ? stores.reduce((a, b) => (b.dense.length < a.dense.length ? b : a)) : null;
      const bound = smallest ? smallest.dense.length : this.highWater;
      const out = this.data.rowBuffer(terms, bound);
      let count = 0;
      const take = (e: number): void => {
        if (!this.alive[e] || !this.inWorld[e] || !this.activeInHierarchy[e]) return;
        if (needsTransform && !this.hasTransform[e]) return;
        for (const s of stores) if (!s.present[e]) return;
        if (this.inEditMode(e)) return;
        if (includes && !includes(this.handle(e))) return;
        out[count++] = e;
      };
      if (smallest) for (const e of smallest.dense) take(e);
      else for (let e = 1; e < this.highWater; e++) if (this.hasTransform[e]) take(e);
      return out.subarray(0, count);
    });
  }

  /**
   * @internal The fixed-step group's loop (ADR 0011 step 4, 0679): add this frame's scaled time to the accumulator and
   * run the group's children once per whole fixed step (at most `maxSubSteps`), then set `fixedAlpha`.
   */
  _runFixedSteps(runChildren: RunChildren): void {
    const time = this.time;
    const settings = this.settings.time;
    const fdt = time.fixedDeltaTime;
    // ADR 0635: a fixed step of 0, negative or non-finite seconds, or a non-finite scale (written straight to
    // `time`), runs no fixed steps, rather than maxSubSteps steps of no time every frame.
    if (time.timeScale > 0 && time.timeScale < Infinity && fdt > 0 && fdt < Infinity) {
      this._accumulator += time.deltaTime;
      let steps = 0;
      while (this._accumulator >= fdt && steps < settings.maxSubSteps) {
        time.fixedStepCount++;
        time.fixedTime += fdt;
        this.lifecycle.resolveWaits("fixed", time);
        runChildren(undefined, fdt);
        this._accumulator -= fdt;
        steps++;
      }
      if (steps === settings.maxSubSteps) this._accumulator = Math.min(this._accumulator, fdt);
    }
    time.fixedAlpha = fdt > 0 ? this._accumulator / fdt : 0;
  }

  /**
   * @internal A reusable query's rows (ADR 0064, 0679): fill `into.buffer`, growing it, with the nodes active in the
   * hierarchy (outside edit mode) that hold every store's component (and a Transform if `needsTransform`) and that
   * `filter` accepts. Returns how many. Allocates only to grow the buffer.
   */
  _matchRows(stores: readonly DataStore[], needsTransform: boolean, filter: RowFilter | null, into: { buffer: Int32Array }, anyOf: readonly (readonly DataStore[])[] = NO_GROUPS, noneOf: readonly DataStore[] = NO_STORES): number {
    let smallest: DataStore | null = null;
    for (const s of stores) if (!smallest || s.dense.length < smallest.dense.length) smallest = s;
    const bound = smallest ? smallest.dense.length : this.highWater;
    if (into.buffer.length < bound) into.buffer = new Int32Array(Math.max(16, bound * 1.5) | 0);
    const out = into.buffer;
    let count = 0;
    const n = smallest ? smallest.dense.length : this.highWater;
    for (let i = smallest ? 0 : 1; i < n; i++) {
      const e = smallest ? smallest.dense[i] : i;
      // Without required data, a query of Transform (and none(…)) walks the transforms; one with any(…) walks every node.
      if (!smallest && anyOf.length === 0 && !this.hasTransform[e]) continue;
      if (!this.alive[e] || !this.inWorld[e] || !this.activeInHierarchy[e]) continue;
      if (needsTransform && !this.hasTransform[e]) continue;
      let all = true;
      for (let k = 0; k < stores.length; k++) {
        if (!stores[k].present[e]) {
          all = false;
          break;
        }
      }
      if (!all) continue;
      for (let k = 0; k < noneOf.length && all; k++) if (noneOf[k].present[e]) all = false;
      for (let g = 0; g < anyOf.length && all; g++) {
        const group = anyOf[g];
        let has = false;
        for (let k = 0; k < group.length && !has; k++) has = group[k].present[e] === 1;
        all = has;
      }
      if (!all || this.inEditMode(e)) continue;
      if (filter && !filter(this.handle(e))) continue;
      out[count++] = e;
    }
    return count;
  }

  /** @internal For `QueryRows`: whether a collected row's node still exists. */
  isRowAlive(e: number): boolean {
    return this.alive[e] === 1;
  }

  /**
   * @internal Send a behaviour message (ADR 0303): call `hook` with `args` on the active GameBehaviors
   * of `nodes` that define it. The caller (a physics plugin) decides who hears the message and with
   * what; the World owns how it is delivered: each node once (duplicates and destroyed nodes are
   * skipped), its components snapshotted first (a hook may add or remove components), none inside
   * a scene being edited (ADR 0026), and a hook that throws or returns a Promise that rejects is
   * logged with the behaviour's name, as lifecycle hooks are.
   *
   * A `NamedMessage` instead of a hook (ADR 0372: an animation notify names its method in data) calls that method,
   * where a behaviour defines it as a function, with the same rules; `NamedMessage.of` has already refused lifecycle
   * hook names and the base classes' own members.
   */
  _sendMessage<H extends MessageHook>(nodes: Iterable<GameObject>, hook: H, ...args: MessageArgs<H>): void;
  _sendMessage(nodes: Iterable<GameObject>, message: NamedMessage, ...args: readonly unknown[]): void;
  _sendMessage(nodes: Iterable<GameObject>, hook: MessageHook | NamedMessage, ...args: readonly unknown[]): void {
    this.lifecycle.sendMessage(nodes, (e) => this.components.of(e), typeof hook === "string" ? hook : hook.method, args);
  }

  // --- internals ----------------------------------------------------------------------------

  private reallyRemoveComponent(c: Component): void {
    if (c._destroyed) return;
    this.structureVersion++;
    this.lifecycle.removing(c);
    c._onDetach();
    c._destroyed = true;
    this.components.remove(c);
  }

  private reallyDestroyNode(e: number): void {
    this.structureVersion++;
    const scene = this.isSceneNode(e);
    if (scene) this.scenesTearingDown.push(e);
    try {
      // Until none are left: an onDisable/onDestroy may add a child or a component to the node going away.
      while (this.firstChild[e] !== NONE || this.components.of(e).length) {
        for (const child of this.childEntities(e)) this.reallyDestroyNode(child);
        for (let comps = this.components.of(e); comps.length; comps = this.components.of(e)) {
          const c = comps[comps.length - 1];
          if (c._destroyed) this.components.remove(c);
          else this.reallyRemoveComponent(c);
        }
      }
    } finally {
      if (scene) this.scenesTearingDown.pop();
    }
    if (scene) this.sceneNodeCount--;
    this.data.remove(e);
    this.unlink(e);
    this.alive[e] = 0;
    this.generations[e]++;
    this.handles[e] = undefined;
    this.transformFacades[e] = undefined;
    this.components.reset(e);
    this.free.push(e);
    this.treeChanged();
  }

  private allocate(name: string, transform: boolean): number {
    let e = this.free.pop();
    if (e === undefined) {
      if (this.highWater >= this.capacity) this.grow(this.capacity * 2);
      e = this.highWater++;
    }
    this.alive[e] = 1;
    this.parentOf[e] = this.firstChild[e] = this.lastChild[e] = this.nextSibling[e] = this.prevSibling[e] = NONE;
    this.flags[e] = 0;
    this.activeSelf[e] = 1;
    this.activeInHierarchy[e] = 0;
    this.inWorld[e] = 0;
    this.names[e] = name;
    this.ids[e] = "";
    this.tags[e] = [];
    this.layers[e] = 0;
    this.components.reset(e);
    this.hasTransform[e] = transform ? 1 : 0;
    this.resetTransform(e);
    this.worldDirty[e] = 1;
    return e;
  }

  private resetTransform(e: number): void {
    this.tPos.fill(0, e * 3, e * 3 + 3);
    this.tRot.fill(0, e * 4, e * 4 + 4);
    this.tRot[e * 4 + 3] = 1;
    this.tScl.fill(1, e * 3, e * 3 + 3);
  }

  private link(e: number, parent: number): void {
    this.parentOf[e] = parent;
    if (parent === NONE) return;
    const last = this.lastChild[parent];
    this.prevSibling[e] = last;
    this.nextSibling[e] = NONE;
    if (last === NONE) this.firstChild[parent] = e;
    else this.nextSibling[last] = e;
    this.lastChild[parent] = e;
    this.treeChanged();
  }

  private unlink(e: number): void {
    const p = this.parentOf[e];
    if (p === NONE) return;
    const prev = this.prevSibling[e], next = this.nextSibling[e];
    if (prev === NONE) this.firstChild[p] = next;
    else this.nextSibling[prev] = next;
    if (next === NONE) this.lastChild[p] = prev;
    else this.prevSibling[next] = prev;
    this.parentOf[e] = this.prevSibling[e] = this.nextSibling[e] = NONE;
  }

  /** Recompute activeInHierarchy / inWorld for a subtree and refresh component states. */
  private refreshActive(e: number): void {
    const stack = [e];
    const changed: number[] = [];
    while (stack.length) {
      const n = stack.pop()!;
      const p = this.parentOf[n];
      const inWorld = n === 0 ? 1 : p !== NONE && this.inWorld[p] ? 1 : 0;
      const active = this.activeSelf[n] && (n === 0 || (p !== NONE && this.activeInHierarchy[p])) ? 1 : 0;
      if (inWorld !== this.inWorld[n] || active !== this.activeInHierarchy[n]) {
        this.inWorld[n] = inWorld;
        this.activeInHierarchy[n] = active;
        changed.push(n);
      }
      for (let c = this.firstChild[n]; c !== NONE; c = this.nextSibling[c]) stack.push(c);
    }
    for (const n of changed) for (const c of [...this.components.of(n)]) this.lifecycle.refresh(c);
  }

  /** The hierarchy changed: the tree order is recomputed, and hooks sorted again, before they're next needed. */
  private treeChanged(): void {
    this.treeDirty = true;
    this.structureVersion++; // a node moved among its siblings: what walks the tree in order sees a new structure
    this.lifecycle.orderChanged();
  }

  /** Each node's place in a depth-first walk from the root (parents first, siblings in order), up to date. */
  private treeOrder(): Int32Array {
    if (!this.treeDirty) return this.order;
    let i = 0;
    const stack = [0];
    while (stack.length) {
      const n = stack.pop()!;
      this.order[n] = i++;
      for (let c = this.lastChild[n]; c !== NONE; c = this.prevSibling[c]) stack.push(c);
    }
    this.treeDirty = false;
    return this.order;
  }

  private grow(capacity: number): void {
    const u8 = (a: Uint8Array) => { const n = new Uint8Array(capacity); n.set(a); return n; };
    const i32 = (a: Int32Array) => { const n = new Int32Array(capacity).fill(NONE); n.set(a); return n; };
    const f32 = (a: Float32Array, stride: number) => { const n = new Float32Array(capacity * stride); n.set(a); return n; };
    const f64 = (a: Float64Array, stride: number) => { const n = new Float64Array(capacity * stride); n.set(a); return n; };
    this.generations = (() => { const n = new Uint32Array(capacity); n.set(this.generations); return n; })();
    this.tVersion = (() => { const n = new Uint32Array(capacity); n.set(this.tVersion); return n; })();
    this.alive = u8(this.alive);
    this.flags = u8(this.flags);
    this.activeSelf = u8(this.activeSelf);
    this.layers = u8(this.layers);
    this.activeInHierarchy = u8(this.activeInHierarchy);
    this.inWorld = u8(this.inWorld);
    this.hasTransform = u8(this.hasTransform);
    this.worldDirty = u8(this.worldDirty);
    this.parentOf = i32(this.parentOf);
    this.firstChild = i32(this.firstChild);
    this.lastChild = i32(this.lastChild);
    this.nextSibling = i32(this.nextSibling);
    this.prevSibling = i32(this.prevSibling);
    this.order = i32(this.order);
    this.tPos = f64(this.tPos, 3);
    this.tRot = f32(this.tRot, 4);
    this.tScl = f32(this.tScl, 3);
    this.tWorld = f64(this.tWorld, 16);
    this.tWorld32 = f32(this.tWorld32, 16);
    this.capacity = capacity;
    for (const t of this.transformFacades) t?._rebind();
    this.data.grow(capacity);
  }
}

// Script hooks as built-in catalog systems, in every World (ADR 0011, 0032).
defineBuiltinSystem({ name: "engine.FixedUpdateScripts", group: FixedStepSimulationSystemGroup, onUpdate: (s) => s.world._runHook("fixedUpdate") });
defineBuiltinSystem({ name: "engine.UpdateScripts", group: SimulationSystemGroup, onUpdate: (s) => s.world._runHook("update") });
defineBuiltinSystem({ name: "engine.LateUpdateScripts", group: PresentationSystemGroup, onUpdate: (s) => s.world._runHook("lateUpdate") });

// `worldService(key)` (ADR 0135) finds the current World through this.
_setWorldServiceLookup(() => World.active);
