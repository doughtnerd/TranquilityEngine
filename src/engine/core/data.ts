/**
 * Data components and buffers (ADR 0017, 0680).
 *
 * Data components are plain data declared with a schema and stored struct-of-arrays in typed
 * arrays (ADR 0012): numbers, booleans, fixed-size strings, nested objects and fixed-capacity
 * lists, laid out by `core/layout/` (ADR 0680). Buffers are per-frame queues of plain records:
 * the data-oriented replacement for events. Both can be used from user systems and from
 * GameBehaviors.
 */
import { DataStore, viewPrototype, viewStringEquals } from "./dataStore";
import { describe, isListType, isFixedStringType, layoutOf, type Layout, type Schema } from "./layout";
import { onceWarner } from "./onceWarnings";
import { _isReplacingRegistrations, _recordRegistration } from "./registry";
import { World } from "./World";

export {
  bool,
  f32,
  f64,
  i8,
  i16,
  i32,
  list,
  ref,
  str16,
  str32,
  str64,
  str128,
  str256,
  str512,
  u8,
  u16,
  u32,
  type ColumnArray,
  type Columns,
  type DataInit,
  type DataValues,
  type DataView,
  type FieldInit,
  type FieldType,
  type FieldValue,
  type ListType,
  type ListView,
  type RefJSON,
  type RefTarget,
  type RefType,
  type ScalarSchema,
  type ScalarType,
  type Schema,
  type StringColumn,
  type FixedStringType,
} from "./layout";
export { DataStore };

/**
 * The row key `defineComponent` derives from an id, as a type (ADR 0682): the last dot-separated segment with its first
 * letter lower-cased (`"pirates.HudPlayer"` → `"hudPlayer"`).
 */
export type KeyOfId<Id extends string> = Id extends `${string}.${infer Rest}` ? KeyOfId<Rest> : Uncapitalize<Id>;

export interface DataComponentDef<S extends Schema = Schema, K extends string = string> {
  readonly id: string;
  /**
   * Property name used for this component in system rows (`game.Scroller` → `scroller`), kept as a literal type so a
   * query's rows are typed from its terms (ADR 0682).
   */
  readonly key: K;
  readonly schema: S;
  /** Top-level field names. */
  readonly fields: readonly string[];
  /** Bytes per row (ADR 0680), from the schema. */
  readonly rowBytes: number;
  /**
   * Whether string field `field` of `view` (a row's view, or a nested object's or list element's) is `literal`,
   * compared as UTF-8 bytes without decoding (the literal's encoding is cached).
   */
  equals(view: object, field: string, literal: string): boolean;
  /** @internal The compiled layout (ADR 0680): leaves, columns, JSON and wire walks. */
  readonly layout: Layout;
  /** @internal */ readonly viewProto: object;
}

/** Sizes over which `defineComponent` warns (ADR 0680): a row, and a single string or list field. */
const ROW_WARN_BYTES = 256;
const sizeWarnings = onceWarner({ prefix: "[myco] " });

/** Warn once per component about the sizes ADR 0680 flags: a row over 256 bytes, any `str512`, a list over 256 bytes. */
function warnSize(id: string, schema: Schema, layout: Layout): void {
  if (layout.rowBytes > ROW_WARN_BYTES) sizeWarnings(`${id}:row`, `${id}: a row takes ${layout.rowBytes} bytes (over ${ROW_WARN_BYTES}); every node with it holds that much, and copies or sends more.`);
  for (const name of Object.keys(schema)) {
    const t = schema[name];
    const bytes = layout.fieldBytes[name] ?? 0;
    if (isListType(t) && bytes > ROW_WARN_BYTES) sizeWarnings(`${id}.${name}:list`, `${id}.${name} is ${describe(t)}: ${bytes} bytes a row (over ${ROW_WARN_BYTES}).`);
  }
  for (const l of layout.leaves) {
    if (l.kind === "str" && isFixedStringType(l.type) && l.type.kind === "str512") sizeWarnings(`${id}.${l.path}:str512`, `${id}.${l.path} is str512: 512 bytes a string, used or not.`);
  }
}

const dataById = new Map<string, DataComponentDef>();

/**
 * Declare a data component.
 *
 * ```ts
 * export const Velocity = defineComponent("game.Velocity", { x: f32, y: f32, z: f32 });
 * ```
 */
