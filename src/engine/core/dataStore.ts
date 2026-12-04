/**
 * @internal Per-World storage for one data component (ADR 0017, 0680), and the views over it.
 *
 * Columns come from the component's layout (`core/layout/`): one typed array per leaf. Each row has a change version,
 * bumped by a write through a view or the store's own methods only when a stored value changes (a number compares as
 * stored, after `f32` rounding or integer wrapping, so writing the same value again every frame is free), and by
 * `markChanged`, for code writing raw columns; string reads decode once per change through it and the shared intern
 * table.
 *
 * Views are made once per node and kept (as before, ADR 0064): a view's nested object and list views are made the
 * first time they're read and kept with it, and a list view keeps one iterator, so reading and iterating allocate
 * nothing in steady state.
 */
import type { DataComponentDef } from "./data";
import {
  clearNode,
  listLength,
  plainRefs,
  readString,
  sharedIntern,
  storeRef,
  stringEquals,
  writeNode,
  writeSlots,
  type Layout,
  type LayoutNode,
  type Leaf,
  type NumericArray,
  type RefJson,
  type RefTarget,
  type Slots,
  type StringColumn,
} from "./layout";
import { onceWarner } from "./onceWarnings";
import { EncodedStrings } from "./text";

const warnOnce = onceWarner({ prefix: "[myco] " });
/** Comparison literals, encoded on first use (ADR 0680). */
const literals = new EncodedStrings();

type ObjectNode = LayoutNode & { kind: "object" };
type ListNode = LayoutNode & { kind: "list" };

/**
 * How a store's references meet the World's nodes (ADR 0683): the World that owns the store supplies it. A store
 * without one (tests of the layout alone) keeps references as plain slot and generation numbers.
 */
export interface RefResolver extends RefJson {
  /** The node (for `GameObject`) or its component of class `target` at (`slot`, `generation`), or null. */
  resolve(slot: number, generation: number, target: RefTarget): object | null;
  /** Write `value` (a node or a component of this World, or null) as a slot and generation into `out`. Throws otherwise. */
  locate(value: unknown, target: RefTarget, out: Uint32Array): void;
}

const plainResolver: RefResolver = {
  ...plainRefs,
  resolve: () => null,
  locate: (value, target, out) => plainRefs.write(value, target, out),
};

const locateScratch = new Uint32Array(2);

/** What every view holds: its store, node slot, flat element index (in the lists around it) and child views. */
interface ViewBase {
  _s: DataStore;
  _e: number;
  _j: number;
  _c: (object | undefined)[] | undefined;
}

export class DataStore {
  /** Columns by leaf index (`def.layout.leaves`). */
  cols: NumericArray[];
  /** Columns by leaf path (`"hull.hp"`, `"crew.$length"`): numeric code (camera rig, animation bindings) reads these. */
  arrays: Record<string, NumericArray> = {};
  present: Uint8Array;
  dense: number[] = [];
  denseIndex: Int32Array;
  /** Per row: its change version (ADR 0680). */
  versions: Uint32Array;
  readonly layout: Layout;
  private clock = 0;
  private capacity: number;
  private views: (object | undefined)[] = [];
  /** Per string leaf: the last string read per value, and the row version it was read at. */
  private readonly strings: (string[] | undefined)[];
  private readonly stringVersions: (Uint32Array | undefined)[];
  private columnSet: { cols: NumericArray[]; value: object } | null = null;
  private readonly fitWarning = (path: string, message: string) => warnOnce(`${this.def.id}.${path}`, `${this.def.id}: ${message}`);

  constructor(
    readonly def: DataComponentDef,
    capacity: number,
    /** @internal How references resolve: the owning World (ADR 0683). */
    readonly refs: RefResolver = plainResolver,
  ) {
    this.layout = def.layout;
    this.capacity = capacity;
    this.cols = this.layout.allocate(capacity);
    this.present = new Uint8Array(capacity);
    this.denseIndex = new Int32Array(capacity).fill(-1);
    this.versions = new Uint32Array(capacity);
    this.strings = this.layout.leaves.map(() => undefined);
    this.stringVersions = this.layout.leaves.map(() => undefined);
    this.indexArrays();
  }

  private indexArrays(): void {
    const arrays: Record<string, NumericArray> = {};
    for (const l of this.layout.leaves) arrays[l.path] = this.cols[l.index]!;
    this.arrays = arrays;
  }

