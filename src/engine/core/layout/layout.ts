/**
 * A schema's layout (ADR 0680): compiled once into flat leaves, one typed-array column each, and the tree that maps
 * JSON values onto them. Every generic walk over a data component's columns (stores, views, copies, comparisons,
 * scene JSON, the wire) goes through this module, so none of them learns nested leaves, strides or list lengths.
 *
 * Addressing: a leaf inside lists of capacities c1..cn holds `count = c1·…·cn` values per row, each `width` array
 * elements wide (1 for numbers, the string's bytes for strings), so `stride = count · width` elements per row. A
 * value at flat element index `j` (`j = (i1·c2 + i2)·c3 + …`) of row `row` starts at `row · stride + j · width`. A
 * list's length leaf (`u16`) has one value per element of the lists around it.
 *
 * Strings: a one-byte length then UTF-8 (two bytes of length, little-endian, for widths over 256), the rest zero.
 * Unused list elements are zero too, so equal values are equal bytes.
 */
import { bytesEqual, encodeUtf8Into, InternTable, utf8ByteLength } from "../text";
import {
  describe,
  isListType,
  isRefType,
  isScalarType,
  isSchema,
  isFixedStringType,
  u16,
  u32,
  type NumericArray,
  type NumericArrayConstructor,
  type ScalarKind,
  type ScalarType,
  type Schema,
  type FieldType,
  type FixedStringType,
  type RefTarget,
} from "./types";

/** What a leaf holds. */
export type LeafKind = ScalarKind | "str" | "length";

/** One column of a layout. */
export interface Leaf {
  /** Its index in `layout.leaves` (and in a column set). */
  readonly index: number;
  /** `"hull.hp"`, `"crew.name"`; a list's length is `"crew.$length"`, a list of numbers' elements `"crew"`. */
  readonly path: string;
  /** The top-level field it belongs to. */
  readonly field: string;
  readonly kind: LeafKind;
  /** Its declared type (`u16` for a list length). */
  readonly type: ScalarType | FixedStringType;
  readonly array: NumericArrayConstructor;
  /** Bytes per array element. */
  readonly elementBytes: number;
  /** Array elements per value: 1, or a string's bytes. */
  readonly width: number;
  /** Values per row: the product of the capacities of the lists around it (1 outside lists). */
  readonly count: number;
  /** Array elements per row: `count · width`. */
  readonly stride: number;
  /** Bytes of length prefix (strings: 1, or 2 over 256 bytes; else 0). */
  readonly prefix: number;
  /** The length leaf of the innermost list around it (null outside lists, and for a top-level list's own length). */
  readonly lengthOf: Leaf | null;
  /** A reference's slot or generation leaf (ADR 0683; both `u32`), else null. */
  readonly ref: "slot" | "generation" | null;
}

/** A layout's tree: how JSON values map onto leaves. */
export type LayoutNode =
  | { readonly kind: "scalar"; readonly leaf: Leaf }
  | { readonly kind: "string"; readonly leaf: Leaf }
  | { readonly kind: "object"; readonly fields: readonly { readonly name: string; readonly node: LayoutNode }[] }
  | { readonly kind: "list"; readonly capacity: number; readonly length: Leaf; readonly element: LayoutNode; readonly path: string }
  | { readonly kind: "ref"; readonly slot: Leaf; readonly generation: Leaf; readonly target: RefTarget; readonly path: string };

/**
 * How references become plain JSON and back (ADR 0683), supplied by the World that owns the columns: this module
 * knows slots and generations, not nodes. Without one, a reference reads `{ "$node": "#slot:generation" }`, and only
 * that form (or null) can be written.
 */
export interface RefJson {
  /** The plain form of the reference at (`slot`, `generation`): `{ $node }`, or null for none or a node that's gone. */
  read(slot: number, generation: number): unknown;
  /** Write `value` (a node, a component, `{ $node }` or null) as a slot and generation into `out[0]`, `out[1]`. */
  write(value: unknown, target: RefTarget, out: Uint32Array): void;
}

const refScratch = new Uint32Array(2);

/** `"#slot:generation"`, the plain form of a reference to a node that has no scene id. */
export const refId = (slot: number, generation: number): string => `#${slot}:${generation}`;

