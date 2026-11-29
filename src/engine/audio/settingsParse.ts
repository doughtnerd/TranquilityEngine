/**
 * The `audio` settings section, read leniently (ADR 0097, 0306, 0469; split out of `settings.ts` by ADR 0536): bad
 * entries are dropped or clamped, and each is reported in `problems`. The shapes, limits and defaults are
 * `settingsModel.ts`'s; the ducking list's checks are `duckingParse.ts`'s; numbers, enums and objects go through the
 * engine's lenient reader (`core/lenientRead.ts`).
 *
 * Pure; no plugin, no DOM.
 */
import { parseParameters } from "./parameters";
import { isRecord, LenientReader } from "../core/lenientRead";
import { deepEqual } from "../core/deepEqual";
import { audioCurve, clampQuietly as num } from "./lenientRead";
import { BUS_RULES, MAX_BUSES, busRuleFindings, coreRuns, findingText, type CoreEffectType } from "./busCapability";
import type { PluginEffectType } from "./effects/types";
import { effectSpec, isPluginEffectType, parseEffect as parseCatalogueEffect } from "./effects/catalogue";
import { parseOcclusionCurves } from "./occlusionCurves";
import { parseOccluderMaterials, resolveDefaultMaterial } from "./occlusionMaterials";
import { defaultBackend } from "./backendDefault";
import { parseDucking } from "./duckingParse";
import {
  AUDIO_NUMBERS, BED_PRIORITY_LIMITS, BUS_BEDS, DEFAULT_AMBISONIC_MAX_CLIPS, DEFAULT_BED_MAX_BEDS, DEFAULT_DOPPLER_MAX_SPEED,
  DEFAULT_LIMITER_LOOKAHEAD_MS, DEFAULT_LOUDNESS_TARGETS, DEFAULT_MUSIC_RINGS, DEFAULT_OCCLUSION_BUDGET_MS, DEFAULT_OCCLUSION_SMOOTHING_MS,
  DEFAULT_SPEED_OF_SOUND, DEFAULT_TARGET_TOLERANCE, DEFAULT_TARGET_TRUE_PEAK, DEFAULT_VOICES, DEFAULT_ZONES, EFFECT_TYPES,
  LOUDNESS_TARGET_LIMITS, MAX_LOUDNESS_BUSES, MAX_LOUDNESS_TARGETS, MAX_SEND_LEVEL, MAX_TARGET_NAME, defaultAudioSettings,
  type AudioNumberPath, type AudioSettings, type BusEffect, type BusSend, type BusSettings, type EffectType, type LoudnessTarget,
} from "./settingsModel";

/** The `[min, max]` of a number key (`AUDIO_NUMBERS`). */
const range = (path: AudioNumberPath): readonly [number, number] => AUDIO_NUMBERS[path].range;

function parseEffect(raw: unknown, where: string, problems: string[]): BusEffect | null {
  if (!isRecord(raw) || typeof raw.type !== "string" || !(EFFECT_TYPES as readonly string[]).includes(raw.type)) {
    problems.push(`${where}: effect type must be one of ${EFFECT_TYPES.join(", ")}.`);
    return null;
  }
  switch (raw.type as EffectType) {
    case "lowpass": return { type: "lowpass", frequency: num(raw.frequency, 20000, 10, 24000), q: num(raw.q, 1, 0.0001, 30) };
    case "highpass": return { type: "highpass", frequency: num(raw.frequency, 20, 10, 24000), q: num(raw.q, 1, 0.0001, 30) };
    case "compressor":
      return {
        type: "compressor", threshold: num(raw.threshold, -24, -100, 0), knee: num(raw.knee, 30, 0, 40),
        ratio: num(raw.ratio, 12, 1, 20), attack: num(raw.attack, 0.003, 0, 1), release: num(raw.release, 0.25, 0, 1),
      };
    case "reverb": return { type: "reverb", send: num(raw.send, 0.2, 0, 1) };
    case "fx": {
      // ADR 0352: a registered plugin effect whose plugin is on runs in the core's bus chain too.
      const plugin = isPluginEffectType(raw.fx) && effectSpec(raw.fx).plugin?.state === "on";
      if (typeof raw.fx !== "string" || (!coreRuns(raw.fx) && !plugin)) {
        problems.push(`${where}: fx must be a catalogue effect the audio core runs.`);
        return null;
      }
      const e = parseCatalogueEffect({ id: "fx", type: raw.fx, on: true, params: raw.params ?? {}, ...(raw.key !== undefined ? { key: raw.key } : {}) }, "bus", where, problems);
      if (!e) return null;
      return { type: "fx", fx: raw.fx as CoreEffectType | PluginEffectType, params: e.params, ...(e.key ? { key: e.key } : {}) };
    }
  }
}

