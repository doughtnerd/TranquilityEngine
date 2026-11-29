# 0503. The core depends outward only through listed edges; the composition root moves to `engine/boot/`

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0012, 0016, 0032, 0033, 0068, 0135, 0157, 0446, 0479, 0480

## Context

`src/engine/core/` is the engine's most depended-on folder (16 of its 17 sibling domains import it), yet it imported outward too: 47 file edges (navigation not counted) into `scene`, `audio`, `render`, `net`, `input`, `platform` and `localisation`, so each of those seven was in a cycle with it. Two kinds of file were mixed in the folder: pure libraries (hash, snap, tidy, colour spaces, the MIME table…) and the runtime kernel (World, Component, systems). The outward edges came from four places:

- **The composition root lived in the core.** `Engine.ts`, `projectBoot.ts`, `projectContext.ts`, `WorldHandle.ts`, `linkApplier.ts` and `viewAllocator.ts` wire input, storage, renderer, scenes, audio and netcode together — 23 of the edges.
- **The kernel's own facades lived in `scene/`.** `GameObject` and `Transform` (with `LocalToWorld` and `frame2d`) are handles over the World's entity storage (ADR 0012); the World constructs them and they call back into it, so `World`, `Component`, `rows`, `systems` and `worldServices` imported `scene/`, and `World` imported `SceneLoader` for `GameObject.instantiate(path)`.
- **Core types defined elsewhere.** `NetworkTime` (read as `Time.network`) lived in `net/time.ts`; the Worlds config's `lobby` options lived in the lobby's wire module; the MIME table imported the audio extension list to check its rows.
- **An audio event hub.** `audioConfigure.ts` (who hears that an Engine reconfigured the mixer) is audio's, not the core's.

## Decision

We will keep `engine/core/` a stable base that imports other domains only through a short, test-listed set of edges, and put the wiring of domains in a composition root outside it.

- **`engine/boot/` is the composition root.** `Engine.ts`, `projectBoot.ts`, `projectContext.ts`, `WorldHandle.ts`, `linkApplier.ts` and `viewAllocator.ts` move there unchanged. Nothing in `core/` imports `boot/`.
- **The kernel's facades are core.** `GameObject.ts`, `Transform.ts`, `LocalToWorld.ts` and `frame2d.ts` move from `scene/` to `core/`. `World` no longer imports `SceneLoader`: the scene loader registers how a prefab is read with `_setPrefabLoader(load)` (exported by `core/World.ts`, like `_setInputFacade`); `GameObject.instantiate(path)` without a loaded scene loader throws saying so.
- **The handle registry is core.** `core/worldHandles.ts` holds `_registerWorldHandle(handle, world)` (called by `boot/WorldHandle.ts`) and `_worldOf(handle)` (used by `worldService(handle, key)` and the lobby client). The World module tells `worldServices.ts` which World is current (`_setWorldServiceLookup(current)`), so `worldService(key)` works with or without an Engine.
- **Core-owned types move core-ward.** `net/time.ts` becomes `core/networkTime.ts`. The lobby options (`LobbyOptions`, `ResolvedLobbyOptions`, `lobbyOptionProblems`, `resolveLobbyOptions`) move from `net/lobby/protocol.ts` to `core/lobbyOptions.ts`, beside the Worlds config that holds them; `protocol.ts` keeps the wire. The MIME table exports its `AUDIO_TYPES` rows and `audio/audioFiles.ts` checks `AUDIO_EXTENSIONS` against them (`satisfies readonly (keyof typeof AUDIO_TYPES)[]`), so the compiler still refuses an extension without a row and `mimeTypes.ts` imports nothing.
- **`audioConfigure.ts` moves to `engine/audio/`.**
- **The remaining edges are listed.** `src/engine/tests/coreImports.test.ts` fails on any import from `core/` into another domain that isn't in its list, and on a listed edge that's gone. The list today: `Component.ts` → the audio marker and music event types and the input facade type (a behavior's hooks and `input`; type-only); `World.ts` → `render/RenderSurface` (the renderer's port; type-only); `settings.ts` → each runtime section's parser (`render/lights2D/settings`, `nav/settings`, `audio/settings`, `localisation/languages`, `localisation/subtitleSettings`), as ADR 0446 has it. The same test lists the core's 25 pure libraries and fails if one imports anything but another of them.

Public `myco` and `myco/editor` names are unchanged.

## Alternatives considered

- **Move the whole kernel (World, Component…) out of `core/`.** Leaves `core/` all leaves, but rewrites some 400 importers of `World` and `Component` and only relocates the cycle (kernel ↔ scene).
- **Keep `GameObject`/`Transform` in `scene/` and inject their classes into the World.** The World constructs them, checks `instanceof` and queries by `Transform`; a registry of constructors would be hidden start-up order for the most basic objects. They are the kernel's data, so they move.
- **Contribute settings sections by registration with declaration merging.** Would cut `settings.ts`'s domain imports, but loses ADR 0446's typed table that fails the typecheck until a new runtime section is classified, and `World.settings` is typed by it. Left as listed edges.
- **Augment `LifecycleHooks` from the audio domain (`declare module`).** Cuts `Component`'s audio type imports, but the hooks are public script typing served to the editor's code editor, where an augmentation's reach depends on which declaration files load. Left as listed type-only edges.
- **Re-export shims at the old paths.** Fewer changed importers, but two paths for one module; importers were rewritten instead.

## Consequences

**Positive**
- Core → other-domain file edges: 47 → 8 (navigation's `settings.ts` edge aside, which the depmap tool excludes and was there before). The core ↔ `scene` and core ↔ `platform` cycles are gone, and so is core ↔ `net`. What's left with `audio`, `input`, `render` and `localisation` is the listed type-only hook and port edges and `project.json`'s section parsers.
- A new outward import from the core fails a test that names where it should go instead.
- `worldService(key)` without a handle no longer depends on `WorldHandle.ts` having been loaded.

**Negative / costs**
- 13 files moved, about 200 importers rewritten (paths only).
- `GameObject.instantiate(path)` now needs `scene/SceneLoader.ts` loaded; every Engine loads it (through `SceneManager`), and the error says what's missing otherwise.
- `boot/` is a new folder that imports most domains; `audio/take/extensions.ts` names the `Engine` type and `debugLink`, `launch.ts` and the editor import it, as they imported it in `core/`.

## Deprecates

The paths `engine/core/{Engine,projectBoot,projectContext,WorldHandle,linkApplier,viewAllocator,audioConfigure}.ts`, `engine/scene/{GameObject,Transform,LocalToWorld,frame2d}.ts` and `engine/net/time.ts` (moved; no shims). `SceneLoader`'s exported `instantiatePrefab` (now private, registered). The lobby options in `net/lobby/protocol.ts` (moved to `core/lobbyOptions.ts`).

## Open questions

- Whether `settings.ts`'s section parsers should become registered contributions with a typed augmentation, cutting the last core ↔ `localisation` and core ↔ `audio` edges.
- Whether `RenderSurface` should split into a narrow core-owned port (what the World calls) and the renderer's wider interface.

## References

- `src/engine/boot/`, `src/engine/core/worldHandles.ts`, `src/engine/core/lobbyOptions.ts`, `src/engine/core/networkTime.ts`, `src/engine/core/mimeTypes.ts`, `src/engine/audio/audioFiles.ts`
- Test: `src/engine/tests/coreImports.test.ts`

## As built

Measured with the wave-8 depmap tool (navigation excluded): core → outside 47 → 8 file edges; core's outward sibling folders 7 → 4 (`audio`, `input`, `render`, `localisation`), all four still importing core.
