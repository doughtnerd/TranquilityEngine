/**
 * Views show data components (ADR 0681). A `UIView` lists the data components its component shows (`dataProps`: prop
 * name → component id, read from its own node) and the queries it binds (`bind`: prop name → component ids). Each prop is
 * a store (the Svelte store contract, made here: game code never makes one) holding plain values:
 *
 * - a listed component: one plain object per view, refreshed in place from the row and the store set, when the row's
 *   change version (ADR 0680) moved since the view was last given it, or the component came or went (null without it);
 * - a bound query: one plain row object per matching node (`{ entity, id, <key>: { …fields } }`: `entity` the node's
 *   index, unique among the rows, for a keyed `{#each}`; `id` its node id, empty for a node made at runtime without
 *   one), made when the node joins and refreshed in place, in an array that's reused; the store is set when a row joins,
 *   leaves or changes.
 *
 * `engine.UIViewBind` does this for every mounted view once a frame, before the UI hosts flush, in every World (the
 * editor's too, so a view previews its prefab's authored values). An unchanged view costs a version compare per bound
 * component and allocates nothing. Strings arrive through the data store's decode cache (decoded once per change).
 *
 * A view's player is the nearest `ControlledBy { player }` up its hierarchy (-1 without one: any local player).
 */
import type { World } from "../../../engine/core/World";
import { getDataComponentDef, type DataComponentDef, type DataStore } from "../../../engine/core/data";
import type { LayoutNode } from "../../../engine/core/layout";
import { onceWarner } from "../../../engine/core/onceWarnings";
import { plainRefOf } from "../../../engine/core/worldRefs";
import { defineBuiltinSystem, UISystemGroup } from "../../../engine/core/systems";
import { ControlledBy } from "../../../engine/input/players";

const warnOnce = onceWarner({ prefix: "[myco] " });

type Plain = Record<string, unknown>;
type ObjectNode = LayoutNode & { kind: "object" };
type ListNode = LayoutNode & { kind: "list" };
/** A row's (or nested object's, or list's) view, read by name or index. */
type ViewLike = Record<string | number, unknown> & { readonly length?: number };

/**
 * A store as Svelte's `$store` reads it (`subscribe`, returning the unsubscriber). It notifies on every `set`, even with
 * the same object, so a view's prop objects can be refreshed in place.
 */
export class BindStore<T> {
  private subs: ((value: T) => void)[] = [];

  constructor(private value: T) {}

  subscribe(run: (value: T) => void): () => void {
    // Copied on change, so a `set` that's notifying keeps the list it started with.
    this.subs = [...this.subs, run];
    run(this.value);
    return () => {
      const i = this.subs.indexOf(run);
      if (i >= 0) this.subs = [...this.subs.slice(0, i), ...this.subs.slice(i + 1)];
    };
  }

  set(value: T): void {
    this.value = value;
    const subs = this.subs;
    for (let i = 0; i < subs.length; i++) subs[i]!(value);
  }

  get(): T {
    return this.value;
  }
}

/** Refresh `target` in place from an object view: scalars and strings copied, nested objects and lists refreshed in theirs. */
function fillObject(target: Plain, view: ViewLike, node: ObjectNode): void {
  const fields = node.fields;
  for (let i = 0; i < fields.length; i++) {
    const name = fields[i]!.name;
    const f = fields[i]!.node;
    const value = view[name];
    if (f.kind === "object") {
      let o = target[name] as Plain | undefined;
      if (!o) target[name] = o = {};
      fillObject(o, value as ViewLike, f);
    } else if (f.kind === "list") {
      let a = target[name] as unknown[] | undefined;
      if (!a) target[name] = a = [];
      fillList(a, value as ViewLike, f);
    } else if (f.kind === "ref") target[name] = plainRef(target[name], value);
    else target[name] = value;
  }
}

/** Refresh `target` in place from a list view: its length, then each element (objects and lists kept and refreshed). */
function fillList(target: unknown[], list: ViewLike, node: ListNode): void {
  const n = list.length ?? 0;
  if (target.length > n) target.length = n;
  const el = node.element;
  for (let k = 0; k < n; k++) {
    const value = list[k];
    if (el.kind === "object") {
      let o = target[k] as Plain | undefined;
      if (!o) target[k] = o = {};
      fillObject(o, value as ViewLike, el);
    } else if (el.kind === "list") {
      let a = target[k] as unknown[] | undefined;
      if (!a) target[k] = a = [];
      fillList(a, value as ViewLike, el);
    } else if (el.kind === "ref") target[k] = plainRef(target[k], value);
    else target[k] = value;
  }
}

/** A reference as plain data, `{ $node }` (ADR 0683), keeping the object the props already hold when it's the same. */
function plainRef(had: unknown, value: unknown): unknown {
  const now = plainRefOf(value);
  return now && (had as { $node?: string } | null)?.$node === now.$node ? had : now;
}