/** ADR 0344: a bus's `sends`, read leniently: each `to` another bus of `buses`, once, at a linear `level` (default 1). */
function parseSends(raw: unknown, bus: BusSettings, buses: readonly BusSettings[], where: string, problems: string[]): BusSend[] {
  if (!Array.isArray(raw)) return void problems.push(`${where}: must be a list; ignored.`), [];
  const out: BusSend[] = [];
  raw.forEach((s, i) => {
    if (!isRecord(s) || typeof s.to !== "string" || s.to === bus.name || !buses.some((b) => b.name === s.to)) return void problems.push(`${where}[${i}]: to must name another bus; dropped.`);
    if (out.some((o) => o.to === s.to)) return void problems.push(`${where}[${i}]: a second send to "${s.to}"; dropped.`);
    if (s.level !== undefined && !(typeof s.level === "number" && Number.isFinite(s.level))) problems.push(`${where}[${i}].level: must be a number 0..${MAX_SEND_LEVEL}; using 1.`);
    out.push({ to: s.to, level: num(s.level, 1, 0, MAX_SEND_LEVEL) });
  });
  return out;
}

/** A kept bus with the entry of `audio.buses` it was read from (the first valid entry per name) and that entry's index. */
interface BusSource {
  readonly bus: BusSettings;
  readonly raw: Record<string, unknown>;
  readonly index: number;
}

/**
 * The `audio` section, read leniently: bad entries are dropped or clamped, and each is reported in `problems`.
 * `warnings` are notes on a valid section that the editor saves (G9b): which bus rule breach is a problem and which a
 * warning, and its text, is `busCapability.ts`'s (ADR 0175; a fifth effect or second compressor is kept as authored, R10).
 */
