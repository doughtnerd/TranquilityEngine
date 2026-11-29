# 0510. The plugin SDK is a one-way facade: plugins reach the editor only through it, and the editor modules it wraps never import it

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0089, 0133, 0143, 0144, 0146, 0147, 0231, 0352, 0506, 0507

## Context

The editor SDK (`src/editor/sdk/`, what `myco/editor` resolves to) is the editor's interface for plugins (0133, 0147).
Measured with `npm run deps` (tests, stories and navigation excluded), it leaked both ways:

- **Plugins past the SDK.** 13 file edges went from `src/plugins/` into editor internals: the editor's plugin modules
  modules at the top of `src/plugins/` (`editorBoot.ts`, `editorPlugins.ts`, `thirdPartyEditor.ts`,
  `projectAudioEffects.ts`) imported the layout store and model, the panel catalog, the shell's status, the project
  readers, the package source and the script loader; the Meshes plugin's model import settings imported
  `editor/materialExtract.ts` (the one entry left in `plugins.test.ts`'s internal tier besides frozen navigation and
  shared stylesheets). Top level, that was the SDP violation `plugins (0.30) -> editor (0.60) ×13`.
- **The SDK in cycles with the editor.** The contribution registries (`sdk/contributions.ts`, `sdk/registry.ts`) and the
  messages and viewport surfaces (`sdk/messages.ts`, `sdk/viewport.ts`) lived in the SDK folder, but 50-odd editor
  modules use them as the shell's own registries. So the SDK imported editor modules that imported the SDK back: ten
  mutual pairs among the editor folders (`editor/sdk` with `assetDocuments.ts`, `assetKindHost.ts`,
  `assetKindLookup.ts`, `componentEditToggle.tsx`, `componentField.ts`, `freePath.ts`, `layout`, `nodeInsertion.ts`,
  `posedPreview.ts`, `projectSettingsModel.ts`).

ADR 0146's open question already proposed moving the editor's plugin modules under `src/editor/`.

## Decision

We will treat the SDK as a facade that depends on the editor and that nothing in the editor below it depends on:

- **The editor's plugin modules are editor code, in `src/editor/plugins/`**: `editorBoot.ts`, `editorPlugins.ts`,
  `thirdPartyEditor.ts` and `projectAudioEffects.ts` (with their tests) move there from `src/plugins/`. They compose the
  plugins (the first-party list, the plugin set, third-party plans, the audio plugin's effect set), so theirs is the one
  editor folder that may import any plugin module. The plugin system modules that stay at the top of `src/plugins/`
  (`manifest`, `order`, `enabled`, `runtime`, `runtimeContext`, `thirdParty`, `pluginSet`, `editorActivator`,
  `pluginNotices`, `semver`, …) import the editor only through `editor/sdk`.
- **Extracting a model's materials belongs to the Meshes plugin**: `materialExtract.ts` and `surfaceMaterial.ts` move to
  `src/plugins/meshes/editor/` and use the SDK's existing `editor.assets.importSettings`, `writeImportSettings`,
  `fileName` and `folderOf`. No SDK export was added.
- **The contribution points and the surfaces the shell also uses live below the SDK**: `editor/contributions.ts` (the
  contribution registries and their types), `editor/contributionRegistry.ts` (`createRegistry`, `Registry`,
  `ContributionOwner`), `editor/messageSurface.ts` and `editor/viewportSurface.ts`. The SDK re-exports them under the
  same names (`export * from "../contributions"` and so on), so `myco/editor` is unchanged.
- **Who may import the SDK** inside `src/editor/`: the SDK itself, the editor app's UI folder (`ui/`, which the SDK never
  imports, 0506) and the editor's plugin modules (`plugins/`, which drive the SDK's plugin activation). Root modules and the other
  folders the SDK builds on never import it.
- **Guards**: `src/editor/sdk/sdkImports.test.ts` checks the editor side (only `sdk/`, `ui/` and `plugins/` import the
  SDK; the SDK imports neither `ui/` nor `plugins/`). `src/plugins/plugins.test.ts` now scans every plugin source file
  (not only editor halves) for imports into `src/editor/` other than `editor/sdk`'s index, keeps the internal tier
  (frozen navigation's `navBake.ts` and shared stylesheets) and checks that the SDK's static import closure reaches
  neither the plugins nor `editor/plugins/`; its shell rule exempts `editor/plugins/` instead of `main.tsx`.

## Alternatives considered

- **New SDK exports for these modules' needs** (layout store, status, script loader, project readers) — they are the
  editor's own machinery, not plugin capabilities; exporting them would widen a public API to keep files in the wrong
  folder.
- **`editor.assets.extractMaterials`** — a model-specific capability in the generic SDK; the extraction only needs the
  SDK's import settings and path helpers, so the plugin owns it.
- **A top-level `src/pluginHost/`** (0146's other option) — these modules import the editor's state, layout and script
  loader throughout; under `src/editor/` it is one more editor folder and the top-level graph stays as it is.
- **Naming the folder `editor/pluginHost/`** — the glossary keeps "plugin host" off the plugin set; `editor/plugins/`
  says what it holds, the editor's side of the plugins.
- **Contribution points in a folder (`editor/contributions/`)** — no gain over two root files, and the paths stay a
  one-word change for every importer.

## Consequences

**Positive**
- Plugin → editor-internal file edges (tests excluded): 13 → 0 (the remaining `plugins/editor.ts -> editor/sdk/plugins`
  now imports the index). Top-level SDP violations: 1 (`plugins -> editor ×13`) → 0. `plugins -> editor` file edges
  226 → 211, all into `editor/sdk/index.ts`; `editor -> plugins` 24 → 29 (these modules now count as editor).
- Editor-folder mutual pairs: 24 → 14; all ten `editor/sdk` pairs are gone. `editor/sdk` incoming editor folders
  29 → 2 (`ui`, `plugins`).
- `plugins.test.ts`'s internal tier lost its last non-navigation code entry.

**Negative / costs**
- Behaviour: Extract Materials on a read-only project now refuses up front with the SDK's read-only info message
  (`editor.project.refuseReadOnly`) instead of an error status; the button is disabled for read-only projects, so this
  is only reached programmatically. `extractModelMaterials` itself no longer checks `canSave` (the project's writes
  refuse).
- Plugin tests and stories still drive the editor app's internals (≈200 edges, `editor/testing`, `projects`,
  `assetBrowser`, …). They are integration tests of a plugin in the editor and stay exempt.
- The Studio imports `editor/plugins/projectAudioEffects.ts` and `plugins/editorActivator.ts` (it already imports the
  editor widely).

## Deprecates

`src/plugins/editorBoot.ts`, `editorPlugins.ts`, `thirdPartyEditor.ts`, `projectAudioEffects.ts` (→ `src/editor/plugins/`);
`src/editor/materialExtract.ts`, `surfaceMaterial.ts` (→ `src/plugins/meshes/editor/`); `src/editor/sdk/contributions.ts`,
`registry.ts`, `messages.ts`, `viewport.ts` (→ `src/editor/contributions.ts`, `contributionRegistry.ts`,
`messageSurface.ts`, `viewportSurface.ts`). Moved, no copies kept; the `myco/editor` names are unchanged.

## Open questions

- Should plugin integration tests reach the editor through a test harness module instead of its internals?

## References

- `src/editor/sdk/index.ts`, `src/editor/contributions.ts`, `src/editor/plugins/`, `src/plugins/meshes/editor/materialExtract.ts`
- Tests: `src/editor/sdk/sdkImports.test.ts`, `src/plugins/plugins.test.ts`
