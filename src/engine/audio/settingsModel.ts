/**
 * The runtime's audio settings model (ADR 0097; split out of `settings.ts` by ADR 0536): the shapes of `AudioSettings`,
 * their limits and defaults, declared once, and the two accessors that apply a bus's defaults. `settings.ts` re-exports
 * every public name here; the lenient parse (`settingsParse.ts`) fills these shapes.
 *
 * Pure; no plugin, no DOM.
 */
import type { Curve } from "../core/curve";
import type { CurveBy } from "./curveBy";
import type { ParameterDef } from "./parameters";
import { MAX_BUSES, MAX_CORE_BUS_EFFECTS, type CoreEffectType } from "./busCapability";
import type { PluginEffectType } from "./effects/types";
import type { OcclusionCurves } from "./occlusionCurves";
import { DEFAULT_MATERIAL_NAME, builtinMaterials, type OccluderMaterial } from "./occlusionMaterials";
import { defaultBackend } from "./backendDefault";

export type BusEffect =
  | { type: "lowpass"; frequency: number; q: number }
  | { type: "highpass"; frequency: number; q: number }
  | { type: "compressor"; threshold: number; knee: number; ratio: number; attack: number; release: number }
  /** Sends the bus's output to the shared reverb return, `send` (0..1) of its level. */
  | { type: "reverb"; send: number }
  /**
   * ADR 0345 (ABI 4.6): any other catalogue effect the audio core's bus chain runs (`fx`), its parameters by the
   * catalogue's names and units (`effects/catalogue.ts`; missing ones take the default); `key` names a sidechain
   * compressor's key bus. The Web Audio fallback runs none of them. ADR 0352: `fx` may also name a registered plugin
   * effect type whose plugin is on (the core runs it through its plugin host; elsewhere it passes through).
   */
  | {
      type: "fx"; fx: CoreEffectType | PluginEffectType; params: Record<string, number>; key?: string;
      /**
       * ADR 0344 (ABI 4.8): parameters the running mixer holds at their value against automation while a snapshot
       * override is in force (the mixer's live effects only; never in a project's view).
       */
      held?: string[];
    };

export const EFFECT_TYPES = ["lowpass", "highpass", "compressor", "reverb", "fx"] as const;
export type EffectType = (typeof EFFECT_TYPES)[number];

export interface BusSettings {
  /** Unique. The first bus is the root (Master). */
  name: string;
  /** The bus this one feeds; omitted only on the root. */
  parent?: string;
  /** Linear gain, 0..2 (1 = unity). */
  volume: number;
  mute: boolean;
  effects: BusEffect[];
  /**
   * ADR 0344 (ABI 4.7): post-fader sends into other buses of the list (a return is a bus fed only by sends), each `to` a
   * bus name and `level` a linear gain 0..`MAX_SEND_LEVEL`. Absent (never written when empty): none. The audio core runs
   * the first `MAX_BUS_SENDS` (`busCapability.ts`' `sendsPerBus`); the Web Audio fallback runs none.
   */
  sends?: BusSend[];
  /** §2: at most this many sounds play on the bus at once (integer 1..`voices.logical`); absent is unlimited. Inert until the core (M1a). */
  maxVoices?: number;
  /** ADR 0162 §2.1: how the bus gets an ambisonic bed. Absent (never written when default): the root `own`, others `parent`; read it with `busBed`. Inert until beds (A4). */
  bed?: BusBed;
  /** ADR 0162 §2.1: 0..255, higher wins a bed slot. Absent: the root 255, others 128; read it with `busBedPriority`. Inert until beds (A4). */
  bedPriority?: number;
  /**
   * ADR 0171 §2.1 (types from K0; parse Ld5): `"loudness"` meters the bus (at most `MAX_LOUDNESS_BUSES` non-root buses;
   * the root is always metered). Absent (never written when off): not metered.
   */
  meter?: BusMeter;
}

/** ADR 0344: one post-fader send of a bus (`BusSettings.sends`): into bus `to`, at linear `level`. */
export interface BusSend {
  to: string;
  level: number;
}

