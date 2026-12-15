/**
 * The input evaluator (ADR 0336, 0337): built-in systems that turn a World's device data into its
 * players' action sets.
 *
 * - `engine.InputEvaluate` (input phase, after pairing): per player, compiles its active contexts
 *   (with the player's profile: removals, additions, overrides) into a table when they changed, then evaluates them from the highest
 *   priority down. A mapping whose triggers are active claims its controls, so lower-priority
 *   contexts don't see them; within a context a chord (Shift+B) claims its main control (B).
 *   Composites, then modifiers, then triggers give each mapping a value and a state; an action
 *   takes the largest value and the furthest state of its mappings. Phase flags and `ActionEvents`
 *   follow, and the frame's values are written to the player and its pawns (`ControlledBy`).
 * - **Presses from the UI** (ADR 0668, `uiPresses.ts`): an action a view performed for the player counts as pressed this
 *   frame, at its level, as a bound button would.
 * - **Dependency order.** Triggers that read other actions (`chord`, `combo`, custom triggers'
 *   `reads`) see them as they are this frame: the table orders actions in levels, an action after
 *   every action its mappings read, and each level runs the priority pass above, then settles its
 *   actions' flags. Controls claimed in a higher context stay hidden from lower contexts in later
 *   levels; a mapping can't hide controls from an action resolved in an earlier level (the action
 *   it reads, which it needs settled first). Actions that read each other in a cycle are reported
 *   once, and read the cycle's other actions as they were last frame.
 * - `engine.InputTick` (fixedUpdate, first): writes the tick's values: edges since the last tick
 *   (a press in a frame without a fixed step isn't lost), pointer deltas summed. Later ticks of the
 *   same frame see levels only.
 * - `engine.InputFrame` (update, first): writes the frame's values back for update and lateUpdate.
 */
import type { World } from "../core/World";
import { defineBuiltinSystem, FixedStepSimulationSystemGroup, InputSystemGroup, SimulationSystemGroup } from "../core/systems";
import type { DataComponentDef } from "../core/data";
import type { GameObject } from "../core/GameObject";
import { ActionEvents, ActionPhase, EDGE_FLAGS, actionSets, actionSetsVersion, type ActionEventPhase, type ActionInfo, type ActionSetDef } from "./actions";
import { actionKey, resolveActionFrom } from "./actionNames";
import { actuated, coerce, newAccum, newActionState, settleAction, type Accum, type ActionState } from "./actionPhases";
import { compileMapping, compileTable, sourceDims, type CompiledContext, type CompiledMapping, type PlayerTable } from "./bindingTable";
import type { MappingSpec } from "./contextTypes";
import { controlById } from "./controls";
import { magnitude, newPaired, pairedDevices, readControl, readSource, wentDownThisFrame } from "./controlReading";
import { PRESS_POINT } from "./controls";
import { takesLocalInput } from "./deviceEntities";
import { ControlledBy, InputPlayer, playerNodes } from "./players";
import { profileOf } from "./profiles";
import { TriggerState, combineTriggers, type TriggerWorld } from "./triggers";
import { takeUIPresses } from "./uiPresses";

export { resolveAction } from "./actionNames";
export { DEFAULT_STICK_DEADZONE, contextProblems, knownContexts, type CompiledContext, type CompiledMapping, type PlayerTable } from "./bindingTable";

// --- per-player state --------------------------------------------------------------------------

interface PlayerEval {
  table?: PlayerTable;
  readonly actions: Map<string, ActionState>;
  /** The action sets' version `actions` was last pruned at (states of sets defined again, or gone, are dropped). */
  setsVersion: number;
  /** The last evaluation, for the editor's input debugger: the mapping that gave each action its value, and each consumed control's claiming context. */
  readonly sources: Map<ActionState, CompiledMapping>;
  readonly claims: Map<number, string>;
  /**
   * Held controls waiting for release (ADR 0756), by context name then control id: true while the control was already
   * down when it became visible to the context's button mappings, so they read it as not pressed until it is released.
   * Rebuilt every frame from the active contexts: a context that goes, or a control it can't see, drops its entry.
   */
  guard: Map<string, Map<number, boolean>>;
}

const perWorld = new WeakMap<World, Map<GameObject, PlayerEval>>();

