# 0794. Virtual shadow compose pages cull only the movers

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-17
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0782 §4's pair culling)
- **Related:** 0782, 0791, 0792, 0793

## Context

Timing each of the virtual shadow maps' per-view kernels in its own pass (a profiling build) put `CULL` at 1.16 of the
view's 1.37 ms in the Night City bench at Ultra. `CULL` ran one thread per (caster, page): every caster across, the
render list's and the compose list's pages down. A compose page takes only movers (`vsmCasterTakes`), but every caster
was still a thread for it, and the compose list holds every page a mover touches each frame. Skipping the compose rows
took the pass to 0.75 ms.

Unreal's virtual shadow maps cull instances against the pages they overlap and redraw only what is invalidated; cached
pages keep their static casters, and moving instances are drawn into the pages they touch. Our caster table already
keeps the movers' list on the CPU (`VsmCasterTable`).

## Decision

- **`CULL`** takes the render list's pages only (every caster across, the still ones pass `vsmCasterTakes`).
- **`CULL_MOVERS`** (new, `LISTS.CULL_MOVERS` its dispatch slot) takes the compose list's pages, with the movers across:
  `moverIds` holds their caster ids (uploaded by `VsmCasterTable.upload` when the list changes) and `PARAMS.MOVERS`
  their count. The pair test and output are one WGSL function both kernels share (`vsmCullPair`).
- `ARM` writes both dispatches' arguments; a view records seven indirect dispatches.

## Consequences

- The view's page work: 1.37 -> 0.23 ms in the Night City bench at Ultra (GPU sum 28.1 -> 27.2 ms); screenshots
  unchanged.
- A mover beyond the movers' list can't happen: the list is the CPU's own (live, casting, moving rows).
- One more storage buffer (4 bytes a caster) and one more pipeline.

## Alternatives considered

- **Unreal's per-instance walk over the pages its box covers** (casters × maps, then the covered pages): handles the
  render list too, but the render list was the smaller half here; left until it measures.