/** ADR 0344: a send's highest linear level (+12 dB, the audio core's `bus_sends::MAX_LEVEL`). */
export const MAX_SEND_LEVEL = 4;

/** ADR 0171 §2.1: a bus's `meter` value. */
export type BusMeter = "loudness";

export type BusBed = "own" | "parent" | "none";
export const BUS_BEDS = ["own", "parent", "none"] as const;

/** A named mix: per-bus volume multipliers (and optional low-pass cutoffs in Hz) the mixer fades to. */
export interface SnapshotSettings {
  name: string;
  /** Bus name → volume multiplier applied on top of the bus's own volume. Unlisted buses are 1. */
  volumes: Record<string, number>;
  /** Bus name → low-pass cutoff (Hz) applied on top of the bus's effects (muffled music under a pause menu). */
  lowpass: Record<string, number>;
}

/**
 * Lowers `target` while `trigger` has sounds playing (`mode: "presence"`) or while its level is over `threshold`
 * (`mode: "level"`, ADR 0171 §2.1): music under voice.
 */
export interface DuckingRule {
  target: string;
  trigger: string;
  /**
   * ADR 0171 §2.1 (types from K0; parse Sa1): `"presence"` ducks while the trigger has voices, `"level"` while its
   * measured level is over `threshold`. Required once Sa1's parse lands (a rule without it is dropped); optional here
   * so today's parse compiles.
   */
  mode?: DuckingMode;
  /** ADR 0171 §2.1: the level detector, `"rms"` by default (level rules only). */
  detector?: DuckingDetector;
  /** ADR 0171 §2.1: dBFS, -80..0, default -30 (level rules only). */
  threshold?: number;
  /** Volume multiplier on the target while ducked, 0..1 (0.4 = down 60%). */
  amount: number;
  /** Seconds to reach the ducked level. */
  attack: number;
  /** Seconds to come back. */
  release: number;
}

/** ADR 0171 §2.1: a ducking rule's `mode`. */
export type DuckingMode = "presence" | "level";
/** ADR 0171 §2.1: a level rule's detector. */
export type DuckingDetector = "peak" | "rms";

/** ADR 0171 §2.1: one entry of `audio.loudnessTargets` (types from K0; parse Ld5). */
export interface LoudnessTarget {
  /** Unique, non-empty, up to 32 characters. */
  name: string;
  /** Integrated loudness goal, LUFS, -70..0. */
  integrated: number;
  /** LU either side of `integrated`, 0..12, default 2. */
  tolerance: number;
  /** True-peak ceiling, dBTP, -20..0, default -1. */
  truePeak: number;
}

/**
 * ADR 0158 §3: a bus property driven by a global parameter through a curve. Multiplies with snapshots and ducking
 * (volume) or takes the lowest cutoff (lowpass). ADR 0344 (ABI 4.8) adds `fx` (a catalogue parameter of one of the bus's
 * effects: `effect` is its index in the bus's `effects`, `param` the catalogue parameter's index; with `log` the curve
 * holds log2 of the value, so frequencies interpolate in log scale) and `send` (the curve's dB added to the bus's send
 * into `to`). The audio core runs all four; the Web Audio fallback runs none of the bus effects or sends.
 */
export interface BusAutomation {
  bus: string;
  parameter: string;
  /** `volume`: a linear gain multiplier; `lowpass`: a cutoff in Hz; `fx`: the parameter's value; `send`: dB. */
  target: "volume" | "lowpass" | "fx" | "send";
  curve: Curve;
  /** `fx`: the effect's index in the bus's `effects`. */
  effect?: number;
  /** `fx`: the catalogue parameter's index in its type's parameters. */
  param?: number;
  /** `fx`: the curve's values are log2 of the parameter's. */
  log?: boolean;
  /** `send`: the bus the send feeds (a return). */
  to?: string;
  /**
   * ADR 0362 §5: a second global parameter the lane also follows. The runtime binds the slice of `by.lane` (the authored
   * curve, in the lane's units) at the second parameter's value, mapped as `curve` was (`busAutomationCurve`), in
   * `curve`'s place, and re-slices when that parameter changes.
   */
  by?: BusAutomationBy;
}

