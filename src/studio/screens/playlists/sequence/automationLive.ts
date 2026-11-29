// An automation lane's value now (ADR 0362 §5, 0517), as the runtime plays it and as both the Sequence view (a lane's
// header, a track's volume, a parameter lane's marker) and the Inspector (an automated slider) show it: a time lane
// reads its curve at the playhead (clip time for a clip's lane), a parameter lane at the parameter's test value (its
// default without one; a labelled parameter's label index), and a lane that follows a second parameter applies it at
// that one's test value. Pure.
import type { ParameterDef } from "../../../../engine/audio/parameters";
import { parameterDefault } from "../../../../engine/audio/parameters";
import type { Automation } from "../../../../engine/audio/playlist/types";
import { evalCurveBy, secondValueOf } from "../../../../engine/audio/curveBy";
import { evalCurve } from "../../../../engine/core/curve";
import { isTimeInput } from "./automationEdits";

/** What a lane's value depends on: the playhead and the game parameters with their test values. */
export interface LiveInputs {
  readonly playhead: number;
  readonly values: Readonly<Record<string, number>>;
  readonly parameters: readonly ParameterDef[];
}

/** A parameter's test value as a number: the value set, else its default (0 for a parameter that isn't defined). */
export function testValueOf(name: string, inputs: LiveInputs): number {
  const v = inputs.values[name];
  if (typeof v === "number") return v;
  const def = inputs.parameters.find((p) => p.name === name);
  return def ? parameterDefault(def) : 0;
}

/** Where on its curve a lane reads now: the playhead after `origin` (a clip's start) for a time lane, else its parameter's test value. */
export function laneInput(a: Automation, inputs: LiveInputs, origin = 0): number {
  return isTimeInput(a.input) ? Math.max(0, inputs.playhead - origin) : testValueOf((a.input as { parameter: string }).parameter, inputs);
}

/** A lane's value now, its second parameter applied. */
export function liveAutomationValue(a: Automation, inputs: LiveInputs, origin = 0): number {
  const x = laneInput(a, inputs, origin);
  const second = a.by ? inputs.parameters.find((p) => p.name === a.by!.input) : undefined;
  return a.by && second ? evalCurveBy(a.curve, a.by, x, secondValueOf(second, testValueOf(second.name, inputs))) : evalCurve(a.curve, x);
}