  grow(capacity: number): void {
    this.cols = this.layout.grow(this.cols, capacity);
    this.indexArrays();
    const present = new Uint8Array(capacity);
    present.set(this.present);
    this.present = present;
    const denseIndex = new Int32Array(capacity).fill(-1);
    denseIndex.set(this.denseIndex);
    this.denseIndex = denseIndex;
    const versions = new Uint32Array(capacity);
    versions.set(this.versions);
    this.versions = versions;
    for (const l of this.layout.leaves) {
      const v = this.stringVersions[l.index];
      if (!v) continue;
      const next = new Uint32Array(capacity * l.count);
      next.set(v);
      this.stringVersions[l.index] = next;
      this.strings[l.index]!.length = capacity * l.count;
    }
    this.capacity = capacity;
  }

  /** Row `entity` changed: bump its change version. */
  markChanged(entity: number): void {
    let v = ++this.clock >>> 0;
    if (v === 0) v = ++this.clock >>> 0; // 0 is "never written"
    this.versions[entity] = v;
  }

  /** Row `entity`'s change version (0: never written). */
  changeVersion(entity: number): number {
    return this.versions[entity]!;
  }

  /** Give node `entity` this component: every field at its default, then `init`'s values (plain JSON). */
  add(entity: number, init?: Readonly<Record<string, unknown>>): void {
    if (!this.present[entity]) {
      this.present[entity] = 1;
      this.denseIndex[entity] = this.dense.length;
      this.dense.push(entity);
    }
    this.layout.clearRow(this.cols, entity);
    if (init) this.layout.write(this.cols, entity, init, this.fitWarning, this.refs);
    this.markChanged(entity); // adding always counts, even with every value at its default
  }

  remove(entity: number): void {
    if (!this.present[entity]) return;
    this.present[entity] = 0;
    const i = this.denseIndex[entity]!;
    const last = this.dense.pop()!;
    if (last !== entity) {
      this.dense[i] = last;
      this.denseIndex[last] = i;
    }
    this.denseIndex[entity] = -1;
    this.views[entity] = undefined;
    this.markChanged(entity);
  }

  /** Row `entity` as plain JSON (strings decoded). */
  read(entity: number): Record<string, unknown> {
    return this.layout.read(this.cols, entity, sharedIntern, this.refs);
  }

  /** Field (or object path) `path` of row `entity` as plain JSON. */
  readField(entity: number, path: string): unknown {
    return this.layout.readField(this.cols, entity, path, sharedIntern, this.refs);
  }

  /** Write field (or object path) `path` of row `entity` whole from plain JSON. False if there's no such field. */
  writeField(entity: number, path: string, value: unknown): boolean {
    const node = this.layout.node(path);
    if (!node) return false;
    if (writeNode(node, this.cols, entity, 0, value, this.fitWarning, this.refs)) this.markChanged(entity);
    return true;
  }

  /** Write the fields `value` has (plain JSON) to row `entity`. */
  write(entity: number, value: Readonly<Record<string, unknown>>): void {
    if (this.layout.write(this.cols, entity, value, this.fitWarning, this.refs)) this.markChanged(entity);
  }

  /** Write wire slots (replication) to row `entity`; bumps its version only when a value changed. */
  writeSlots(entity: number, slots: Slots, values: ArrayLike<number>, at: number, skip?: Uint8Array | null): void {
    if (writeSlots(this.layout, this.cols, entity, slots, values, at, skip)) this.markChanged(entity);
  }

  /** The string at flat element `j` of `leaf` in row `entity`: decoded once per change of the row. */
  string(leaf: Leaf, entity: number, j: number): string {
    const slot = entity * leaf.count + j;
    let versions = this.stringVersions[leaf.index];
    const version = this.versions[entity]!;
    if (versions && versions[slot] === version && version !== 0) return this.strings[leaf.index]![slot]!;
    if (!versions) {
      versions = this.stringVersions[leaf.index] = new Uint32Array(this.capacity * leaf.count);
      this.strings[leaf.index] = new Array<string>(this.capacity * leaf.count);
    }
    const s = readString(leaf, this.cols, entity, j, sharedIntern);
    versions[slot] = version;
    this.strings[leaf.index]![slot] = s;
    return s;
  }

