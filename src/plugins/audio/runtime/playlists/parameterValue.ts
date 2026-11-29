/**
 * A parameter value given by the game (`Audio.setParameter`, `AudioPlaylistHandle.setParameter`, `Audio.play`'s
 * `parameters`) as the number its slot holds (ADR 0158 §3, ADR 0343): a labelled parameter's label as its index, a
 * numeric one clamped to its range. One rule for the global parameters (`host.ts`) and an instance's locals
 * (`localParameters.ts`).
 */
import { isLabelled, type ParameterDef } from "../../../../engine/audio/parameters";
import { warnOnce } from "../core/handle";

/**
 * `value` as a number in `def`'s range (a label's index); null with one warning (keyed under `scope`, worded with
 * `where`) when it can't be: an unknown label or index, or a number that isn't finite.
 */
export function parameterNumber(def: ParameterDef, value: number | string, where: string, scope: string): number | null {
  if (isLabelled(def)) {
    const i = typeof value === "string" ? def.labels.indexOf(value) : Number.isInteger(value) ? value : -1;
    if (i < 0 || i >= def.labels.length) {
      warnOnce(`${scope}:label:${def.name}:${String(value)}`, `${where}: "${String(value)}" is not one of ${def.labels.join(", ")}.`);
      return null;
    }
    return i;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    warnOnce(`${scope}:nan:${def.name}`, `${where}: must be a finite number.`);
    return null;
  }
  return Math.min(def.max, Math.max(def.min, value));
}
