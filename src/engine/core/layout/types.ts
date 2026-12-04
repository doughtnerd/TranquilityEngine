/**
 * Data component field types (ADR 0017, 0680): every JSON value has a fixed-size layout. Numbers are typed-array
 * columns, booleans `u8` columns, strings fixed bytes of UTF-8 behind a length prefix, objects nested schemas
 * (flattened, one column per leaf) and arrays `list(type, capacity)`: a length plus `capacity` elements.
 */

/** Numeric field kinds. */
export type NumberKind = "f32" | "f64" | "i8" | "i16" | "i32" | "u8" | "u16" | "u32";
/** Kinds stored in one typed-array slot per value. */
export type ScalarKind = NumberKind | "bool";
/** String field kinds, by bytes per row. */
export type StringKind = "str16" | "str32" | "str64" | "str128" | "str256" | "str512";

/** The typed array each scalar kind is stored in. */
export interface ArrayByKind {
  f32: Float32Array;
  f64: Float64Array;
  i8: Int8Array;
  i16: Int16Array;
  i32: Int32Array;
  u8: Uint8Array;
  u16: Uint16Array;
  u32: Uint32Array;
  bool: Uint8Array;
}

/** Any column's typed array. */
export type NumericArray = ArrayByKind[ScalarKind];
export type NumericArrayConstructor =
  | Float32ArrayConstructor
  | Float64ArrayConstructor
  | Int8ArrayConstructor
  | Int16ArrayConstructor
  | Int32ArrayConstructor
  | Uint8ArrayConstructor
  | Uint16ArrayConstructor
  | Uint32ArrayConstructor;

/** A number or boolean field. */
export interface ScalarType<K extends ScalarKind = ScalarKind> {
  readonly kind: K;
  readonly array: NumericArrayConstructor;
}

/** A string field: `bytes` per row of UTF-8 behind a length prefix. */
export interface FixedStringType<K extends StringKind = StringKind> {
  readonly kind: K;
  /** Bytes per row, length prefix included. */
  readonly bytes: number;
}

/** A list field: a length and `capacity` elements of `element`. */
export interface ListType<E extends FieldType = FieldType> {
  readonly kind: "list";
  readonly element: E;
  readonly capacity: number;
}

/**
 * What a reference field points at (ADR 0683): `GameObject` (the node itself) or a component class (that component on
 * the node). Typed loosely: this module knows no engine classes.
 */
export type RefTarget = abstract new (...args: never[]) => object;

/** A reference field: a node, or a component on one, stored as the node's slot and generation (two `u32`s). */
export interface RefType<C extends RefTarget = RefTarget> {
  readonly kind: "ref";
  readonly target: C;
}

/** A data component's (or nested object's) fields by name. */
export type Schema = { [name: string]: FieldType };

/** A schema of numbers and booleans only (inputs, codecs, RPC numbers).  */
export type ScalarSchema = { [name: string]: ScalarType };

/** Any field type: a scalar, a string, a list, or a nested schema. */
export type FieldType = ScalarType | FixedStringType | ListType | RefType | Schema;

const scalar = <K extends ScalarKind>(kind: K, array: NumericArrayConstructor): ScalarType<K> => Object.freeze({ kind, array });

/** 32-bit float field. */
export const f32: ScalarType<"f32"> = scalar("f32", Float32Array);
/** 64-bit float field. */
export const f64: ScalarType<"f64"> = scalar("f64", Float64Array);
/** 8-bit signed integer field. */
export const i8: ScalarType<"i8"> = scalar("i8", Int8Array);
/** 16-bit signed integer field. */
export const i16: ScalarType<"i16"> = scalar("i16", Int16Array);
/** 32-bit signed integer field. */
export const i32: ScalarType<"i32"> = scalar("i32", Int32Array);
/** 8-bit unsigned field (also usable for 0/1 flags; `bool` reads as a boolean). */
export const u8: ScalarType<"u8"> = scalar("u8", Uint8Array);
/** 16-bit unsigned field. */
export const u16: ScalarType<"u16"> = scalar("u16", Uint16Array);
/** 32-bit unsigned field. */
export const u32: ScalarType<"u32"> = scalar("u32", Uint32Array);
/** Boolean field: a `u8` column, read and written as `true`/`false`. */
export const bool: ScalarType<"bool"> = scalar("bool", Uint8Array);

const string = <K extends StringKind>(kind: K, bytes: number): FixedStringType<K> => Object.freeze({ kind, bytes });

/** String of up to 15 UTF-8 bytes (16 per row). */
export const str16: FixedStringType<"str16"> = string("str16", 16);
/** String of up to 31 UTF-8 bytes (32 per row). */
export const str32: FixedStringType<"str32"> = string("str32", 32);
/** String of up to 63 UTF-8 bytes (64 per row). */
export const str64: FixedStringType<"str64"> = string("str64", 64);
/** String of up to 127 UTF-8 bytes (128 per row). */
export const str128: FixedStringType<"str128"> = string("str128", 128);
/** String of up to 255 UTF-8 bytes (256 per row). */
export const str256: FixedStringType<"str256"> = string("str256", 256);
/** String of up to 510 UTF-8 bytes (512 per row, a two-byte length). */
export const str512: FixedStringType<"str512"> = string("str512", 512);