/** A bus automation's second input: the `by` (`curveBy.ts`) with the authored curve and how it maps to `curve`'s units. */
export interface BusAutomationBy extends CurveBy {
  readonly lane: Curve;
  /** `gain`: dB to a linear gain (a volume lane); `log2`: a log-scale effect parameter; absent: as is. */
  readonly map?: "gain" | "log2";
}

export interface AudioSettings {
  buses: BusSettings[];
  snapshots: SnapshotSettings[];
  ducking: DuckingRule[];
  /** ADR 0158 §2: global parameters (labelled ones are the states). */
  parameters: ParameterDef[];
  /** ADR 0158 §3: bus properties driven by global parameters. */
  automation: BusAutomation[];
  /** ADR 0158 §6: the seed for events' random picks (a whole number); absent: a new seed each run. */
  seed?: number;
  voices: VoiceSettings;
  /** What the page being hidden does to sound. Default `"mute"`. */
  background: AudioBackground;
  /** Clip arena ceiling in MB (integer 16..1024). Absent: the device preset's ceiling (architecture 5.3). */
  clipMemoryMB?: number;
  /** Decoded clip sample format. Default `"i16"`. */
  clipFormat: AudioClipFormat;
  /** `aac`: the audio core also decodes AAC (`.m4a`, `.mp4`, `.aac`), loading its larger AAC decoder build (B4). Default false: AAC assets don't play on the core and warn once each; the Babylon fallback is unaffected. */
  codecs: { aac: boolean };
  /** Default `"hrtf"`. */
  spatial: AudioSpatialMode;
  /** `"core"` (default, K3; `"babylon"` on macOS desktop until its gate passes, see `defaultBackend`) or `"babylon"` (Babylon.js AudioEngineV2, the fallback). The parse never gives the pre-0157 values (it reports them as problems). */
  backend: AudioBackendSetting;
  /**
   * The core's master limiter look-ahead in ms, 0..5, default 1.5 (A2.9). It delays all of the core's output by that
   * much (rounded to whole frames) so the limiter can lower the gain smoothly before a peak; 0 is no delay and an
   * instant attack. Read when the core starts (a reload or rebuild), never mid-session.
   */
  limiterLookaheadMs: number;
  /** ADR 0162 §2.1 (all of the keys below are inert until the feature that uses them lands, M3). */
  bed: BedSettings;
  ambisonic: AmbisonicSettings;
  occlusion: OcclusionSettings;
  zones: ZoneSettings;
  doppler: DopplerSettings;
  /** World units per second, 10..100000, default 343. */
  speedOfSound: number;
  /**
   * ADR 0166 §2.1 (contract Q0; inert until the core reads it, W1's ABI 3.0 and C1): `music.rings`, integer 0..16, the
   * core's music ring pool (`max_music_rings`). Absent: 12 (the default preset; the editor's low and high presets write 8
   * and 16). 0 refuses streamed stems with a warning; decoded stems still play.
   */
  music: MusicSettings;
  /**
   * ADR 0166 §1.5, §2.1 (Q0; used since Rh1): the core creates its context with `latencyHint: 0` and reads the latencies
   * back into `Audio.latency`. Default false. A change at runtime rebuilds the context (`AudioHost.reconfigure`).
   */
  rhythmMode: boolean;
  /**
   * ADR 0171 §2.1 (types from K0; parse Ld5): the loudness targets, 1..8 entries, the first the default. Absent: the
   * defaults (`console`, `pc-web`, `mobile`; `DEFAULT_LOUDNESS_TARGETS`).
   */
  loudnessTargets?: LoudnessTarget[];
  /** ADR 0171 §2.1 (types from K0; parse Ld5): reset the loudness meters at the editor's Play. Absent: true. */
  loudnessResetOnPlay?: boolean;
  /**
   * ADR 0344: `audio.json`'s mix (its top-level keys but `format` and `settings`), as written. When present the mixer runs
   * it (parsed by `project/format.ts`) and the old mix keys above are only a view of it (`project/runtimeView.ts`); a
   * view the editor's legacy panels edited is written back into it first (decision D2). Absent: the old keys are the mix
   * (migrated on the fly, `fromLegacySection`).
   */
  mix?: AudioMixJson;
}

