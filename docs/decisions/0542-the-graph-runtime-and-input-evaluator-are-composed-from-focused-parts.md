# 0542. The graph runtime and the input evaluator are composed from focused parts

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0336, 0337, 0372, 0433, 0531, 0532

## Context

Two files ran past 900 lines doing several jobs each.

`plugins/animation/runtime/features/graph/runtime.ts` (915 lines) is the host side of graph Animators. Blending and state-machine stepping run in the wasm core, so the file doesn't evaluate a graph. It did five jobs: the instance's lifecycle; parameter values (encoding, dirty and ever-written bits, the blackboard row layout, `SET_PARAM`); following the machines (clocks, first entries, nested restarts, `AnimatorStateChanges`, `state()`); slot-play sections (cues, late starts); and the API's queue turned into commands. `NONE` copied `DEBUG_NONE` from `debug/report.ts`.

`engine/input/evaluate.ts` (910 lines) did four: compiling a player's binding table (contexts, profile, dead-zone overrides, action order); reading controls on paired devices (sending the device family back through a module-level variable); one action's phases (action modifiers, accessibility, flags); and the per-player evaluation pass with the ECS write-out. The rule for how a name picks an action (`"set:action"` or a bare name in the first set that has it) and the rule for "a list names this action" were written out inline, and `PlayerInput` in `facade.ts` used the `ActionPhase` bits as bare numbers (1, 2, 4 … 256). Touch's primary-touch bit was a bare `10`, where `touchscreenState.ts` names it `PRIMARY_TOUCH`.

Two bugs:
- **Actions stopped reaching scripts after their set was defined again.** Per-player action states were keyed by `set.id:action` and kept the `ActionSetDef` they were made with. When an `*.actions.json` file changed (or a reloaded script's set took over from the build's), the set became a new data component, but the evaluator kept writing to the old one. Scripts read the new one and saw zeros until the player was made again.
- **A nested machine went on reporting a state after its parent left it.** Entering a state restarted the machines nested in it, but nothing stopped the machines nested in the state just left. `state("legs")` kept reporting the old state with its clock running on.

## Decision

The entry files and their exported names stay the same. Each is now composed from parts, and each part is passed only what it needs.

Graph runtime (`features/graph/`):
- **`parameterBlock.ts`**: `new ParameterBlock(meta, path, who)` with `write(nameOrIndex, value, label)`, `written(include)` and `flush(blackboard, commands, instance)`. It's the only place that knows the blackboard row layout.
- **`machineClocks.ts`**: `new MachineClocks(machines, report)` with `current(m)`, `flushStarted()`, `entered(m, s)`, `advance(dt)` and `stateInfo(m, debugReport)`. `report(layer, from, to)` is how a record reaches `AnimatorStateChanges`.
- **`slotSections.ts`**: `SlotSection`, `sectionRangeOf(play, cues, who)` and `sectionToPlay(play, cues, who)` (the second adds the late start).
- **`graphNames.ts`**: `machineFor` and `layerWeightIndex`.
- **`warnOnce.ts`**: the runtime's once-per-key warnings, shared with the network feature.
- `runtime.ts` keeps the instance lifecycle, the queue API, the translation of intents into commands, and the routing of the core's records to plays, travels and clocks.

Input (`engine/input/`):
- **`actionNames.ts`**: `actionKey`, `findAction(name, sets)` (generic over set descriptions), `resolveAction`, `resolveActionFrom(set, name)`, `sameAction` and `namesAction(list, set, action)`.
- **`bindingTable.ts`**: `compileTable(world, index, previous)`, `compileMapping`, `knownContexts`, `contextProblems`, `sourceDims`, `DEFAULT_STICK_DEADZONE` and the compiled types.
- **`controlReading.ts`**: `Paired`, `newPaired`, `pairedDevices`, `readControl` and `readSource`. Both read functions return the device family instead of setting a module variable.
- **`actionPhases.ts`**: `ActionState`, `Accum`, `coerce`, `actuated` and `settleAction(state, acc, mods, a11y, dt) → flags`. It has no ECS and no devices.
- `evaluate.ts` keeps the per-player state, the priority and claim pass, events, the write-out, the systems, `playerTable`, `lastEvaluation` and `mappingSourceValue`. It re-exports its former names.

Two parts stay whole:
- The intent-to-command translation stays in `runtime.ts`. It reads and writes the instance's plays, travels, links, clocks and layer weights; moved out, it would take the whole runtime as a parameter.
- The claim pass in `evaluatePlayer` stays as it is. It is one algorithm: levels × contexts × mappings, sharing its claim sets.

None of the new modules is a contract for other domains.

## Consequences

**Positive**
- Line counts:
  - `runtime.ts` 915 → 730 lines. The new parts: `parameterBlock.ts` 98, `machineClocks.ts` 122, `slotSections.ts` 43, `graphNames.ts` 19.
  - `evaluate.ts` 910 → 295 lines. The new parts: `bindingTable.ts` 289, `controlReading.ts` 245, `actionPhases.ts` 127, `actionNames.ts` 52.
- One copy each of the debug "none" sentinel, the primary-touch bit and the `ActionPhase` bits (`facade.ts` now uses them by name).
- Prompts, rebinding and the scripting face import names from `actionNames.ts` and compiled types from `bindingTable.ts`.

**Behaviour changed on purpose (bug fixes)**
- A player's action states belong to the set definition they were made for. A set defined again starts its actions from fresh states, and those states are written to the new component. States of sets that are gone are dropped.
- Leaving a state stops the machines nested in it, recursively. Until the state is entered again, they report no state (`""`, weight 0), as before their first entry.

**Negative / costs**
- Nine files instead of two.

## Open questions

- The editor's `resolveActionRef` in `editor/inputContextModel.ts` repeats the name rule over `InputActionSetInfo`. `findAction` is written so it could replace that copy; this round didn't touch the editor.
- Five other animation-plugin modules (`asset.ts`, `masks.ts`, `timeline.ts`, `warp/gather.ts`, `matching/posedb.ts`) each have a private `warnOnce`. They weren't merged into one, because a shared key set could hide one module's warning behind another's key.

## As built (2026-11-29)

- Tests:
  - `engine/tests/actionAssets.test.ts`, "keeps evaluating a set's actions after its file changes": before the fix, `performed("kick")` was false after the redefinition.
  - `plugins/animation/runtime/features/graph.node.test.ts`, "reports a nested machine's state only while the state it's nested in is active": before the fix, `state("legs")` still read Walk.
- Importers updated: `input/{facade,prompts,rebind}.ts`, `animation/runtime/features/playback.ts` and `network/{server,state}.ts`.