  /** Write `text` to the string at flat element `j` of `leaf` in row `entity` (cut to fit, warned once). */
  setString(leaf: Leaf, entity: number, j: number, text: string): void {
    if (writeNode({ kind: "string", leaf }, this.cols, entity, j, text, this.fitWarning)) this.markChanged(entity);
  }

  /** Whether that string is `literal`, compared as bytes (the literal's encoding is cached). */
  stringEquals(leaf: Leaf, entity: number, j: number, literal: string): boolean {
    return stringEquals(leaf, this.cols, entity, j, literals.get(literal));
  }

  /** The view of node `entity`'s row: made once, kept while the node has the component. */
  view(entity: number): object {
    let v = this.views[entity];
    if (!v) {
      v = makeView(this.def.viewProto, this, entity, 0);
      this.views[entity] = v;
    }
    return v;
  }

  /** The columns `query.column` gives (ADR 0064, 0680), made again only when the arrays are replaced (growth). */
  columns(): object {
    if (this.columnSet?.cols === this.cols) return this.columnSet.value;
    const value: Record<string, unknown> = {};
    for (const l of this.layout.leaves) value[l.path] = l.kind === "str" ? stringColumn(this, l) : this.cols[l.index];
    Object.defineProperty(value, "markChanged", { value: (index: number) => this.markChanged(index) });
    Object.defineProperty(value, "changeVersion", { value: (index: number) => this.changeVersion(index) });
    Object.defineProperty(value, "has", { value: (index: number) => this.present[index] === 1 });
    this.columnSet = { cols: this.cols, value };
    return value;
  }

  /** @internal Where list pushes that don't fit warn. */
  warnFit(path: string, message: string): void {
    this.fitWarning(path, message);
  }
}

function stringColumn(store: DataStore, leaf: Leaf): StringColumn {
  return {
    bytes: store.cols[leaf.index] as Uint8Array,
    stride: leaf.stride,
    width: leaf.width,
    equals: (index, literal, element = 0) => store.stringEquals(leaf, index, element, literal),
  };
}

function makeView(proto: object, store: DataStore, entity: number, j: number): object {
  const v = Object.create(proto) as ViewBase;
  v._s = store;
  v._e = entity;
  v._j = j;
  v._c = undefined;
  return v;
}

/** A child view of `parent` (a nested object, a list, or a list's element), made on first use and kept. */
function child(parent: ViewBase, slot: number, proto: object, j: number): object {
  const c = (parent._c ??= []);
  return (c[slot] ??= makeView(proto, parent._s, parent._e, j));
}

// --- view prototypes ---------------------------------------------------------------------------------------------------

/** Prototypes by layout node, made once per definition. */
const protos = new WeakMap<LayoutNode, object>();

/**
 * @internal The view prototype for a layout's root (`def.viewProto`): accessors for every field, with nested object
 * and list prototypes below it.
 */
export function viewPrototype(layout: Layout): object {
  return protoFor(layout.root);
}

function protoFor(node: LayoutNode): object {
  let p = protos.get(node);
  if (!p) protos.set(node, (p = node.kind === "list" ? listProto(node) : objectProto(node as ObjectNode)));
  return p;
}

function objectProto(node: ObjectNode): object {
  const proto: Record<string, unknown> = {};
  let slots = 0;
  const strings: Record<string, Leaf> = {};
  for (const { name, node: f } of node.fields) {
    Object.defineProperty(proto, name, { enumerable: true, ...accessor(f, () => slots++, strings, name) });
  }
  Object.defineProperty(proto, "_strings", { value: strings });
  Object.defineProperty(proto, "toJSON", {
    value(this: ViewBase) {
      return readJSON(node, this);
    },
  });
  return proto;
}

