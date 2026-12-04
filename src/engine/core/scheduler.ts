/**
 * @internal A World's systems at run time (ADR 0032, 0678, 0679): the catalog entries whose `worlds` filter matches
 * the World's tags (plus those added by name, minus those removed), arranged as a tree of groups; one instance and one
 * `SystemState` per system; lifecycle (`onCreate` before the first update, `onDestroy` when leaving); and the tree walk,
 * which knows no special groups: a group's `onUpdate` decides when and how its children run. Errors are contained
 * (ADR 0582).
 */
import type { DataComponentDef, DataView, Schema } from "./data";
import { onceWarner } from "./onceWarnings";
import { WorldQuery, type QuerySource } from "./query";
import { _running } from "./runningScript";
import {
  FIXED_STEP_GROUP,
  INITIALIZATION_GROUP,
  PRESENTATION_GROUP,
  ROOT_GROUPS,
  SIMULATION_GROUP,
  allEntries,
  brokenEdges,
  catalogVersion,
  constraintsOf,
  findEntry,
  parentOf,
  type CatalogEntry,
} from "./systemCatalog";
import { topoSort } from "./systemOrder";
import type { ISystem, Query, QueryTerm, RowFilter, RunChildren, SystemGroup, SystemRef, SystemState } from "./systemTypes";
import { refId } from "./systemCatalog";
import type { TimeState, World } from "./World";
import { worldsMatch } from "./worlds";

/** The pre-0679 phase names, kept as the root groups' slots (`order("update")` in tests and tools). */
const PHASE_ROOTS: Record<string, string> = { input: INITIALIZATION_GROUP, fixedUpdate: FIXED_STEP_GROUP, update: SIMULATION_GROUP, lateUpdate: PRESENTATION_GROUP };

/** Engine systems' errors, logged once per system and message (ADR 0582). */
const warnBuiltinThrew = onceWarner({ prefix: "[myco] ", log: (m) => console.error(m) });
/** Constraints naming a system outside the group, and groups that don't exist: once each. */
const warnPlacement = onceWarner({ prefix: "[myco] " });

class State implements SystemState {
  enabled = true;
  private readonly queries: WorldQuery[] = [];

  constructor(
    readonly id: string,
    private readonly scheduler: Scheduler,
    readonly world: World,
  ) {}

  get time(): TimeState {
    return this.world.time;
  }

  get dt(): number {
    return this.scheduler.dt;
  }

  query<const T extends readonly QueryTerm[]>(...terms: T): Query<T> {
    for (const q of this.queries) if (q.matches(terms)) return q as unknown as Query<T>;
    const q = new WorldQuery(this.world as unknown as QuerySource, this.scheduler, terms);
    this.queries.push(q);
    return q as unknown as Query<T>;
  }

  single<S extends Schema>(def: DataComponentDef<S>): DataView<S> | null {
    return this.world._singleData(def as unknown as DataComponentDef) as DataView<S> | null;
  }
}

/** A system or group running in this World: its instance (made at `onCreate`) and state. */
interface Slot {
  readonly entry: CatalogEntry;
  readonly state: State;
  instance: ISystem | SystemGroup | null;
}

/** A place in this World's tree. */
interface TreeNode {
  readonly slot: Slot;
  /** A group's children in execution order; null for a system. */
  readonly children: TreeNode[] | null;
  /** A group's `runChildren`, made once per tree. */
  readonly run: RunChildren | null;
}

export class Scheduler {
  private readonly added = new Set<string>();
  private readonly removed = new Set<string>();
  private membershipVersion = 0;
  private builtMembershipVersion = -1;
  private builtCatalogVersion = -1;
  private readonly roots = new Map<string, TreeNode>();
  private readonly nodes = new Map<string, TreeNode>();
  /** Every node in execution order (pre-order: a group before its children). */
  private preorder: TreeNode[] = [];
  private readonly slots = new Map<CatalogEntry, Slot>();
  /** Slots whose `onCreate` ran in this World, in creation order (ADR 0678); destroyed in reverse. */
  private readonly live: Slot[] = [];
  private builds = 0;
  private syncedBuild = -1;
  private disposed = false;

  /** @internal The step of the group running now (`state.dt`). */
  dt = 0;
  /** @internal The row filter of the run now (ADR 0679: the run context, not the query, carries filters). */
  filter: RowFilter | null = null;
  /** @internal Moves on before each system or group runs: a query matches its nodes once per run (ADR 0682). */
  serial = 0;

  constructor(private readonly world: World) {}

  /** Add a catalog system or group to this World by id, even if its `worlds` filter doesn't match. Throws for unknown ids. */
  addSystem(name: string): void {
    if (!findEntry(name)) throw new Error(`Unknown system "${name}": it isn't in the system catalog (define it with defineSystem() first).`);
    this.removed.delete(name);
    this.added.add(name);
    this.membershipVersion++;
  }

