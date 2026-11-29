/**
 * The lenient, canonical parse of `*.playlist.json` (ADR 0343; split out of `format.ts` by ADR 0536, whose header lists
 * the rules it makes hold). Bad values fall back to defaults (`defaults.ts`) with one problem line; nothing throws.
 *
 * Pure; no plugin, no DOM.
 */
import { formatProblem } from "../../core/formatHeader";
import { isSeriesColour, readColourNote } from "../markColour";
import { parseAttenuation } from "../attenuation/format";
import { effectSpec, parseEffects } from "../effects/catalogue";
import { IdScope, isFiniteNumber, isRecord, LenientReader, type JsonRecord } from "../../core/lenientRead";
import { audioCurve } from "../lenientRead";
import type { EffectLevel } from "../effects/types";
import { parseMeter } from "../meter";
import { parseParameters } from "../parameters";
import { parseLoopBehaviour, parseLoopOverride } from "./loopBehaviour";
import {
  PLAYLIST_FORMAT, PLAYLIST_TYPES, type Adsr, type Automation, type BlendAxis, type BlendSettings, type ChangeHow, type ChangeRule,
  type Clip, type CurveInput, type Entry, type EntryUse, type PlaybackRules, type PlaylistBody, type PlaylistParse,
  type PlaylistSpatial, type QueueSettings, type SampleEntry, type SequenceLoop, type SequenceMarker, type SequenceSettings,
  type Stinger, type SwitchSettings, type Track, type VoiceCurve, type VoiceCurveTarget, type PlaylistCaption, type LineEntry,
  FADE_SHAPES, type BlendRegion, type Fade, type FadeShape, type Quantize, type TimeLength,
} from "./types";
import { isFadeShape } from "./fadeShapes";
import { parseCurveBy, type CurveBy } from "../curveBy";
import { isStringKey } from "../../localisation/strings/format";
import { isLineKey } from "../localisation/lines/format";
import { isEventName } from "../dialogue/format";
import { parseGeneratorBody } from "../generators/format";
import type { GeneratorBody } from "../generators/types";
import { CHANGE_WHEN, FX_TARGET, isGenTarget, PLAYLIST_LIMITS, TIME_INPUTS, VOICE_CURVE_TARGETS, WHEN_FULL } from "./limits";
import { defaultAdsr, defaultBlend, defaultChange, defaultEntryUse, defaultPlayback, defaultSequence, defaultSwitch, emptyPlaylistBody } from "./defaults";

/** Voice-level types a sequence clip's chain runs although the instance level doesn't list them (ADR 0345, 0362). */
const CLIP_VOICE_TYPES = ["gain", "envelope"] as const;

class PlaylistReader {
  readonly r: LenientReader;
  constructor(readonly problems: string[]) {
    this.r = new LenientReader(problems);
  }

  body(raw: JsonRecord, where: string, depth: number): PlaylistBody {
    const r = this.r;
    const at = (k: string) => (where ? `${where}.${k}` : k);
    const type = r.pick(raw.type, at("type"), PLAYLIST_TYPES, "queue");
    if (raw.type === undefined) r.problem(at("type"), 'missing; using "queue".');
    const out = emptyPlaylistBody(type);
    out.output = r.strOrNull(raw.output, at("output"), null);
    if (out.output === "") out.output = null;
    out.playback = this.playback(raw.playback, at("playback"));
    out.volume = r.num(raw.volume, at("volume"), 0, -96, 24);
    out.pitch = r.num(raw.pitch, at("pitch"), 0, -48, 48);
    out.volumeRandom = r.pair(raw.volumeRandom, at("volumeRandom"), [0, 0], -48, 48);
    out.pitchRandom = r.pair(raw.pitchRandom, at("pitchRandom"), [0, 0], -24, 24);
    out.effects = this.effects(raw.effects, at("effects"), "instance");
    out.automation = this.automation(raw.automation, at("automation"), "voiceTime", true);
    out.spatial = this.spatial(raw.spatial, at("spatial"));
    out.parameters = parseParameters(raw.parameters, at("parameters"), this.problems, PLAYLIST_LIMITS.parameters);
    const note = r.optStr(raw.note, at("note"));
    if (note) out.note = note;
    const caption = this.caption(raw.caption, at("caption"));
    if (caption) out.caption = caption;

    r.list(raw.entries, at("entries")).forEach((e, i) => {
      const w = `${at("entries")}[${i}]`;
      if (out.entries.length >= PLAYLIST_LIMITS.entries) return void r.problem(w, `at most ${PLAYLIST_LIMITS.entries} entries; dropped.`);
      const entry = this.entry(e, w, depth, type === "clip");
      if (entry) out.entries.push(entry);
    });
    if (type === "clip") {
      // ADR 0354 §5, 0360 §1: line and generator entries sit beside sample entries in a Clip.
      const kept = out.entries.filter((e) => e.kind === "sample" || e.kind === "line" || e.kind === "generator");
      if (kept.length < out.entries.length) r.problem(at("entries"), "a Clip plays a sample; its other entries are dropped.");
      out.entries = kept;
      if (kept.length === 0) r.problem(at("entries"), "a Clip needs one sample; it plays nothing.");
      else if (kept.length > 1) r.problem(at("entries"), "a Clip plays one sample; the entries after the first are kept but not played.");
    }

    r.list(raw.stingers, at("stingers")).forEach((s, i) => {
      const w = `${at("stingers")}[${i}]`;
      if (out.stingers.length >= PLAYLIST_LIMITS.stingers) return void r.problem(w, `at most ${PLAYLIST_LIMITS.stingers} stingers; dropped.`);
      const stinger = this.stinger(s, w, depth);
      if (stinger) out.stingers.push(stinger);
    });

    const block = <T>(key: "queue" | "switch" | "blend" | "sequence", read: (o: JsonRecord, w: string) => T): T | null => {
      const v = raw[key];
      if (v === undefined || v === null) return null;
      const o = r.record(v, at(key));
      return o ? read(o, at(key)) : null;
    };
    out.queue = block("queue", (o, w) => this.queue(o, w)) ?? out.queue;
    out.switch = block("switch", (o, w) => this.switchBlock(o, w, depth, out.entries.length)) ?? out.switch;
    out.blend = block("blend", (o, w) => this.blend(o, w)) ?? out.blend;
    out.sequence = block("sequence", (o, w) => this.sequence(o, w, depth)) ?? out.sequence;
    return out;
  }

