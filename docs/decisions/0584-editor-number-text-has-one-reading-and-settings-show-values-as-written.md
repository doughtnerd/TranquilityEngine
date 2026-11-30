# 0584. Editor number text has one reading, and settings show values as written

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0038, 0061, 0085, 0116, 0165, 0506

## Context

Wave 20 reviewed the asset import pipeline, thumbnails, the Project Settings model and panel, and the Inspector's
field kinds. It found the same knowledge in two places and four bugs:

- **Two readings of typed numbers.** The Inspector's `NumberInput` read text with `fieldValues.parseNumber`
  (arithmetic, `pi`), evaluated in sloppy mode, so `010` became 8 (a legacy octal literal). The settings panels'
  `NumberField` used `Number(text)`, which turned down `1,5` (a decimal comma) and took `0x10` as 16. Studio's
  number field already reads a decimal comma and a typographic minus.
- **Wrong types in `project.json` broke the Project panel.** `sortingLayersOf` and `autoloadsOf` handed back a string
  when the file held one, so the panel's `.map` threw; `setValue` spread a string section (`"display": "big"`) into
  `{ "0": "b", … }`. Duplicate autoloads (a problem the engine reports) shared a Preact key.
- **An unknown enum value showed as the first choice.** A `<select>` whose value isn't among its options shows the
  first option, so `"scaleMode": "zoom"` looked like Fit, and picking Fit changed nothing (no change event).
- **Dropped items from different places merged.** `planImport` knew only paths relative to the drop, so two folders
  named `pack` dragged from different places shared one `pack` folder where their files didn't collide, and a
  dropped `x.png.meta.json` went to whichever `x.png` came first.
- **Deleted assets kept their thumbnails.** The service forgot an asset's image key only when the same path was asked
  for again, so a deleted asset's object URL lived until the project closed.

## Decision

- **One reading of number text:** `src/editor/widgets/numberText.ts` exports `parseNumberText(text): number | null`.
  It accepts simple arithmetic and `pi`/`π` as before, a typographic minus, a decimal comma when the text has no
  point (`1,5` is 1.5; `1,000.5` and `1,2,3` are refused), and reads leading zeros as decimal (`010` is 10); it is
  evaluated in strict mode. `NumberInput` and `NumberField` both use it; `fieldValues.parseNumber` is removed, and the
  widgets no longer import `fieldValues` (dropped from the widget guard's building blocks).
- **Settings lists and sections are read as written, guarded by type:** a section that isn't an object reads as
  empty; sorting layers and autoloads that aren't lists read as the defaults (so the panel draws, the problem is
  listed, and an edit writes a proper list); bad entries of a list stay where they are, so a problem's index matches
  its row. Autoload rows are keyed by index and path.
- **`ChoiceSelect`** (`widgets/settingsControls.tsx`): a settings dropdown that shows a written value that isn't a
  choice as itself, "(not a choice)", disabled; picking any choice replaces it. Display scaling and input join use it.
- **Dropped items carry their origin:** `IncomingFile.origin?` is where the dropped item came from (the desktop drop:
  the item's parent folder; `filesOfPaths` sets it). Items of one name from different origins are separate instances
  (numbered apart), and a dropped sidecar pairs with the file of its own origin. Without an origin (the browser's drop,
  Studio's import) the former rule holds.
- **Thumbnails forget gone assets:** when the project's file list changes, the service drops the keys of paths that are
  gone and releases their images unless another asset (a moved one) still uses them.

## Alternatives considered

- **Locale-aware parsing (`Intl.NumberFormat` separators)** — the editor has no locale setting and number boxes
  also take arithmetic; a comma between digits with no point is unambiguous enough, as in Studio.
- **Rejecting a decimal comma** — keeps a `1,5` typed on a German keyboard silently reverting.
- **A drop item index instead of an origin** — the browser's drop doesn't say where items came from either way; the
  origin also pairs a sidecar with its file, which an index can't.

## Consequences

**Positive**
- One rule for typed numbers in the editor; `010` and `1,5` mean what they look like.
- The Project panel survives a hand-edited `project.json` with wrong types and shows unknown enum values truthfully.
- Dropping same-named folders or files from different places never merges them; sidecars follow their own file.

**Negative / costs**
- Settings number fields now accept arithmetic and refuse `0x10` (formerly 16) — a deliberate change.
- `1,000` reads as 1 (a decimal comma), not a thousand.

## Deprecates

`fieldValues.parseNumber` (removed; callers use `parseNumberText`).

## Open questions

- The browser's drop gives no origin, so two same-named items dropped there still fall back to the path-overlap rule
  (they can only come from one folder in practice).

## References

Tests: `widgets/numberText.test.ts`, `widgets/settingsControls.test.ts`, `projectSettingsModel.test.ts` ("values of
the wrong type in project.json"), `assetImportFiles.test.ts` (origins), `thumbnails/thumbnails.test.ts` (deleted and
moved assets).

## As built

- `src/editor/widgets/numberText.ts` (new), `widgets/NumberInput.tsx`, `widgets/settingsControls.tsx`
  (`NumberField`, `ChoiceSelect`, `SettingChoice`), `fieldValues.ts`.
- `projectSettingsModel.ts` (`sortingLayersOf`, `autoloadsOf`, `ySortedLayersOf`, `setValue`), `ui/ProjectSettingsPanel.tsx`.
- `assetImportFiles.ts` (`IncomingFile.origin`, `planImport` instances by origin, `filesOfPaths`).
- `thumbnails/service.ts` (`forgetGone`, run by `thumbnailFor` and `prune`).
