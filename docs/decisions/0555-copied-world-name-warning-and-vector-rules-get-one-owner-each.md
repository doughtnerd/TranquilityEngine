# 0555. Copied World, name, warning and vector rules get one owner each

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0133, 0281, 0503, 0510, 0533, 0548, 0549

## Context

Waves 13 and 14 gave several rules one owner but left copies behind:

- "An Engine's live Worlds" (`engine.worlds().flatMap((h) => engine._world(h.name) ?? [])`) is `liveWorlds` in
  `engine/editor/engineWorlds.ts` (ADR 0548), but the Animation plugin's runtime wrote it out twice (the debug link's
  animation topic, the take source). A runtime half may not import anything under an `editor` path
  (`plugins/plugins.test.ts`), so it couldn't use the editor module.
- The component short name (`type.replace(/^[^.]*\./, "")`) is `componentShortName` in `editor/componentNames.ts`
  (ADR 0533), but the Animation plugin's editor kept four private copies (`title`), because plugin editor halves reach
  the editor only through the SDK (ADR 0510) and the SDK didn't export it.
- Sixteen Animation runtime modules each kept the same private `warnOnce` (a `Set` of keys and `console.warn`); the
  graph runtime's parts already shared one in `graph/warnOnce.ts`.
- The editor's `resolveActionRef` (`editor/inputContextModel.ts`) repeated the action-name rule `findAction`
  (`engine/input/actionNames.ts`, ADR 0549) owns.
- `perpendicular` was written twice with two different rules: the physics plugin's joint gizmo
  (`plugins/physics/editor/jointMath.ts`: the axis crossed with the world axis it leans on least, the reference joint
  limits are drawn from) and the light wireframe (`engine/render/babylon/editorIcons.ts`: a `|y| < 0.9` switch).

## Decision

We will give each rule one owner, and the copies call it:

| Rule | Owner | Callers |
| --- | --- | --- |
| `liveWorlds(owner)` over `Pick<WorldOwner, "worlds" \| "_world">` | `engine/core/worldOwner.ts` (the World-owner seam, ADR 0281; the Engine and `TakeEngine` both fit it) | `engine/editor/engineWorlds.ts` re-exports it under the same name; the Animation topic and take source |
| `componentShortName(type)` | `editor/componentNames.ts`, now exported by the SDK (`myco/editor`) | the Animation window's field tracks, Add Property list, track rows; the timeline model |
| `onceWarner(): WarnOnce` — a new warner with **its own key space** | `engine/core/onceWarnings.ts` (a core leaf library) | the 15 Animation modules (`const warnOnce = onceWarner()`), `graph/warnOnce.ts` (one shared warner for the graph runtime's parts, as before), `timeline/controls.ts` |
| `findAction(name, sets)` | `engine/input/actionNames.ts` | `resolveActionRef` maps its result to `{ set, name }` |
| `perpendicular(axis)` (internal) | `engine/core/math.ts` | the joint gizmo, the directional light's arrow |

One warner per module, not one shared set: a shared set would let one module's `refused:<path>` silence another's
warning about a different thing at the same path.

## Alternatives considered

- **`liveWorlds` in `engine/boot`** — plugins don't import the composition root, and `TakeEngine` is a port so audio
  doesn't either (ADR 0511); the core seam both implement is the stable owner.
- **One global `warnOnce`** — merges every module's keys (see above).
- **Keep the light wireframe's `perpendicular`** — the joint rule is the one with meaning (limit arcs are measured
  from it) and is well-conditioned for every axis; the light's rays are decoration.

## Consequences

**Positive**
- Five rules, one place each; 24 copies deleted (2 live-Worlds, 4 short-name, 16 warn-once sets, 1 action-name, 1 perpendicular). Engine/core gains two small leaf pieces and no outward edge.
- The SDK grows by one pure function (`componentShortName`).

**Negative / costs**
- The directional light's arrow may draw its four head spokes and eight rays turned about its axis compared with
  before (for axis-aligned directions the picture is the same); nothing else changes behaviour.
- `timeline/controls.ts` now builds its warning text before the key check (failure path only).

## Deprecates

The private copies listed above (removed). `jointMath.ts` no longer exports `perpendicular`.

## Open questions

- `engine/editor/componentCatalog.ts` still writes the short-name rule; the engine can't import the editor, so moving
  the rule's owner down into `engine/editor` (with `editor/componentNames.ts` re-exporting it) would remove it.
- About fifteen more private `warnOnce` copies remain outside the Animation plugin (engine UI, localisation, scene
  models, audio, ragdoll, tilemaps); they can adopt `onceWarner` when next touched.

## References

As built (wave 15): `engine/core/onceWarnings.test.ts` (one warning per key; two warners don't suppress each other),
`engine/tests/quatMat4.test.ts` (`perpendicular`), `engine/tests/coreImports.test.ts` (`onceWarnings.ts` listed as a
leaf).
