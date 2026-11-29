/**
 * A player's binding table (ADR 0336, 0337, 0549): its active contexts, compiled with the player's profile (removals,
 * additions, overrides), highest priority first, with action-level modifiers and the order actions are evaluated in
 * (an action after every action its mappings' triggers read). Prompts, rebinding and the editor's input tools read the
 * same compiled mappings the evaluator runs.
 */
import type { World } from "../core/World";
import type { GameObject } from "../core/GameObject";
import { actionSets, type ActionInfo, type ActionSetDef } from "./actions";
import { actionKey, resolveAction, resolveActionFrom, sameAction } from "./actionNames";
import type { InputContextSpec, MappingSpec, ModifierSpec } from "./contextTypes";
import { DEFAULT_CONTEXT, InputContext, activeContexts, bindingsVersion, registeredContexts, resolveContext, sourcedContexts } from "./contexts";
import { requireControl, type Control } from "./controls";
import { modifierList, partPath, partsOf, shapeOf } from "./mappingShape";
import { compileModifier, type Modifier } from "./modifiers";
import { ControlledBy } from "./players";
import { profileMappings, profileOf, type InputAccessibility, type PlayerProfile } from "./profiles";
import { compileTrigger, type CompiledTrigger } from "./triggers";

/** The stick dead zone mappings that read a stick get when they have none of their own. */
export const DEFAULT_STICK_DEADZONE = 0.15;

/** What a mapping reads: one control, or a composite of several. */
export type MappingSource =
  | { readonly kind: "single"; readonly control: Control }
  | { readonly kind: "dpad"; readonly up: Control; readonly down: Control; readonly left: Control; readonly right: Control }
  | { readonly kind: "axis"; readonly negative: Control; readonly positive: Control }
  | { readonly kind: "modifier"; readonly modifiers: readonly Control[]; readonly control: Control };

/** One mapping, compiled for one player. */
export interface CompiledMapping {
  readonly context: string;
  /** Its index in the context's `mappings`, or, for a mapping the player's profile added, the context's mapping count plus its position among the additions. */
  readonly index: number;
  /** Its position among the profile's additions to the context, or -1 for one of the context's own. */
  readonly addition: number;
  /** The mapping as compiled: its spec with the profile's controls. */
  readonly spec: MappingSpec;
  readonly set: ActionSetDef;
  readonly action: ActionInfo;
  readonly source: MappingSource;
  /** Every control it reads, and the ones a chord claims within its context (its main control). */
  readonly controls: readonly number[];
  readonly chordClaims: readonly number[];
  readonly modifiers: readonly Modifier[];
  readonly triggers: readonly CompiledTrigger[];
  readonly consume: boolean;
  /** It reads a delta control (pointer delta, scroll): values add up between ticks. */
  readonly additive: boolean;
}

export interface CompiledContext {
  readonly name: string;
  readonly priority: number;
  /** How many mappings the context itself has (the profile's additions are indexed after them). */
  readonly own: number;
  /** Chords first, so they claim their main control before plain mappings of it run. */
  readonly mappings: readonly CompiledMapping[];
}

/** A player's compiled bindings (prompts and rebinding read them too). */
export interface PlayerTable {
  readonly signature: string;
  /** Highest priority first. */
  readonly contexts: readonly CompiledContext[];
  /** Action-level modifiers, by `set.id:action`. */
  readonly actionModifiers: ReadonlyMap<string, readonly Modifier[]>;
  readonly problems: readonly string[];
  /** Evaluation level by `set.id:action` (absent: 0): an action comes after the actions its triggers read. */
  readonly levelOf: ReadonlyMap<string, number>;
  /** How many levels there are (at least 1). */
  readonly levels: number;
}

/** How many components a mapping's source gives before its modifiers: a D-pad 2, an Axis 1, otherwise its control's. */
export const sourceDims = (m: CompiledMapping): number => (m.source.kind === "dpad" ? 2 : m.source.kind === "axis" ? 1 : m.source.control.dimensions);

const isStickControl = (c: Control) => c.source.device === "gamepad" && (c.source.read === "stick" || c.source.read === "axis");

