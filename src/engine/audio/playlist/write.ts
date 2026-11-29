/**
 * The writer of `*.playlist.json` (ADR 0343; split out of `format.ts` by ADR 0536): the canonical form in a stable key
 * order, leaving out values equal to their defaults (`defaults.ts`), so that `parsePlaylist(playlistToJson(x)).playlist`
 * deep-equals `x` for any parsed `x`.
 *
 * Pure; no plugin, no DOM.
 */
import { formatJson } from "../../core/jsonText";
import { colourNoteJson } from "../markColour";
import { attenuationToJson } from "../attenuation/format";
import { effectsToJson } from "../effects/catalogue";
import type { JsonRecord } from "../../core/lenientRead";
import { curveToJson } from "../lenientRead";
import { loopBehaviourToJson, loopOverrideToJson } from "./loopBehaviour";
import {
  PLAYLIST_FORMAT, type Automation, type BlendSettings, type ChangeHow, type Clip, type CurveInput, type Entry, type EntryUse,
  type PlaybackRules, type PlaylistBody, type SequenceSettings, type SwitchSettings, type Track, type Fade,
} from "./types";
import { curveByToJson } from "../curveBy";
import { generatorBodyToJson } from "../generators/format";
import type { GeneratorBody } from "../generators/types";
import { parameterToJson } from "../parameters";
import { deepEqual } from "../../core/deepEqual";
import { isGenTarget, VOICE_CURVE_TARGETS } from "./limits";
import { defaultPlayback, ownBlock } from "./defaults";

function inputToJson(input: CurveInput): unknown {
  return typeof input === "string" ? input : { parameter: input.parameter };
}

function useToJson(e: EntryUse, out: JsonRecord): void {
  if (e.volume !== 0) out.volume = e.volume;
  if (e.pitch !== 0) out.pitch = e.pitch;
  if (e.weight !== 1) out.weight = e.weight;
  if (e.x !== undefined) out.x = e.x;
  if (e.y !== undefined) out.y = e.y;
  if (e.atZeroWeight !== "stop") out.atZeroWeight = e.atZeroWeight;
  const curves: JsonRecord = {};
  // The voice targets in their fixed order, then the `gen:` targets (ADR 0360 §4) in the entry's order.
  const genTargets = Object.keys(e.curves).filter(isGenTarget);
  for (const t of [...VOICE_CURVE_TARGETS, ...genTargets]) {
    const c = e.curves[t];
    if (!c) continue;
    const json: JsonRecord = { input: inputToJson(c.input), curve: curveToJson(c.curve) };
    if (c.bypass) json.bypass = true;
    if (c.quantize !== undefined) json.quantize = typeof c.quantize === "string" ? c.quantize : { beats: c.quantize.beats };
    if (c.by) json.by = curveByToJson(c.by);
    curves[t] = json;
  }
  if (Object.keys(curves).length) out.curves = curves;
  if (e.region) {
    const g = e.region;
    const region: JsonRecord = { start: g.start, end: g.end, fadeIn: g.fadeIn, fadeOut: g.fadeOut };
    if (g.shapeIn !== undefined) region.shapeIn = g.shapeIn;
    if (g.shapeOut !== undefined) region.shapeOut = g.shapeOut;
    out.region = region;
  }
  if (e.weightCurve) out.weightCurve = curveToJson(e.weightCurve);
}

/** ADR 0360: a generator source as JSON: its path, or the embedded generator (no `format`). */
const generatorSourceToJson = (g: string | GeneratorBody): unknown => (typeof g === "string" ? g : generatorBodyToJson(g));

/** ADR 0350: a fade as JSON. */
const fadeToJson = (f: Fade): JsonRecord => ({ length: { ...f.length }, shape: f.shape });

/** An entry as JSON: its reference first, then the per-use fields that differ from their defaults. */
export function entryToJson(e: Entry): JsonRecord {
  const out: JsonRecord = {};
  if (e.kind === "sample") {
    out.sample = e.sample;
    if (e.trim) out.trim = [e.trim[0], e.trim[1]];
    if (e.loop !== "inherit") out.loop = e.loop;
  } else if (e.kind === "linked") out.playlist = e.playlist;
  else if (e.kind === "line") out.line = e.line !== null && typeof e.line === "object" ? { event: e.line.event } : e.line;
  else if (e.kind === "generator") out.generator = generatorSourceToJson(e.generator);
  else out.embedded = playlistBodyToJson(e.embedded);
  useToJson(e, out);
  return out;
}