  playback(raw: unknown, where: string): PlaybackRules {
    const r = this.r;
    const out = defaultPlayback();
    const o = r.record(raw, where);
    if (!o) return out;
    out.plays = r.pick(o.plays, `${where}.plays`, ["oneShot", "untilStopped"] as const, "oneShot");
    out.maxInstances = r.int(o.maxInstances, `${where}.maxInstances`, 0, 0, PLAYLIST_LIMITS.maxInstances);
    out.whenFull = r.pick(o.whenFull, `${where}.whenFull`, WHEN_FULL, "stealOldest");
    out.cooldown = r.num(o.cooldown, `${where}.cooldown`, 0, 0, PLAYLIST_LIMITS.cooldown);
    out.chance = r.num(o.chance, `${where}.chance`, 1, 0, 1);
    out.delay = r.num(o.delay, `${where}.delay`, 0, 0, PLAYLIST_LIMITS.delay);
    out.priority = r.int(o.priority, `${where}.priority`, 128, 0, 255);
    return out;
  }

  effects(raw: unknown, where: string, level: EffectLevel) {
    return parseEffects(raw, level, where, this.problems, PLAYLIST_LIMITS.effects);
  }

  /**
   * A sequence clip's chain (ADR 0345 levels, the audio core's ABI 4.9): it runs on a submix of the clip's own, so it
   * takes the instance level's types (a delay or reverb rings past the clip), and a gain, which the catalogue lists at
   * the voice level only, runs there too (the core's submixes run it). ADR 0362: so does the Amp envelope, which the
   * clip's voices run (the core's AMP_ENVELOPE, ABI 6.1) over the clip's own time.
   */
  clipEffects(raw: unknown, where: string) {
    const scratch: string[] = [];
    const out = parseEffects(raw, "instance", where, scratch, PLAYLIST_LIMITS.effects);
    const runs = CLIP_VOICE_TYPES.map((t) => `${effectSpec(t).label} can't run at the instance level`);
    for (const p of scratch) if (!runs.some((r) => p.includes(r))) this.problems.push(p);
    return out;
  }

  spatial(raw: unknown, where: string): PlaylistSpatial | null {
    const r = this.r;
    const o = r.record(raw, where);
    if (!o) return null;
    let attenuation: PlaylistSpatial["attenuation"] = null;
    if (typeof o.attenuation === "string") {
      if (o.attenuation !== "") attenuation = o.attenuation;
    } else if (isRecord(o.attenuation)) attenuation = parseAttenuation(o.attenuation, `${where}.attenuation`, this.problems);
    else if (o.attenuation !== undefined && o.attenuation !== null) r.problem(`${where}.attenuation`, "must be a preset path, an attenuation object or null; using none.");
    let spread: number | null = null;
    if (o.spread !== undefined && o.spread !== null) spread = r.num(o.spread, `${where}.spread`, 0, 0, 360);
    return { attenuation, occlusion: r.bool(o.occlusion, `${where}.occlusion`, true), doppler: r.num(o.doppler, `${where}.doppler`, 0, 0, 5), spread };
  }

  /** The per-use fields of an entry. */
  use(o: JsonRecord, where: string): EntryUse {
    const r = this.r;
    const out = defaultEntryUse();
    out.volume = r.num(o.volume, `${where}.volume`, 0, -96, 24);
    out.pitch = r.num(o.pitch, `${where}.pitch`, 0, -48, 48);
    out.weight = r.num(o.weight, `${where}.weight`, 1, 0, PLAYLIST_LIMITS.weight);
    if (o.x !== undefined) out.x = r.num(o.x, `${where}.x`, 0);
    if (o.y !== undefined) out.y = r.num(o.y, `${where}.y`, 0);
    out.atZeroWeight = r.pick(o.atZeroWeight, `${where}.atZeroWeight`, ["stop", "continue"] as const, "stop");
    if (o.region !== undefined && o.region !== null) {
      const region = this.region(o.region, `${where}.region`);
      if (region) out.region = region;
    }
    if (o.weightCurve !== undefined && o.weightCurve !== null) {
      const c = audioCurve(r, o.weightCurve, `${where}.weightCurve`);
      if (c && c.length > 0) out.weightCurve = c;
      else if (c) r.problem(`${where}.weightCurve`, "has no keys; dropped.");
    }
    const curves = r.record(o.curves, `${where}.curves`);
    if (curves) {
      for (const [k, v] of Object.entries(curves)) {
        const w = `${where}.curves.${k}`;
        if (!(VOICE_CURVE_TARGETS as readonly string[]).includes(k) && !isGenTarget(k)) { r.problem(w, `unknown target (expected ${VOICE_CURVE_TARGETS.join(", ")} or gen:<parameter>); dropped.`); continue; }
        const c = this.voiceCurve(v, w);
        if (c) out.curves[k as VoiceCurveTarget | `gen:${string}`] = c;
      }
    }
    return out;
  }