/** The slot and generation in a `"#slot:generation"` id into `out`, or false if it isn't one. */
export function parseRefId(id: unknown, out: Uint32Array): boolean {
  if (typeof id !== "string") return false;
  const m = /^#(\d+):(\d+)$/.exec(id);
  if (!m) return false;
  out[0] = Number(m[1]);
  out[1] = Number(m[2]);
  return true;
}

/** The default `RefJson`: slots and generations as `"#slot:generation"`. */
export const plainRefs: RefJson = {
  read: (slot, generation) => (slot === 0 ? null : { $node: refId(slot, generation) }),
  write(value, _target, out) {
    out[0] = out[1] = 0;
    if (value === null || value === undefined) return;
    if (!parseRefId((value as { $node?: unknown }).$node, out)) throw new Error(`a reference takes a node, a component, null or { "$node": "#slot:generation" } here (got ${describe(value)}).`);
  },
};

/** One value of a layout's columns at a row: a leaf and the array element (from the row's start) it's at. */
export interface Slots {
  readonly leaves: Int32Array;
  readonly offsets: Int32Array;
  /** Each slot's kind as it travels: the leaf's kind, `u8` for a string's bytes, `u16` for a list length. */
  readonly kinds: readonly ScalarKind[];
  /** Each slot's leaf path. */
  readonly paths: readonly string[];
  readonly length: number;
}

const isPlainObject = (t: unknown): t is Schema =>
  typeof t === "object" && t !== null && Object.getPrototypeOf(t) === Object.prototype && typeof (t as { kind?: unknown }).kind !== "string";

/** Told when a value doesn't fit (a string cut, a list element dropped): the leaf or list path. */
export type FitWarning = (path: string, message: string) => void;

const NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
/** Field names a component can't use at the top level: they're `Columns`' methods. */
const RESERVED = new Set(["markChanged", "changeVersion", "has"]);

export class Layout {
  readonly leaves: readonly Leaf[];
  readonly root: LayoutNode & { kind: "object" };
  /** Leaves by path. */
  readonly byPath: ReadonlyMap<string, Leaf>;
  /** Bytes per row. */
  readonly rowBytes: number;
  /** Bytes per row of each top-level field. */
  readonly fieldBytes: Readonly<Record<string, number>>;
  /** Whether every leaf is a number or boolean outside lists (a flat schema). */
  readonly flat: boolean;

  constructor(readonly schema: Schema, what = "schema") {
    const leaves: Leaf[] = [];
    const build = (t: FieldType, path: string, field: string, count: number, lengthOf: Leaf | null, depth: number): LayoutNode => {
      if (depth > 16) throw new Error(`${what}: "${path}" nests more than 16 deep.`);
      if (isScalarType(t) || isFixedStringType(t)) {
        const str = isFixedStringType(t);
        const width = str ? t.bytes : 1;
        const array = str ? Uint8Array : t.array;
        const leaf: Leaf = {
          index: leaves.length,
          path,
          field,
          kind: str ? "str" : (t as ScalarType).kind,
          type: t,
          array,
          elementBytes: array.BYTES_PER_ELEMENT,
          width,
          count,
          stride: width * count,
          prefix: str ? (width > 256 ? 2 : 1) : 0,
          lengthOf,
          ref: null,
        };
        leaves.push(leaf);
        return { kind: str ? "string" : "scalar", leaf };
      }
      if (isListType(t)) {
        const length: Leaf = {
          index: leaves.length,
          path: `${path}.$length`,
          field,
          kind: "length",
          type: u16,
          array: Uint16Array,
          elementBytes: 2,
          width: 1,
          count,
          stride: count,
          prefix: 0,
          lengthOf,
          ref: null,
        };
        leaves.push(length);
        const element = build(t.element, path, field, count * t.capacity, length, depth + 1);
        return { kind: "list", capacity: t.capacity, length, element, path };
      }
      if (isRefType(t)) {
        const leaf = (part: "slot" | "generation"): Leaf => {
          const l: Leaf = { index: leaves.length, path: `${path}.$${part}`, field, kind: "u32", type: u32, array: Uint32Array, elementBytes: 4, width: 1, count, stride: count, prefix: 0, lengthOf, ref: part };
          leaves.push(l);
          return l;
        };
        const slot = leaf("slot");
        return { kind: "ref", slot, generation: leaf("generation"), target: t.target, path };
      }
      // An object-shaped value is walked field by field (not checked whole first), so an error names the bad field.
      if (isSchema(t) || isPlainObject(t)) {
        const fields = Object.keys(t).map((name) => {
          if (!NAME.test(name) || name === "$length" || name === "$slot" || name === "$generation") throw new Error(`${what}: field "${path ? `${path}.` : ""}${name}" must be a name of letters, digits, _ and $ (no dots; "$length", "$slot" and "$generation" name list lengths and reference parts).`);
          return { name, node: build(t[name]!, path ? `${path}.${name}` : name, field || name, count, lengthOf, depth + 1) };
        });
        return { kind: "object", fields };
      }
      throw new Error(`${what}: "${path}" isn't a field type (${describe(t)}); use f32, f64, i8, i16, i32, u8, u16, u32, bool, str16…str512, ref(Class), a nested { … } or list(type, capacity).`);
    };
    for (const name of Object.keys(schema)) if (RESERVED.has(name)) throw new Error(`${what}: "${name}" is reserved (query.column's columns have a ${name} method); rename the field.`);
    const root = build(schema, "", "", 1, null, 0) as LayoutNode & { kind: "object" };
    this.root = root;
    this.leaves = leaves;
    this.byPath = new Map(leaves.map((l) => [l.path, l]));
    const fieldBytes: Record<string, number> = {};
    let rowBytes = 0;
    for (const l of leaves) {
      const b = l.stride * l.elementBytes;
      fieldBytes[l.field] = (fieldBytes[l.field] ?? 0) + b;
      rowBytes += b;
    }
    this.fieldBytes = fieldBytes;
    this.rowBytes = rowBytes;
    this.flat = root.fields.every((f) => f.node.kind === "scalar");
  }

