# 0509. The core depends on nothing outside the core: domains register their settings sections and merge into core-owned ports

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0503: its listed edges are gone; amends 0446 and 0272: domain sections are registered, not tabled in the core)
- **Related:** 0010, 0166, 0272, 0336, 0343, 0446, 0503, 0504

## Context

ADR 0503 left `src/engine/core/` with 8 file edges into other domains (navigation's settings edge aside), each listed in `engine/tests/coreImports.test.ts`:

- `Component.ts` → `audio/markerTypes.ts`, `audio/musicTypes.ts` (the `onAudioMarker` and `onMusicBeat`/`Bar`/`Cue` hooks' event types) and `input/facade.ts` (the `input` getter's `PlayerInput`);
- `World.ts` → `render/RenderSurface.ts` (the surface a World syncs and draws to);
- `settings.ts` → the section parsers of `render/lights2D/settings`, `nav/settings`, `audio/settings`, `localisation/languages` and `localisation/subtitleSettings`.

These kept the core in cycles with `audio`, `input`, `render` and `localisation`. ADR 0503's open questions asked whether the settings sections should become registered contributions and whether `RenderSurface` should split into a core-owned port.

## Decision

We will keep `engine/core/` free of imports of any other domain, and have each domain plug into a core-owned interface instead.

- **Settings sections are registered by their domains.** `core/settings.ts` declares the core's sections (`CoreProjectSettings`: `name`, `display`, `time`, `physics`, `render`, `graphics`, `input`, `autoload`, `bootstrap`, `plugins`) in `RUNTIME_SETTINGS`, typed field by field as before. `ProjectSettings extends CoreProjectSettings`, and a domain adds its section by merging its key into `ProjectSettings` and registering it:
  ```ts
  interface SettingsSectionRegistration<K extends DomainSettingsKey> {
    readonly key: K;
    readonly owner: "section" | "reserved"; // who owns the project.json key (ADR 0446)
    readonly reservedBecause?: string;
    parse(written: unknown): { value: ProjectSettings[K]; problems: readonly string[]; warnings?: readonly string[] };
  }
  function registerSettingsSection<K extends DomainSettingsKey>(r: SettingsSectionRegistration<K>): RuntimeSettingsSection<K>;
  function runtimeSettingsSections(): readonly RuntimeSettingsSection[]; // the core's, then the registered
  ```
  `render/lights2D/settings.ts` (exporting `LIGHTING_2D_SECTION`, which the Lights 2D plugin's settings model now uses), `audio/settings.ts` (owner `reserved`: the project's audio is `audio.json`'s; it also merges `audio: Record<string, unknown>` into `ProjectSettingsInputForms`, how the section is written to `resolveSettings`), `localisation/languages.ts` and `localisation/subtitleSettings.ts` register their own. Navigation is frozen, so its section is declared and registered in `engine/settingsSections.ts`, the module that loads all five; `boot/Engine.ts` (the composition root) and the Vitest setup import it. A registered section's problems are reported under its key, as before; the Project panel's draft holds every domain section as a plain record, as it held the lenient ones.
- **A key no section reads is kept as written.** `resolveSettings` keeps any key it doesn't parse (a plugin's own, `build`, or a domain section whose module hasn't loaded) as written, instead of dropping it. Settings resolved before a section registered parse that section's kept value in place the next time they are resolved, and `defaultSettings` gains each registered section's default.
- **The hooks' audio event types are the core's.** `audio/markerTypes.ts` moves to `core/audioMarkers.ts`; the event half of `audio/musicTypes.ts` (`GridSpec`, `MusicKind`, `MusicSeekResult`, `GridPoint`, `MusicEventHandle`, `MusicEvent`, `MusicPositionAt`, `MusicHandle`) moves to `core/musicEvents.ts`. They are pure data shapes with no logic; `audio/musicTypes.ts` keeps `CalibrationResult`, `CalibrationApi` and `AudioLatency`. Both new files are core leaves.
- **A behavior's `input` is a core-owned port.** `core/Component.ts` declares `interface BehaviorInput {}` (the `input` getter's type and `_setInputFacade`'s), and `input/facade.ts` merges `interface BehaviorInput extends PlayerInput {}` into it.
- **A World draws to a core-owned port.** `core/World.ts` declares `interface WorldSurface { sync(world): void; render(world): void }`, the only calls the World makes; `world.render`, `WorldFrame.surface` and `redraw` take it. `render/RenderSurface.ts` merges `interface WorldSurface extends RenderSurface {}`, so readers of `world.render` keep the renderer's full surface.
- `coreImports.test.ts` now fails on any import from `core/` into another domain; its list of allowed edges is gone, and its leaves include the two new files.

Public `myco` names and the saved `project.json` format are unchanged.

## Alternatives considered

- **Keep the listed edges (0503).** They are type-only or parser edges, but each kept a cycle and made the core change when a domain's section did.
- **Move the section types and parsers into the core.** The parsers are domain logic (audio's is 960 lines); the core would own every domain's rules.
- **Hold the domain sections in a separate `ProjectSettings` sub-object.** Changes the public type and every reader (`settings.languages`, `settings.audio`…).
- **Copy `PlayerInput`'s or `RenderSurface`'s members into core interfaces.** Two descriptions of one surface to keep in step; merging names the domain's type once.
- **Re-export shims at the moved type paths.** Two paths for one module; importers were rewritten instead.

## Consequences

**Positive**
- Core → other-domain file edges: 8 → 0 (and navigation's `settings.ts` edge, which the depmap tool doesn't count, is gone too). The core no longer sits in a cycle with `audio`, `input`, `render` or `localisation`.
- A domain adds or changes its `project.json` section without touching the core.
- **Behaviour change:** resolved settings keep keys no section reads, as written (before, `world.settings` dropped them), so a section whose domain loads late, or a plugin's own key, is no longer lost.
- `myco.test.ts` type-checks a script against the published declarations, so the merged section keys, `this.input` and the music and marker hooks are checked as scripts see them.

**Negative / costs**
- A domain section is parsed only once its module has loaded; an entry point that resolves settings without an Engine must import `engine/settingsSections` (the Vitest setup does). Until then its key is kept as written, unparsed.
- ADR 0446's typed table now covers the core's keys only; a domain section's owner is stated in its registration.
- The merged types (`ProjectSettings`'s domain keys, `BehaviorInput`, `WorldSurface`) resolve fully only where the domain's declarations load. Every program in the repository includes them; the published declarations reach them through `boot/Engine` and `myco`'s exports.

## Deprecates

Paths: `engine/audio/markerTypes.ts` → `engine/core/audioMarkers.ts`; the event types of `engine/audio/musicTypes.ts` → `engine/core/musicEvents.ts` (no shims). `RUNTIME_SETTINGS.lighting2D`, `.navigation`, `.audio`, `.languages`, `.subtitles` (now registered; `runtimeSettingsSections()` lists them, `LIGHTING_2D_SECTION` is the lighting one).

## Open questions

- Navigation's section moves into `nav/settings.ts` when the navigation freeze lifts.

## References

- `src/engine/core/settings.ts`, `src/engine/settingsSections.ts`, `src/engine/core/Component.ts`, `src/engine/core/World.ts`, `src/engine/core/musicEvents.ts`, `src/engine/core/audioMarkers.ts`
- Tests: `src/engine/tests/coreImports.test.ts`, `src/engine/tests/runtimeSettings.test.ts`

## As built

Measured with `npm run deps -- metrics` (navigation excluded): core → outside 8 → 0 file edges; core's outward sibling folders 4 → 0.