/** `audio.json`'s mix as JSON (`parameters`, `buses`, `returns`, `vcas`, `automation`, `ducking`, `snapshots`, `loudness`). */
export type AudioMixJson = Readonly<Record<string, unknown>>;

/** `audio.music` (ADR 0166 §2.1). */
export interface MusicSettings { rings: number }
/** `audio.music.rings` when absent: the default preset's 12. */
export const DEFAULT_MUSIC_RINGS = 12;
/** The voice presets' music rings (api-and-models §2.1; the editor's `VOICE_PRESETS` writes them). */
export const MUSIC_RINGS_PRESETS = { low: 8, default: 12, high: 16 } as const;

/**
 * `audio.bed`: integer `maxBeds` 0..4, default 2 (0: no beds). `beyond` (ADR 0347, the runtime view's
 * `settings.bedBeyond`): metres above 0; a spatial voice farther from the listener than this goes to its bus's bed
 * instead of an HRTF slot. Absent: beds go by HRTF rank only.
 */
export interface BedSettings { maxBeds: number; beyond?: number }
/** `audio.ambisonic`: integer `maxClips` 0..4, default 1 (0 refuses ambisonic clips with a warning). */
export interface AmbisonicSettings { maxClips: number }
/** `audio.occlusion` (§2.1, §2.2). */
export interface OcclusionSettings {
  /** Physics layer names that occlude; null (default) is every layer, sensors excluded; an empty list turns occlusion off. */
  layers: string[] | null;
  /** Ray time per frame in ms, 0.02..2, default 0.25. */
  budgetMs: number;
  /** A name in `materials`, default "concrete". */
  defaultMaterial: string;
  /** 10..1000, default 100. */
  smoothingMs: number;
  /** The effective table: the built-ins, overridden or extended by the authored list (at most 32). */
  materials: OccluderMaterial[];
  /**
   * ADR 0362 item 6: how blocked a path is (0..1, from the rays and the materials' losses) mapped to a volume and a
   * low-pass cutoff (`occlusionCurves.ts`). Absent (the default): the materials' losses apply as they are (ADR 0347).
   */
  curves?: OcclusionCurves;
}
/** `audio.zones`: reverb zone slots and IR length (§2.1). Slots = `maxActive + standby`. */
export interface ZoneSettings {
  /** Integer 0..2, default 2 (0: zones inert). */
  maxActive: number;
  /** Integer 0..1, default 1: the spare slot a released zone's tail rings out in. 0: a third zone evicts a ringing slot with a 150 ms fade. */
  standby: number;
  /** Seconds, 0.5..8, default 2; longer IRs are cut with a 50 ms fade. */
  maxIrSeconds: number;
}
/**
 * `audio.doppler`: `maxSpeed` in world units per second, above 0, default 150. `amount` (ADR 0347) is the project's global
 * Doppler multiplier 0..2 (`audio.json` `settings.dopplerAmount`), which the runtime's views (`project/runtimeView.ts`) write
 * here; absent is 1.
 */
export interface DopplerSettings { maxSpeed: number; amount?: number }

/** Defaults of the M3 keys (ADR 0162 §2.1); their ranges are in `AUDIO_NUMBERS`. A bus's `bedPriority` range: */
export const BED_PRIORITY_LIMITS = [0, 255] as const;
export const DEFAULT_BED_MAX_BEDS = 2;
export const DEFAULT_AMBISONIC_MAX_CLIPS = 1;
export const DEFAULT_OCCLUSION_BUDGET_MS = 0.25;
export const DEFAULT_OCCLUSION_SMOOTHING_MS = 100;
export const DEFAULT_ZONES: Readonly<ZoneSettings> = { maxActive: 2, standby: 1, maxIrSeconds: 2 };
export const DEFAULT_DOPPLER_MAX_SPEED = 150;
export const DEFAULT_SPEED_OF_SOUND = 343;
export const DEFAULT_BED_PRIORITY = 128;
export const ROOT_BED_PRIORITY = 255;