  /** The node of top-level field `name`, or of a dotted path through objects (`"hull.hp"`), or undefined. */
  node(path: string): LayoutNode | undefined {
    let node: LayoutNode = this.root;
    for (const part of path.split(".")) {
      if (node.kind !== "object") return undefined;
      const f: { name: string; node: LayoutNode } | undefined = node.fields.find((x) => x.name === part);
      if (!f) return undefined;
      node = f.node;
    }
    return node;
  }

  // --- columns ---------------------------------------------------------------------------------------------------

  /** New columns for `capacity` rows, all zero (every field at its default). */
  allocate(capacity: number): NumericArray[] {
    return this.leaves.map((l) => new l.array(capacity * l.stride));
  }

  /** `cols` grown to `capacity` rows, values kept. */
  grow(cols: readonly NumericArray[], capacity: number): NumericArray[] {
    return this.leaves.map((l, i) => {
      const next = new l.array(capacity * l.stride);
      (next as Uint8Array).set(cols[i] as Uint8Array);
      return next;
    });
  }

  /** Set row `row` to the defaults: 0, false, "", empty lists. */
  clearRow(cols: readonly NumericArray[], row: number): void {
    for (const l of this.leaves) cols[l.index]!.fill(0, row * l.stride, (row + 1) * l.stride);
  }

  /** Copy row `srcRow` of `src` to row `dstRow` of `dst` (both of this layout). */
  copyRow(src: readonly NumericArray[], srcRow: number, dst: readonly NumericArray[], dstRow: number): void {
    for (const l of this.leaves) {
      const from = src[l.index]!;
      if (l.stride === 1) dst[l.index]![dstRow] = from[srcRow]!;
      else (dst[l.index] as Uint8Array).set((from as Uint8Array).subarray(srcRow * l.stride, (srcRow + 1) * l.stride), dstRow * l.stride);
    }
  }

  /** Whether two rows (of this layout) hold the same values. */
  rowsEqual(a: readonly NumericArray[], aRow: number, b: readonly NumericArray[], bRow: number): boolean {
    for (const l of this.leaves) {
      const x = a[l.index]!, y = b[l.index]!;
      for (let k = 0; k < l.stride; k++) if (!Object.is(x[aRow * l.stride + k], y[bRow * l.stride + k])) return false;
    }
    return true;
  }

  // --- JSON ------------------------------------------------------------------------------------------------------

  /** Row `row` as plain JSON (strings decoded through `intern` when given). */
  read(cols: readonly NumericArray[], row: number, intern?: InternTable, refs?: RefJson): Record<string, unknown> {
    return readNode(this.root, cols, row, 0, intern, refs) as Record<string, unknown>;
  }

  /** Top-level field (or object path) `path` of row `row` as plain JSON. */
  readField(cols: readonly NumericArray[], row: number, path: string, intern?: InternTable, refs?: RefJson): unknown {
    const node = this.node(path);
    if (!node) throw new Error(`no field "${path}"`);
    return readNode(node, cols, row, 0, intern, refs);
  }