  /** Take a system or group (and everything in it) out of this World, even if its `worlds` filter matches. */
  removeSystem(name: string): void {
    this.added.delete(name);
    this.removed.add(name);
    this.membershipVersion++;
  }

  /** Every system this World runs, by id, in execution order (groups left out). */
  names(): string[] {
    if (this.stale()) this.rebuild();
    return this.preorder.filter((n) => !n.children).map((n) => n.slot.entry.id);
  }

  /** The systems under a group (or a root's old phase name), by id, in execution order. For debugging and tests. */
  order(group: SystemRef): string[] {
    if (this.stale()) this.rebuild();
    const id = typeof group === "string" ? (PHASE_ROOTS[group] ?? group) : refId(group);
    const node = id === undefined ? undefined : this.nodes.get(id);
    const out: string[] = [];
    const walk = (n: TreeNode) => {
      for (const c of n.children ?? []) {
        if (c.children) walk(c);
        else out.push(c.slot.entry.id);
      }
    };
    if (node) walk(node);
    return out;
  }

  /** The groups and systems of this World as a tree (the editor's Worlds panel). */
  tree(): SystemTreeItem[] {
    if (this.stale()) this.rebuild();
    const item = (n: TreeNode): SystemTreeItem => ({ id: n.slot.entry.id, kind: n.slot.entry.kind, children: n.children ? n.children.map(item) : [] });
    return ROOT_GROUPS.map((id) => this.roots.get(id)).filter((n): n is TreeNode => !!n).map(item);
  }

  /** Run a root group (or any group) once, with step `dt`. */
  run(group: string, dt: number): void {
    this.prepare();
    const node = this.nodes.get(PHASE_ROOTS[group] ?? group);
    if (!node) return;
    const outerDt = this.dt;
    this.dt = dt;
    try {
      this.runNode(node);
    } finally {
      this.dt = outerDt;
    }
  }

  /**
   * @internal Run a group's children once, bypassing its own `onUpdate`, with step `dt` and row filter `filter`
   * (prediction's re-simulation runs the predicted group's systems for each replayed tick).
   */
  runChildrenOf(group: string, dt: number, filter: RowFilter | null): void {
    this.prepare();
    const node = this.nodes.get(group);
    if (node?.children) this.runChildren(node, filter, dt);
  }

  /**
   * @internal The World is torn down (ADR 0678): every created system's `onDestroy`, in reverse creation order. The
   * scheduler creates nothing after this.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    while (this.live.length) this.destroy(this.live.pop()!);
  }

  private runNode(node: TreeNode): void {
    const slot = node.slot;
    const instance = slot.instance;
    if (!instance || !slot.state.enabled) return;
    const entry = slot.entry;
    const outer = _running.system;
    if (!entry.builtin) _running.system = entry.id; // ADR 0435: services say which defined system asked
    this.serial++;
    try {
      if (node.run) (instance as SystemGroup).onUpdate(slot.state, node.run);
      else (instance as ISystem).onUpdate(slot.state);
    } catch (err) {
      this.report(entry, "onUpdate", err);
    } finally {
      _running.system = outer;
    }
  }

  private runChildren(node: TreeNode, filter: RowFilter | null | undefined, dt: number | undefined): void {
    const children = node.children!;
    const outerFilter = this.filter;
    const outerDt = this.dt;
    if (filter !== undefined) this.filter = filter;
    if (dt !== undefined) this.dt = dt;
    try {
      for (let i = 0; i < children.length; i++) this.runNode(children[i]);
    } finally {
      this.filter = outerFilter;
      this.dt = outerDt;
    }
  }

  /** Before running: the tree is current, systems that left are destroyed and systems that joined are created (ADR 0678). */
  private prepare(): void {
    if (this.stale()) this.rebuild();
    if (this.syncedBuild === this.builds || this.disposed) return;
    this.syncedBuild = this.builds;
    const members = new Set<Slot>(this.preorder.map((n) => n.slot));
    for (let i = this.live.length - 1; i >= 0; i--) {
      const s = this.live[i];
      if (members.has(s)) continue;
      this.live.splice(i, 1);
      this.destroy(s);
    }
    for (const n of this.preorder) if (!n.slot.instance) this.create(n.slot);
  }

  private create(slot: Slot): void {
    this.live.push(slot);
    this.guard(slot.entry, "onCreate", () => {
      const instance = slot.entry.create();
      slot.instance = instance;
      instance.onCreate?.(slot.state);
    });
    // A constructor that threw leaves no instance: the system doesn't run (logged above).
  }