/** Compiles one mapping (null, with its problem pushed, when it names no action or a control that doesn't exist). */
export function compileMapping(spec: MappingSpec, context: string, index: number, addition: number, a11y: InputAccessibility, problems: string[]): CompiledMapping | null {
  const where = addition >= 0 ? `Input context "${context}", added mapping ${addition + 1}` : `Input context "${context}", mapping ${index + 1}`;
  const target = resolveAction(spec.action);
  if (!target) {
    problems.push(`${where}: there's no action "${spec.action}".`);
    return null;
  }
  try {
    const shape = shapeOf(spec);
    if (!shape) throw new Error(`${where}: composite "${spec.composite}" isn't dpad, axis or modifier.`);
    if (shape === "modifier" && !modifierList(spec).length) throw new Error(`${where}: a modifier composite needs a modifier.`);
    const all = partsOf(spec).map((part): Control => {
      const path = partPath(spec, part);
      if (!path) throw new Error(`${where}: "${part}" is missing.`);
      return requireControl(path, where);
    });
    const source: MappingSource =
      shape === "dpad"
        ? { kind: "dpad", up: all[0], down: all[1], left: all[2], right: all[3] }
        : shape === "axis"
          ? { kind: "axis", negative: all[0], positive: all[1] }
          : shape === "modifier"
            ? { kind: "modifier", modifiers: all.slice(0, -1), control: all[all.length - 1] }
            : { kind: "single", control: all[0] };
    const options = target.action.type.options;
    const specs: ModifierSpec[] = (spec.modifiers ?? []).filter((m) => !m.off); // a turned-off modifier is as if absent
    const stick = all.some(isStickControl);
    const override = a11y.deadzone;
    const hasDeadzone = specs.some((m) => "deadzone" in m);
    // The player's dead zone is kept inside the mapping's range, so a large one reads nearly digital
    // instead of making the mapping invalid (and dropping it).
    const within = (max: number | undefined) => Math.max(0, Math.min(override!, (max ?? 1) * 0.999));
    if (stick && !hasDeadzone) specs.unshift({ deadzone: { min: override === undefined ? DEFAULT_STICK_DEADZONE : within(1) } });
    else if (stick && override !== undefined)
      for (let i = 0; i < specs.length; i++) {
        const m = specs[i];
        if ("deadzone" in m) specs[i] = { deadzone: { ...m.deadzone, min: within(m.deadzone.max) } };
      }
    const triggerSpecs = [...(spec.triggers ?? []), ...(options.triggers ?? [])];
    return {
      context,
      index,
      addition,
      spec,
      set: target.set,
      action: target.action,
      source,
      controls: all.map((c) => c.id),
      chordClaims: source.kind === "modifier" ? [source.control.id] : [],
      modifiers: specs.map(compileModifier),
      triggers: triggerSpecs.map(compileTrigger),
      consume: spec.consume ?? options.consume ?? true,
      additive: all.some((c) => c.additive),
    };
  } catch (err) {
    problems.push(err instanceof Error ? err.message : String(err));
    return null;
  }
}

function compileContext(spec: InputContextSpec, priority: number, profile: PlayerProfile, problems: string[]): CompiledContext {
  const mappings: CompiledMapping[] = [];
  for (const m of profileMappings(spec, profile, sameAction)) {
    const c = compileMapping(m.spec, spec.name, m.index, m.addition, profile.accessibility, problems);
    if (c) mappings.push(c);
  }
  mappings.sort((a, b) => Number(b.source.kind === "modifier") - Number(a.source.kind === "modifier"));
  return { name: spec.name, priority, own: spec.mappings.length, mappings };
}

/** The contexts active for player `index`: the default one, every active InputContext that names this player, and those engine sources switch on (the UI's `ui`, ADR 0340). */
function contextsFor(world: World, index: number): { ref: string; priority: number; order: number }[] {
  const out = [{ ref: DEFAULT_CONTEXT, priority: 0, order: -1 }];
  let order = 0;
  for (const c of activeContexts(world)) {
    order++;
    if (!c.context) continue;
    if (playerOfContext(c) !== index) continue;
    out.push({ ref: c.context, priority: c.priority, order });
  }
  for (const s of sourcedContexts(world, index)) out.push({ ref: s.context, priority: s.priority, order: ++order });
  return out.sort((a, b) => b.priority - a.priority || a.order - b.order);
}

/** The player an InputContext is for: its `player`, else the player controlling its node, else 0. */
function playerOfContext(c: InputContext): number {
  if (c.player >= 0) return c.player;
  for (let n: GameObject | null = c.owner; n; n = n.parent) {
    const by = n.getData(ControlledBy);
    if (by) return by.player;
  }
  return 0;
}

const warned = new Set<string>();