  /**
   * Write plain JSON `value` to row `row`: every field it has, others left as they are. A field is written whole: a
   * nested object's missing leaves and a list's unlisted elements take their defaults. Unknown keys are ignored. Returns whether any stored value changed.
   */
  write(cols: readonly NumericArray[], row: number, value: Readonly<Record<string, unknown>>, warn?: FitWarning, refs?: RefJson): boolean {
    let changed = false;
    for (const f of this.root.fields) if (value[f.name] !== undefined && writeNode(f.node, cols, row, 0, value[f.name], warn, refs)) changed = true;
    return changed;
  }

  /** Write field (or object path) `path` of row `row` whole from plain JSON. Returns false if there's no such field. */
  writeField(cols: readonly NumericArray[], row: number, path: string, value: unknown, warn?: FitWarning, refs?: RefJson): boolean {
    const node = this.node(path);
    if (!node) return false;
    writeNode(node, cols, row, 0, value, warn, refs);
    return true;
  }

  // --- the wire --------------------------------------------------------------------------------------------------

  /**
   * Every slot (number, boolean, string byte, list length) of the fields `paths` names (top-level names or object
   * paths; all fields without), in leaf order.
   */
  slots(paths?: readonly string[]): Slots {
    const chosen = paths ? this.leaves.filter((l) => paths.some((p) => l.path === p || l.path.startsWith(`${p}.`))) : this.leaves;
    const leaves: number[] = [];
    const offsets: number[] = [];
    const kinds: ScalarKind[] = [];
    const names: string[] = [];
    for (const l of chosen) {
      const kind: ScalarKind = l.kind === "str" ? "u8" : l.kind === "length" ? "u16" : l.kind;
      for (let k = 0; k < l.stride; k++) {
        leaves.push(l.index);
        offsets.push(k);
        kinds.push(kind);
        names.push(l.path);
      }
    }
    return { leaves: Int32Array.from(leaves), offsets: Int32Array.from(offsets), kinds, paths: names, length: leaves.length };
  }
}

/** Read slots `slots` of row `row` into `out` from `at` (booleans as 0/1). Allocates nothing. */
export function readSlots(layout: Layout, cols: readonly NumericArray[], row: number, slots: Slots, out: number[], at: number): void {
  const leaves = layout.leaves;
  for (let i = 0; i < slots.length; i++) {
    const li = slots.leaves[i]!;
    out[at + i] = cols[li]![row * leaves[li]!.stride + slots.offsets[i]!]!;
  }
}

/**
 * Write slot values (from `values[at]` on) to row `row`, skipping slots whose `skip[at + i]` is set. Returns whether
 * any stored value changed. Allocates nothing.
 */
export function writeSlots(layout: Layout, cols: readonly NumericArray[], row: number, slots: Slots, values: ArrayLike<number>, at: number, skip?: Uint8Array | null): boolean {
  const leaves = layout.leaves;
  let changed = false;
  for (let i = 0; i < slots.length; i++) {
    if (skip?.[at + i]) continue;
    const li = slots.leaves[i]!;
    const col = cols[li]!;
    const k = row * leaves[li]!.stride + slots.offsets[i]!;
    const before = col[k]!;
    col[k] = values[at + i]!;
    if (!Object.is(col[k], before)) changed = true;
  }
  return changed;
}

// --- strings ---------------------------------------------------------------------------------------------------------

/** The byte length stored in a string at `bytes[start]`. */
export function stringLength(leaf: Leaf, bytes: Uint8Array, start: number): number {
  const n = leaf.prefix === 2 ? bytes[start]! | (bytes[start + 1]! << 8) : bytes[start]!;
  return Math.min(n, leaf.width - leaf.prefix);
}

/** Read the string at flat element `j` of row `row` (through `intern` when given). */
export function readString(leaf: Leaf, cols: readonly NumericArray[], row: number, j: number, intern?: InternTable): string {
  const bytes = cols[leaf.index] as Uint8Array;
  const start = row * leaf.stride + j * leaf.width;
  const n = stringLength(leaf, bytes, start);
  return intern ? intern.get(bytes, start + leaf.prefix, n) : sharedIntern.get(bytes, start + leaf.prefix, n);
}