export function defineComponent<const Id extends string, S extends Schema, const K extends string = KeyOfId<Id>>(
  id: Id,
  schema: S,
  options: { key?: K } = {},
): DataComponentDef<S, K> {
  const existing = dataById.get(id);
  if (existing && !_isReplacingRegistrations()) throw new Error(`Data component "${id}" is already defined.`);
  if (_isReplacingRegistrations()) {
    _recordRegistration("data", id);
    if (existing && !scriptData.has(id) && !buildDefs.has(id)) buildDefs.set(id, existing); // the editor build's
    scriptData.add(id);
  }
  const fields = Object.keys(schema) as (keyof S & string)[];
  for (const f of fields) {
    // `str` (ADR 0068) is the RPC string; data components use the fixed-size strings (ADR 0680).
    if ((schema[f] as { kind?: unknown }).kind === "str") throw new Error(`defineComponent("${id}"): field "${f}" is str, the RPC string; data components use fixed-size strings (str16, str32, str64, str128, str256, str512).`);
  }
  const layout = layoutOf(schema, `defineComponent("${id}")`);
  warnSize(id, schema, layout);
  const shortName = id.slice(id.lastIndexOf(".") + 1);
  const def: DataComponentDef<S, K> = {
    id,
    key: options.key ?? ((shortName.charAt(0).toLowerCase() + shortName.slice(1)) as K),
    schema,
    fields,
    rowBytes: layout.rowBytes,
    equals: viewStringEquals,
    layout,
    // One per definition, so what's added to it (an action set's methods, ADR 0433) stays on it.
    viewProto: Object.create(viewPrototype(layout)) as object,
  };
  dataById.set(id, def as unknown as DataComponentDef);
  return def;
}

/**
 * @internal Define `id` again in place of the definition it has, without the editor's script bookkeeping: an asset's
 * data component (an `*.actions.json` set, ADR 0433) whose file changed. Rows of the old definition stay in their
 * own stores; nodes get the new one's as their owners add it.
 */
export function _redefineComponent<S extends Schema>(id: string, schema: S, options: { key?: string } = {}): DataComponentDef<S> {
  if (!_isReplacingRegistrations()) dataById.delete(id);
  return defineComponent(id, schema, options);
}

/** @internal Every defined data component id (for the editor's Add Component list). */
export function listDataComponentIds(): string[] {
  return [...dataById.keys()];
}

/** Data components the editor build defined that a script's definition replaced, and ids scripts defined. */
const buildDefs = new Map<string, DataComponentDef>();
const scriptData = new Set<string>();

/** @internal Editor (ADR 0030): forget a data component a script defined, putting back the editor build's if it replaced one. */
export function _undefineComponent(id: string): void {
  const original = buildDefs.get(id);
  if (original) dataById.set(id, original);
  else dataById.delete(id);
  buildDefs.delete(id);
  scriptData.delete(id);
  for (const listener of undefinedListeners) listener(id, original);
}

/** Told when a script's data component is forgotten, with the editor build's it put back (if any). */
const undefinedListeners: ((id: string, restored: DataComponentDef | undefined) => void)[] = [];

/** @internal Modules that index data components by id (action sets) forget theirs here too. */
export function _onComponentUndefined(listener: (id: string, restored: DataComponentDef | undefined) => void): void {
  undefinedListeners.push(listener);
}

export function getDataComponentDef(id: string): DataComponentDef | undefined {
  return dataById.get(id);
}

export interface BufferDef<T> {
  readonly id: string;
  /** Append a record for this frame. */
  push(record: T): void;
  /** Records pushed so far this frame. Cleared at the end of the frame. */
  read(): readonly T[];
}

/**
 * Declare a per-frame buffer.
 *
 * ```ts
 * export const DamageEvents = defineBuffer<{ target: GameObject; amount: number }>("game.Damage");
 * DamageEvents.push({ target, amount: 5 });
 * for (const e of DamageEvents.read()) { ... }
 * ```
 */
export function defineBuffer<T>(id: string): BufferDef<T> {
  const def: BufferDef<T> = {
    id,
    push(record: T) {
      const world = World.require();
      world._assertOwnsAll(record, `${id}.push`); // no other World's nodes in this World's buffers (ADR 0032)
      world._buffer(def).push(record);
    },
    read() {
      return World.require()._buffer(def) as readonly T[];
    },
  };
  return def;
}