  /** ADR 0350: a fade shape, or `fallback` with a problem. */
  shape(raw: unknown, where: string, fallback: FadeShape = "equalPower"): FadeShape {
    if (isFadeShape(raw)) return raw;
    this.r.problem(where, `must be one of ${FADE_SHAPES.join(", ")}; using ${fallback}.`);
    return fallback;
  }

  /** ADR 0350: `{ "ms": n }` or `{ "beats": n }`, or `fallback` with a problem. */
  timeLength(raw: unknown, where: string, fallback: TimeLength): TimeLength {
    const r = this.r;
    if (isRecord(raw) && raw.ms !== undefined && raw.beats === undefined) return { ms: r.num(raw.ms, `${where}.ms`, "ms" in fallback ? fallback.ms : 0, 0, 60000) };
    if (isRecord(raw) && raw.beats !== undefined && raw.ms === undefined) return { beats: r.num(raw.beats, `${where}.beats`, "beats" in fallback ? fallback.beats : 1, 0, 9999) };
    r.problem(where, `must be { "ms": n } or { "beats": n }; using ${JSON.stringify(fallback)}.`);
    return fallback;
  }

  /** ADR 0350: a fade `{ length, shape }`, or null (dropped with a problem). */
  fade(raw: unknown, where: string): Fade | null {
    if (!isRecord(raw)) { this.r.problem(where, 'a fade must be { "length", "shape" }; using the rule\'s.'); return null; }
    return {
      length: raw.length === undefined ? { ms: 0 } : this.timeLength(raw.length, `${where}.length`, { ms: 0 }),
      shape: raw.shape === undefined ? "equalPower" : this.shape(raw.shape, `${where}.shape`),
    };
  }

  /** ADR 0350: a 1D Blend entry's region; null (dropped with a problem) when it isn't one. */
  region(raw: unknown, where: string): BlendRegion | null {
    const r = this.r;
    if (!isRecord(raw) || !isFiniteNumber(raw.start) || !isFiniteNumber(raw.end)) {
      r.problem(where, 'a region needs numbers "start" and "end"; dropped (the entry plays by its x).');
      return null;
    }
    let start = raw.start, end = raw.end;
    if (end < start) { r.problem(where, "end was before start; swapped."); [start, end] = [end, start]; }
    const span = end - start;
    const out: BlendRegion = {
      start, end,
      fadeIn: r.num(raw.fadeIn, `${where}.fadeIn`, 0, 0, Math.max(0, span)),
      fadeOut: r.num(raw.fadeOut, `${where}.fadeOut`, 0, 0, Math.max(0, span)),
    };
    if (raw.shapeIn !== undefined) out.shapeIn = this.shape(raw.shapeIn, `${where}.shapeIn`);
    if (raw.shapeOut !== undefined) out.shapeOut = this.shape(raw.shapeOut, `${where}.shapeOut`);
    return out;
  }

