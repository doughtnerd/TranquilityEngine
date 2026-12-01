// The Scene settings' occlusion curves (ADR 0362 item 6): the Curves window's "Occlusion" mode over how blocked the path
// from an emitter to the listener is (0..1) with a Volume and a Low-pass lane, what Apply writes, the "Fully blocked"
// readout, which curves a playing scene hears (its own, else the project's), and the edits that give a test scene its
// own curves or take them away. The project's live in `audio.json` (`settings.occlusion.curves`), a scene's in its
// `*.audioscene.json` (`settings.occlusion.curves`).
//
// Pure: no DOM, no signals.
import type { CurveEditorResult, CurveEditorSpec, CurveLane } from "../../../editor/widgets/curves/curveEditorModel";
import { formatDb } from "../../../engine/audio/dbText";
import { OCCLUSION_CURVE_LIMITS, occlusionCutoffHz, occlusionVolumeDb, type OcclusionCurves } from "../../../engine/audio/occlusionCurves";
import type { OccluderMaterial } from "../../../engine/audio/occlusionMaterials";
import type { AudioProject } from "../../../engine/audio/project/types";
import type { AudioTestScene } from "../../../engine/audio/spatial/testSceneTypes";
import type { Curve } from "../../../engine/core/curve";
import type { EditResult } from "./sceneEdits";
import { lowpassText, materialText } from "./settingsEdits";

/** The window's target and context line (the prototype's "Occlusion · Scene settings · how blocked…"). */
export const OCCLUSION_TARGET = "Occlusion";
export const OCCLUSION_CONTEXT = "Scene settings · how blocked the path from emitter to listener is";

/** Each lane's range (the prototype's window: −24..0 dB, 0.5..20 kHz), unit and plain value (a missing curve is flat at it: the materials decide). */
const LANES: Readonly<Record<keyof OcclusionCurves, Omit<CurveLane, "id" | "curve">>> = {
  volume: { name: "Volume", unit: "dB", min: -24, max: OCCLUSION_CURVE_LIMITS.volume[1], step: 0.5, base: 0, color: 1 },
  lowpass: { name: "Low-pass", unit: "Hz", min: 500, max: 20000, step: 10, scale: "log", base: 20000, color: 2 },
};

/** A new set (the prototype's starting point): −9 dB and a 1.2 kHz low-pass when fully blocked. */
export const DEFAULT_OCCLUSION_CURVES: OcclusionCurves = { volume: [[0, 0], [1, -9]], lowpass: [[0, 20000], [1, 1200]] };

/** The Curves window's Occlusion mode over `curves` (absent: the starting point), X "Blocked" 0..1. */
export function occlusionDialog(curves: OcclusionCurves | undefined): CurveEditorSpec {
  const from = curves ?? DEFAULT_OCCLUSION_CURVES;
  const lanes: CurveLane[] = (["volume", "lowpass"] as const).map((id) => {
    const l = LANES[id];
    const c = from[id];
    return { id, ...l, curve: c && c.length > 0 ? (c.map((k) => [...k]) as unknown as Curve) : [[0, l.base], [1, l.base]] };
  });
  return { kind: "parameter", lanes, parameter: { name: "Blocked", min: 0, max: 1 }, now: 0 };
}

const isFlatAt = (curve: Curve, base: number) => curve.every((k) => Math.abs(k[1] - base) < 1e-9);

/**
 * What Apply writes: each lane's keys, except bypassed lanes and lanes flat at their plain value (0 dB, no low-pass),
 * which leave that property to the materials. Empty (`{}`) when neither lane says anything: the project then keeps no
 * curves, and a scene with its own keeps that empty set, so it hears the materials alone (ADR 0654).
 */
export function occlusionFromResult(result: CurveEditorResult): OcclusionCurves {
  const out: OcclusionCurves = {};
  for (const lane of result.lanes) {
    const id = lane.id as keyof OcclusionCurves;
    if (!(id in LANES) || lane.bypass || lane.curve.length === 0) continue;
    const curve = lane.curve as Curve;
    if (isFlatAt(curve, LANES[id].base)) continue;
    out[id] = curve.map((k) => [...k]) as unknown as Curve;
  }
  return out;
}

/** Whether `curves` say anything (a set with a volume or a low-pass curve). */
export const hasOcclusionCurves = (curves: OcclusionCurves | undefined): curves is OcclusionCurves => !!(curves?.volume?.length || curves?.lowpass?.length);

const dbText = (db: number) => formatDb(db, { trim: true });

/**
 * "−9 dB · low-pass 1.2 kHz": what a fully blocked path sounds like. With curves, their values at Blocked 1 (a property
 * without a curve: the default material's); without, one obstacle of the default material (ADR 0347).
 */
export function fullyBlockedText(curves: OcclusionCurves | undefined, def: OccluderMaterial | undefined): string {
  if (!hasOcclusionCurves(curves)) return def ? materialText(def) : "—";
  const db = occlusionVolumeDb(curves, 1);
  const hz = occlusionCutoffHz(curves, 1);
  const volume = db === db ? dbText(db) : def ? dbText(def.transmissionDb) : "—";
  const lp = hz === hz ? lowpassText(hz) : def ? lowpassText(def.cutoffHz) : "";
  return lp ? `${volume} · ${lp}` : volume;
}

/**
 * The curves a playing scene hears: its own when it keeps them (an empty set included, ADR 0654), else the project's
 * (undefined or empty: the materials alone).
 */
export function effectiveOcclusionCurves(project: AudioProject | null, scene: AudioTestScene | null): OcclusionCurves | undefined {
  return scene?.settings?.occlusion?.curves ?? project?.settings.occlusion.curves;
}

/** `p` with the project's occlusion curves (null or an empty set: none, the materials alone). */
export function setProjectOcclusionCurves(p: AudioProject, curves: OcclusionCurves | null): EditResult<AudioProject> {
  const { curves: _drop, ...occ } = p.settings.occlusion;
  const keep = curves ?? undefined;
  return { next: { ...p, settings: { ...p.settings, occlusion: hasOcclusionCurves(keep) ? { ...occ, curves: structuredClone(keep) } : occ } } };
}

/** `s` with its own occlusion curves (null: none, so it hears the project's; an empty set: the materials alone, ADR 0654). */
export function setSceneOcclusionCurves(s: AudioTestScene, curves: OcclusionCurves | null): EditResult<AudioTestScene> {
  const { settings: _drop, ...rest } = s;
  return { next: curves ? { ...rest, settings: { ...s.settings, occlusion: { ...s.settings?.occlusion, curves: structuredClone(curves) } } } : rest };
}