function evalOf(world: World, player: GameObject): PlayerEval {
  let m = perWorld.get(world);
  if (!m) perWorld.set(world, (m = new Map()));
  for (const p of m.keys()) if (!p.isValid) m.delete(p);
  let e = m.get(player);
  if (!e) m.set(player, (e = { actions: new Map(), setsVersion: -1, sources: new Map(), claims: new Map(), guard: new Map() }));
  return e;
}

/** The player's state of `set`'s `action`; a fresh one when the set was defined again since (a changed asset, a reloaded script). */
function actionState(e: PlayerEval, set: ActionSetDef, action: ActionInfo): ActionState {
  const key = actionKey(set, action);
  let s = e.actions.get(key);
  if (!s || s.set !== set || s.action !== action) {
    s = newActionState(set, action);
    e.actions.set(key, s);
  }
  return s;
}

/** @internal Player node's compiled table (for prompts and rebinding), compiled now if it's out of date. */
export function playerTable(world: World, player: GameObject): PlayerTable {
  const e = evalOf(world, player);
  return (e.table = compileTable(world, player.getData(InputPlayer)!.index, e.table));
}

/** What a player's last evaluation saw (`lastEvaluation`). */
export interface EvaluationTrace {
  /** By `set.id:action`: the mapping that gave the action its value (actions at zero have none). */
  readonly sources: ReadonlyMap<string, CompiledMapping>;
  /** Controls consumed (claimed by a performing mapping), by control path: the context that claimed each. */
  readonly consumed: ReadonlyMap<string, string>;
}

/** @internal A player node's last evaluation, for the editor's input debugger (ADR 0336); null before its first. */
export function lastEvaluation(world: World, player: GameObject): EvaluationTrace | null {
  const e = perWorld.get(world)?.get(player);
  if (!e) return null;
  return {
    sources: new Map([...e.sources].map(([s, m]) => [actionKey(s.set, s.action), m])),
    consumed: new Map([...e.claims].map(([id, ctx]) => [controlById(id).path, ctx])),
  };
}

const livePaired = newPaired();
const liveOut = new Float32Array(3);
const NOTHING_CONSUMED: ReadonlySet<number> = new Set();

/**
 * @internal What a mapping's controls read now for player `index`, combined (a D-pad's vector, an Axis's -1..1, a
 * chord's control while its modifiers are held), before its modifiers: the Input dialog's live values (ADR 0433).
 * Consumption isn't applied. Null when the mapping doesn't compile (an unknown action, a control that names nothing).
 */
export function mappingSourceValue(world: World, index: number, spec: MappingSpec): number[] | null {
  let m: CompiledMapping | null;
  try {
    m = compileMapping({ ...spec, modifiers: [], triggers: [] }, "live", 0, -1, {}, []);
  } catch {
    return null;
  }
  if (!m) return null;
  readSource(m, pairedDevices(world, index, livePaired), NOTHING_CONSUMED, liveOut);
  return Array.from(liveOut.subarray(0, sourceDims(m)));
}

// --- evaluation --------------------------------------------------------------------------------

const PHASE_EVENTS: [number, ActionEventPhase][] = [
  [ActionPhase.started, "started"],
  [ActionPhase.performed, "performed"],
  [ActionPhase.completed, "completed"],
  [ActionPhase.canceled, "canceled"],
];

const paired = newPaired();
const value = new Float32Array(3);
const pressProbe = new Float32Array(3);

/** Whether `controlId` is down now (past its press point) and was already down before this frame. */
function wasAlreadyDown(controlId: number): boolean {
  const c = controlById(controlId);
  readControl(c, paired, pressProbe);
  return (c.dimensions === 1 ? Math.abs(pressProbe[0]) : magnitude(pressProbe)) >= PRESS_POINT && !wentDownThisFrame(c, paired);
}

/**
 * ADR 0756: settles, for one context, which of its button mappings' controls wait for release. A control already down
 * the first frame the context can see it (it activated, a higher context stopped consuming it, the mapping was added)
 * is blocked until it is released; a control that is up, or was already seen, isn't. Returns the blocked ids.
 */