  /** ADR 0350: an automation lane's `quantize`, or undefined (absent, null or bad). */
  quantize(raw: unknown, where: string): Quantize | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (raw === "beat" || raw === "bar") return raw;
    if (isRecord(raw) && Number.isInteger(raw.beats) && (raw.beats as number) >= 1 && (raw.beats as number) <= 64) return { beats: raw.beats as number };
    this.r.problem(where, 'must be "beat", "bar", { "beats": 1..64 } or null; the lane follows its parameter.');
    return undefined;
  }

  input(raw: unknown, where: string, fallback: CurveInput): CurveInput {
    if (raw === undefined) return fallback;
    if (typeof raw === "string" && (TIME_INPUTS as readonly string[]).includes(raw)) return raw as CurveInput;
    if (typeof raw === "string" && raw !== "") return { parameter: raw };
    if (isRecord(raw) && typeof raw.parameter === "string" && raw.parameter !== "") return { parameter: raw.parameter };
    this.r.problem(where, `must be ${TIME_INPUTS.join(", ")} or a parameter; using ${JSON.stringify(fallback)}.`);
    return fallback;
  }

  voiceCurve(raw: unknown, where: string): VoiceCurve | null {
    const r = this.r;
    if (!isRecord(raw)) { r.problem(where, "a curve must be an object { input, curve }; dropped."); return null; }
    const curve = audioCurve(r, raw.curve, `${where}.curve`);
    if (!curve || curve.length === 0) { if (curve) r.problem(`${where}.curve`, "has no keys; dropped."); return null; }
    const out: VoiceCurve = { input: this.input(raw.input, `${where}.input`, "voiceTime"), curve, bypass: r.bool(raw.bypass, `${where}.bypass`, false) };
    const quantize = this.quantize(raw.quantize, `${where}.quantize`);
    if (quantize !== undefined) out.quantize = quantize;
    const by = this.by(raw.by, `${where}.by`, out.input);
    if (by) out.by = by;
    return out;
  }

  /** ADR 0362 §5: a lane's second input; rate only on a lane keyed on time. */
  by(raw: unknown, where: string, input: CurveInput): CurveBy | undefined {
    const r = this.r;
    return parseCurveBy(raw, where, { time: typeof input === "string" }, (c, w) => audioCurve(r, c, w), (w, m) => r.problem(w, m));
  }

  /** Automation lanes; `instance` (a playlist's own lanes) takes voice time or a parameter only. */
  automation(raw: unknown, where: string, defaultInput: CurveInput, instance = false): Automation[] {
    const r = this.r;
    const out: Automation[] = [];
    const ids = new IdScope(r);
    r.list(raw, where).forEach((a, i) => {
      const w = `${where}[${i}]`;
      if (out.length >= PLAYLIST_LIMITS.automation) return void r.problem(w, `at most ${PLAYLIST_LIMITS.automation} automation lanes; dropped.`);
      if (!isRecord(a)) return void r.problem(w, "automation must be an object; dropped.");
      const target = a.target;
      if (!(target === "volume" || target === "pitch" || target === "pan" || target === "enabled" || (typeof target === "string" && (FX_TARGET.test(target) || isGenTarget(target))))) {
        return void r.problem(`${w}.target`, `must be volume, pitch, pan, enabled, fx:<effect id>:<parameter> or gen:<parameter>; dropped.`);
      }
      const curve = audioCurve(r, a.curve, `${w}.curve`);
      if (!curve || curve.length === 0) return void r.problem(`${w}.curve`, "needs keys; dropped.");
      let input = this.input(a.input, `${w}.input`, defaultInput);
      if (instance && (input === "clipTime" || input === "sequenceTime")) {
        r.problem(`${w}.input`, `${input} belongs to sequence clips and tracks; a playlist's own automation reads voiceTime.`);
        input = "voiceTime";
      }
      const lane: Automation = { id: ids.take(a.id, w, "a"), target: target as Automation["target"], input, curve, bypass: r.bool(a.bypass, `${w}.bypass`, false) };
      const quantize = this.quantize(a.quantize, `${w}.quantize`);
      if (quantize !== undefined) lane.quantize = quantize;
      const by = this.by(a.by, `${w}.by`, input);
      if (by) lane.by = by;
      out.push(lane);
    });
    return out;
  }

  /** An entry; a sample outside a Clip is wrapped in an embedded Clip. */
  entry(raw: unknown, where: string, depth: number, inClip: boolean): Entry | null {
    const r = this.r;
    if (!isRecord(raw)) { r.problem(where, "an entry must be an object; dropped."); return null; }
    const kinds = (["sample", "playlist", "embedded", "line", "generator"] as const).filter((k) => raw[k] !== undefined);
    if (kinds.length === 0) { r.problem(where, 'an entry needs "sample", "playlist", "embedded", "line" or "generator"; dropped.'); return null; }
    if (kinds.length > 1) r.problem(where, `has ${kinds.join(" and ")}; using "${kinds[0]}".`);
    const use = this.use(raw, where);
    const kind = kinds[0];
    if (kind === "generator") {
      // ADR 0360 §1: a generator plays only in a Clip, wrapped like a sample.
      const generator = this.generator(raw.generator, `${where}.generator`);
      if (generator === null) return null;
      if (inClip) return { kind: "generator", generator, ...use };
      r.problem(where, "a generator plays only in a Clip; wrapped in an embedded Clip.");
      return { kind: "embedded", embedded: { ...emptyPlaylistBody("clip"), entries: [{ kind: "generator", generator, ...defaultEntryUse() }] }, ...use };
    }
    if (kind === "line") {
      const v = raw.line;
      let line: LineEntry["line"];
      if (v === null) line = null;
      else if (isLineKey(v)) line = v;
      else if (isRecord(v) && isEventName(v.event)) line = { event: v.event };
      else { r.problem(`${where}.line`, "must be a line key, null or { event }; dropped."); return null; }
      if (inClip) return { kind: "line", line, ...use };
      r.problem(where, "a line plays only in a Clip; wrapped in an embedded Clip.");
      const inner: LineEntry = { kind: "line", line, ...defaultEntryUse() };
      return { kind: "embedded", embedded: { ...emptyPlaylistBody("clip"), entries: [inner] }, ...use };
    }
    if (kind === "sample") {
      if (typeof raw.sample !== "string" || raw.sample === "") { r.problem(`${where}.sample`, "must be a sample path; dropped."); return null; }
      let trim: [number, number] | null = null;
      if (raw.trim !== undefined && raw.trim !== null) {
        const t = raw.trim;
        if (Array.isArray(t) && t.length === 2 && isFiniteNumber(t[0]) && isFiniteNumber(t[1]) && t[0] >= 0 && t[1] > t[0]) trim = [t[0], t[1]];
        else r.problem(`${where}.trim`, "must be [start, end] seconds with 0 ≤ start < end, or null; using the sample's trim.");
      }
      const loop = r.pick(raw.loop, `${where}.loop`, ["inherit", "off", "on"] as const, "inherit");
      if (inClip) return { kind: "sample", sample: raw.sample, trim, loop, ...use };
      r.problem(where, "a sample plays only in a Clip; wrapped in an embedded Clip.");
      const inner: SampleEntry = { kind: "sample", sample: raw.sample, trim, loop, ...defaultEntryUse() };
      return { kind: "embedded", embedded: { ...emptyPlaylistBody("clip"), entries: [inner] }, ...use };
    }
    if (kind === "playlist") {
      if (typeof raw.playlist !== "string" || raw.playlist === "") { r.problem(`${where}.playlist`, "must be a playlist path; dropped."); return null; }
      return { kind: "linked", playlist: raw.playlist, ...use };
    }
    const body = this.embedded(raw.embedded, `${where}.embedded`, depth);
    return body ? { kind: "embedded", embedded: body, ...use } : null;
  }

  /** ADR 0360: a generator source: a `*.generator.json` path or an embedded generator; null (with a problem) otherwise. */
  generator(raw: unknown, where: string): string | GeneratorBody | null {
    if (typeof raw === "string" && raw !== "") return raw;
    if (isRecord(raw)) return parseGeneratorBody(raw, where, this.problems);
    this.r.problem(where, "must be a generator path or an embedded generator; dropped.");
    return null;
  }

  /** An embedded body one level down, or null past the nesting limit or for a non-object. */
  embedded(raw: unknown, where: string, depth: number): PlaylistBody | null {
    const r = this.r;
    if (!isRecord(raw)) { r.problem(where, "an embedded playlist must be an object; dropped."); return null; }
    if (depth + 1 > PLAYLIST_LIMITS.nesting) { r.problem(where, `playlists nest at most ${PLAYLIST_LIMITS.nesting} deep; dropped.`); return null; }
    return this.body(raw, where, depth + 1);
  }

  /** ADR 0357 §4: a caption `{ key, minGap }`; null when absent, or dropped with a problem when its key isn't a string key. */
  caption(raw: unknown, where: string): PlaylistCaption | null {
    const r = this.r;
    if (raw === undefined || raw === null) return null;
    const o = typeof raw === "string" ? { key: raw } : raw;
    if (!isRecord(o) || !isStringKey(o.key)) { r.problem(where, "must be { key, minGap } with a string key; dropped."); return null; }
    return { key: o.key, minGap: r.num(o.minGap, `${where}.minGap`, 0, 0, PLAYLIST_LIMITS.captionGap) };
  }

  /** An entry outside a body's entry list (a transition, a stinger): a sample is wrapped too. */
  looseEntry(raw: unknown, where: string, depth: number): Entry | null {
    return this.entry(raw, where, depth, false);
  }

  stinger(raw: unknown, where: string, depth: number): Stinger | null {
    const r = this.r;
    if (!isRecord(raw)) { r.problem(where, "a stinger must be an object; dropped."); return null; }
    const playlist = this.looseEntry(raw.playlist, `${where}.playlist`, depth);
    if (!playlist) return null;
    return {
      trigger: r.str(raw.trigger, `${where}.trigger`, ""),
      playlist,
      at: r.pick(raw.at, `${where}.at`, ["now", "beat", "bar", "exit", "hit"] as const, "bar"),
      ifLate: r.pick(raw.ifLate, `${where}.ifLate`, ["nextGrid", "playNow", "skip"] as const, "nextGrid"),
      dontRepeat: r.num(raw.dontRepeat, `${where}.dontRepeat`, 0, 0, 600),
    };
  }

  queue(o: JsonRecord, where: string): QueueSettings {
    const r = this.r;
    let continuous: QueueSettings["continuous"] = null;
    if (o.continuous !== undefined && o.continuous !== null) {
      const c = r.record(o.continuous, `${where}.continuous`);
      if (c) {
        continuous = { gapMs: r.num(c.gapMs, `${where}.continuous.gapMs`, 0, -10000, 60000) };
        if (c.shape !== undefined && c.shape !== "equalPower") continuous.shape = this.shape(c.shape, `${where}.continuous.shape`);
        if (continuous.shape === "equalPower") delete continuous.shape;
      }
    }
    return {
      pick: r.pick(o.pick, `${where}.pick`, ["random", "shuffle", "roundRobin"] as const, "random"),
      avoidRepeat: r.int(o.avoidRepeat, `${where}.avoidRepeat`, 1, 0, PLAYLIST_LIMITS.avoidRepeat),
      continuous,
    };
  }

  change(o: JsonRecord, where: string, depth: number): ChangeHow {
    const r = this.r;
    const when = r.pick(o.when, `${where}.when`, CHANGE_WHEN, "now");
    const out = defaultChange(when);
    out.how = r.pick(o.how, `${where}.how`, ["crossfade", "cut", "transition"] as const, "crossfade");
    if (o.length !== undefined) out.length = this.timeLength(o.length, `${where}.length`, out.length);
    if (o.transition !== undefined && o.transition !== null) {
      const t = this.looseEntry(o.transition, `${where}.transition`, depth);
      if (t) out.transition = t;
    }
    // ADR 0350: shapes, the post-exit tail and the transition's own fades (absent = default, kept absent).
    if (o.shapeOut !== undefined) { const s = this.shape(o.shapeOut, `${where}.shapeOut`); if (s !== "equalPower") out.shapeOut = s; }
    if (o.shapeIn !== undefined) { const s = this.shape(o.shapeIn, `${where}.shapeIn`); if (s !== "equalPower") out.shapeIn = s; }
    if (o.tail !== undefined && !r.bool(o.tail, `${where}.tail`, true)) out.tail = false;
    if (o.transitionIn !== undefined && o.transitionIn !== null) { const f = this.fade(o.transitionIn, `${where}.transitionIn`); if (f) out.transitionIn = f; }
    if (o.transitionOut !== undefined && o.transitionOut !== null) { const f = this.fade(o.transitionOut, `${where}.transitionOut`); if (f) out.transitionOut = f; }
    if (out.how === "transition" && !out.transition) {
      r.problem(`${where}.how`, 'a transition needs a "transition" playlist; using a crossfade.');
      out.how = "crossfade";
    }
    return out;
  }

  switchBlock(o: JsonRecord, where: string, depth: number, entries: number): SwitchSettings {
    const r = this.r;
    const out = defaultSwitch();
    out.parameter = r.str(o.parameter, `${where}.parameter`, "");
    const map = r.record(o.map, `${where}.map`);
    if (map) {
      for (const [label, v] of Object.entries(map)) {
        if (v === null) out.map[label] = null;
        else if (Number.isInteger(v) && (v as number) >= 0 && (v as number) < entries) out.map[label] = v as number;
        else {
          r.problem(`${where}.map.${label}`, `must be an entry index 0..${entries - 1} or null; plays nothing.`);
          out.map[label] = null;
        }
      }
    }
    const gains = r.record(o.labelGain, `${where}.labelGain`);
    if (gains) for (const [label, v] of Object.entries(gains)) out.labelGain[label] = r.num(v, `${where}.labelGain.${label}`, 0, -24, 12);
    const onChange = r.record(o.onChange, `${where}.onChange`);
    if (onChange) out.onChange = this.change(onChange, `${where}.onChange`, depth);
    r.list(o.rules, `${where}.rules`).forEach((raw, i) => {
      const w = `${where}.rules[${i}]`;
      if (out.rules.length >= PLAYLIST_LIMITS.rules) return void r.problem(w, `at most ${PLAYLIST_LIMITS.rules} rules; dropped.`);
      if (!isRecord(raw)) return void r.problem(w, "a rule must be an object; dropped.");
      const rule: ChangeRule = { from: r.str(raw.from, `${w}.from`, "*") || "*", to: r.str(raw.to, `${w}.to`, "*") || "*", ...this.change(raw, w, depth) };
      out.rules.push(rule);
    });
    return out;
  }

  adsr(raw: unknown, where: string): Adsr {
    const r = this.r;
    const o = r.record(raw, where);
    const d = defaultAdsr();
    if (!o) return d;
    return {
      attackMs: r.num(o.attackMs, `${where}.attackMs`, d.attackMs, 0, 10000),
      decayMs: r.num(o.decayMs, `${where}.decayMs`, d.decayMs, 0, 10000),
      sustain: r.num(o.sustain, `${where}.sustain`, d.sustain, 0, 1),
      releaseMs: r.num(o.releaseMs, `${where}.releaseMs`, d.releaseMs, 0, 10000),
    };
  }

  axis(raw: unknown, where: string): BlendAxis | null {
    const r = this.r;
    if (isRecord(raw) && typeof raw.parameter === "string") return { parameter: raw.parameter };
    if (isRecord(raw) && raw.voiceTime !== undefined) return { voiceTime: r.num(raw.voiceTime, `${where}.voiceTime`, 2, 0.2, 30) };
    if (typeof raw === "string" && raw !== "") return { parameter: raw };
    r.problem(where, 'an axis must be { "parameter": name } or { "voiceTime": seconds }; dropped.');
    return null;
  }

  blend(o: JsonRecord, where: string): BlendSettings {
    const r = this.r;
    const out = defaultBlend();
    if (o.axes !== undefined) {
      const axes = r.list(o.axes, `${where}.axes`).map((a, i) => this.axis(a, `${where}.axes[${i}]`)).filter((a): a is BlendAxis => a !== null);
      if (axes.length === 0) r.problem(`${where}.axes`, "needs one or two axes; using voice time.");
      else {
        if (axes.length > 2) r.problem(`${where}.axes`, "at most two axes; the rest are dropped.");
        out.axes = axes.length === 1 ? [axes[0]] : [axes[0], axes[1]];
      }
    }
    out.fade = r.pick(o.fade, `${where}.fade`, ["crossfade", "layer"] as const, "crossfade");
    out.curve = r.pick(o.curve, `${where}.curve`, ["linear", "equalPower"] as const, "equalPower");
    if (o.follow === "hold") out.follow = "hold";
    else if (isRecord(o.follow)) out.follow = { glideMs: r.num(o.follow.glideMs, `${where}.follow.glideMs`, 120, 0, 5000) };
    else if (o.follow !== undefined) r.problem(`${where}.follow`, 'must be { "glideMs": n } or "hold"; using a 120 ms glide.');
    const env = r.record(o.envelope, `${where}.envelope`);
    if (env) {
      out.envelope = {
        mode: r.pick(env.mode, `${where}.envelope.mode`, ["off", "morph", "zone"] as const, "off"),
        low: this.adsr(env.low, `${where}.envelope.low`),
        high: this.adsr(env.high, `${where}.envelope.high`),
      };
    }
    return out;
  }

  sequence(o: JsonRecord, where: string, depth: number): SequenceSettings {
    const r = this.r;
    const out = defaultSequence();
    out.length = r.num(o.length, `${where}.length`, 4, 0, 86400);
    if (o.tempo !== undefined && o.tempo !== null) {
      const t = r.record(o.tempo, `${where}.tempo`);
      if (t) {
        const meter = parseMeter(t.meter, `${where}.tempo.meter`, r);
        out.tempo = { bpm: r.num(t.bpm, `${where}.tempo.bpm`, 120, 20, 400), meter };
      }
    }
    const trackIds = new IdScope(r);
    const clipIds = new IdScope(r);
    let clips = 0;
    r.list(o.tracks, `${where}.tracks`).forEach((raw, i) => {
      const w = `${where}.tracks[${i}]`;
      if (out.tracks.length >= PLAYLIST_LIMITS.tracks) return void r.problem(w, `at most ${PLAYLIST_LIMITS.tracks} tracks; dropped.`);
      if (!isRecord(raw)) return void r.problem(w, "a track must be an object; dropped.");
      const kind = r.pick(raw.kind, `${w}.kind`, ["audio", "playlist"] as const, "audio");
      let color: number | string = 1;
      if (raw.color !== undefined) {
        if (isSeriesColour(raw.color)) color = raw.color;
        else r.problem(`${w}.color`, "must be a series index 1..8 or #rrggbb; using 1.");
      }
      const track: Track = {
        id: trackIds.take(raw.id, w, "t"),
        name: r.str(raw.name, `${w}.name`, `Track ${out.tracks.length + 1}`),
        kind, color,
        volume: r.num(raw.volume, `${w}.volume`, 0, -96, 24),
        pan: r.num(raw.pan, `${w}.pan`, 0, -1, 1),
        output: r.strOrNull(raw.output, `${w}.output`, null) || null,
        mute: r.bool(raw.mute, `${w}.mute`, false),
        solo: r.bool(raw.solo, `${w}.solo`, false),
        enabled: r.bool(raw.enabled, `${w}.enabled`, true),
        effects: this.effects(raw.effects, `${w}.effects`, "instance"),
        automation: this.automation(raw.automation, `${w}.automation`, "sequenceTime"),
        clips: [],
      };
      r.list(raw.clips, `${w}.clips`).forEach((c, j) => {
        const cw = `${w}.clips[${j}]`;
        if (clips >= PLAYLIST_LIMITS.clips) return void r.problem(cw, `a sequence holds at most ${PLAYLIST_LIMITS.clips} clips; dropped.`);
        const clip = this.clip(c, cw, depth, kind, clipIds);
        if (clip) { track.clips.push(clip); clips++; }
      });
      out.tracks.push(track);
    });
    const loopIds = new IdScope(r);
    r.list(o.loops, `${where}.loops`).forEach((raw, i) => {
      const w = `${where}.loops[${i}]`;
      if (out.loops.length >= PLAYLIST_LIMITS.sequenceLoops) return void r.problem(w, `at most ${PLAYLIST_LIMITS.sequenceLoops} loops; dropped.`);
      if (!isRecord(raw)) return void r.problem(w, "a loop must be an object; dropped.");
      let start = r.num(raw.start, `${w}.start`, 0, 0);
      let end = r.num(raw.end, `${w}.end`, start, 0);
      if (end < start) { r.problem(w, "end was before start; swapped."); [start, end] = [end, start]; }
      const loop: SequenceLoop = { id: loopIds.take(raw.id, w, "l"), start, end, ...parseLoopBehaviour(raw, w, this.problems, "always") };
      if (raw.tail !== undefined && r.bool(raw.tail, `${w}.tail`, false)) loop.tail = true;
      out.loops.push(loop);
    });
    const markerIds = new IdScope(r);
    r.list(o.markers, `${where}.markers`).forEach((raw, i) => {
      const w = `${where}.markers[${i}]`;
      if (out.markers.length >= PLAYLIST_LIMITS.sequenceMarkers) return void r.problem(w, `at most ${PLAYLIST_LIMITS.sequenceMarkers} markers; dropped.`);
      if (!isRecord(raw)) return void r.problem(w, "a marker must be an object; dropped.");
      const marker: SequenceMarker = { id: markerIds.take(raw.id, w, "m"), name: r.str(raw.name, `${w}.name`, "Marker"), at: r.num(raw.at, `${w}.at`, 0, 0) };
      if (raw.type === "cue" || raw.type === "exit" || raw.type === "entry") marker.type = raw.type;
      else if (raw.type !== undefined && raw.type !== "note") r.problem(`${w}.type`, `"${String(raw.type)}" isn't note, cue, exit or entry; using note.`);
      readColourNote(raw, w, marker, this.problems);
      out.markers.push(marker);
    });
    return out;
  }

  clip(raw: unknown, where: string, depth: number, trackKind: Track["kind"], ids: IdScope): Clip | null {
    const r = this.r;
    if (!isRecord(raw)) { r.problem(where, "a clip must be an object; dropped."); return null; }
    const hasSample = raw.sample !== undefined, hasPlaylist = raw.playlist !== undefined, hasGenerator = raw.generator !== undefined;
    if (!hasSample && !hasPlaylist && !hasGenerator) { r.problem(where, 'a clip needs "sample", "playlist" or "generator"; dropped.'); return null; }
    if (hasGenerator && (hasSample || hasPlaylist)) r.problem(`${where}.generator`, `a clip plays one source; using "${hasSample ? "sample" : "playlist"}", the generator is dropped.`);
    let useSample = hasSample;
    if (hasSample && hasPlaylist) {
      useSample = trackKind === "audio";
      r.problem(where, `has both "sample" and "playlist"; using "${useSample ? "sample" : "playlist"}" (the track's kind).`);
    }
    let source: Pick<Clip, "sample" | "playlist" | "generator">;
    if (hasGenerator && !hasSample && !hasPlaylist) {
      // ADR 0360 §1: a generator source (it belongs on an audio track; lint says so elsewhere).
      const generator = this.generator(raw.generator, `${where}.generator`);
      if (generator === null) return null;
      source = { generator };
    } else if (useSample) {
      if (typeof raw.sample !== "string" || raw.sample === "") { r.problem(`${where}.sample`, "must be a sample path; dropped."); return null; }
      source = { sample: raw.sample };
    } else if (typeof raw.playlist === "string" && raw.playlist !== "") source = { playlist: raw.playlist };
    else if (isRecord(raw.playlist)) {
      const body = this.embedded(raw.playlist, `${where}.playlist`, depth);
      if (!body) return null;
      source = { playlist: body };
    } else { r.problem(`${where}.playlist`, "must be a playlist path or an embedded playlist; dropped."); return null; }
    const loops: Clip["loops"] = {};
    const overrides = r.record(raw.loops, `${where}.loops`);
    if (overrides) {
      for (const [id, v] of Object.entries(overrides)) {
        const o = parseLoopOverride(v, `${where}.loops.${id}`, this.problems);
        if (o) loops[id] = o;
      }
    }
    const hidden = [...new Set(r.list(raw.hiddenMarkers, `${where}.hiddenMarkers`).filter((m): m is string => {
      if (typeof m === "string" && m !== "") return true;
      r.problem(`${where}.hiddenMarkers`, "must list marker ids; dropped a value.");
      return false;
    }))];
    return {
      id: ids.take(raw.id, where, "c"),
      ...source,
      at: r.num(raw.at, `${where}.at`, 0, 0),
      length: r.num(raw.length, `${where}.length`, 1, 0),
      offset: r.num(raw.offset, `${where}.offset`, 0, 0),
      gain: r.num(raw.gain, `${where}.gain`, 0, -96, 24),
      pitch: r.num(raw.pitch, `${where}.pitch`, 0, -48, 48),
      pan: r.num(raw.pan, `${where}.pan`, 0, -1, 1),
      reverse: r.bool(raw.reverse, `${where}.reverse`, false),
      sync: r.bool(raw.sync, `${where}.sync`, false),
      enabled: r.bool(raw.enabled, `${where}.enabled`, true),
      loops,
      hiddenMarkers: hidden,
      effects: this.clipEffects(raw.effects, `${where}.effects`),
      automation: this.automation(raw.automation, `${where}.automation`, "clipTime"),
    };
  }
}

