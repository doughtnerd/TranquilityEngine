// What the Mixer's Inspector says (ADR 0344, 0545): the readouts its fields show, worked out from the project here and
// tested directly; `MixerInspector.tsx` and its sections render them.
import { formatDb } from "../../../engine/audio/dbText";
import { effectSpec } from "../../../engine/audio/effects/catalogue";
import { isLabelled } from "../../../engine/audio/parameters";
import { clampDb } from "../../../engine/audio/project/gain";
import type { AudioProject } from "../../../engine/audio/project/types";
import { levelAutomationDb } from "./boardModel";
import { busOf, returnOf } from "./busTree";
import { overridesOn } from "./mixEdits";
import { testValueOf, type TestValues } from "./snapshotBlend";

const round2 = (v: number) => Math.round(v * 100) / 100;

/** A level's automation: whether it has lanes, the live ones' parameters with their test values now, and the level they take it to. */
export interface LevelDrive {
  /** It has volume lanes, live or bypassed. */
  readonly automated: boolean;
  /** "Danger (now 0.4), Area (now Cave)": the parameters driving its live lanes; "" when none is live. */
  readonly drivers: string;
  /** The level the live lanes reach now, from `level` ("−3.0 dB"); null when none is live. */
  readonly reaches: string | null;
}

/** How `name`'s level (now `level` dB) is automated under the test values. */
export function levelDrive(p: AudioProject, name: string, values: TestValues, level: number): LevelDrive {
  const lanes = p.automation.filter((a) => a.on === name && a.target === "volume");
  const live = lanes.filter((a) => !a.bypass);
  const drivers = [...new Set(live.map((a) => a.parameter))].map((d) => {
    const def = p.parameters.find((q) => q.name === d);
    if (!def) return `${d} (missing)`;
    const now = testValueOf(def, values);
    return `${d} (now ${isLabelled(def) ? (def.labels[Math.round(now)] ?? now) : round2(now)})`;
  });
  return { automated: lanes.length > 0, drivers: drivers.join(", "), reaches: live.length ? formatDb(clampDb(level + levelAutomationDb(p, name, values))) : null };
}

/** One override a snapshot makes of an effect parameter on `name`. */
export interface OverrideLine {
  readonly id: string;
  readonly param: string;
  /** "Low pass · Cutoff: 800 Hz" (the effect's id and the parameter's name when the effect is gone). */
  readonly text: string;
  /** The base mix's value, the same way ("1200 Hz"), or "—". */
  readonly base: string;
}

/** The overrides `snapshot` makes of `name`'s effect parameters, as the Inspector lists them. */
export function overrideLines(p: AudioProject, snapshot: string, name: string): OverrideLine[] {
  const owner = busOf(p, name) ?? returnOf(p, name);
  return overridesOn(p, snapshot, name).map((o) => {
    const e = owner?.effects.find((x) => x.id === o.id);
    const spec = e ? effectSpec(e.type) : undefined;
    const param = spec?.params.find((q) => q.name === o.param);
    const shown = (v: number) => `${round2(v)}${param?.unit ? ` ${param.unit}` : ""}`;
    const base = e?.params[o.param] ?? param?.default;
    return { id: o.id, param: o.param, text: `${spec ? spec.label : o.id} · ${param?.label ?? o.param}: ${shown(o.value)}`, base: base === undefined ? "—" : shown(base) };
  });
}

/** The Add send button's tip, from the returns a bus could send to (`disabled` set on those it can't). */
export function addSendTitle(master: boolean, targets: readonly { name: string; disabled: string | null }[]): string {
  const free = targets.filter((t) => !t.disabled);
  if (master) return "Master can't send";
  if (targets.length === 0) return "No returns yet: add one under Returns in the Buses panel";
  if (free.length === 0) return targets.length === 1 ? `Already sends to ${targets[0]!.name} (the only return)` : "Already sends to every return";
  return free.length === 1 ? `Add a send to ${free[0]!.name}` : "Add a send to a return";
}

/** The buses that send to the return `name`, each with its send level ("SFX (−12.0 dB)"); null when none does. */
export function fedBy(p: AudioProject, name: string): string | null {
  const feeders = p.buses.flatMap((b) => b.sends.filter((x) => x.to === name).map((x) => `${b.name} (${formatDb(x.levelDb)})`));
  return feeders.length ? feeders.join(", ") : null;
}

/** The VCAs `name` is a member of. */
export function vcasOf(p: AudioProject, name: string): string[] {
  return p.vcas.filter((v) => v.members.includes(name)).map((v) => v.name);
}