/** §2 `voices`: how many sounds the core mixes at once, tracks logically, and spatialises with HRTF. */
export interface VoiceSettings {
  /** Integer 8..512, default 128. */
  mixed: number;
  /** Integer `mixed`..8192, default 4096. */
  logical: number;
  /** Integer 0..32, default 8 (low preset 4; ADR 0162: the voices past it go to the bed, where the bus has one). 0 behaves as `spatial: "equalPower"`. */
  hrtf: number;
  /**
   * ADR 0345: the instance submix pool (`audio.json` `settings.submixes`, 0..256, default 32; the core lays out 64 and
   * clamps to them). Absent: the default.
   */
  submixes?: number;
}

export type AudioBackground = "mute" | "pause" | "play";
export type AudioClipFormat = "i16" | "f32";
export type AudioSpatialMode = "hrtf" | "equalPower";

/** Which backend plays sound (§2, K3). Pre-ADR-0157 values are accepted as input only, where the parse reports them. */
export type AudioBackendSetting = "babylon" | "core";

export const MASTER = "Master";
/** ADR 0175: the bus limits live with their rules in `busCapability.ts`. */
export { MAX_BUSES, MAX_CORE_BUS_EFFECTS };
/** ADR 0171 §2.2 / ADR 0172 §1.7: ducking rules per project, and the level rules among them. */
export const MAX_DUCK_RULES = 32;
export const MAX_LEVEL_RULES = 8;
/** A level rule's defaults (ADR 0172 owner decision 8: a new level rule starts with an RMS detector at -30 dBFS). */
export const DEFAULT_DUCK_DETECTOR: DuckingDetector = "rms";
export const DEFAULT_DUCK_THRESHOLD = -30;

/** §2.1: non-root buses that may carry `meter: "loudness"` (the root is always metered). */
export const MAX_LOUDNESS_BUSES = 8;
/** §2.1: entries of `loudnessTargets`, 1..8. */
export const MAX_LOUDNESS_TARGETS = 8;
/** §2.1: a target's name, up to 32 characters. */
export const MAX_TARGET_NAME = 32;
/** §2.1: a target's ranges, `[min, max]`: `integrated` LUFS, `tolerance` LU, `truePeak` dBTP. */
export const LOUDNESS_TARGET_LIMITS = { integrated: [-70, 0], tolerance: [0, 12], truePeak: [-20, 0] } as const;
/** §2.1: a target's `tolerance` and `truePeak` when absent from an authored entry. */
export const DEFAULT_TARGET_TOLERANCE = 2;
export const DEFAULT_TARGET_TRUE_PEAK = -1;
/**
 * §2.1 (owner decision 4, updated by the Studio UI pass's decisions, 2026-11-23, after the owner's spec §4.3.6):
 * `loudnessTargets` when absent; the first is the default target. Console −24, PC / web −18, mobile −16 LUFS, each
 * ±2 LU under a −1 dBTP ceiling. A project that wrote its own list keeps it.
 */
export const DEFAULT_LOUDNESS_TARGETS: readonly Readonly<LoudnessTarget>[] = [
  { name: "console", integrated: -24, tolerance: 2, truePeak: -1 },
  { name: "pc-web", integrated: -18, tolerance: 2, truePeak: -1 },
  { name: "mobile", integrated: -16, tolerance: 2, truePeak: -1 },
];

export const defaultBuses = (): BusSettings[] =>
  [MASTER, "Music", "SFX", "UI", "Voice"].map((name, i) => ({ name, ...(i > 0 ? { parent: MASTER } : {}), volume: 1, mute: false, effects: [] }));


export const DEFAULT_VOICES: Readonly<VoiceSettings> = { mixed: 128, logical: 4096, hrtf: 8 };