  private destroy(slot: Slot): void {
    const instance = slot.instance;
    slot.instance = null;
    this.slots.delete(slot.entry);
    if (instance?.onDestroy) this.guard(slot.entry, "onDestroy", () => instance.onDestroy!(slot.state));
  }

  private guard(entry: CatalogEntry, hook: string, call: () => void): void {
    const outer = _running.system;
    if (!entry.builtin) _running.system = entry.id;
    try {
      call();
    } catch (err) {
      this.report(entry, hook, err);
    } finally {
      _running.system = outer;
    }
  }

  /**
   * ADR 0582: a system that throws is contained: the error is logged and the frame goes on. An engine system's is logged
   * once per system and message, since a built-in that throws usually throws every frame.
   */
  private report(entry: CatalogEntry, hook: string, err: unknown): void {
    const where = hook === "onUpdate" ? "" : ` in ${hook}`;
    if (!entry.builtin) {
      console.error(`[myco] System "${entry.id}" threw${where}:`, err);
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    const detail = err instanceof Error && err.stack ? err.stack : message;
    warnBuiltinThrew(`${entry.id}\u0000${hook}\u0000${message}`, `Engine system "${entry.id}" threw${where} (logged once per message): ${detail}`);
  }

  private stale(): boolean {
    return this.builtCatalogVersion !== catalogVersion() || this.builtMembershipVersion !== this.membershipVersion;
  }

  private isMember(entry: CatalogEntry): boolean {
    return !this.removed.has(entry.id) && (this.added.has(entry.id) || worldsMatch(entry.worlds, this.world.worldTags));
  }

  private rebuild(): void {
    const all = allEntries();
    const members = all.filter((e) => this.isMember(e));
    const memberIds = new Set(members.map((e) => e.id));
    const knownIds = new Set(all.map((e) => e.id));
    // Children by group, in catalog order (built-ins first, then defined systems in definition order).
    const byGroup = new Map<string, CatalogEntry[]>();
    for (const e of members) {
      let parent = parentOf(e);
      if (parent === null) continue;
      if (!knownIds.has(parent)) {
        warnPlacement(`group\u0000${e.id}\u0000${parent}`, `System "${e.id}" updates in group "${parent}", which isn't defined; it runs in ${SIMULATION_GROUP} instead.`);
        parent = SIMULATION_GROUP;
      }
      const list = byGroup.get(parent);
      if (list) list.push(e);
      else byGroup.set(parent, [e]);
    }
    this.roots.clear();
    this.nodes.clear();
    const preorder: TreeNode[] = [];
    const broken = brokenEdges();
    const build = (entry: CatalogEntry, path: Set<string>): TreeNode => {
      let slot = this.slots.get(entry);
      if (!slot) this.slots.set(entry, (slot = { entry, state: new State(entry.id, this, this.world), instance: null }));
      const isGroup = entry.kind === "group";
      const children: TreeNode[] | null = isGroup ? [] : null;
      const node: TreeNode = { slot, children, run: children ? (filter, dt) => this.runChildren(node, filter, dt) : null };
      this.nodes.set(entry.id, node);
      preorder.push(node);
      if (children) {
        const kids = (byGroup.get(entry.id) ?? []).filter((k) => !path.has(k.id));
        const siblings = new Set(kids.map((k) => k.id));
        const items = kids.map((k) => {
          const c = constraintsOf(k);
          const keep = (id: string) => {
            if (siblings.has(id)) return true;
            if (memberIds.has(id)) {
              warnPlacement(`sibling\u0000${k.id}\u0000${id}`, `System "${k.id}" orders against "${id}", which is in another group; before/after order siblings only, so this is ignored (order the groups instead, ADR 0679).`);
            }
            return false;
          };
          return { name: k.id, after: c.after.filter(keep), before: c.before.filter(keep), entry: k };
        });
        const inner = new Set(path).add(entry.id);
        for (const item of topoSort(items, broken)) children.push(build(item.entry, inner));
      }
      return node;
    };
    for (const id of ROOT_GROUPS) {
      const root = members.find((e) => e.id === id);
      if (root) this.roots.set(id, build(root, new Set()));
    }
    this.preorder = preorder;
    // Forget slots of systems that are neither in the tree nor still to be destroyed (replaced before they ever ran).
    const inTree = new Set(preorder.map((n) => n.slot));
    for (const [entry, slot] of this.slots) if (!inTree.has(slot) && !this.live.includes(slot)) this.slots.delete(entry);
    this.builtCatalogVersion = catalogVersion();
    this.builtMembershipVersion = this.membershipVersion;
    this.builds++;
  }
}

/** One place in a World's system tree (`World.systemTree()`). */
export interface SystemTreeItem {
  readonly id: string;
  readonly kind: "system" | "group";
  readonly children: readonly SystemTreeItem[];
}
