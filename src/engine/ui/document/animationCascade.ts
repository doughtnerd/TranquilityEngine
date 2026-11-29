/**
 * Transitions, animations and `@keyframes` in the UI cascade (ADR 0422 wave 4; split out of the cascade by ADR 0520).
 *
 * `transition`, `animation`, their longhands and `@keyframes` are cascade data, not component fields: declarations
 * (rules, then attributes, an inline style last) are ordered like the fields', and whichever comes later wins per
 * longhand (a shorthand resets all of its longhands). The resolved map carries them under two keys that are never
 * fields, `TRANSITION_KEY` and `ANIMATION_KEY`; the document and the UI host hand them to the UI animator
 * (`ui/animation/`), which runs them on the tween backend (ADR 0424). Keyframe values convert here, per element, as
 * rule values do: shorthands expand, variables substitute, and a value that can't convert is warned about once.
 */
import type { FieldInfo } from "../../core/registry";
import {
  animationSpecs,
  ANIMATION_PROPERTIES,
  parseAnimationLonghand,
  parseTimingFunction,
  parseTransitionLonghand,
  transitionSpecs,
  type UIAnimationLonghands,
  type UITimingFunction,
  type UITransitionLonghands,
} from "./animationValues";
import { isVariable, prepareElementValue, substituteVars, unitsOf } from "./declaredValue";
import { fieldsOf } from "./fieldValues";
import { cloneValue } from "./valueIdentity";
import { kebabCase, propertyField } from "./propertyNames";
import { declaredFields, isKnownProperty, longhandsOf } from "./shorthands";
import type { ResolvedValue, UIStylesheet, ValueSource } from "./types";

/** The resolved-map key holding an element's transitions (`UITransitionSpec[]`); never a field. */
export const TRANSITION_KEY = "@transition";
/** The resolved-map key holding an element's animations (`UIAnimationSpec[]`); never a field. */
export const ANIMATION_KEY = "@animation";

/** `transitionDuration` and `transition-duration` both name `transition-duration`. */
const kebabName = (name: string) => kebabCase(name).toLowerCase();

/** True for a transition or animation property (kebab-case or camelCase): cascade data, not a field. */
export function isAnimationProperty(name: string): boolean {
  return ANIMATION_PROPERTIES.has(kebabName(name));
}

/** Declarations already read (an element restyles often; its sheets' values are few): the longhands set, or a problem. */
const longhandCache = new Map<string, Readonly<UITransitionLonghands | UIAnimationLonghands> | string>();

function parsedLonghands(name: string, raw: string, transition: boolean): Readonly<UITransitionLonghands | UIAnimationLonghands> | string {
  const key = `${name}:${raw}`;
  let parsed = longhandCache.get(key);
  if (parsed === undefined) {
    const into: UITransitionLonghands & UIAnimationLonghands = {};
    const problem = transition ? parseTransitionLonghand(name, raw, into) : parseAnimationLonghand(name, raw, into);
    parsed = problem ?? into;
    if (longhandCache.size >= 1024) longhandCache.clear();
    longhandCache.set(key, parsed);
  }
  return parsed;
}

/** The transition and animation declarations that apply to one element, in cascade order. */
export class AnimationCascade {
  private readonly transition: UITransitionLonghands = {};
  private readonly animation: UIAnimationLonghands = {};
  private transitionSource: ValueSource | null = null;
  private animationSource: ValueSource | null = null;

  declare(property: string, raw: string | undefined, source: ValueSource, where: string, warn: (message: string) => void): void {
    if (raw === undefined) return warn(`${where}: uses a variable that isn't defined.`);
    const name = kebabName(property);
    const transition = name.startsWith("transition");
    const parsed = parsedLonghands(name, raw, transition);
    if (typeof parsed === "string") return warn(`${where}: "${raw}" isn't valid: ${parsed}`);
    if (transition) {
      Object.assign(this.transition, parsed);
      this.transitionSource = source;
    } else {
      Object.assign(this.animation, parsed);
      this.animationSource = source;
    }
  }

  finish(out: Map<string, ResolvedValue>): void {
    if (this.transitionSource) out.set(TRANSITION_KEY, { field: TRANSITION_KEY, value: transitionSpecs(this.transition), source: this.transitionSource });
    if (this.animationSource) out.set(ANIMATION_KEY, { field: ANIMATION_KEY, value: animationSpecs(this.animation), source: this.animationSource });
  }
}

/**
 * The fields of `fields` a `transition-property` name covers: every field for `all`, a shorthand's longhands
 * (`padding` its sides, `transform` the transform fields, `box-shadow` the shadow's), or the one field it names.
 */