/**
 * A reference field (ADR 0683): `ref(GameObject)` holds a node, `ref(Hud)` a node and reads its `Hud` (attached, or on
 * one of its component nodes). Stored as the node's slot and generation, so it reads `null` once the node is gone,
 * even if its slot is reused. A reference points into its own World.
 */
export function ref<C extends RefTarget>(target: C): RefType<C>;
/** The plain form of a reference to the node with scene id `nodeId`, for scene files and builders: `{ "$node": nodeId }`. */
export function ref(nodeId: string): RefJSON;
export function ref(target: RefTarget | string): RefType<RefTarget> | RefJSON {
  if (typeof target === "string") return { $node: target };
  if (typeof target !== "function") throw new Error(`ref(): the target must be GameObject, a component class or a node id (got ${describe(target)}).`);
  return Object.freeze({ kind: "ref" as const, target });
}

/** Largest list capacity (lengths are `u16`). */
export const MAX_LIST_CAPACITY = 0xffff;

/**
 * A list field of up to `capacity` elements of `element` (any field type: numbers, booleans, strings, nested objects,
 * lists). Pushing past capacity drops the element and warns once.
 */
export function list<E extends FieldType>(element: E, capacity: number): ListType<E> {
  if (!(Number.isInteger(capacity) && capacity >= 1 && capacity <= MAX_LIST_CAPACITY)) throw new Error(`list(): capacity must be an integer from 1 to ${MAX_LIST_CAPACITY} (got ${capacity}).`);
  if (!isFieldType(element)) throw new Error(`list(): the element type isn't a field type (${describe(element)}).`);
  return Object.freeze({ kind: "list" as const, element, capacity });
}

const SCALAR_KINDS: ReadonlySet<string> = new Set(["f32", "f64", "i8", "i16", "i32", "u8", "u16", "u32", "bool"]);
const STRING_KINDS: ReadonlySet<string> = new Set(["str16", "str32", "str64", "str128", "str256", "str512"]);

/** The scalar types by kind. */
export const SCALAR_TYPES: Readonly<Record<ScalarKind, ScalarType>> = { f32, f64, i8, i16, i32, u8, u16, u32, bool };

export const isScalarType = (t: unknown): t is ScalarType => typeof t === "object" && t !== null && SCALAR_KINDS.has((t as { kind?: unknown }).kind as string);
export const isFixedStringType = (t: unknown): t is FixedStringType => typeof t === "object" && t !== null && STRING_KINDS.has((t as { kind?: unknown }).kind as string);
export const isListType = (t: unknown): t is ListType => typeof t === "object" && t !== null && (t as { kind?: unknown }).kind === "list";
export const isRefType = (t: unknown): t is RefType => typeof t === "object" && t !== null && (t as { kind?: unknown }).kind === "ref" && typeof (t as { target?: unknown }).target === "function";
/** A nested schema: a plain object (no string `kind` of its own) whose values are all field types. */
export const isSchema = (t: unknown): t is Schema =>
  typeof t === "object" &&
  t !== null &&
  !Array.isArray(t) &&
  Object.getPrototypeOf(t) === Object.prototype &&
  typeof (t as { kind?: unknown }).kind !== "string" &&
  Object.values(t).every((v) => isFieldType(v));
export const isFieldType = (t: unknown): t is FieldType => isScalarType(t) || isFixedStringType(t) || isListType(t) || isRefType(t) || isSchema(t);

/** A field type as text, for messages: `f32`, `str32`, `list(u8, 4)`, `{ x: f32 }`. */
export function describe(t: unknown): string {
  if (isScalarType(t) || isFixedStringType(t)) return t.kind;
  if (isListType(t)) return `list(${describe(t.element)}, ${t.capacity})`;
  if (isRefType(t)) return `ref(${t.target.name || "?"})`;
  if (isSchema(t)) return `{ ${Object.keys(t).map((k) => `${k}: ${describe(t[k])}`).join(", ")} }`;
  try {
    return JSON.stringify(t) ?? String(t);
  } catch {
    return String(t);
  }
}

// --- the values a schema gives (TypeScript only) ---------------------------------------------------------------------

/** The instance type of a reference target. */
type InstanceOf<C> = C extends abstract new (...args: never[]) => infer I ? I : never;

/** A field's value as views read it. */
export type FieldValue<T> = T extends ScalarType<"bool">
  ? boolean
  : T extends ScalarType
    ? number
    : T extends FixedStringType
      ? string
      : T extends ListType<infer E>
        ? ListView<E>
        : T extends RefType<infer C>
          ? InstanceOf<C> | null
          : T extends Schema
            ? DataView<T>
            : never;

/** A reference's plain form (scene files, `toJSON`, UI props): the node's scene id, or `"#slot:generation"`. */
export type RefJSON = { readonly $node: string };