function settleGuard(e: PlayerEval, next: Map<string, Map<number, boolean>>, ctx: CompiledContext, visible: ReadonlySet<number>): ReadonlySet<number> | null {
  const before = e.guard.get(ctx.name);
  const now = new Map<number, boolean>();
  let blocked: Set<number> | null = null;
  for (const m of ctx.mappings) {
    if (m.action.kind !== "button") continue;
    for (const c of m.controls) {
      if (now.has(c) || visible.has(c)) continue;
      const wasBlocked = before?.get(c);
      const hold = wasBlocked === false ? false : wasAlreadyDown(c); // seen before and not blocked: nothing to wait for
      now.set(c, hold);
      if (hold) (blocked ??= new Set()).add(c);
    }
  }
  next.set(ctx.name, now);
  return blocked;
}

function evaluatePlayer(world: World, player: GameObject, dt: number): void {
  const info = player.getData(InputPlayer)!;
  const e = evalOf(world, player);
  const table = (e.table = compileTable(world, info.index, e.table));
  const a11y = profileOf(world, info.index).accessibility;
  pairedDevices(world, info.index, paired);

  // Other actions' flags: this frame's once their level has settled (last frame's inside a cycle).
  const others = (set: ActionSetDef): TriggerWorld => ({
    triggered: (name) => {
      const t = resolveActionFrom(set, name);
      return !!t && (actionState(e, t.set, t.action).frameFlags & ActionPhase.triggered) !== 0;
    },
    performed: (name) => {
      const t = resolveActionFrom(set, name);
      return !!t && (actionState(e, t.set, t.action).frameFlags & ActionPhase.performed) !== 0;
    },
  });

  const accums = new Map<ActionState, Accum>();
  const accumOf = (s: ActionState): Accum => {
    let a = accums.get(s);
    if (!a) accums.set(s, (a = newAccum()));
    return a;
  };
  for (const set of actionSets()) for (const a of set.actions) accumOf(actionState(e, set, a));
  // A set defined again or gone: its old actions' states aren't written any more.
  const version = actionSetsVersion();
  if (e.setsVersion !== version) {
    e.setsVersion = version;
    for (const [key, s] of e.actions) if (!accums.has(s)) e.actions.delete(key);
  }
  const levelOf = (s: ActionState) => table.levelOf.get(actionKey(s.set, s.action)) ?? 0;
  // ADR 0668: actions the UI pressed for this player (`commands.perform`): pressed for this frame, as a bound button would
  // be. The player's last-used device family stays (a UI press isn't a device).
  const fromUI = takeUIPresses(world, info.index);

  // Controls claimed by each context (by its index in priority order), and chords' claims within it.
  const claimedAt = new Map<number, number>();
  e.sources.clear();
  e.claims.clear();
  const chordClaims = table.contexts.map(() => new Set<number>());
  const nextGuard = new Map<string, Map<number, boolean>>();
  const blockedIn: (ReadonlySet<number> | null)[] = [];
  for (let level = 0; level < table.levels; level++) {
    table.contexts.forEach((ctx, ci) => {
      const claimedHere: number[] = [];
      const visible = new Set(chordClaims[ci]);
      for (const [c, at] of claimedAt) if (at < ci) visible.add(c);
      // Held controls wait for release (ADR 0756), judged once per frame, on what the context sees at its first level.
      if (level === 0) blockedIn[ci] = settleGuard(e, nextGuard, ctx, visible);
      const blocked = blockedIn[ci];
      const buttonVisible = blocked ? new Set([...visible, ...blocked]) : visible; // the same set when nothing waits
      for (const m of ctx.mappings) {
        const s = actionState(e, m.set, m.action);
        if (levelOf(s) !== level) continue;
        const family = readSource(m, paired, m.action.kind === "button" ? buttonVisible : visible, value);
        const dims = sourceDims(m);
        for (const mod of m.modifiers) mod(value, Math.max(dims, m.action.valueFields.length), dt);
        coerce(m.action.kind, value, dims);
        const act = actuated(m.action.kind, value);
        const { state, pulse } = combineTriggers(m.triggers, act, dt, others(m.set));
        const acc = accumOf(s);
        const mag = magnitude(value);
        if (mag > acc.mag) {
          acc.mag = mag;
          acc.value.set(value);
          if (mag > 0) {
            acc.family = family;
            e.sources.set(s, m);
          }
        }
        if (state > acc.state) acc.state = state;
        if (pulse) acc.pulse = true;
        if (m.additive) s.additive = true;
        if (state > 0 && m.consume) {
          for (const c of m.chordClaims) {
            visible.add(c);
            buttonVisible.add(c);
            chordClaims[ci].add(c);
          }
          claimedHere.push(...m.controls);
        }
      }
      for (const c of claimedHere) {
        if (!(claimedAt.get(c)! <= ci)) claimedAt.set(c, ci);
        if (!e.claims.has(c)) e.claims.set(c, ctx.name);
      }
    });
    if (level === 0) e.guard = nextGuard;
    for (const [s, acc] of accums) {
      if (levelOf(s) !== level) continue;
      if (fromUI?.has(actionKey(s.set, s.action))) {
        if (acc.mag < 1) {
          acc.mag = 1;
          acc.value.fill(0);
          acc.value[0] = 1;
        }
        if (acc.state < TriggerState.triggered) acc.state = TriggerState.triggered;
      }
      const flags = settleAction(s, acc, table.actionModifiers.get(actionKey(s.set, s.action)), a11y, dt);
      if ((flags & (ActionPhase.pressed | ActionPhase.performed)) !== 0 && acc.family >= 0) info.lastFamily = acc.family;
      const v = s.frame;
      for (const [bit, phase] of PHASE_EVENTS) {
        if (flags & bit) ActionEvents.push({ player, node: player, index: info.index, set: s.set, action: s.action.name, phase, value: magnitude(v, s.action.valueFields.length), x: v[0], y: v[1], z: v[2] });
      }
    }
  }
}