export function transitionFields(property: string, fields: ReadonlyMap<string, FieldInfo>): string[] {
  if (property === "all") return [...fields.keys()];
  const field = propertyField(property);
  const longhands = longhandsOf(field);
  return (longhands ?? [field]).filter((f) => fields.has(f));
}

/** One stop of a keyframe track: where it is (0–1), the field's value there, and the timing of the segment it starts. */
export interface UIKeyframeStop {
  readonly offset: number;
  readonly value: unknown;
  /** `animation-timing-function` of its keyframe, or null (the animation's). */
  readonly timing: UITimingFunction | null;
}

/** The last `@keyframes` named `name` across the sheets (later sheets, then later blocks, win), or null. */
function findKeyframes(sheets: readonly UIStylesheet[], name: string) {
  for (let i = sheets.length - 1; i >= 0; i--) {
    const blocks = sheets[i].keyframes;
    if (!blocks) continue;
    for (let j = blocks.length - 1; j >= 0; j--) if (blocks[j].name === name) return { block: blocks[j], file: sheets[i].file };
  }
  return null;
}

/**
 * The tracks `@keyframes name` gives an element of `component`: per field, its stops in offset order (a keyframe
 * listing the same offset again overrides the field there). Values convert as rule values do, with the element's
 * variables (`resolved`); `file` resolves relative asset paths. Null when no such block exists.
 */
export function keyframeTracks(
  sheets: readonly UIStylesheet[],
  name: string,
  component: abstract new (...args: never[]) => object,
  resolved: ReadonlyMap<string, ResolvedValue>,
  file: string,
  warn: (message: string) => void,
  /** ADR 0432: fields the component only passes on (`passedOnFields`), animated for its children. */
  passed?: ReadonlyMap<string, FieldInfo>,
): Map<string, UIKeyframeStop[]> | null {
  const found = findKeyframes(sheets, name);
  if (!found) return null;
  const fields = passed?.size ? new Map([...fieldsOf(component), ...passed]) : fieldsOf(component);
  const vars = new Map<string, string>();
  for (const [k, v] of resolved) if (isVariable(k)) vars.set(k, String(v.value));
  const units = unitsOf(resolved);
  const tracks = new Map<string, Map<number, UIKeyframeStop>>();
  const put = (field: string, offset: number, value: unknown, timing: UITimingFunction | null) => {
    let track = tracks.get(field);
    if (!track) tracks.set(field, (track = new Map()));
    track.set(offset, { offset, value: cloneValue(value), timing });
  };
  for (const frame of found.block.frames) {
    let timing: UITimingFunction | null = null;
    const timingDecl = [...frame.declarations].reverse().find((d) => kebabName(d.property) === "animation-timing-function");
    if (timingDecl) {
      const t = parseTimingFunction(substituteVars(timingDecl.value, vars) ?? "");
      if (t.ok) timing = t.value;
      else warn(`${found.file} @keyframes ${name}: ${t.problem}`);
    }
    for (const d of frame.declarations) {
      if (isVariable(d.property) || isAnimationProperty(d.property)) continue;
      const where = `${found.file} @keyframes ${name} ${d.property}`;
      const field = propertyField(d.property);
      const prepared = prepareElementValue(d.value, field, vars, units);
      if (!prepared.ok) {
        warn(`${where}: ${prepared.problem}`);
        continue;
      }
      const raw = prepared.value;
      const values = keyframeValues(field, raw, fields, file);
      if (typeof values === "string") {
        warn(`${where}: "${raw}" ${values}`);
        continue;
      }
      for (const offset of frame.offsets) for (const [field, value] of values) put(field, offset, value, timing);
    }
  }
  const out = new Map<string, UIKeyframeStop[]>();
  for (const [field, stops] of tracks) out.set(field, [...stops.values()].sort((a, b) => a.offset - b.offset));
  return out;
}

/**
 * A keyframe declaration's fields and values for an element with `fields` (none it lacks), or why it can't be read:
 * shorthands expand and values convert as rule values do. Also the UI host's for keyframes played at runtime (ADR 0423:
 * Svelte transitions' CSS, through the renderer's `animate` hook).
 */
export function keyframeValues(field: string, raw: string, fields: ReadonlyMap<string, FieldInfo>, file: string): (readonly [string, unknown])[] | string {
  if (longhandsOf(field) === null && !fields.has(field)) return isKnownProperty(field) ? [] : "isn't a known property.";
  const declared = declaredFields(field, raw, fields, file);
  return declared.ok ? [...declared.fields] : (declared.problem ?? `isn't a valid ${field}.`);
}