export function parseAudioSettings(input: unknown, options: AudioParseOptions = {}): { settings: AudioSettings; problems: string[]; warnings: string[] } {
  const problems: string[] = [];
  const warnings: string[] = [];
  if (input === undefined) return { settings: defaultAudioSettings(), problems, warnings };
  if (!isRecord(input)) return { settings: defaultAudioSettings(), problems: ["audio must be an object."], warnings };
  const settings = defaultAudioSettings();
  /** Every bus read from `audio.buses`, in order; the per-bus keys parsed later read their entries from here. */
  const sources: BusSource[] = [];

  if (input.buses !== undefined) {
    const buses: BusSettings[] = [];
    if (!Array.isArray(input.buses)) problems.push("audio.buses must be a list.");
    else {
      input.buses.forEach((raw, i) => {
        const where = `audio.buses[${i}]`;
        if (!isRecord(raw) || typeof raw.name !== "string" || raw.name.trim() === "") return void problems.push(`${where}: name must be a non-empty string.`);
        if (buses.some((b) => b.name === raw.name)) return void problems.push(`${where}: another bus is already named "${raw.name}".`);
        const effects: BusEffect[] = [];
        if (Array.isArray(raw.effects)) raw.effects.forEach((e, j) => { const fx = parseEffect(e, `${where}.effects[${j}]`, problems); if (fx) effects.push(fx); });
        const bus: BusSettings = {
          name: raw.name,
          ...(typeof raw.parent === "string" ? { parent: raw.parent } : {}),
          volume: num(raw.volume, 1, 0, 2),
          mute: raw.mute === true,
          effects,
        };
        sources.push({ bus, raw, index: i });
        buses.push(bus);
      });
    }
    if (buses.length > 0) {
      // The root is the first bus; others without a valid parent hang off it. Cycles are cut the same way.
      const root = buses[0];
      delete root.parent;
      for (const b of buses.slice(1)) {
        if (b.parent === undefined || !buses.some((o) => o.name === b.parent) || b.parent === b.name) {
          if (b.parent !== undefined) problems.push(`audio.buses: "${b.name}" names the unknown parent "${b.parent}"; using "${root.name}".`);
          b.parent = root.name;
        }
      }
      for (const b of buses.slice(1)) {
        const seen = new Set([b.name]);
        for (let p = buses.find((o) => o.name === b.parent); p; p = buses.find((o) => o.name === p!.parent)) {
          if (seen.has(p.name)) { problems.push(`audio.buses: "${b.name}" is in a parent loop; using "${root.name}".`); b.parent = root.name; break; }
          seen.add(p.name);
        }
      }
      settings.buses = buses.slice(0, MAX_BUSES);
      // A kept bus whose parent was cut off by the cap hangs off the root too (the mixer needs every parent in the list).
      for (const b of settings.buses.slice(1)) {
        if (settings.buses.some((o) => o.name === b.parent)) continue;
        problems.push(`audio.buses: "${b.name}" names the parent "${b.parent}", which is past the ${MAX_BUSES}-bus limit; using "${root.name}".`);
        b.parent = root.name;
      }
      // ADR 0344: sends name buses of the list, so they are read once every bus is known.
      for (const { bus, raw, index } of sources) {
        if (raw.sends === undefined || !settings.buses.includes(bus)) continue;
        const sends = parseSends(raw.sends, bus, settings.buses, `audio.buses[${index}].sends`, problems);
        if (sends.length > 0) bus.sends = sends;
      }
    }
    // ADR 0175: the bus capability rules (bus count, the insert cap, effects and compressors per bus) decide severity and message.
    for (const f of busRuleFindings(buses)) {
      const text = findingText(f.rule, f.bus < 0 ? "audio.buses" : `audio.buses[${sources[f.bus]!.index}]`);
      (BUS_RULES[f.rule].parse === "problem" ? problems : warnings).push(text);
      // A problem drops the rest (ADR 0345: a bus keeps its first `insertsPerBus` effects).
      if (f.rule === "insertsPerBus") buses[f.bus]!.effects.length = BUS_RULES.insertsPerBus.limit;
    }
  }
  const known = (name: unknown): name is string => typeof name === "string" && settings.buses.some((b) => b.name === name);

  if (Array.isArray(input.snapshots)) {
    for (const [i, raw] of input.snapshots.entries()) {
      if (!isRecord(raw) || typeof raw.name !== "string" || raw.name === "") { problems.push(`audio.snapshots[${i}]: name must be a non-empty string.`); continue; }
      const volumes: Record<string, number> = {}, lowpass: Record<string, number> = {};
      for (const [bus, v] of Object.entries(isRecord(raw.volumes) ? raw.volumes : {})) {
        if (known(bus)) volumes[bus] = num(v, 1, 0, 2); else problems.push(`audio.snapshots[${i}]: unknown bus "${bus}".`);
      }
      for (const [bus, v] of Object.entries(isRecord(raw.lowpass) ? raw.lowpass : {})) {
        if (known(bus)) lowpass[bus] = num(v, 24000, 10, 24000); else problems.push(`audio.snapshots[${i}]: unknown bus "${bus}".`);
      }
      settings.snapshots.push({ name: raw.name, volumes, lowpass });
    }
  }
  if (Array.isArray(input.ducking)) settings.ducking = parseDucking(input.ducking, settings.buses, problems);
  // The per-bus keys below apply to the buses kept under the cap.
  const kept = sources.filter((s) => settings.buses.includes(s.bus));
  parseCoreKeys(input, kept, settings, problems);
  parseSpatialKeys(input, settings, problems, options);
  parseEventKeys(input, settings, problems);
  parseMusicKeys(input, settings, problems);
  parseMeteringKeys(input, kept, settings, problems);
  // ADR 0344: the mix as `audio.json` holds it; the mixer parses it (`project/format.ts`), so it is kept as written here.
  if (input.mix !== undefined) {
    if (isRecord(input.mix)) settings.mix = structuredClone(input.mix);
    else problems.push("audio.mix: must be an object (audio.json's mix); ignored.");
  }
  return { settings, problems, warnings };
}