/** Fill `target` from row `entity` of `store` (whose definition is `def`). */
function fillRow(target: Plain, store: DataStore, def: DataComponentDef, entity: number): void {
  fillObject(target, store.view(entity) as ViewLike, def.layout.root as ObjectNode);
}

/** One listed component: its store, the version the view was last given, and the prop object refreshed in place. */
class PropBinding {
  private def: DataComponentDef | undefined = undefined;
  private store: DataStore | null = null;
  /** The change version last given; -1: never given (the first update gives it whatever it is). */
  private version = -1;
  private present = false;
  private value: Plain = {};
  readonly sink = new BindStore<Plain | null>(null);

  constructor(
    readonly name: string,
    readonly id: string,
  ) {}

  update(world: World, entity: number): void {
    const def = getDataComponentDef(this.id);
    if (def !== this.def) {
      // Defined again (scripts reloaded) or for the first time: a new store, and a fresh object for its fields.
      if (!def && this.id) warnOnce(`UIViewBind:${this.id}`, `UIView: there's no data component "${this.id}" (prop "${this.name}").`);
      this.def = def;
      this.store = def ? world._dataStore(def) : null;
      this.version = -1;
      this.value = {};
    }
    const store = this.store;
    if (!store || store.present[entity] !== 1) {
      if (this.present || this.version === -1) {
        this.present = false;
        this.version = 0;
        this.sink.set(null);
      }
      return;
    }
    const version = store.changeVersion(entity);
    if (this.present && version === this.version) return;
    this.present = true;
    this.version = version;
    fillRow(this.value, store, this.def!, entity);
    this.sink.set(this.value);
  }
}

/** A bound node: its plain row object and the change versions it was filled at, one per component. */
interface BoundRow {
  readonly entity: number;
  readonly row: Plain;
  readonly versions: number[];
  /** The update it last matched in. */
  seen: number;
}

/** One bound query: its rows, kept in join order, and the reused array the store holds. */
class QueryBinding {
  private readonly defs: (DataComponentDef | undefined)[];
  private readonly stores: (DataStore | null)[];
  private readonly rows: Plain[] = [];
  private readonly bound: BoundRow[] = [];
  private readonly byEntity: (BoundRow | undefined)[] = [];
  private pass = 0;
  private given = false;
  readonly sink: BindStore<readonly Plain[]>;

  constructor(
    readonly name: string,
    readonly ids: readonly string[],
  ) {
    this.defs = ids.map(() => undefined);
    this.stores = ids.map(() => null);
    this.sink = new BindStore<readonly Plain[]>(this.rows);
  }

  update(world: World, editing: boolean): void {
    let changed = !this.given;
    this.given = true;
    let missing = this.ids.length === 0;
    for (let k = 0; k < this.ids.length; k++) {
      const def = getDataComponentDef(this.ids[k]!);
      if (def !== this.defs[k]) {
        if (!def) warnOnce(`UIViewBind:${this.ids[k]}`, `UIView: there's no data component "${this.ids[k]}" (bind "${this.name}").`);
        this.defs[k] = def;
        this.stores[k] = def ? world._dataStore(def) : null;
        changed = this.clear() || changed;
      }
      if (!this.stores[k]) missing = true;
    }
    if (missing) {
      changed = this.clear() || changed;
      if (changed) this.sink.set(this.rows);
      return;
    }
    const stores = this.stores as DataStore[];
    let smallest = stores[0]!;
    for (let k = 1; k < stores.length; k++) if (stores[k]!.dense.length < smallest.dense.length) smallest = stores[k]!;
    const pass = ++this.pass;
    const dense = smallest.dense;
    for (let i = 0; i < dense.length; i++) {
      const e = dense[i]!;
      if (!world.alive[e] || !world.inWorld[e] || !world.activeInHierarchy[e]) continue;
      let all = true;
      for (let k = 0; k < stores.length; k++) {
        if (stores[k]!.present[e] !== 1) {
          all = false;
          break;
        }
      }
      if (!all || world.inEditMode(e) !== editing) continue;
      let b = this.byEntity[e];
      if (!b) {
        b = this.join(world, e);
        changed = true;
      } else {
        const id = world.ids[e] ?? "";
        if (b.row.id !== id) {
          b.row.id = id; // the slot went to another node within the frame
          changed = true;
        }
        for (let k = 0; k < stores.length; k++) {
          const version = stores[k]!.changeVersion(e);
          if (version === b.versions[k]) continue;
          b.versions[k] = version;
          fillRow(b.row[this.defs[k]!.key] as Plain, stores[k]!, this.defs[k]!, e);
          changed = true;
        }
      }
      b.seen = pass;
    }
    // Rows that didn't match this time left: close the gaps, keeping the others' order.
    let w = 0;
    for (let r = 0; r < this.bound.length; r++) {
      const b = this.bound[r]!;
      if (b.seen !== pass) {
        this.byEntity[b.entity] = undefined;
        changed = true;
        continue;
      }
      this.bound[w] = b;
      this.rows[w] = b.row;
      w++;
    }
    this.bound.length = w;
    this.rows.length = w;
    if (changed) this.sink.set(this.rows);
  }

