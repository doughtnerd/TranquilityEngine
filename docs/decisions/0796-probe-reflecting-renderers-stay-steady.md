# 0796. Probe-reflecting renderers stay steady between syncs

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-18
- **Deciders:** Chris Carlson
- **Supersedes:** — (extends ADR 0785's steady renderers)
- **Related:** 0054, 0110, 0785, 0793

## Context

Re-profiling the Night City bench at Ultra (main thread 32 of 32.7 ms a frame) found the mesh feature checking about
820 renderers every quiet sync. 720 of them only reflect a reflection probe: a renderer drawing a probe copy was never
steady, so each sync walked it through `unchanged` to keep its copy following its base. The Fog also parsed its
built-in graph's JSON every frame when it has no material of its own.

Unreal caches a primitive's reflection capture with its render state and works it out again only when the primitive
moves or the captures change; nothing walks every reflecting primitive each frame. Godot pushes instance changes to its
rendering server the same way. Neither re-parses a material each frame.

## Decision

- A renderer whose probe reflections are all **plain copies** (one probe, no blend) can be steady. Its copies are listed
  once a listing (`steadyCopies`), and a quiet sync has each listed copy follow its base, once a sync, as `unchanged`
  did per renderer. A renderer reflecting a **blend** (near a probe's face) stays unsteady, so its transient copies are
  still freed as before.
- Moving, a probe change (`probes.version`) or a look change still syncs the renderer, as for every steady renderer.
- The probe diagnostics count (`reflected`) is kept as a running total of every entry's reflections and reported once a
  sync, instead of once per checked renderer.
- `FogMediaBuilder` parses each built-in fog graph once.

## Consequences

- Night City at Ultra: frame 30.2 -> 28.9 ms (A/B, four rounds each), GPU unchanged; screenshots unchanged.
- A probe copy listed by a renderer that later stops drawing it is followed until the next full sync. Plain copies are
  kept for good anyway, so nothing more stays alive.

## Alternatives considered

- **Pushing light changes too (Unreal's `MarkRenderStateDirty`, Godot's `light_set_*`):** the light sync re-reads all
  569 lights each frame (about 1 ms). `Light`'s fields are plain fields, and its `color` can be changed in place, so a
  push model needs `Light`'s fields to become reporting accessors and a rule that a colour is set, not mutated. That is
  a public API change of its own; left for a separate record.