/** What the parse can't know from the `audio` section alone. */
export interface AudioParseOptions {
  /** The project's physics layer names. When given, `audio.occlusion.layers` entries not in it are dropped with a problem; when absent they are kept as authored. */
  physicsLayers?: readonly string[];
}

/**
 * A whole number `min`..`max`, read by the one number rule (`LenientReader`, ADR 0469): clamped, then a fraction rounded,
 * each with a problem. `undefined` gives `undefined` with no problem; a non-number, NaN or Infinity gives `undefined`
 * plus `must be a whole number from <min> to <max>.`.
 */
const wholeNumber = (raw: unknown, key: string, min: number, max: number, problems: string[]): number | undefined =>
  new LenientReader(problems).optNum(raw, key, min, max, { whole: true, ranged: true, ifBad: null });

/** `audio.limiterLookaheadMs`: a number clamped to 0..5 (a problem when clamped); absent is 1.5; anything else is 1.5 plus a problem. */
const lookaheadMs = (raw: unknown, problems: string[]): number =>
  new LenientReader(problems).num(raw, "audio.limiterLookaheadMs", DEFAULT_LIMITER_LOOKAHEAD_MS, ...range("limiterLookaheadMs"), { ranged: true, unit: "milliseconds" });

/** An enum (`LenientReader.pick`): `undefined` gives `fallback`; any other value outside `options` gives `fallback` plus a problem. */
const pick = <T extends string>(raw: unknown, key: string, options: readonly T[], fallback: T, problems: string[]): T =>
  new LenientReader(problems).pick(raw, key, options, fallback);

/**
 * §2, K13: parse every key the core adds, leniently, into `settings` (which already holds the parsed buses,
 * snapshots and ducking, and the defaults), appending to `problems`. Runs after the buses are parsed, so
 * `settings.buses` is the final list and `buses` the kept buses with their entries. Keys the playing backend doesn't
 * use yet stay inert.
 */