/** Player `index`'s table: `previous` when nothing it was compiled from changed, else compiled now (problems warned once each). */
export function compileTable(world: World, index: number, previous: PlayerTable | undefined): PlayerTable {
  const profile = profileOf(world, index);
  const refs = contextsFor(world, index);
  const signature = `${bindingsVersion()}|${profile.version}|${refs.map((r) => `${r.ref}@${r.priority}`).join(",")}`;
  if (previous?.signature === signature) return previous;
  const problems: string[] = [];
  const contexts: CompiledContext[] = [];
  for (const r of refs) {
    const spec = resolveContext(r.ref);
    if (!spec) {
      problems.push(`Input context "${r.ref}" wasn't found: register it with defineInputContext, or name a *.input.json asset.`);
      continue;
    }
    contexts.push(compileContext(spec, r.priority, profile, problems));
  }
  const actionModifiers = new Map<string, Modifier[]>();
  for (const set of actionSets()) {
    for (const a of set.actions) {
      const specs = a.type.options.modifiers?.filter((m) => !m.off);
      if (!specs?.length) continue;
      try {
        actionModifiers.set(actionKey(set, a), specs.map(compileModifier));
      } catch (err) {
        problems.push(`${set.id}:${a.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  const { levelOf, levels } = orderActions(contexts, problems);
  for (const p of problems) {
    if (warned.has(p)) continue;
    warned.add(p);
    console.warn(`[myco] ${p}`);
  }
  return { signature, contexts, actionModifiers, problems, levelOf, levels };
}

/**
 * Order actions so each comes after the actions its mappings' triggers read (chords, combos,
 * custom triggers). A cycle is reported, and its closing dependency is left out of the order.
 */
function orderActions(contexts: readonly CompiledContext[], problems: string[]): { levelOf: Map<string, number>; levels: number } {
  const deps = new Map<string, Set<string>>();
  for (const ctx of contexts) {
    for (const m of ctx.mappings) {
      const key = actionKey(m.set, m.action);
      for (const t of m.triggers) {
        for (const name of t.reads) {
          const target = resolveActionFrom(m.set, name);
          if (!target) {
            problems.push(`Input context "${ctx.name}", mapping ${m.index + 1}: its ${m.action.name} trigger reads "${name}", which isn't an action.`);
            continue;
          }
          let set = deps.get(key);
          if (!set) deps.set(key, (set = new Set()));
          set.add(actionKey(target.set, target.action));
        }
      }
    }
  }
  const levelOf = new Map<string, number>();
  const visiting: string[] = [];
  const short = (key: string) => key.slice(key.lastIndexOf(":") + 1);
  const visit = (key: string): number => {
    const known = levelOf.get(key);
    if (known !== undefined) return known;
    visiting.push(key);
    let level = 0;
    for (const d of deps.get(key) ?? []) {
      const at = visiting.indexOf(d);
      if (at >= 0) {
        const cycle = [...visiting.slice(at), d].map(short).join(" → ");
        problems.push(`Input actions read each other in a cycle (${cycle}) through chord or combo triggers: "${short(key)}" reads "${short(d)}" as it was last frame.`);
        continue;
      }
      level = Math.max(level, visit(d) + 1);
    }
    visiting.pop();
    levelOf.set(key, level);
    return level;
  };
  let levels = 1;
  for (const key of deps.keys()) levels = Math.max(levels, visit(key) + 1);
  return { levelOf, levels };
}

/** @internal Every context player `index` could have active, compiled with its profile: the default context, those registered with `defineInputContext`, and those `InputContext` components in the World name for the player, active or not (rebinding checks conflicts against them). */
export function knownContexts(world: World, index: number): CompiledContext[] {
  const profile = profileOf(world, index);
  const refs = new Set<string>([DEFAULT_CONTEXT, ...registeredContexts()]);
  for (const c of world._componentsOfType(InputContext)) if (c.context && playerOfContext(c) === index) refs.add(c.context);
  const problems: string[] = [];
  const out: CompiledContext[] = [];
  for (const ref of refs) {
    const spec = resolveContext(ref);
    if (spec) out.push(compileContext(spec, 0, profile, problems));
  }
  return out;
}

/**
 * @internal The problems the evaluator reports for a context (unknown actions, control paths that name no control,
 * bad modifier and trigger parameters), each with its mapping's index, as the editor's context asset editor lists them.
 */
export function contextProblems(spec: InputContextSpec): { readonly mapping: number; readonly message: string }[] {
  const out: { mapping: number; message: string }[] = [];
  spec.mappings.forEach((m, i) => {
    const problems: string[] = [];
    compileMapping(m, spec.name, i, -1, {}, problems);
    for (const message of problems) out.push({ mapping: i, message });
  });
  return out;
}
