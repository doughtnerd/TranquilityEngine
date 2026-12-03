/**
 * The predicted group (ADR 0033 §6, 0679; Unity's `PredictedSimulationSystemGroup`), supplied by the net domain under
 * the id core declares (`PREDICTED_SIMULATION_GROUP`). It sits in the fixed step after fixed-step scripts, navigation
 * and `engine.PredictionTick`, before the fixed animation step and the physics pushes.
 *
 * On servers and in Worlds that aren't networked its systems run like any other. On a network client they run on the
 * prediction timeline (`prediction.ts`): only on the ghosts this client predicts (the run's row filter), once per
 * predicted tick (so a fixed step can run them more than once while catching up, or not at all), and again for each
 * re-simulated tick after a correction (`Scheduler.runChildrenOf`). So keep them deterministic, changing only their
 * rows' predicted values.
 */
import { FixedStepSimulationSystemGroup, PREDICTED_SIMULATION_GROUP, SystemGroup, defineEngineGroup, type RowFilter, type RunChildren, type SystemState } from "../core/systems";
import { netSession } from "./session";

/** How a client World's predicted systems run in this fixed step (T13), as prediction reports it to the session. */
export interface PredictedRun {
  /** Run them in this step's pass (false: this step's tick was already simulated). */
  readonly run: boolean;
  /** Their rows: only the nodes this accepts. */
  readonly includes: RowFilter;
}

/** Systems that move the state the owning client predicts. Put a system in it with `group: PredictedSimulationSystemGroup`. */
export class PredictedSimulationSystemGroup extends SystemGroup {
  override onUpdate(state: SystemState, runChildren: RunChildren): void {
    const pass = netSession(state.world)?.predictedRun() ?? null;
    if (!pass) runChildren();
    else if (pass.run) runChildren(pass.includes);
  }
}

defineEngineGroup(PREDICTED_SIMULATION_GROUP, PredictedSimulationSystemGroup, {
  group: FixedStepSimulationSystemGroup,
  after: ["engine.FixedUpdateScripts", "engine.NavWriteBack", "engine.PredictionTick"],
  before: ["animation.FixedEvaluate", "engine.PhysicsPush", "engine.Physics3DPush"],
});