function parseCoreKeys(input: Record<string, unknown>, buses: readonly BusSource[], settings: AudioSettings, problems: string[]): void {
  if (input.voices !== undefined) {
    if (!isRecord(input.voices)) problems.push("audio.voices must be an object.");
    else {
      const v = input.voices;
      const mixed = wholeNumber(v.mixed, "audio.voices.mixed", ...range("voices.mixed"), problems) ?? DEFAULT_VOICES.mixed;
      const logical = wholeNumber(v.logical, "audio.voices.logical", Math.max(mixed, range("voices.logical")[0]), range("voices.logical")[1], problems) ?? DEFAULT_VOICES.logical;
      const hrtf = wholeNumber(v.hrtf, "audio.voices.hrtf", ...range("voices.hrtf"), problems) ?? DEFAULT_VOICES.hrtf;
      // ADR 0345: the instance submix pool (`audio.json` `settings.submixes`, which `engineSectionOf` in `project/runtimeView.ts` carries here).
      const submixes = v.submixes === undefined ? null : wholeNumber(v.submixes, "audio.voices.submixes", 0, 256, problems);
      settings.voices = submixes == null ? { mixed, logical, hrtf } : { mixed, logical, hrtf, submixes };
    }
  }
  settings.background = pick(input.background, "audio.background", ["mute", "pause", "play"] as const, "mute", problems);
  const clipMemoryMB = wholeNumber(input.clipMemoryMB, "audio.clipMemoryMB", ...range("clipMemoryMB"), problems);
  if (clipMemoryMB !== undefined) settings.clipMemoryMB = clipMemoryMB;
  settings.clipFormat = pick(input.clipFormat, "audio.clipFormat", ["i16", "f32"] as const, "i16", problems);
  if (input.codecs !== undefined) {
    if (!isRecord(input.codecs)) problems.push("audio.codecs must be an object.");
    else {
      const aac = input.codecs.aac;
      if (aac !== undefined && typeof aac !== "boolean") problems.push("audio.codecs.aac: must be true or false; using false.");
      settings.codecs = { aac: aac === true };
    }
  }
  settings.spatial = pick(input.spatial, "audio.spatial", ["hrtf", "equalPower"] as const, "hrtf", problems);
  settings.limiterLookaheadMs = lookaheadMs(input.limiterLookaheadMs, problems);
  if (input.backend !== undefined) {
    if (input.backend === "babylon" || input.backend === "core") settings.backend = input.backend;
    else if (input.backend === "howler") {
      settings.backend = "babylon";
      problems.push(`audio.backend "howler" was replaced by "babylon" (ADR 0157); using "babylon".`);
    }
    else if (input.backend === "fmod") problems.push(`audio.backend "fmod" was removed (ADR 0157); using "${defaultBackend()}".`);
    else problems.push(`audio.backend must be "babylon" or "core".`);
  }
  // `settings.voices` is parsed above, so `voices.logical` is the bound.
  for (const { bus, raw, index: i } of buses) {
    if (raw.maxVoices !== undefined && raw.maxVoices !== null) {
      const maxVoices = wholeNumber(raw.maxVoices, `audio.buses[${i}].maxVoices`, 1, settings.voices.logical, problems);
      if (maxVoices !== undefined) bus.maxVoices = maxVoices;
    }
    // ADR 0162 §2.1: stored only when authored and valid; `busBed` and `busBedPriority` apply the defaults.
    if (raw.bed !== undefined && raw.bed !== null) {
      const fallback = bus === settings.buses[0] ? "own" : "parent";
      const bed = pick(raw.bed, `audio.buses[${i}].bed`, BUS_BEDS, fallback, problems);
      if (raw.bed === bed) bus.bed = bed;
    }
    if (raw.bedPriority !== undefined && raw.bedPriority !== null) {
      const [lo, hi] = BED_PRIORITY_LIMITS;
      const bedPriority = wholeNumber(raw.bedPriority, `audio.buses[${i}].bedPriority`, lo, hi, problems);
      if (bedPriority !== undefined) bus.bedPriority = bedPriority;
    }
  }
}

/** A number `min`..`max` (`LenientReader.num`): clamped with a problem; absent is `fallback`; a non-number or NaN is `fallback` plus a problem. */
const rangedNumber = (raw: unknown, key: string, min: number, max: number, fallback: number, problems: string[]): number =>
  new LenientReader(problems).num(raw, key, fallback, min, max, { ranged: true });

/** A section object (`audio.zones`…): `undefined` gives `undefined`, a non-object gives `undefined` plus a problem. */
function section(raw: unknown, key: string, problems: string[]): Record<string, unknown> | undefined {
  if (raw === undefined) return undefined;
  if (isRecord(raw)) return raw;
  problems.push(`${key} must be an object.`);
  return undefined;
}

/**
 * ADR 0162 §2.1: `bed`, `ambisonic`, `occlusion`, `zones`, `doppler`, `speedOfSound`, parsed leniently into `settings`
 * (the bus `bed` and `bedPriority` are parsed with the buses in `parseCoreKeys`). Every key is inert until the feature
 * that uses it lands.
 */
