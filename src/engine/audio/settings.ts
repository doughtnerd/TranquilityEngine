/**
 * Internal (ADR 0097): the runtime's mix model, a tree of mixer buses with per-bus volume, mute and effects, plus
 * snapshots and ducking rules. It was the `audio` section of `project.json`; since ADR 0344 the project's mix lives in
 * `audio.json` (`project/format.ts`). The runtime's settings carry it whole under `mix` (`projectWithAudio`), and the
 * mixer runs that model (`mixer.ts`); the old mix keys beside it are the editor's legacy panels' view (decision D2) and
 * the shape the mixer hands its backends (`project/runtimeView.ts`). The old section is read only by the migration
 * (`project/legacy.ts`).
 *
 * ```jsonc
 * "audio": {
 *   "buses": [
 *     { "name": "Master" },
 *     { "name": "Music", "parent": "Master", "volume": 0.8, "effects": [{ "type": "lowpass", "frequency": 18000 }] },
 *     { "name": "SFX",   "parent": "Master", "effects": [{ "type": "reverb", "send": 0.2 }] },
 *     { "name": "Voice", "parent": "Master" }
 *   ],
 *   "snapshots": [{ "name": "Paused", "volumes": { "Music": 0.3, "SFX": 0 }, "lowpass": { "Music": 800 } }],
 *   "ducking": [{ "target": "Music", "trigger": "Voice", "amount": 0.4, "attack": 0.1, "release": 0.6 }],
 *   "parameters": [{ "name": "Intensity", "min": 0, "max": 1 }, { "name": "Area", "labels": ["Outdoor", "Cave"] }],  // ADR 0158
 *   "automation": [{ "bus": "Music", "parameter": "Intensity", "target": "volume", "curve": [[0, 0.4], [1, 1]] }]
 * }
 * ```
 */

import { registerSettingsSection } from "../core/settings";
import type { AudioSettings } from "./settingsModel";
import { parseAudioSettings } from "./settingsParse";

// ADR 0536: this module is the section's one interface; its parts are the model (shapes, limits, defaults), the
// backend default, the lenient parse and the ducking list's checks. Importers keep these names from here.
export {
  AUDIO_NUMBERS, BED_PRIORITY_LIMITS, BUS_BEDS, DEFAULT_AMBISONIC_MAX_CLIPS, DEFAULT_BED_MAX_BEDS, DEFAULT_BED_PRIORITY,
  DEFAULT_DOPPLER_MAX_SPEED, DEFAULT_DUCK_DETECTOR, DEFAULT_DUCK_THRESHOLD, DEFAULT_LIMITER_LOOKAHEAD_MS, DEFAULT_LOUDNESS_TARGETS,
  DEFAULT_OCCLUSION_BUDGET_MS, DEFAULT_OCCLUSION_SMOOTHING_MS, DEFAULT_SPEED_OF_SOUND, DEFAULT_TARGET_TOLERANCE, DEFAULT_TARGET_TRUE_PEAK,
  DEFAULT_VOICES, DEFAULT_ZONES, EFFECT_TYPES, LOUDNESS_TARGET_LIMITS, MASTER, MAX_BUSES, MAX_CORE_BUS_EFFECTS, MAX_DUCK_RULES,
  MAX_LEVEL_RULES, MAX_LOUDNESS_BUSES, MAX_LOUDNESS_TARGETS, MAX_SEND_LEVEL, MAX_TARGET_NAME, MUSIC_RINGS_PRESETS, ROOT_BED_PRIORITY,
  busBed, busBedPriority, defaultAudioSettings, defaultBuses,
  type AmbisonicSettings, type AudioBackendSetting, type AudioBackground, type AudioClipFormat, type AudioMixJson, type AudioNumberPath,
  type AudioNumberRule, type AudioSettings, type AudioSpatialMode, type BedSettings, type BusAutomation, type BusAutomationBy, type BusBed,
  type BusEffect, type BusMeter, type BusSend, type BusSettings, type DopplerSettings, type DuckingDetector, type DuckingMode,
  type DuckingRule, type EffectType, type LoudnessTarget, type MusicSettings, type OcclusionSettings, type SnapshotSettings,
  type VoiceSettings, type ZoneSettings,
} from "./settingsModel";
export { MACOS_DESKTOP_DEFAULT_BACKEND, defaultBackend, type BackendEnv } from "./backendDefault";
export { parseAudioSettings, type AudioParseOptions } from "./settingsParse";

declare module "../core/settings" {
  interface ProjectSettings {
    /** Audio mixer buses, snapshots, ducking and the backend (ADR 0097, 0098): `audio.json`'s runtime view (ADR 0344), never a `project.json` section. Omitted: Master with Music, SFX, UI and Voice. */
    audio: AudioSettings;
  }
  interface ProjectSettingsInputForms {
    /** The runtime's audio settings: `audio.json`'s runtime view, which hosts set with `projectWithAudio` (ADR 0344; a `project.json` `audio` section is refused there). Read leniently by `parseAudioSettings`; bad entries are reported, not fatal. */
    audio: Record<string, unknown>;
  }
}

// The runtime's `audio` settings (ADR 0272, 0509). No settings section may own the `project.json` key.
registerSettingsSection({
  key: "audio",
  owner: "reserved",
  reservedBecause: "the project's audio is audio.json's (ADR 0344).",
  parse: (written) => {
    const { settings, problems, warnings } = parseAudioSettings(written);
    return { value: settings, problems, warnings };
  },
});
