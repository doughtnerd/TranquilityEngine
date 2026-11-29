// What the Scene view writes and how it reads the audition (ADR 0347, 0526): each object's label on the plan, how it is
// heard (its ring's mode, muted by hand, silenced, playing), the audition line over the plan, the height readouts, and
// the plan's labels laid out in screen px (spread apart, V11). Pure: the views render these and draw nothing of their own.
import type { TestSceneMotionRow, TestSceneVoiceRow } from "../../../plugins/audio/runtime/testScene/player";
import type { Vec3 } from "../../../engine/audio/spatial/testSceneTypes";
import type { HeightMark } from "./elevation";
import { relativeHeight } from "./elevation";
import { boxCorners, type P2 } from "./geometry";
import { livePlace } from "./liveMotion";
import { shownInPlan } from "./outline";
import { spreadLabels, type PlanLabel, type Rect } from "./planLayout";
import { modeOf, type RenderMode } from "./renderModes";
import type { SceneHost } from "./sceneHost";
import { activeListener, allObjects, boxOf, findObject, positionOf, soundOf, type ObjectKind, type SceneObject } from "./sceneEdits";
import type { Px } from "./viewTransform";

/** The audition as the view reads it. */
export type PlanAudition = Pick<SceneHost, "scene" | "playing" | "voices" | "motion" | "silenced" | "solo" | "selected">;

/** "smallStone" → "Small stone". */
export const presetText = (id: string): string => {
  const words = id.replace(/([A-Z])/g, " $1").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** An obstacle's fill by its material (the prototype's: rock, wood, metal). */
export const materialClass = (material: string): string => (/wood|timber|plank/i.test(material) ? " wood" : /metal|steel|iron/i.test(material) ? " metal" : "");

/** Metres to a tenth, as the height readouts show them ("1.5", "2"). */
export const metres = (v: number): string => `${Math.round(v * 10) / 10}`;

/** A height mark's heights: "1.5 m" for a point, "0–3 m" for a box. */
export const heightText = (k: Pick<HeightMark, "low" | "high" | "point">): string => (k.point ? `${metres(k.low)} m` : `${metres(k.low)}–${metres(k.high)} m`);

export const KIND_TITLE: Readonly<Record<ObjectKind, string>> = { listener: "Listener", emitter: "Emitter", obstacle: "Obstacle", reverbZone: "Reverb zone", audioZone: "Audio zone", sound2d: "2D sound" };

/** Whether an object plays a sound (an emitter, an audio zone, a 2D sound): it can be soloed and muted. */
export const playsSound = (o: SceneObject): boolean => soundOf(o) !== null;

/** Muted by hand in the audition: silenced while nothing is soloed (a solo silences the others without muting them). */
export const mutedByHand = (a: Pick<PlanAudition, "silenced" | "solo">, id: string): boolean => a.solo === null && a.silenced(id);

/** Where the moving emitters are now: their rows while playing, none when stopped (they sit at their start). */
export const motionNow = (a: Pick<PlanAudition, "playing" | "motion">): readonly TestSceneMotionRow[] => (a.playing ? (a.motion ?? []) : []);

/** How the view reads the audition for one object. */
export interface Heard {
  /** The ring's mode, or null (a neutral ring: nothing to predict, or not heard while playing). */
  readonly mode: RenderMode | null;
  /** Muted by hand in the audition (not just left out by a solo). */
  readonly muted: boolean;
  /** Silenced: muted, or another object is soloed. */
  readonly silenced: boolean;
  /** Heard now (playing, not silenced). */
  readonly playing: boolean;
}

export function heardOf(a: Pick<PlanAudition, "playing" | "voices" | "silenced" | "solo">, id: string, predicted: ReadonlyMap<string, RenderMode>): Heard {
  const silenced = a.silenced(id);
  const row = a.voices.find((v: TestSceneVoiceRow) => v.id === id);
  return { mode: modeOf(id, a.playing, a.voices, predicted), muted: mutedByHand(a, id), silenced, playing: a.playing && !silenced && !!row?.playing };
}

export const heardClass = (h: Heard): string => `${h.mode ? ` ${h.mode}` : ""}${h.silenced ? " muted" : ""}${h.playing ? " playing" : ""}`;

/** The plan's top-right audition label: "▸ Auditioning all emitters (1 muted)" or "▸ Auditioning Campfire on its own". */
export function auditionText(a: PlanAudition): string | null {
  if (!a.playing) return null;
  const s = a.scene;
  if (a.solo) return `▸ Auditioning ${findObject(s, a.solo)?.obj.name ?? ""} on its own`;
  const muted = allObjects(s).filter((o) => playsSound(o) && a.silenced(o.obj.id)).length;
  return `▸ Auditioning all emitters${muted ? ` (${muted} muted)` : ""}`;
}