function automationToJson(list: readonly Automation[]): JsonRecord[] {
  return list.map((a) => {
    const out: JsonRecord = { id: a.id, target: a.target, input: inputToJson(a.input), curve: curveToJson(a.curve) };
    if (a.bypass) out.bypass = true;
    if (a.quantize !== undefined) out.quantize = typeof a.quantize === "string" ? a.quantize : { beats: a.quantize.beats };
    if (a.by) out.by = curveByToJson(a.by);
    return out;
  });
}

function changeToJson(c: ChangeHow): JsonRecord {
  const out: JsonRecord = { when: c.when, how: c.how, length: { ...c.length } };
  if (c.shapeOut !== undefined && c.shapeOut !== "equalPower") out.shapeOut = c.shapeOut;
  if (c.shapeIn !== undefined && c.shapeIn !== "equalPower") out.shapeIn = c.shapeIn;
  if (c.tail === false) out.tail = false;
  if (c.transition) out.transition = entryToJson(c.transition);
  if (c.transitionIn) out.transitionIn = fadeToJson(c.transitionIn);
  if (c.transitionOut) out.transitionOut = fadeToJson(c.transitionOut);
  return out;
}

function clipToJson(c: Clip): JsonRecord {
  const out: JsonRecord = { id: c.id };
  if (c.sample !== undefined) out.sample = c.sample;
  else if (typeof c.playlist === "string") out.playlist = c.playlist;
  else if (c.playlist) out.playlist = playlistBodyToJson(c.playlist);
  else if (c.generator !== undefined) out.generator = generatorSourceToJson(c.generator);
  out.at = c.at;
  out.length = c.length;
  if (c.offset !== 0) out.offset = c.offset;
  if (c.gain !== 0) out.gain = c.gain;
  if (c.pitch !== 0) out.pitch = c.pitch;
  if (c.pan !== 0) out.pan = c.pan;
  if (c.reverse) out.reverse = true;
  if (c.sync) out.sync = true;
  if (!c.enabled) out.enabled = false;
  const loops = Object.entries(c.loops);
  if (loops.length) out.loops = Object.fromEntries(loops.map(([id, o]) => [id, loopOverrideToJson(o)]));
  if (c.hiddenMarkers.length) out.hiddenMarkers = [...c.hiddenMarkers];
  if (c.effects.length) out.effects = effectsToJson(c.effects);
  if (c.automation.length) out.automation = automationToJson(c.automation);
  return out;
}

function trackToJson(t: Track): JsonRecord {
  const out: JsonRecord = { id: t.id, name: t.name, kind: t.kind, color: t.color };
  if (t.volume !== 0) out.volume = t.volume;
  if (t.pan !== 0) out.pan = t.pan;
  if (t.output !== null) out.output = t.output;
  if (t.mute) out.mute = true;
  if (t.solo) out.solo = true;
  if (!t.enabled) out.enabled = false;
  if (t.effects.length) out.effects = effectsToJson(t.effects);
  if (t.automation.length) out.automation = automationToJson(t.automation);
  out.clips = t.clips.map(clipToJson);
  return out;
}

function sequenceToJson(s: SequenceSettings): JsonRecord {
  const out: JsonRecord = { length: s.length };
  if (s.tempo) out.tempo = { bpm: s.tempo.bpm, meter: s.tempo.meter };
  out.tracks = s.tracks.map(trackToJson);
  if (s.loops.length) out.loops = s.loops.map((l) => ({ id: l.id, start: l.start, end: l.end, ...loopBehaviourToJson(l), ...(l.tail ? { tail: true } : {}) }));
  if (s.markers.length) out.markers = s.markers.map((m) => ({ id: m.id, name: m.name, at: m.at, ...(m.type && m.type !== "note" ? { type: m.type } : {}), ...colourNoteJson(m) }));
  return out;
}

