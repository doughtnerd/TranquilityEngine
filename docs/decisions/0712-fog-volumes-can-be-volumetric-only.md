# 0712. Fog volumes can be volumetric-only

- **Status:** Proposed (built: awaiting acceptance)
- **Date:** 2026-12-10
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0672, 0675, 0701

## Context

ADR 0672 evaluates every `FogVolume` analytically wherever height fog is, and ADR 0675 also puts them in the froxel
grid when volumetric fog runs. Analytic fog isn't shadowed: in the `lit` colour mode (0701) its colour is the light
reaching the fog outdoors, the sun and the sky.

The tech demo's tavern has a faint room haze and three dense volumes along the window shafts, made for volumetric fog,
where the room's walls shadow the sun and the window lights light the shafts. On Low (no volumetric fog) the same
volumes were drawn analytically with outdoor light: the room filled with bright brown murk and the shafts became glowing
blobs. The user reported the tavern as far too bright and unnatural at Low.

HDRP's Local Volumetric Fog draws only in volumetric fog; Unreal's Local Fog Volumes draw without it but are meant for
outdoor use. A shaft of light only reads right lit and shadowed, so its fog belongs to the volumetric path alone.

## Decision

- `FogVolume.volumetricOnly` (Boolean, default false). A volume with it set is left out of the analytic fog while
  volumetric fog doesn't run this frame: the Fog has no `volumetric`, the tier's `volumetricFog` is off, or there is no
  frame graph to run the grid. While volumetric fog runs it is applied as any other volume.
- The default keeps 0672's behaviour, so existing scenes don't change.
- The tech demo's tavern shafts and room haze are volumetric-only.

## Consequences

- Indoor fog that depends on shadowing can be authored once and vanish cleanly on tiers that can't light it.
- On a tier without volumetric fog a volumetric-only volume shows nothing at all; an author who wants some fog there
  adds a separate, thinner volume without the flag.
- Beyond the volumetric distance a volumetric-only volume is still drawn analytically, like the others (it is meant for
  volumes near the camera).

## Alternatives considered

- **Shadow the analytic fog.** Would need a shadow lookup per fogged pixel on the tiers chosen for being cheap.
- **Turn the volumes off from a demo script by tier.** Works for one scene; every project would repeat it.
- **Make all fog volumes volumetric-only (HDRP's rule).** Changes 0672 for every scene; the demo's mist banks rely on
  the analytic path on Low.
