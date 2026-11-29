/**
 * Main's estimate of the effect-parameter values the audio core's automation sets (ADR 0344, ABI 4.8; ADR 0529): what a
 * snapshot override of an automated parameter blends from. The core runs every automation target itself, so nothing
 * here reaches the sound but the override's starting point; the estimate reads each curve the way the core does
 * (`runtimeView.ts`'s automation entries):
 *
 * - a low-pass carrier's cutoff (ADR 0344's migration) runs as the bus's low-pass target, linear in Hz;
 * - a catalogue parameter of `log` scale (`fxParamSlot`) runs on its curve's log2, as 2^value (`evalLog2Curve`);
 * - every other parameter is linear.
 *
 * Pure; no plugin, no DOM.
 */
import { evalCurve } from "../core/curve";
import { evalCurveBy, secondValueOf } from "./curveBy";
import { parameterDefault } from "./parameters";
import { evalLog2Curve, fxParamSlot } from "./project/fxAutomation";
import { isCarrier } from "./project/legacyEffects";
import type { AudioProject } from "./project/types";

/** Estimated values: owner (bus or return) → effect id → parameter → value. */
export type EffectAutomationEstimate = Map<string, Map<string, Map<string, number>>>;

/** Every unbypassed `fx:<id>:<param>` automation of `project` at the global parameter values `values` (absent: each parameter's default). */
export function estimateEffectAutomation(project: Pick<AudioProject, "automation" | "parameters" | "buses" | "returns" | "snapshots">, values: Readonly<Record<string, number>>): EffectAutomationEstimate {
  const out: EffectAutomationEstimate = new Map();
  for (const a of project.automation) {
    if (a.bypass || !a.target.startsWith("fx:")) continue;
    const def = project.parameters.find((p) => p.name === a.parameter);
    if (!def) continue;
    const x = values[a.parameter] ?? parameterDefault(def);
    const [, id, p] = a.target.split(":");
    if (!id || !p) continue;
    const owner = project.buses.find((b) => b.name === a.on) ?? project.returns.find((r) => r.name === a.on);
    const e = owner?.effects.find((x2) => x2.id === id);
    if (!e) continue;
    const log = !isCarrier(project, a.on, e) && (fxParamSlot(e.type, p)?.log ?? false);
    const ev = log ? evalLog2Curve : evalCurve;
    // ADR 0362 §5: a second parameter the lane also follows.
    const second = a.by ? project.parameters.find((q) => q.name === a.by!.input) : undefined;
    const v = a.by && second ? evalCurveBy(a.curve, a.by, x, secondValueOf(second, values[second.name] ?? parameterDefault(second)), ev) : ev(a.curve, x);
    let byId = out.get(a.on);
    if (!byId) out.set(a.on, (byId = new Map()));
    let ps = byId.get(id);
    if (!ps) byId.set(id, (ps = new Map()));
    ps.set(p, v);
  }
  return out;
}