function parseSpatialKeys(input: Record<string, unknown>, settings: AudioSettings, problems: string[], options: AudioParseOptions): void {
  const bed = section(input.bed, "audio.bed", problems);
  if (bed) settings.bed.maxBeds = wholeNumber(bed.maxBeds, "audio.bed.maxBeds", ...range("bed.maxBeds"), problems) ?? DEFAULT_BED_MAX_BEDS;
  // ADR 0347: the distance past which voices go to their bus's bed (`audio.json` `settings.bedBeyond`); absent is none.
  if (bed && bed.beyond !== undefined && bed.beyond !== null) {
    if (typeof bed.beyond === "number" && Number.isFinite(bed.beyond) && bed.beyond > 0) settings.bed.beyond = bed.beyond;
    else problems.push("audio.bed.beyond: must be a distance above 0; beds go by HRTF rank only.");
  }
  const ambisonic = section(input.ambisonic, "audio.ambisonic", problems);
  if (ambisonic) settings.ambisonic.maxClips = wholeNumber(ambisonic.maxClips, "audio.ambisonic.maxClips", ...range("ambisonic.maxClips"), problems) ?? DEFAULT_AMBISONIC_MAX_CLIPS;

  const occ = section(input.occlusion, "audio.occlusion", problems);
  if (occ) {
    const o = settings.occlusion;
    o.layers = occlusionLayers(occ.layers, options.physicsLayers, problems);
    o.budgetMs = rangedNumber(occ.budgetMs, "audio.occlusion.budgetMs", ...range("occlusion.budgetMs"), DEFAULT_OCCLUSION_BUDGET_MS, problems);
    o.smoothingMs = rangedNumber(occ.smoothingMs, "audio.occlusion.smoothingMs", ...range("occlusion.smoothingMs"), DEFAULT_OCCLUSION_SMOOTHING_MS, problems);
    if (occ.materials !== undefined) o.materials = parseOccluderMaterials(occ.materials, "audio.occlusion.materials", problems);
    o.defaultMaterial = resolveDefaultMaterial(occ.defaultMaterial, o.materials, "audio.occlusion.defaultMaterial", problems);
    const curves = parseOcclusionCurves(occ.curves, "audio.occlusion.curves", problems);
    if (curves) o.curves = curves;
  }

  const zones = section(input.zones, "audio.zones", problems);
  if (zones) {
    settings.zones = {
      maxActive: wholeNumber(zones.maxActive, "audio.zones.maxActive", ...range("zones.maxActive"), problems) ?? DEFAULT_ZONES.maxActive,
      standby: wholeNumber(zones.standby, "audio.zones.standby", ...range("zones.standby"), problems) ?? DEFAULT_ZONES.standby,
      maxIrSeconds: rangedNumber(zones.maxIrSeconds, "audio.zones.maxIrSeconds", ...range("zones.maxIrSeconds"), DEFAULT_ZONES.maxIrSeconds, problems),
    };
  }

  const doppler = section(input.doppler, "audio.doppler", problems);
  if (doppler && doppler.maxSpeed !== undefined) {
    const v = doppler.maxSpeed;
    const [above] = range("doppler.maxSpeed");
    if (typeof v === "number" && Number.isFinite(v) && v > above) settings.doppler.maxSpeed = v;
    else problems.push(`audio.doppler.maxSpeed: must be a number above ${above}; using ${DEFAULT_DOPPLER_MAX_SPEED}.`);
  }
  // ADR 0347: the runtime view's global Doppler amount (`audio.json` `settings.dopplerAmount`), 0..2; absent is 1.
  if (doppler && doppler.amount !== undefined) {
    const amount = rangedNumber(doppler.amount, "audio.doppler.amount", 0, 2, 1, problems);
    if (amount !== 1) settings.doppler.amount = amount;
  }
  settings.speedOfSound = rangedNumber(input.speedOfSound, "audio.speedOfSound", ...range("speedOfSound"), DEFAULT_SPEED_OF_SOUND, problems);
}