/** The getter and setter of a field node on an object view. */
function accessor(f: LayoutNode, nextSlot: () => number, strings: Record<string, Leaf>, name: string): PropertyDescriptor {
  switch (f.kind) {
    case "scalar": {
      const { index, stride, kind, count } = f.leaf;
      const bool = kind === "bool";
      if (count === 1) {
        // Outside lists: one value per row, at the row's slot.
        return bool
          ? {
              get(this: ViewBase) {
                return this._s.cols[index]![this._e] !== 0;
              },
              set(this: ViewBase, v: unknown) {
                const col = this._s.cols[index]!;
                const b = v ? 1 : 0;
                if (col[this._e] === b) return;
                col[this._e] = b;
                this._s.markChanged(this._e);
              },
            }
          : {
              get(this: ViewBase) {
                return this._s.cols[index]![this._e];
              },
              set(this: ViewBase, v: number) {
                // Compared after the write, so a value that rounds (f32) or wraps (integers) to what's stored is no change.
                const col = this._s.cols[index]!;
                const before = col[this._e]!;
                col[this._e] = v;
                if (!Object.is(col[this._e], before)) this._s.markChanged(this._e);
              },
            };
      }
      return {
        get(this: ViewBase) {
          const v = this._s.cols[index]![this._e * stride + this._j]!;
          return bool ? v !== 0 : v;
        },
        set(this: ViewBase, v: unknown) {
          const col = this._s.cols[index]!;
          const k = this._e * stride + this._j;
          const before = col[k]!;
          col[k] = bool ? (v ? 1 : 0) : (v as number);
          if (!Object.is(col[k], before)) this._s.markChanged(this._e);
        },
      };
    }
    case "string": {
      const leaf = f.leaf;
      strings[name] = leaf;
      return {
        get(this: ViewBase) {
          return this._s.string(leaf, this._e, this._j);
        },
        set(this: ViewBase, v: string) {
          this._s.setString(leaf, this._e, this._j, typeof v === "string" ? v : String(v ?? ""));
        },
      };
    }
    case "ref":
      return {
        get(this: ViewBase) {
          return resolveRef(f, this._s, this._e, this._j);
        },
        set(this: ViewBase, v: unknown) {
          assignRef(f, this._s, this._e, this._j, v);
        },
      };
    case "object":
    case "list": {
      const slot = nextSlot();
      const proto = protoFor(f);
      return {
        get(this: ViewBase) {
          return child(this, slot, proto, this._j);
        },
        set(this: ViewBase, v: unknown) {
          if (writeNode(f, this._s.cols, this._e, this._j, v, (p, m) => this._s.warnFit(p, m), this._s.refs)) this._s.markChanged(this._e);
        },
      };
    }
  }
}

const DONE: IteratorResult<unknown> = Object.freeze({ value: undefined, done: true });

/** Reused list iterator state. */
interface ListIterator extends Iterator<unknown> {
  _list: ViewBase | null;
  _k: number;
  _result: { value: unknown; done: boolean };
}