/** What a field accepts when written, or in `addData`'s init: plain JSON. */
export type FieldInit<T> = T extends ScalarType
  ? number | boolean
  : T extends FixedStringType
    ? string
    : T extends ListType<infer E>
      ? readonly FieldInit<E>[]
      : T extends RefType
        ? // The node, a component on it (its node is stored), or null.
          object | RefJSON | null
        : T extends Schema
          ? DataInit<T>
          : never;

/** A data component's fields as plain JSON, every one optional (missing ones take their defaults). */
export type DataInit<S extends Schema> = { readonly [K in keyof S]?: FieldInit<S[K]> };

/** The object you get from `node.getData(Def)` or a system row: live accessors over storage. */
export type DataView<S extends Schema> = { -readonly [K in keyof S]: FieldValue<S[K]> };

/** A field's value as plain data: what a UI view's props and bound rows hold (ADR 0681), refreshed from the row in place. */
export type PlainFieldValue<T> = T extends ScalarType<"bool">
  ? boolean
  : T extends ScalarType
    ? number
    : T extends FixedStringType
      ? string
      : T extends ListType<infer E>
        ? readonly PlainFieldValue<E>[]
        : T extends RefType
          ? RefJSON | null
          : T extends Schema
            ? DataValues<T>
            : never;

/** A data component's fields as plain data (ADR 0681): `$hudPlayer.hp` in a UI view bound to `HudPlayer`. */
export type DataValues<S extends Schema> = { readonly [K in keyof S]: PlainFieldValue<S[K]> };

/**
 * A list field's view: array-like, reused (never made again per row). Iterating it reuses one iterator object.
 */
export interface ListView<E extends FieldType = FieldType> extends Iterable<FieldValue<E>> {
  /** Elements in use. */
  readonly length: number;
  /** Elements it holds at most. */
  readonly capacity: number;
  /** An element (`undefined` past `length`). Assigning one in use writes it. */
  [index: number]: FieldValue<E>;
  /** Append `value`; past capacity it's dropped (warned once) and this returns false. */
  push(value: FieldInit<E>): boolean;
  /** Write element `index` (which must be in use). */
  set(index: number, value: FieldInit<E>): void;
  /** Empty the list. */
  clear(): void;
}

// --- columns (`query.column`, ADR 0064) -------------------------------------------------------------------------------

/** A string leaf's column: its bytes, `stride` bytes per row (`width` per string; more in a list). */
export interface StringColumn {
  readonly bytes: Uint8Array;
  /** Bytes per row. */
  readonly stride: number;
  /** Bytes per string (length prefix included); `stride` is a multiple of it inside lists. */
  readonly width: number;
  /** Whether row `index`'s string (element `element` in a list) is `literal`, compared as bytes without decoding. */
  equals(index: number, literal: string, element?: number): boolean;
}

/** The typed array a scalar field is stored in. */
export type ColumnArray<T extends ScalarType> = ArrayByKind[T["kind"]];

type Join<P extends string, K extends string> = P extends "" ? K : `${P}.${K}`;
type UnionToIntersection<U> = (U extends unknown ? (u: U) => void : never) extends (i: infer I) => void ? I : never;

type ColumnsOfField<T, P extends string> = T extends ScalarType
  ? { readonly [Q in P]: ColumnArray<T> }
  : T extends FixedStringType
    ? { readonly [Q in P]: StringColumn }
    : T extends ListType<infer E>
      ? { readonly [Q in `${P}.$length`]: Uint16Array } & ColumnsOfField<E, P>
      : T extends RefType
        ? { readonly [Q in `${P}.$slot` | `${P}.$generation`]: Uint32Array }
        : T extends Schema
        ? ColumnsOfSchema<T, P>
        : never;
type ColumnsOfSchema<S extends Schema, P extends string> = UnionToIntersection<{ [K in keyof S & string]: ColumnsOfField<S[K], Join<P, K>> }[keyof S & string]>;

/** Change versions over columns (ADR 0680): raw typed-array writes don't bump them; call `markChanged`. */
export interface ColumnChanges {
  /** Row `index` changed: bumps its change version, so caches and views see the write. */
  markChanged(index: number): void;
  /** Row `index`'s change version: it moves on every write through a view, the layout API or `markChanged`. */
  changeVersion(index: number): number;
  /** Whether row `index` has the component (always, for a query's required terms; ADR 0684's `any(…)` terms may not). */
  has(index: number): boolean;
}

/**
 * A data component's leaves as their typed arrays, indexed by node slot (`query.column`, ADR 0064, 0680): numbers
 * and booleans by path (`"hull.hp"`), list lengths at `"<list>.$length"` and list elements `capacity` per row,
 * strings as `{ bytes, stride }`, references as `"<field>.$slot"` and `"<field>.$generation"` (ADR 0683).
 */
export type Columns<S extends Schema> = (string extends keyof S ? { readonly [path: string]: NumericArray | StringColumn } : ColumnsOfSchema<S, "">) & ColumnChanges;
