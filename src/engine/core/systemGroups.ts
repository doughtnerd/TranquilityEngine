/**
 * The engine's update groups (ADR 0679), a core contract: games and plugins order against these classes (or their
 * ids) and never import another plugin's group. The four roots replace the old phases, at the same places in the frame
 * (ADR 0011, 0335); the World loop runs them, with `start()`, transform propagation and rendering between them.
 *
 * | Root | Was phase | Runs |
 * |---|---|---|
 * | `InitializationSystemGroup` | `input` | before behaviours' `start()`; holds `InputSystemGroup` |
 * | `FixedStepSimulationSystemGroup` | `fixedUpdate` | its children once per accumulated fixed step |
 * | `SimulationSystemGroup` | `update` | the default for systems that name no group |
 * | `PresentationSystemGroup` | `lateUpdate` | before transform propagation; holds `UISystemGroup` |
 *
 * A domain that needs its own group loop supplies it through `defineEngineGroup` under an id declared here: the
 * predicted group (`engine/net/predictedGroup.ts`), nested in the fixed step.
 */
import { FIXED_STEP_GROUP, INITIALIZATION_GROUP, PRESENTATION_GROUP, SIMULATION_GROUP } from "./systemCatalog";
import { defineEngineGroup } from "./systemDecorators";
import { SystemGroup, type RunChildren, type SystemState } from "./systemTypes";

/** Root: the input snapshot and other systems that run before behaviours' `start()` (was the `input` phase). */
export class InitializationSystemGroup extends SystemGroup {}

/** Root: runs its children once per fixed step accumulated this frame, with `dt` = `fixedDeltaTime` (was `fixedUpdate`). */
export class FixedStepSimulationSystemGroup extends SystemGroup {
  override onUpdate(state: SystemState, runChildren: RunChildren): void {
    state.world._runFixedSteps(runChildren);
  }
}

/** Root: once per frame, after the fixed steps (was `update`). Systems that name no group run here. */
export class SimulationSystemGroup extends SystemGroup {}

/** Root: once per frame, after simulation and before transform propagation and rendering (was `lateUpdate`). */
export class PresentationSystemGroup extends SystemGroup {}

/** In `InitializationSystemGroup`: the device snapshot, pairing, rebinding, action evaluation and input events (ADR 0335). */
export class InputSystemGroup extends SystemGroup {}

/** In `PresentationSystemGroup`, after `lateUpdate()` scripts and the network send: UI views take their data, then the UI hosts lay out and sync. */
export class UISystemGroup extends SystemGroup {}

export const INPUT_GROUP = "engine.InputSystemGroup";
export const UI_GROUP = "engine.UISystemGroup";
/** In `FixedStepSimulationSystemGroup`: the predicted timeline (ADR 0033 §6), supplied by `engine/net`. */
export const PREDICTED_SIMULATION_GROUP = "engine.PredictedSimulationSystemGroup";

defineEngineGroup(INITIALIZATION_GROUP, InitializationSystemGroup, { group: null });
defineEngineGroup(FIXED_STEP_GROUP, FixedStepSimulationSystemGroup, { group: null });
defineEngineGroup(SIMULATION_GROUP, SimulationSystemGroup, { group: null });
defineEngineGroup(PRESENTATION_GROUP, PresentationSystemGroup, { group: null });
defineEngineGroup(INPUT_GROUP, InputSystemGroup, { group: InitializationSystemGroup });
defineEngineGroup(UI_GROUP, UISystemGroup, { group: PresentationSystemGroup, after: ["engine.LateUpdateScripts", "engine.NetSend"] });
