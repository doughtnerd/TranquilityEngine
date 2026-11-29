# 0523. Edit results sit below the SDK, and models leave ui/

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0165, 0307, 0313, 0356, 0506, 0510, 0513, 0517, 0521

## Context

Waves 9 and 10 left four open items in the editor and the Studio:

- `editor/sdk/editResult.ts` held the pure refused-or-next values (`EditResult`, `accept`, `refuse`, `refusalOf`,
  `mapEdit`, `placeEdit`) beside the SDK-bound apply helpers (`applyEdit`, `applyToDocument`, `applyToSettings`, which
  import the SDK's `editor` singleton). Every model that only builds a result (the settings and localisation models, 55
  Studio files) imported the SDK for it, and models at the editor's root could not use it at all (ADR 0510: only `sdk/`,
  `ui/` and `plugins/` may import the SDK). That is why `ui/settings/languageEdits.ts`, a model the Studio imports (ADR
  0521), sat under `ui/`.
- `ui/localisation/stringsKind.ts`, an asset format (a model), sat under `ui/` (ADR 0513's open question);
  `assetKinds.builtin.ts` imported it as a wiring file.
- `npm run deps -- metrics` showed one SDP violation: `editor/fields` (I=0.22) → `editor/widgets` (I=0.42), from
  `fields/RotationField.tsx`, the only view in a folder of field models (codecs, kinds).
- The Mixer's `setTestValue` converted a parameter test value to the runtime's form by hand, beside ADR 0517's
  `parameterGameValue` (`engine/audio/parameters.ts`), which owns that rule.

## Decision

- **`src/editor/editResult.ts`** holds the pure values: `type EditResult<T>`, `accept`, `refuse`, `refusalOf`, `mapEdit`,
  `placeEdit`. It imports nothing. `sdk/editResult.ts` keeps only the apply helpers and re-exports the pure names;
  `sdk/index.ts` exports the pure names from `../editResult`, so `myco/editor` is unchanged. Models import
  `editor/editResult`; only code that applies a result (`applyEdit`…) imports `sdk/editResult`.
- **`src/editor/languageEdits.ts`** (was `ui/settings/languageEdits.ts`) and **`src/editor/stringsKind.ts`** (was
  `ui/localisation/stringsKind.ts`) are root app modules, beside `actionSetKind.ts` and `inputContextKind.ts`.
- **`src/editor/ui/RotationField.tsx`** (was `fields/RotationField.tsx`, with `rotation-field.css`) is a view beside its
  one user, `ui/fieldRows.tsx`; `fields/` is models only (out: the engine and `fieldValues`). Its component tests moved
  to `ui/RotationField.test.ts`; `fields/rotationCodec.test.ts` keeps the codec tests.
- The Mixer's `setTestValue` sends `parameterGameValue(def, value ?? undefined)`.

## Alternatives considered

- **Move `NumberInput` down into `fields/`** — it is a generic widget with other users; the view moved instead.
- **Keep `languageEdits.ts` under `ui/` and allow root modules to import `sdk/editResult`** — would put a root module in
  a cycle with the SDK, which ADR 0510 forbids.

## Consequences

**Positive**
- The SDP violation is gone (editor folders: 1 → 0); `editor/fields` out 2 → 1, I 0.22 → 0.13.
- `editor/ui` → `sdk/editResult` 10 files → 0; `studio` → `sdk/editResult` 55 files → 29 (7 outside the playlists screen
  apply results, the playlists screen's 22 were left for a later batch, see Open questions).
- Root models can return `EditResult`; the Studio's language rules no longer reach into `editor/ui/`.

**Negative / costs**
- Two modules export the same pure names (the root module and the SDK's re-export); new models should import the root one.

**Behaviour**
- None changed. The hand conversion in `setTestValue` and `parameterGameValue` differ only for a labelled parameter whose
  default is not one of its labels (the hand copy sent the first label, the helper sends the default); the parse and the
  parameter list's edits never produce one, so there was no live bug. A test pins what `setTestValue` sends.

## Deprecates

`ui/settings/languageEdits.ts`, `ui/localisation/stringsKind.ts`, `fields/RotationField.tsx`, `fields/rotation-field.css`:
moved, no copies kept. `sdk/editResult.ts`'s own definitions of the pure values: moved, re-exported.

## Open questions

- `studio/screens/playlists/` (being changed in parallel in wave 11) still imports the pure names through
  `sdk/editResult`; repoint its 19 pure-only importers (18 modules and a test) to `editor/editResult` once that work lands, and then the SDK
  module's re-export can go (the barrel already exports from the root module).

## References

- `src/editor/sdk/sdkImports.test.ts`, `src/editor/appImports.test.ts`, `npm run deps -- metrics` (editor folders).
- `src/studio/screens/mixer/mixerScreen.test.ts` ("sends a test value to the runtime as the game would").


**As built (coordinator):** the 19 pure-only importers in `studio/screens/playlists/` now import `editor/editResult`, and `sdk/editResult.ts` no longer re-exports the pure names (the SDK index exports them).
