/**
 * Field values as the UI host compares and resets them (ADR 0423, 0432, 0519): a component class's default for a field
 * the cascade stops setting, value equality for colours and vectors, and whether two resolved styles pass the same on
 * to children.
 */
import { Color, Vector2 } from "../../core/math";
import type { FieldInfo } from "../../core/registry";
import type { UIComponentType } from "../components";
import type { ResolvedValue } from "../document/types";
import type { UIElementUnits } from "../document/cascade";
import type { Cascade } from "./hostCascade";

export type ComponentClass = new () => UIComponentType;

/** Default field values per component class, for fields the cascade stops setting. */
const defaults = new Map<ComponentClass, UIComponentType>();

/** `field`'s default on a new `type` (a copy for a colour or vector). */
export function defaultOf(type: ComponentClass, field: string): unknown {
  let d = defaults.get(type);
  if (!d) defaults.set(type, (d = new type()));
  const v = (d as unknown as Record<string, unknown>)[field];
  if (v instanceof Color) return new Color(v.r, v.g, v.b, v.a);
  if (v instanceof Vector2) return new Vector2(v.x, v.y);
  return v;
}

/** Equal field values: colours and vectors by their parts, the rest by identity. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Color && b instanceof Color) return a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;
  if (a instanceof Vector2 && b instanceof Vector2) return a.x === b.x && a.y === b.y;
  return a === b;
}

/** ADR 0432: whether two resolved maps pass the same on to children: variables, inherited fields and relative-length units. */
export function passesOnSame(a: ReadonlyMap<string, ResolvedValue>, b: ReadonlyMap<string, ResolvedValue>, P: Cascade): boolean {
  const passed = (k: string) => k.startsWith("--") || P.INHERITED_FIELDS.has(k) || k === P.UNITS_KEY;
  let count = 0;
  for (const [k, v] of a) {
    if (!passed(k)) continue;
    count++;
    const w = b.get(k);
    if (!w) return false;
    if (k === P.UNITS_KEY) {
      const x = v.value as UIElementUnits, y = w.value as UIElementUnits;
      if (x.em !== y.em || x.rem !== y.rem || x.parentEm !== y.parentEm || x.viewport?.width !== y.viewport?.width || x.viewport?.height !== y.viewport?.height) return false;
    } else if (!sameValue(v.value, w.value)) return false;
  }
  for (const k of b.keys()) if (passed(k)) count--;
  return count === 0;
}

const animatedFields = new Map<ComponentClass, { readonly fields: ReadonlyMap<string, FieldInfo>; readonly virtual: ReadonlySet<string> }>();

/** ADR 0432: a component's fields with the inherited ones it only passes on, which the animator animates for its children. */
export function animatedFieldsOf(type: ComponentClass, fields: ReadonlyMap<string, FieldInfo>, passed: ReadonlyMap<string, FieldInfo>) {
  let a = animatedFields.get(type);
  if (!a) animatedFields.set(type, (a = { fields: new Map([...fields, ...passed]), virtual: new Set(passed.keys()) }));
  return a;
}