  private join(world: World, e: number): BoundRow {
    const row: Plain = { entity: e, id: world.ids[e] ?? "" };
    const versions: number[] = [];
    for (let k = 0; k < this.stores.length; k++) {
      const def = this.defs[k]!;
      const values: Plain = {};
      fillRow(values, this.stores[k]!, def, e);
      row[def.key] = values;
      versions.push(this.stores[k]!.changeVersion(e));
    }
    const b: BoundRow = { entity: e, row, versions, seen: 0 };
    this.byEntity[e] = b;
    this.bound.push(b);
    this.rows.push(row);
    return b;
  }

  /** Drop every row; true if there were any. */
  private clear(): boolean {
    if (!this.bound.length) return false;
    for (const b of this.bound) this.byEntity[b.entity] = undefined;
    this.bound.length = 0;
    this.rows.length = 0;
    return true;
  }
}

/** What a view binds: authored on it, read when it mounts. */
export interface ViewBindSource {
  readonly dataProps: Readonly<Record<string, string>>;
  readonly bind: Readonly<Record<string, readonly string[]>>;
}

/** A mounted view's bindings: one per listed component and per bound query. */
export class ViewBinding {
  private readonly props: PropBinding[] = [];
  private readonly queries: QueryBinding[] = [];

  constructor(
    private readonly world: World,
    private readonly entity: number,
    /** The authored objects it was made from: a view whose `dataProps` or `bind` is replaced mounts again. */
    readonly from: ViewBindSource,
    reserved: readonly string[],
    label: string,
  ) {
    const taken = new Set(reserved);
    const add = (name: string, what: string): boolean => {
      if (taken.has(name)) {
        warnOnce(`UIViewBind:${label}:${name}`, `UIView on "${label}": the prop "${name}" (${what}) is taken; it isn't bound.`);
        return false;
      }
      taken.add(name);
      return true;
    };
    for (const [name, id] of Object.entries(from.dataProps ?? {})) {
      if (typeof id === "string" && add(name, id)) this.props.push(new PropBinding(name, id));
    }
    for (const [name, ids] of Object.entries(from.bind ?? {})) {
      if (Array.isArray(ids) && add(name, ids.join(", "))) this.queries.push(new QueryBinding(name, ids.filter((id): id is string => typeof id === "string")));
    }
    this.update();
  }

  /** The prop names it gives. */
  names(): string[] {
    return [...this.props.map((p) => p.name), ...this.queries.map((q) => q.name)];
  }

  /** Add its stores to `props` (what the component mounts with). */
  addTo(props: Record<string, unknown>): void {
    for (const p of this.props) props[p.name] = p.sink;
    for (const q of this.queries) props[q.name] = q.sink;
  }

  /** Give the view what changed since it was last given it. */
  update(): void {
    const world = this.world;
    const e = this.entity;
    if (!world.alive[e]) return;
    for (let i = 0; i < this.props.length; i++) this.props[i]!.update(world, e);
    if (!this.queries.length) return;
    const editing = world.inEditMode(e);
    for (let i = 0; i < this.queries.length; i++) this.queries[i]!.update(world, editing);
  }
}

/** Each World's mounted views' bindings, updated by `engine.UIViewBind`. */
const byWorld = new WeakMap<World, ViewBinding[]>();

/** Start updating `binding` once a frame (its view mounted). */
export function openViewBinding(world: World, binding: ViewBinding): void {
  let list = byWorld.get(world);
  if (!list) byWorld.set(world, (list = []));
  list.push(binding);
}

/** Stop updating `binding` (its view unmounted). */
export function closeViewBinding(world: World, binding: ViewBinding): void {
  const list = byWorld.get(world);
  const i = list ? list.indexOf(binding) : -1;
  if (i >= 0) list!.splice(i, 1);
}

/** The player whose UI actions drive the view on node `entity`: the nearest `ControlledBy` up its hierarchy, else -1. */
export function viewPlayer(world: World, entity: number): number {
  const store = world._dataStore(ControlledBy);
  const players = store.arrays.player!;
  for (let e = entity; e >= 0; e = world.parentOf[e]!) if (store.present[e] === 1) return players[e]!;
  return -1;
}

defineBuiltinSystem({
  name: "engine.UIViewBind",
  group: UISystemGroup,
  before: ["engine.UIHostFlush"],
  worlds: ["*"],
  onUpdate: ({ world }) => {
    const list = byWorld.get(world);
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      try {
        list[i]!.update();
      } catch (err) {
        console.error("[myco] engine.UIViewBind: a view's data couldn't be given to it:", err);
      }
    }
  },
});