/** `audio.occlusion.layers`: null or absent is null (every layer); a list keeps its distinct strings (a problem for each other entry, and for each name outside `known` when given); an empty list is occlusion off; anything else is null plus a problem. */
function occlusionLayers(raw: unknown, known: readonly string[] | undefined, problems: string[]): string[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    problems.push("audio.occlusion.layers: must be a list of layer names or null; using null (every layer).");
    return null;
  }
  const out: string[] = [];
  raw.forEach((name, i) => {
    if (typeof name !== "string" || name === "") return void problems.push(`audio.occlusion.layers[${i}]: must be a layer name; dropped.`);
    if (known && !known.includes(name)) return void problems.push(`audio.occlusion.layers[${i}]: unknown layer "${name}"; dropped.`);
    if (!out.includes(name)) out.push(name);
  });
  return out;
}

/**
 * ADR 0166 §2.1 (Q0): `music.rings` (a whole number clamped to 0..16, a problem when clamped or not a number) and
 * `rhythmMode` (a boolean; anything else is false plus a problem). The rings size the core's ring pool (W1); rhythm mode
 * sets the context's `latencyHint` (Rh1).
 */
function parseMusicKeys(input: Record<string, unknown>, settings: AudioSettings, problems: string[]): void {
  const music = section(input.music, "audio.music", problems);
  if (music) settings.music.rings = wholeNumber(music.rings, "audio.music.rings", ...range("music.rings"), problems) ?? DEFAULT_MUSIC_RINGS;
  if (input.rhythmMode !== undefined) {
    if (typeof input.rhythmMode === "boolean") settings.rhythmMode = input.rhythmMode;
    else problems.push("audio.rhythmMode: must be true or false; using false.");
  }
}

/**
 * ADR 0171 §2.1 (Ld5): `buses[].meter`, `loudnessTargets` and `loudnessResetOnPlay`. Defaults are never written back:
 * `meter` is absent when off, `loudnessTargets` when it equals `DEFAULT_LOUDNESS_TARGETS`, `loudnessResetOnPlay` when true.
 */
function parseMeteringKeys(input: Record<string, unknown>, buses: readonly BusSource[], settings: AudioSettings, problems: string[]): void {
  let metered = 0;
  for (const { bus, raw, index } of buses) {
    if (raw.meter === undefined || raw.meter === null) continue;
    const where = `audio.buses[${index}].meter`;
    if (raw.meter !== "loudness") problems.push(`${where}: must be "loudness" or absent; dropped.`);
    else if (bus === settings.buses[0]) problems.push(`${where}: ${bus.name} is always metered; dropped.`);
    else if (metered >= MAX_LOUDNESS_BUSES) problems.push(`${where}: at most ${MAX_LOUDNESS_BUSES} buses can be metered; dropped.`);
    else { bus.meter = "loudness"; metered++; }
  }
  if (input.loudnessTargets !== undefined) {
    if (!Array.isArray(input.loudnessTargets)) problems.push("audio.loudnessTargets must be a list; using the defaults.");
    else {
      const list: LoudnessTarget[] = [];
      for (const [i, raw] of input.loudnessTargets.entries()) {
        if (list.length >= MAX_LOUDNESS_TARGETS) { problems.push(`audio.loudnessTargets: at most ${MAX_LOUDNESS_TARGETS} targets; the rest are ignored.`); break; }
        const t = parseTarget(raw, `audio.loudnessTargets[${i}]`, list, problems);
        if (t) list.push(t);
      }
      if (list.length > 0 && !deepEqual(list, DEFAULT_LOUDNESS_TARGETS)) settings.loudnessTargets = list;
    }
  }
  if (input.loudnessResetOnPlay !== undefined) {
    if (typeof input.loudnessResetOnPlay !== "boolean") problems.push("audio.loudnessResetOnPlay: must be true or false; using true.");
    else if (!input.loudnessResetOnPlay) settings.loudnessResetOnPlay = false;
  }
}