/**
 * A playlist body (an embedded playlist, or an asset without its `format` check) from JSON, leniently. `where` prefixes
 * problem lines.
 */
export function parsePlaylistBody(raw: unknown, where: string, problems: string[]): PlaylistBody {
  const reader = new PlaylistReader(problems);
  if (!isRecord(raw)) {
    reader.r.problem(where || "playlist", "a playlist must be an object; using an empty Queue.");
    return emptyPlaylistBody("queue");
  }
  return reader.body(raw, where, 0);
}

/**
 * A `*.playlist.json` value, leniently: never throws; a wrong or missing `format` is a problem but the rest is still
 * read. Problem lines start with `path` when given.
 */
export function parsePlaylist(raw: unknown, path?: string): PlaylistParse {
  const problems: string[] = [];
  const header = isRecord(raw) ? formatProblem(raw, PLAYLIST_FORMAT, "format") : null;
  if (header) problems.push(header);
  let body: PlaylistBody;
  if (!isRecord(raw)) {
    problems.push("a playlist must be a JSON object; using an empty Queue.");
    body = emptyPlaylistBody("queue");
  } else body = new PlaylistReader(problems).body(raw, "", 0);
  return { playlist: { format: PLAYLIST_FORMAT, ...body }, problems: path ? problems.map((p) => `${path}: ${p}`) : problems };
}