/** `audio.limiterLookaheadMs` when absent (`DEFAULT_LOOKAHEAD_MS` in `audio-dsp/src/limiter.rs`). */
export const DEFAULT_LIMITER_LOOKAHEAD_MS = 1.5;

/** A number key of the audio section (ADR 0306): `range` is `[min, max]`; a `whole` number is rounded before it is clamped; `above` makes `min` exclusive and the key is rejected (not clamped) at or under it. */
export interface AudioNumberRule {
  readonly range: readonly [number, number];
  readonly whole?: true;
  readonly above?: true;
}

/**
 * The scalar number keys of the audio section, by dotted path (ADR 0306): the one declaration of each range. The parse
 * clamps to it (and rounds the whole ones), the settings section handle stores what the parse makes of an edit, and the
 * Audio settings views take their input bounds from it. `voices.logical` is also at least `voices.mixed`.
 */
export const AUDIO_NUMBERS = {
  "voices.mixed": { range: [8, 512], whole: true },
  "voices.logical": { range: [8, 8192], whole: true },
  "voices.hrtf": { range: [0, 32], whole: true },
  clipMemoryMB: { range: [16, 1024], whole: true },
  /** `MAX_LOOKAHEAD_MS` in `audio-dsp/src/limiter.rs`. */
  limiterLookaheadMs: { range: [0, 5] },
  /** `MAX_MUSIC_RINGS` in the wire. */
  "music.rings": { range: [0, 16], whole: true },
  "bed.maxBeds": { range: [0, 4], whole: true },
  "ambisonic.maxClips": { range: [0, 4], whole: true },
  "occlusion.budgetMs": { range: [0.02, 2] },
  "occlusion.smoothingMs": { range: [10, 1000] },
  "zones.maxActive": { range: [0, 2], whole: true },
  "zones.standby": { range: [0, 1], whole: true },
  "zones.maxIrSeconds": { range: [0.5, 8] },
  "doppler.maxSpeed": { range: [0, Infinity], above: true },
  speedOfSound: { range: [10, 100000] },
} as const satisfies Record<string, AudioNumberRule>;
export type AudioNumberPath = keyof typeof AUDIO_NUMBERS;

export const defaultAudioSettings = (): AudioSettings => ({
  buses: defaultBuses(), snapshots: [], ducking: [], parameters: [], automation: [],
  voices: { ...DEFAULT_VOICES }, background: "mute", clipFormat: "i16", codecs: { aac: false }, spatial: "hrtf", backend: defaultBackend(),
  limiterLookaheadMs: DEFAULT_LIMITER_LOOKAHEAD_MS,
  bed: { maxBeds: DEFAULT_BED_MAX_BEDS }, ambisonic: { maxClips: DEFAULT_AMBISONIC_MAX_CLIPS },
  occlusion: { layers: null, budgetMs: DEFAULT_OCCLUSION_BUDGET_MS, defaultMaterial: DEFAULT_MATERIAL_NAME, smoothingMs: DEFAULT_OCCLUSION_SMOOTHING_MS, materials: builtinMaterials() },
  zones: { ...DEFAULT_ZONES }, doppler: { maxSpeed: DEFAULT_DOPPLER_MAX_SPEED }, speedOfSound: DEFAULT_SPEED_OF_SOUND,
  music: { rings: DEFAULT_MUSIC_RINGS }, rhythmMode: false,
});

/** A bus's bed mode with the default applied: the root (first bus) `own`, others `parent`. Unknown bus: `parent`. */
export function busBed(a: Pick<AudioSettings, "buses">, name: string): BusBed {
  const bus = a.buses.find((b) => b.name === name);
  return bus?.bed ?? (a.buses[0]?.name === name ? "own" : "parent");
}

/** A bus's bed priority with the default applied: the root 255, others 128. Unknown bus: 128. */
export function busBedPriority(a: Pick<AudioSettings, "buses">, name: string): number {
  const bus = a.buses.find((b) => b.name === name);
  return bus?.bedPriority ?? (a.buses[0]?.name === name ? ROOT_BED_PRIORITY : DEFAULT_BED_PRIORITY);
}