/** Scratch for `storeString`: a string's new bytes, compared with the stored ones before they are copied in. */
let scratch = new Uint8Array(512);

/** What `storeString` did: bit 1, a byte changed; bit 2, the text was cut to fit. */
const STRING_CHANGED = 1;
const STRING_CUT = 2;

/**
 * Write `text` as the string at flat element `j` of row `row`: encoded without allocating, cut at the last whole
 * character that fits, the rest zeroed. The stored bytes are touched only when they differ.
 */
function storeString(leaf: Leaf, cols: readonly NumericArray[], row: number, j: number, text: string): number {
  const bytes = cols[leaf.index] as Uint8Array;
  const start = row * leaf.stride + j * leaf.width;
  const room = leaf.width - leaf.prefix;
  if (scratch.length < room) scratch = new Uint8Array(room);
  const n = encodeUtf8Into(text, scratch, 0, room);
  // The encoder stops only at a character that doesn't fit (4 bytes at most), so with 4 or more left it all fit.
  const cut = room - n >= 4 || utf8ByteLength(text) === n ? 0 : STRING_CUT;
  // Bytes past the stored length are always zero, so equal lengths and equal bytes mean an equal string.
  if (stringLength(leaf, bytes, start) === n && bytesEqual(bytes, start + leaf.prefix, scratch, 0, n)) return cut;
  bytes[start] = n & 0xff;
  if (leaf.prefix === 2) bytes[start + 1] = n >> 8;
  bytes.set(scratch.subarray(0, n), start + leaf.prefix);
  bytes.fill(0, start + leaf.prefix + n, start + leaf.width);
  return cut | STRING_CHANGED;
}

/** Write `text` as the string at flat element `j` of row `row` (see `storeString`). Returns false if it was cut. */
export function writeString(leaf: Leaf, cols: readonly NumericArray[], row: number, j: number, text: string): boolean {
  return (storeString(leaf, cols, row, j, text) & STRING_CUT) === 0;
}

/** Whether the string at flat element `j` of row `row` holds exactly `encoded` (UTF-8), compared as bytes. */
export function stringEquals(leaf: Leaf, cols: readonly NumericArray[], row: number, j: number, encoded: Uint8Array): boolean {
  const bytes = cols[leaf.index] as Uint8Array;
  const start = row * leaf.stride + j * leaf.width;
  return stringLength(leaf, bytes, start) === encoded.length && bytesEqual(bytes, start + leaf.prefix, encoded, 0, encoded.length);
}

/** The engine's intern table for decoded field strings (ADR 0680): bounded, shared by every store. */
export const sharedIntern = new InternTable();

// --- tree walks ------------------------------------------------------------------------------------------------------

/** The stored value of a scalar leaf (booleans as true/false). */
const scalarAt = (leaf: Leaf, cols: readonly NumericArray[], row: number, j: number): number | boolean => {
  const v = cols[leaf.index]![row * leaf.stride + j]!;
  return leaf.kind === "bool" ? v !== 0 : v;
};

/** A list's length (clamped to its capacity) at flat element `j` of the lists around it. */
export const listLength = (node: LayoutNode & { kind: "list" }, cols: readonly NumericArray[], row: number, j: number): number =>
  Math.min(cols[node.length.index]![row * node.length.stride + j]!, node.capacity);

function readNode(node: LayoutNode, cols: readonly NumericArray[], row: number, j: number, intern?: InternTable, refs: RefJson = plainRefs): unknown {
  switch (node.kind) {
    case "scalar":
      return scalarAt(node.leaf, cols, row, j);
    case "string":
      return readString(node.leaf, cols, row, j, intern);
    case "object": {
      const out: Record<string, unknown> = {};
      for (const f of node.fields) out[f.name] = readNode(f.node, cols, row, j, intern, refs);
      return out;
    }
    case "list": {
      const n = listLength(node, cols, row, j);
      const out = new Array<unknown>(n);
      for (let k = 0; k < n; k++) out[k] = readNode(node.element, cols, row, j * node.capacity + k, intern, refs);
      return out;
    }
    case "ref":
      return refs.read(cols[node.slot.index]![row * node.slot.stride + j]!, cols[node.generation.index]![row * node.generation.stride + j]!);
  }
}