// --- writing views -----------------------------------------------------------------------------

type Mode = "frame" | "tick";

/** Write each player's actions (frame or tick values) to the player's node and its pawns. */
function writeOut(world: World, mode: Mode): void {
  const players = playerNodes(world);
  if (!players.length) return;
  const pawnsByPlayer = new Map<number, GameObject[]>();
  for (const row of world._query([ControlledBy])) {
    const index = (row as unknown as { controlledBy: { player: number } }).controlledBy.player;
    let list = pawnsByPlayer.get(index);
    if (!list) pawnsByPlayer.set(index, (list = []));
    list.push(row.node);
  }
  for (const player of players) {
    const index = player.getData(InputPlayer)!.index;
    const e = evalOf(world, player);
    const targets = [player, ...(pawnsByPlayer.get(index) ?? [])];
    for (const s of e.actions.values()) {
      let flags = s.frameFlags;
      let v: Float32Array = s.frame;
      if (mode === "tick") {
        flags = (s.frameFlags & ~EDGE_FLAGS) | s.pendingFlags;
        s.pendingFlags = 0;
        if (s.additive) {
          tickValue.set(s.pendingSum);
          s.pendingSum.fill(0);
          v = tickValue;
        }
      }
      for (const node of targets) {
        if (!node.isValid) continue;
        let view = node.getData(s.set as unknown as DataComponentDef) as Record<string, number> | null;
        if (!view) view = node.addData(s.set as unknown as DataComponentDef) as Record<string, number>;
        const fields = s.action.valueFields;
        for (let i = 0; i < fields.length; i++) view[fields[i]] = v[i];
        view[s.action.phaseField] = flags;
        view[s.action.timeField] = s.elapsed;
      }
    }
  }
}

const tickValue = new Float32Array(3);

function evaluate(world: World, dt: number): void {
  if (!takesLocalInput(world)) return;
  for (const player of playerNodes(world)) evaluatePlayer(world, player, dt);
  writeOut(world, "frame");
}

defineBuiltinSystem({ name: "engine.InputEvaluate", group: InputSystemGroup, after: ["engine.InputPairing"], onUpdate: ({ world: w, dt }) => evaluate(w, dt) });
defineBuiltinSystem({
  name: "engine.InputTick",
  group: FixedStepSimulationSystemGroup,
  // Pinned on both sides so the order doesn't depend on which module registered first.
  after: ["engine.NetInputTick", "engine.PhysicsRestoreInterpolated", "engine.Physics3DRestoreInterpolated"],
  before: ["engine.PredictionTick", "engine.FixedUpdateScripts"],
  onUpdate: ({ world: w }) => {
    if (takesLocalInput(w)) writeOut(w, "tick");
  },
});
defineBuiltinSystem({
  name: "engine.InputFrame",
  group: SimulationSystemGroup,
  before: ["engine.UpdateScripts"],
  onUpdate: ({ world: w }) => {
    if (takesLocalInput(w)) writeOut(w, "frame");
  },
});