/** One `loudnessTargets` entry, or null (with a problem) for a bad one: not an object, a bad or taken name, or a number missing or out of range. */
function parseTarget(raw: unknown, where: string, taken: readonly LoudnessTarget[], problems: string[]): LoudnessTarget | null {
  if (!isRecord(raw)) { problems.push(`${where}: must be an object; dropped.`); return null; }
  const name = raw.name;
  if (typeof name !== "string" || name.trim() === "" || name.length > MAX_TARGET_NAME) {
    problems.push(`${where}: name must be 1 to ${MAX_TARGET_NAME} characters; dropped.`);
    return null;
  }
  if (taken.some((t) => t.name === name)) { problems.push(`${where}: another target is already named "${name}"; dropped.`); return null; }
  const field = (key: keyof typeof LOUDNESS_TARGET_LIMITS, unit: string, fallback: number | undefined): number | null => {
    const [min, max] = LOUDNESS_TARGET_LIMITS[key], v = raw[key];
    if (v === undefined && fallback !== undefined) return fallback;
    if (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max) return v;
    problems.push(`${where}.${key}: must be a number of ${unit} from ${min} to ${max}; the target is dropped.`);
    return null;
  };
  const integrated = field("integrated", "LUFS", undefined);
  const tolerance = field("tolerance", "LU", DEFAULT_TARGET_TOLERANCE);
  const truePeak = field("truePeak", "dBTP", DEFAULT_TARGET_TRUE_PEAK);
  return integrated === null || tolerance === null || truePeak === null ? null : { name, integrated, tolerance, truePeak };
}

/** ADR 0158: `parameters`, `automation` and `seed`. Runs after the buses are parsed, so automation can check bus names. */
function parseEventKeys(input: Record<string, unknown>, settings: AudioSettings, problems: string[]): void {
  settings.parameters = parseParameters(input.parameters, "audio.parameters", problems);
  if (input.automation !== undefined) {
    if (!Array.isArray(input.automation)) problems.push("audio.automation must be a list.");
    else input.automation.forEach((raw, i) => {
      const where = `audio.automation[${i}]`;
      if (!isRecord(raw)) return void problems.push(`${where}: must be an object; dropped.`);
      if (typeof raw.bus !== "string" || !settings.buses.some((b) => b.name === raw.bus)) return void problems.push(`${where}: bus must name a bus; dropped.`);
      if (typeof raw.parameter !== "string" || !settings.parameters.some((p) => p.name === raw.parameter)) return void problems.push(`${where}: parameter must name a global parameter; dropped.`);
      if (raw.target !== "volume" && raw.target !== "lowpass" && raw.target !== "fx" && raw.target !== "send") return void problems.push(`${where}: target must be "volume", "lowpass", "fx" or "send"; dropped.`);
      // ADR 0344 (ABI 4.8): an effect parameter by its effect's index and the catalogue parameter's index, or a send.
      const index = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 256;
      const bus = settings.buses.find((b) => b.name === raw.bus)!;
      if (raw.target === "fx" && (!index(raw.effect) || !index(raw.param) || (raw.effect as number) >= bus.effects.length)) return void problems.push(`${where}: an fx automation needs effect (one of the bus's effects, by index) and param (an index); dropped.`);
      if (raw.target === "send" && (typeof raw.to !== "string" || !settings.buses.some((b) => b.name === raw.to))) return void problems.push(`${where}: a send automation's to must name a bus; dropped.`);
      const curve = audioCurve(new LenientReader(problems), raw.curve, `${where}.curve`, { minKeys: 1 });
      if (!curve) return void problems.push(`${where}: the curve has no keys; dropped.`);
      const extra = raw.target === "fx" ? { effect: raw.effect as number, param: raw.param as number, ...(raw.log === true ? { log: true } : {}) } : raw.target === "send" ? { to: raw.to as string } : {};
      settings.automation.push({ bus: raw.bus, parameter: raw.parameter, target: raw.target, ...extra, curve });
    });
  }
  const seed = wholeNumber(input.seed, "audio.seed", 0, 0xffffffff, problems);
  if (seed !== undefined) settings.seed = seed;
}
