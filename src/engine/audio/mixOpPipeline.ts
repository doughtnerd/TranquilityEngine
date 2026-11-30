/**
 * The live op pipeline (ADR 0175, 0344, 0567): what `mixer.apply` does with an edit while the project plays, as a policy
 * over a small model port (`MixOpModel`, which the `Mixer` implements) and the backend's live path (`MixOpTarget`).
 *
 * In order: no target answers `noLiveBackend` (the edit is saved and applies at the next Play); an op `opRefusal` (or,
 * for the mix model's own ops, `projectOpRefusal`) refuses answers `{ ok: false, class: "none" }`; one that changes
 * nothing `{ ok: true, class: "none" }`; one past a capability rule of the target (`liveRuleAnswer`) is kept for the next
 * Play; anything else goes to the target's `sendOp`, which changes the model (`Mixer._applyLive`) and sends what moved.
 * A sent op the target can't run (`unsupportedAnswer`) is kept in the model and answers its reason.
 *
 * A project op (`projectOps.ts`) changes the mix model; what it changes of the backends' view goes to the target as the
 * old ops (`diffOps`), each through the steps above, and the model then takes the new project. It answers the first
 * refusal or next-Play answer of those ops, else `{ ok: true }` with the strongest class sent (`direct` when none was).
 */
import { liveRuleAnswer, unsupportedAnswer, type LiveCaps, type SentClass } from "./busCapability";
import { diffOps, isProjectOp, opClass, opRefusal, type ApplyResult, type MixOp, type OpClass } from "./mixOps";
import { applyOpToProject, projectOpRefusal, type ProjectMixOp } from "./projectOps";
import { coreSectionOf } from "./project/runtimeView";
import type { AudioProject } from "./project/types";
import type { AudioSettings } from "./settings";

/**
 * What `mixer.apply` sends a checked op to (ADR 0175): the backend's live path (`AudioBackend.mix.mixOpTarget`, ADR 0179: the core's
 * `LiveMix`, the fallback's `sendOp`). The pipeline does the rest: the refusal, the class, a no-op, the bus capability
 * rules against `liveCaps`, and the answer for a feature the target doesn't run.
 */
export interface MixOpTarget {
  /** What the target runs (`busCapability.ts`: `CORE_LIVE_CAPS`, `FALLBACK_LIVE_CAPS`). */
  readonly liveCaps: LiveCaps;
  /**
   * Send one op the pipeline has checked against the mixer's settings: not refused, changing something, of class `cls`,
   * within the target's capability rules. The target changes the model (`_applyLive`) and sends what moved.
   */
  sendOp(op: MixOp, cls: SentClass): ApplyResult;
  /** An op the pipeline refused or kept for the next Play without sending it (the core's `liveRefused` counter). */
  notSent?(r: ApplyResult): void;
}

/** What the pipeline reads and commits of the mixer. */
export interface MixOpModel {
  /** The backends' view now (each sent op may change it). */
  readonly settings: AudioSettings;
  /** The mix model now. */
  readonly project: AudioProject;
  /** Whether a bus or return of this name has state (a renamed return keeps its slot). */
  hasBus(name: string): boolean;
  /** `next` changes only the occlusion curves, an engine setting read every frame: nothing to send. */
  setOcclusionCurves(next: AudioProject): void;
  /** Run `send` (the project op's old ops) with the project lift suspended, then make `next` the mix model. */
  commitProject(next: AudioProject, renames: ReadonlyMap<string, string> | undefined, send: () => void): void;
}

const RANK: Readonly<Record<OpClass, number>> = { none: 0, direct: 1, smoothed: 2, config: 3, dip: 4 };

/** Apply `op` through the pipeline. */
export function applyMixOp(model: MixOpModel, target: MixOpTarget | null, op: MixOp): ApplyResult {
  if (!target) return { ok: false, class: "none", reason: "noLiveBackend" };
  if (isProjectOp(op)) return applyProjectOp(model, target, op);
  return applyOldOp(model.settings, target, op);
}

function applyOldOp(before: AudioSettings, target: MixOpTarget, op: MixOp): ApplyResult {
  if (opRefusal(before, op) !== null) return notSent(target, { ok: false, class: "none" });
  // ADR 0344/0345: the old shared-reverb send effect is retired; a bus sends into a return (`setSend`).
  if (op.op === "addEffect" && op.effect?.type === "reverb") return notSent(target, { ok: false, class: "none" });
  const cls = opClass(op, before);
  if (cls === "none") return { ok: true, class: "none" };
  const later = liveRuleAnswer(before, op, target.liveCaps);
  if (later !== null) return notSent(target, { ok: false, class: cls, reason: later });
  const r = target.sendOp(op, cls);
  const unsupported = r.ok && r.class !== "none" ? unsupportedAnswer(op, target.liveCaps) : null;
  return unsupported === null ? r : { ok: false, class: r.class, reason: unsupported };
}

function applyProjectOp(model: MixOpModel, target: MixOpTarget, op: ProjectMixOp): ApplyResult {
  const before = model.project;
  if (projectOpRefusal(before, op) !== null) return notSent(target, { ok: false, class: "none" });
  const next = applyOpToProject(before, op);
  if (next === before) return { ok: true, class: "none" };
  if (op.op === "setOcclusionCurves") {
    // ADR 0362 item 6: an engine setting the occlusion pass reads from the settings every frame; nothing to send.
    model.setOcclusionCurves(next);
    return { ok: true, class: "config" };
  }
  // A send past the core's sends a bus (`sendsPerBus`): kept for the next Play, as an effect past its chain's limit.
  const later = liveRuleAnswer(model.settings, op, target.liveCaps);
  if (later !== null) return notSent(target, { ok: false, class: "direct", reason: later });
  let answer: ApplyResult | null = null;
  let strongest: OpClass = "direct";
  const send = (sub: MixOp) => {
    const r = applyOldOp(model.settings, target, sub);
    if (!r.ok && answer === null) answer = r;
    if (r.class !== "none" && RANK[r.class] > RANK[strongest]) strongest = r.class;
  };
  const renames = op.op === "setSnapshotDef" && op.from !== undefined ? new Map([[op.from, op.name]]) : undefined;
  model.commitProject(next, renames, () => {
    // A renamed return keeps its slot and state (the old op `renameBus`), as a renamed bus does.
    if (op.op === "setReturn" && op.ret !== null && op.from !== undefined && op.from !== op.name && model.hasBus(op.from)) send({ op: "renameBus", from: op.from, to: op.name });
    const settings = model.settings;
    const view = coreSectionOf(next);
    // The view lists the returns after the buses; a bus added live went to the end of the mixer's list. Compared in the
    // mixer's order (the slots don't care), so a bus added after a return isn't taken for a move (removed and added again).
    const at = new Map(settings.buses.map((b, i) => [b.name, i]));
    const ordered = view.buses.map((b, i) => ({ b, k: i === 0 ? -1 : (at.get(b.name) ?? settings.buses.length + i) })).sort((x, y) => x.k - y.k).map((x) => x.b);
    for (const sub of diffOps(settings, { ...settings, ...view, buses: ordered, mix: settings.mix }).ops) send(sub);
  });
  return answer ?? { ok: true, class: strongest };
}

function notSent(target: MixOpTarget, r: ApplyResult): ApplyResult {
  target.notSent?.(r);
  return r;
}