function switchToJson(s: SwitchSettings): JsonRecord {
  const out: JsonRecord = { parameter: s.parameter, map: { ...s.map } };
  if (Object.keys(s.labelGain).length) out.labelGain = { ...s.labelGain };
  out.onChange = changeToJson(s.onChange);
  if (s.rules.length) out.rules = s.rules.map((r) => ({ from: r.from, to: r.to, ...changeToJson(r) }));
  return out;
}

function blendToJson(b: BlendSettings): JsonRecord {
  return {
    axes: b.axes.map((a) => ("parameter" in a ? { parameter: a.parameter } : { voiceTime: a.voiceTime })),
    fade: b.fade, curve: b.curve,
    follow: b.follow === "hold" ? "hold" : { glideMs: b.follow.glideMs },
    envelope: { mode: b.envelope.mode, low: { ...b.envelope.low }, high: { ...b.envelope.high } },
  };
}

/** A playlist body as JSON (no `format`): stable key order, defaults left out. */
export function playlistBodyToJson(b: PlaylistBody): JsonRecord {
  const out: JsonRecord = { type: b.type };
  if (b.note !== undefined) out.note = b.note;
  if (b.caption) out.caption = b.caption.minGap !== 0 ? { key: b.caption.key, minGap: b.caption.minGap } : { key: b.caption.key };
  if (b.output !== null) out.output = b.output;
  const pb: JsonRecord = {};
  const d = defaultPlayback();
  for (const k of Object.keys(d) as (keyof PlaybackRules)[]) if (b.playback[k] !== d[k]) pb[k] = b.playback[k];
  if (Object.keys(pb).length) out.playback = pb;
  if (b.volume !== 0) out.volume = b.volume;
  if (b.pitch !== 0) out.pitch = b.pitch;
  if (b.volumeRandom[0] !== 0 || b.volumeRandom[1] !== 0) out.volumeRandom = [...b.volumeRandom];
  if (b.pitchRandom[0] !== 0 || b.pitchRandom[1] !== 0) out.pitchRandom = [...b.pitchRandom];
  if (b.effects.length) out.effects = effectsToJson(b.effects);
  if (b.automation.length) out.automation = automationToJson(b.automation);
  if (b.spatial) {
    const s = b.spatial;
    out.spatial = { attenuation: typeof s.attenuation === "string" || s.attenuation === null ? s.attenuation : attenuationToJson(s.attenuation), occlusion: s.occlusion, doppler: s.doppler, spread: s.spread };
  }
  if (b.parameters.length) out.parameters = b.parameters.map(parameterToJson);
  if (b.stingers.length) {
    out.stingers = b.stingers.map((s) => ({ trigger: s.trigger, playlist: entryToJson(s.playlist), at: s.at, ifLate: s.ifLate, dontRepeat: s.dontRepeat }));
  }
  out.entries = b.entries.map(entryToJson);
  const own = ownBlock(b.type);
  const block = <K extends "queue" | "switch" | "blend" | "sequence">(key: K, write: (v: NonNullable<PlaylistBody[K]>) => JsonRecord) => {
    const v = b[key];
    if (v === null) return;
    const json = write(v as NonNullable<PlaylistBody[K]>);
    // The type's own block is left out when it is all defaults (the parse fills it back).
    if (key in own && deepEqual(json, write(own[key] as NonNullable<PlaylistBody[K]>))) return;
    out[key] = json;
  };
  block("queue", (q) => ({
    pick: q.pick, avoidRepeat: q.avoidRepeat,
    continuous: q.continuous ? { gapMs: q.continuous.gapMs, ...(q.continuous.shape && q.continuous.shape !== "equalPower" ? { shape: q.continuous.shape } : {}) } : null,
  }));
  block("switch", switchToJson);
  block("blend", blendToJson);
  block("sequence", sequenceToJson);
  return out;
}

/** A playlist asset as JSON: `format` first, then the body. */
export const playlistToJson = (p: PlaylistBody): JsonRecord => ({ format: PLAYLIST_FORMAT, ...playlistBodyToJson(p) });

/** The asset's file text: two-space JSON and a final newline. */
export const formatPlaylist = (p: PlaylistBody): string => formatJson(playlistToJson(p));