/** A box's label: "Wall · concrete", "Cave · Large hall (priority 1)", "Market · inside". */
export function boxText(a: PlanAudition, o: SceneObject): string {
  return o.kind === "obstacle" ? `${o.obj.name} · ${o.obj.material}`
    : o.kind === "reverbZone" ? `${o.obj.name} · ${presetText(o.obj.preset)} (priority ${o.obj.priority}${o.obj.levelDefault ? ", default" : ""})`
    : o.kind === "audioZone" ? `${o.obj.name} · ${o.obj.heard === "inside" ? "inside" : "from its edge"}${mutedByHand(a, o.obj.id) ? " · muted" : ""}`
    : o.obj.name;
}

/** Where a point object is drawn now (a moving emitter where it travels while playing). */
export const pointAt = (a: PlanAudition, o: SceneObject): Vec3 | null => (o.kind === "emitter" && a.playing ? (livePlace(o, a.motion ?? [])?.position ?? positionOf(o)) : positionOf(o));

/** An emitter label's parts: its name, a moving one's speed, its height against the listener's, and playing or muted. */
export function emitterParts(a: PlanAudition, o: SceneObject, predicted: ReadonlyMap<string, RenderMode>): { name: string; speed: string; rel: string; status: string } {
  const listener = activeListener(a.scene);
  const p = pointAt(a, o)!;
  const moving = o.kind === "emitter" && o.obj.kind === "moving" ? o.obj : null;
  const heard = heardOf(a, o.obj.id, predicted);
  const rel = relativeHeight(p.y, listener.position.y);
  return {
    name: o.obj.name,
    speed: moving ? ` · ${Math.round(moving.speed * 10) / 10} m/s` : "",
    rel: rel ? ` ${rel}` : "",
    status: heard.playing ? " · ▸ playing" : heard.muted ? " · muted" : "",
  };
}

/** A listener label's parts: its name ("· listening" for the one the scene is heard from) and its height. */
export function listenerParts(a: Pick<PlanAudition, "scene">, o: SceneObject): { name: string; rel: string } {
  const listener = activeListener(a.scene);
  const l = o.obj as typeof listener;
  const rel = relativeHeight(l.position.y, listener.position.y);
  return { name: l.id === listener.id ? `${l.name} · listening` : l.name, rel: rel ? ` ${rel}` : "" };
}

/** The resize cursor across a box's edge `i` (0..3, alternately along and across), turned with the box's yaw. */
export function edgeCursor(i: number, yaw: number): string {
  const deg = ((((i % 2 === 0 ? 0 : 90) + yaw) % 180) + 180) % 180;
  return deg < 22.5 || deg >= 157.5 ? "ns-resize" : deg < 67.5 ? "nesw-resize" : deg < 112.5 ? "ew-resize" : "nwse-resize";
}

/** The plan's labels and marks in screen px, the labels spread apart (V11), for the objects and the selection's toolbar. */
export interface PlanWords {
  readonly labels: readonly PlanLabel[];
  /** Each label's offset down (absent: 0). */
  readonly dy: ReadonlyMap<string, number>;
  /** Each point object's mark (its dot and ring). */
  readonly marks: ReadonlyMap<string, Rect>;
}

/** A box's label anchor in screen px: the middle of its corners, a little down. */
export const boxLabelAt = (corners: readonly Px[]): Px => ({ x: corners.reduce((sum, q) => sum + q.x, 0) / 4, y: corners.reduce((sum, q) => sum + q.y, 0) / 4 + 3 });

export function planWords(a: PlanAudition, S: (p: P2) => Px, predicted: ReadonlyMap<string, RenderMode>): PlanWords {
  const s = a.scene;
  const objects = allObjects(s).filter((o) => shownInPlan(s, o));
  const listener = activeListener(s);
  const labels: PlanLabel[] = [];
  const marks = new Map<string, Rect>();
  const points = objects.filter((o) => o.kind === "emitter" || o.kind === "listener");
  // The most important keep their places: the selection, the listener the scene is heard from, then emitters.
  const rank = (o: SceneObject) => (o.obj.id === a.selected ? 0 : o.obj.id === listener.id ? 1 : o.kind === "emitter" ? 2 : 3);
  for (const o of [...points].sort((x, y) => rank(x) - rank(y))) {
    const p = pointAt(a, o);
    if (!p) continue;
    const at = S(p);
    const r = o.kind === "listener" ? 13 : 11;
    marks.set(o.obj.id, { x: at.x - r, y: at.y - r, w: 2 * r, h: 2 * r });
    if (o.kind === "emitter") {
      const t = emitterParts(a, o, predicted);
      labels.push({ id: o.obj.id, x: at.x, y: at.y + 21, size: 11, text: t.name + t.speed + t.rel + t.status });
    } else {
      const t = listenerParts(a, o);
      labels.push({ id: o.obj.id, x: at.x, y: at.y + 22, size: 11, text: t.name + t.rel });
    }
  }
  for (const o of objects) {
    const b = boxOf(o);
    if (!b) continue;
    labels.push({ id: o.obj.id, ...boxLabelAt(boxCorners(b).map(S)), size: 10, text: boxText(a, o) });
  }
  return { labels, dy: spreadLabels(labels, marks), marks };
}