function listProto(node: ListNode): object {
  const { capacity, length: lengthLeaf, element } = node;
  const elementProto = element.kind === "object" || element.kind === "list" ? protoFor(element) : null;
  const len = (v: ViewBase): number => listLength(node, v._s.cols, v._e, v._j);
  const at = (v: ViewBase, k: number): unknown => {
    const j = v._j * capacity + k;
    switch (element.kind) {
      case "scalar": {
        const l = element.leaf;
        const x = v._s.cols[l.index]![v._e * l.stride + j]!;
        return l.kind === "bool" ? x !== 0 : x;
      }
      case "string":
        return v._s.string(element.leaf, v._e, j);
      case "ref":
        return resolveRef(element, v._s, v._e, j);
      default:
        return child(v, k, elementProto!, j);
    }
  };
  /** Write element `k`; bumps the row's version only when a stored value changed. */
  const put = (v: ViewBase, k: number, value: unknown) => {
    if (writeNode(element, v._s.cols, v._e, v._j * capacity + k, value, (p, m) => v._s.warnFit(p, m), v._s.refs)) v._s.markChanged(v._e);
  };
  const proto: Record<string, unknown> = {};
  const hidden = (name: string | symbol, value: unknown) => Object.defineProperty(proto, name, { value });
  Object.defineProperty(proto, "length", {
    get(this: ViewBase) {
      return len(this);
    },
  });
  hidden("capacity", capacity);
  hidden("push", function (this: ViewBase, value: unknown): boolean {
    const n = len(this);
    if (n >= capacity) {
      this._s.warnFit(node.path, `"${node.path}" holds ${capacity} elements; a push past that was dropped.`);
      return false;
    }
    writeNode(element, this._s.cols, this._e, this._j * capacity + n, value, (p, m) => this._s.warnFit(p, m), this._s.refs);
    this._s.cols[lengthLeaf.index]![this._e * lengthLeaf.stride + this._j] = n + 1;
    this._s.markChanged(this._e); // the length changed
    return true;
  });
  hidden("set", function (this: ViewBase, k: number, value: unknown): void {
    if (!(Number.isInteger(k) && k >= 0 && k < len(this))) throw new RangeError(`${node.path}.set(${k}): the list has ${len(this)} elements.`);
    put(this, k, value);
  });
  hidden("clear", function (this: ViewBase): void {
    if (clearNode(node, this._s.cols, this._e, this._j)) this._s.markChanged(this._e);
  });
  hidden("toJSON", function (this: ViewBase) {
    return readJSON(node, this);
  });
  hidden(Symbol.iterator, function (this: ViewBase & { _it?: ListIterator }): Iterator<unknown> {
    // One iterator per list view, reused; a second loop over the same list while one runs gets its own.
    let it = this._it;
    if (!it || it._list !== null) {
      const fresh: ListIterator = {
        _list: null,
        _k: 0,
        _result: { value: undefined, done: false },
        next(this: ListIterator) {
          const list = this._list;
          if (list && this._k < len(list)) {
            this._result.value = at(list, this._k++);
            return this._result as IteratorResult<unknown>;
          }
          this._list = null;
          this._result.value = undefined;
          return DONE;
        },
        return(this: ListIterator) {
          this._list = null;
          return DONE;
        },
      };
      if (!it) this._it = fresh;
      it = fresh;
    }
    it._list = this;
    it._k = 0;
    it._result.done = false;
    return it;
  });
  for (let k = 0; k < capacity; k++) {
    Object.defineProperty(proto, k, {
      get(this: ViewBase) {
        return k < len(this) ? at(this, k) : undefined;
      },
      set(this: ViewBase, value: unknown) {
        if (k >= len(this)) throw new RangeError(`${node.path}[${k}]: the list has ${len(this)} elements (push to add one).`);
        put(this, k, value);
      },
    });
  }
  return proto;
}

/** A view's values as plain JSON. */
function readJSON(node: LayoutNode, v: ViewBase): unknown {
  switch (node.kind) {
    case "object": {
      const out: Record<string, unknown> = {};
      for (const f of node.fields) out[f.name] = readJSON(f.node, v);
      return out;
    }
    case "list": {
      const n = listLength(node, v._s.cols, v._e, v._j);
      const out: unknown[] = [];
      for (let k = 0; k < n; k++) out.push(readJSON(node.element, { ...v, _j: v._j * node.capacity + k }));
      return out;
    }
    case "string":
      return v._s.string(node.leaf, v._e, v._j);
    case "scalar": {
      const x = v._s.cols[node.leaf.index]![v._e * node.leaf.stride + v._j]!;
      return node.leaf.kind === "bool" ? x !== 0 : x;
    }
    case "ref": {
      const k = v._e * node.slot.stride + v._j;
      return v._s.refs.read(v._s.cols[node.slot.index]![k]!, v._s.cols[node.generation.index]![k]!);
    }
  }
}

/** The node or component a reference at flat element `j` of row `entity` points at, or null (ADR 0683). */
function resolveRef(node: LayoutNode & { kind: "ref" }, store: DataStore, entity: number, j: number): object | null {
  const k = entity * node.slot.stride + j;
  const slot = store.cols[node.slot.index]![k]!;
  return slot === 0 ? null : store.refs.resolve(slot, store.cols[node.generation.index]![k]!, node.target);
}

/** Point the reference at flat element `j` of row `entity` at `value`; bumps the row's version only if it changed. */
function assignRef(node: LayoutNode & { kind: "ref" }, store: DataStore, entity: number, j: number, value: unknown): void {
  store.refs.locate(value, node.target, locateScratch);
  if (storeRef(node, store.cols, entity, j, locateScratch[0]!, locateScratch[1]!)) store.markChanged(entity);
}

/** @internal Whether string field `field` of view `view` is `literal`, compared as bytes (ADR 0680). */
export function viewStringEquals(view: object, field: string, literal: string): boolean {
  const v = view as ViewBase & { _strings?: Record<string, Leaf> };
  const leaf = v._strings?.[field];
  if (!leaf || !v._s) throw new Error(`equals: "${field}" isn't a string field of that view.`);
  return v._s.stringEquals(leaf, v._e, v._j, literal);
}