/** Set the values under `node` at flat element `j` to their defaults. Returns whether any stored value changed. */
export function clearNode(node: LayoutNode, cols: readonly NumericArray[], row: number, j: number): boolean {
  switch (node.kind) {
    case "scalar":
    case "string": {
      const l = node.leaf;
      const col = cols[l.index]!;
      const start = row * l.stride + j * l.width;
      for (let k = start; k < start + l.width; k++) {
        if (col[k] !== 0 || Object.is(col[k], -0)) {
          col.fill(0, start, start + l.width);
          return true;
        }
      }
      return false;
    }
    case "object": {
      let changed = false;
      for (const f of node.fields) if (clearNode(f.node, cols, row, j)) changed = true;
      return changed;
    }
    case "list": {
      const at = row * node.length.stride + j;
      const lengths = cols[node.length.index]!;
      let changed = lengths[at] !== 0;
      lengths[at] = 0;
      for (let k = 0; k < node.capacity; k++) if (clearNode(node.element, cols, row, j * node.capacity + k)) changed = true;
      return changed;
    }
    case "ref":
      return storeRef(node, cols, row, j, 0, 0);
  }
}

/** Store a reference's slot and generation at flat element `j`; returns whether either changed. */
export function storeRef(node: LayoutNode & { kind: "ref" }, cols: readonly NumericArray[], row: number, j: number, slot: number, generation: number): boolean {
  const slots = cols[node.slot.index]!;
  const gens = cols[node.generation.index]!;
  const k = row * node.slot.stride + j;
  if (slots[k] === slot && gens[k] === generation) return false;
  slots[k] = slot;
  gens[k] = generation;
  return true;
}

const toNumber = (v: unknown): number => (typeof v === "number" ? v : typeof v === "boolean" ? (v ? 1 : 0) : Number(v ?? 0) || 0);

/**
 * Write plain JSON `value` whole at `node`'s flat element `j` (missing parts default). Returns whether any stored value
 * changed: a number compares as stored (after `f32` rounding or integer wrapping), so writing the same value again is
 * no change.
 */
export function writeNode(node: LayoutNode, cols: readonly NumericArray[], row: number, j: number, value: unknown, warn?: FitWarning, refs: RefJson = plainRefs): boolean {
  switch (node.kind) {
    case "scalar": {
      const l = node.leaf;
      const col = cols[l.index]!;
      const k = row * l.stride + j;
      const before = col[k]!;
      col[k] = l.kind === "bool" ? (value ? 1 : 0) : toNumber(value);
      return !Object.is(col[k], before);
    }
    case "string": {
      const text = typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
      const r = storeString(node.leaf, cols, row, j, text);
      if (r & STRING_CUT) warn?.(node.leaf.path, `"${node.leaf.path}" holds ${node.leaf.width - node.leaf.prefix} bytes of UTF-8 (${node.leaf.type.kind}); a longer string was cut.`);
      return (r & STRING_CHANGED) !== 0;
    }
    case "object": {
      const v = (value !== null && typeof value === "object" ? value : {}) as Record<string, unknown>;
      let changed = false;
      for (const f of node.fields) {
        if (v[f.name] === undefined ? clearNode(f.node, cols, row, j) : writeNode(f.node, cols, row, j, v[f.name], warn, refs)) changed = true;
      }
      return changed;
    }
    case "list": {
      const items = Array.isArray(value) ? value : [];
      const n = Math.min(items.length, node.capacity);
      if (items.length > node.capacity) warn?.(node.path, `"${node.path}" holds ${node.capacity} elements; ${items.length - node.capacity} more were dropped.`);
      const at = row * node.length.stride + j;
      const lengths = cols[node.length.index]!;
      let changed = lengths[at] !== n;
      lengths[at] = n;
      for (let k = 0; k < node.capacity; k++) {
        const e = j * node.capacity + k;
        if (k < n ? writeNode(node.element, cols, row, e, items[k], warn, refs) : clearNode(node.element, cols, row, e)) changed = true;
      }
      return changed;
    }
    case "ref":
      refs.write(value, node.target, refScratch);
      return storeRef(node, cols, row, j, refScratch[0]!, refScratch[1]!);
  }
}

/** Layouts by schema object, compiled once. */
const compiled = new WeakMap<Schema, Layout>();

/** The layout of `schema`, compiled on first use. `what` names it in errors (`defineComponent("game.Ship")`). */
export function layoutOf(schema: Schema, what?: string): Layout {
  let layout = compiled.get(schema);
  if (!layout) compiled.set(schema, (layout = new Layout(schema, what)));
  return layout;
}
