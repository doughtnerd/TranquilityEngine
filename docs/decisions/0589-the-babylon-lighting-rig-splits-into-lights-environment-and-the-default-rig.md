# 0589. The Babylon lighting rig splits into lights, the environment and the default rig

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** — (moves where 0277's default rig lives; its rules stand)
- **Related:** 0053, 0075, 0079, 0112, 0113, 0252, 0277

## Context

`render/babylon/lighting.ts` (779 lines, 34 imports) held three jobs: the Light components' rig (lights, parking and
clustering, shadow requests, the sun and main light; ADR 0075, 0079, 0393), the World's environment (the Environment
map's loading and prefiltering, the studio room, the skybox; ADR 0053, 0113), and the one default rig every thumbnail and
preview lights with (ADR 0277). The previews (`previews/common.ts`, `previewStage.ts`, `thumbnailScenes.ts`) and
`graphMaterial.ts` imported the whole rig module for four constants and two functions, and the thumbnail scenes for
`environmentKind`. The environment shares no state with the lights: it reads only the frame's contributed sky bake and
sky fog (ADR 0252) and the view's far plane.

A wave 21 review of `render/babylon/` (outside the UI backend) also found three lifecycle bugs, fixed here.

## Decision

We split the module along those jobs; `BabylonLighting`'s interface (`contribute`, `sync`, `shadows`, `fit`, `settled`,
`state`, `release`, `lightDirection`, `mainLight`, `dispose`, the `{ studio }` option) is unchanged.

- **`render/babylon/defaultRig.ts`** (ADR 0277's rig): `DEFAULT_RIG`, `DEFAULT_SUN`, `DEFAULT_SUN_TOWARD`,
  `addDefaultLights(scene, prefix)`, `useDefaultStudio(scene, studio)`. Previews and graph materials import it, not the
  World's rig.
- **`render/babylon/environmentRig.ts`**: `environmentKind(path)`, `ENV_SIZE`, and `BabylonEnvironment(scene, warnOnce,
  studio?)` with `sync(world, { far, skyEnvironment, skyFog })`, `fit(camera)`, `settled()`, `state()`, `dispose()`.
  `studio` undefined makes and owns the studio room; a texture or null is the caller's (ADR 0153).
- **`render/babylon/lighting.ts`**: the lights and shadows; it owns one `BabylonEnvironment`, resolves it after its
  lights in `sync` with the contributions it resolved, and delegates `fit`, `settled` and the environment half of `state`.

Bug fixes (each with a test that failed before):

1. A `ReflectionProbe` set to `onLoad` that moved while disabled kept its old capture when enabled again: its box centre
   was updated while it was skipped, so the move was never seen. The move check now runs before a disabled probe is
   skipped (`probes.ts`; `probes.test.ts`).
2. A batched sprite hidden (disabled, or its texture or a claim away) and shown again without moving wasn't drawn: its
   fresh batcher item had a zero matrix, and nothing marked the batch for refilling because the matrix compare said
   "unchanged". A fresh item now resets the sprite's last matrix and marks the batch dirty (`sprites.ts`;
   `spriteBatching.test.ts`).
3. A directional or spot Light whose node is scaled to nothing (an animation shrinking it away) got a zero direction,
   which shades with NaN and builds a NaN shadow camera. It now keeps its last direction (`lighting.ts`;
   `babylonLighting.test.ts`).

## Alternatives considered

- **Leave `lighting.ts` whole** — it stays cohesive in name only: the environment and default rig change for other
  reasons (map formats, preview looks) and pulled 10 imports the lights never use.
- **Re-export the moved names from `lighting.ts`** — keeps importers' paths but leaves previews depending on the rig
  module; the five importers were updated instead.

## Consequences

**Positive**
- `lighting.ts` 779 → 554 lines, 34 → 24 imports; `environmentRig.ts` 236 lines, 19 imports; `defaultRig.ts` 56 lines,
  6 imports. Previews and `graphMaterial.ts` no longer import the World's lighting rig.
- Behaviour changed only by the three fixes above.

**Negative / costs**
- Docs that cite `lighting.ts` for the environment or the default rig (ADR 0053, 0113, 0277 rows) now point one module
  over.

## Deprecates

Nothing removed; `DEFAULT_RIG`, `addDefaultLights`, `useDefaultStudio`, `DEFAULT_SUN_TOWARD` move from `lighting.ts` to
`defaultRig.ts`, `environmentKind` and `ENV_SIZE` to `environmentRig.ts`.

## Open questions

- `BabylonSky` keeps a requested bake (`wantBake`) when the sky goes or stops baking before the bake shader is ready,
  so one bake of a sky no longer shown can run (then dropped at the next sync). Harmless, left as is.

## As built

Moved names as above. Tests: `engine/tests/babylonLighting.test.ts`, `environment.test.ts`, `sky.test.ts`,
`spriteBatching.test.ts`, `render/babylon/probes.test.ts`.
